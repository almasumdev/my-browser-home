// Reads/writes use chrome.storage.local because chrome.storage.sync is
// auto-replicated by Chrome behind our back, which previously caused two
// devices to roll each other's writes back. localStorage is mirrored for
// fast synchronous fallbacks elsewhere in the code.
var SYNC_DATA_KEYS = ["shortcuts", "bookmarks", "bookmarkFolders", "customBg", "aiRails"];
var LOCAL_SYNC_WRITE_TTL_MS = 3000;
var pendingLocalSyncWrites = {};

function isAppSyncDataKey(key) {
    return SYNC_DATA_KEYS.indexOf(key) !== -1;
}

function serializeLocalSyncWriteValue(value) {
    try {
        return JSON.stringify(value);
    } catch (e) {
        return "";
    }
}

function rememberLocalSyncWrite(obj) {
    if (!obj || typeof obj !== "object") return;
    var now = Date.now();
    var expiresAt = now + LOCAL_SYNC_WRITE_TTL_MS;
    for (var key in obj) {
        if (!Object.prototype.hasOwnProperty.call(obj, key) || !isAppSyncDataKey(key)) continue;
        // A write that changes nothing raises no change event, so its note is never used up there. Drop
        // the expired ones here so the list cannot grow.
        pendingLocalSyncWrites[key] = (Array.isArray(pendingLocalSyncWrites[key]) ? pendingLocalSyncWrites[key] : [])
            .filter(function (entry) { return entry && entry.expiresAt >= now; });
        pendingLocalSyncWrites[key].push({
            valueHash: serializeLocalSyncWriteValue(obj[key]),
            expiresAt: expiresAt
        });
    }
}

function wasPendingLocalSyncWrite(key, value) {
    var entries = pendingLocalSyncWrites[key];
    if (!Array.isArray(entries) || entries.length === 0) return false;

    var now = Date.now();
    var valueHash = serializeLocalSyncWriteValue(value);
    var nextEntries = [];
    var matched = false;

    for (var i = 0; i < entries.length; i++) {
        if (!entries[i] || entries[i].expiresAt < now) continue;
        if (!matched && entries[i].valueHash === valueHash) {
            matched = true;
            continue;
        }
        nextEntries.push(entries[i]);
    }

    if (nextEntries.length > 0) pendingLocalSyncWrites[key] = nextEntries;
    else delete pendingLocalSyncWrites[key];

    return matched;
}

function syncGet(key) {
    return new Promise(function (resolve) {
        chrome.storage.local.get(key, function (result) {
            if (result[key] !== undefined) {
                resolve(result[key]);
                return;
            }
            if (isAppSyncDataKey(key)) {
                var localRaw = localStorage.getItem(key);
                try { resolve(localRaw ? JSON.parse(localRaw) : localRaw); } catch (e) { resolve(localRaw); }
                return;
            }
            // One-time migration: legacy data may still live in
            // chrome.storage.sync. Copy it into local on first access.
            chrome.storage.sync.get(key, function (syncResult) {
                if (syncResult && syncResult[key] !== undefined) {
                    var copy = {};
                    copy[key] = syncResult[key];
                    chrome.storage.local.set(copy, function () {
                        if (chrome.runtime.lastError) console.warn("storage.local.set failed:", chrome.runtime.lastError.message);
                    });
                    resolve(syncResult[key]);
                    return;
                }
                var raw = localStorage.getItem(key);
                try { resolve(raw ? JSON.parse(raw) : raw); } catch (e) { resolve(raw); }
            });
        });
    });
}

// Several keys in one read, so they all come from the same moment (separate reads can see a save made by
// another page in between). The app's own data keys fall back to the localStorage mirror like syncGet.
// Rejects when the read failed (chrome.runtime.lastError): an empty answer from a failed read must never pass as
// "nothing stored" (no owner, no collections). Callers of a lock section let it end the section.
function syncGetMany(keys) {
    return new Promise(function (resolve, reject) {
        chrome.storage.local.get(keys, function (result) {
            if (chrome.runtime && chrome.runtime.lastError) {
                reject(new Error(chrome.runtime.lastError.message || "storage.local.get failed"));
                return;
            }
            var out = {};
            for (var i = 0; i < keys.length; i++) {
                var key = keys[i];
                if (result && result[key] !== undefined) {
                    out[key] = result[key];
                } else if (isAppSyncDataKey(key)) {
                    var localRaw = localStorage.getItem(key);
                    try { out[key] = localRaw ? JSON.parse(localRaw) : localRaw; } catch (e) { out[key] = localRaw; }
                }
            }
            resolve(out);
        });
    });
}

// The sync bookkeeping keys ("_syncOwnerUid", "_syncResetFor", the outbox) live in chrome.storage.local only:
// nothing reads them from localStorage.
function mirrorSyncValuesToLocalStorage(obj) {
    for (var k in obj) {
        if (Object.prototype.hasOwnProperty.call(obj, k) && k.indexOf("_sync") !== 0) {
            try { localStorage.setItem(k, JSON.stringify(obj[k])); } catch (e) {}
        }
    }
}

// Runs work under the local data lock (sync-auth.js). Every page that loads storage.js also loads sync-auth.js
// first; if one ever does not, the work simply runs, as it did before the lock existed.
function runUnderLocalDataLock(work) {
    if (typeof withLocalDataLock === "function") return withLocalDataLock(work);
    return Promise.resolve().then(work);
}

// The plain write. Rejects when chrome.storage.local fails. Only call it while the "mct-local" lock is
// held (inside withLocalDataLock or a mutateSyncData change); anywhere else use syncSet.
function syncSetUnlocked(obj) {
    return new Promise(function (resolve, reject) {
        rememberLocalSyncWrite(obj);
        chrome.storage.local.set(obj, function () {
            if (chrome.runtime.lastError) {
                reject(new Error(chrome.runtime.lastError.message || "storage.local.set failed"));
                return;
            }
            mirrorSyncValuesToLocalStorage(obj);
            resolve();
        });
    });
}

// A blind write that never rejects (a failed write is only a warning). A write of any of the app's data keys
// takes the local data lock, so it cannot land between another page's read and write. Code that reads and
// then writes must use mutateSyncData instead.
function syncSet(obj) {
    function write() {
        return syncSetUnlocked(obj).catch(function (e) {
            console.warn("storage.local.set failed:", e && e.message ? e.message : e);
            mirrorSyncValuesToLocalStorage(obj);
        });
    }
    var touchesData = false;
    if (obj && typeof obj === "object") {
        for (var key in obj) {
            if (Object.prototype.hasOwnProperty.call(obj, key) && isAppSyncDataKey(key)) { touchesData = true; break; }
        }
    }
    return touchesData ? runUnderLocalDataLock(write) : write();
}

// Read, change and write the app's data keys as one step under the local data lock, so two pages (or the
// service worker) cannot overwrite each other's change.
//   keys    which keys to read, e.g. ["shortcuts"]
//   change  synchronous: change(got) -> null (write nothing) or { set, dirty, result }
//           set    object written with one storage write (omit or empty: no write)
//           dirty  keys to mark dirty after the write
//           result what mutateSyncData resolves with
// Rejects, and writes nothing, when change throws or the write fails.
// Inside change: no await, no syncSet, no mutateSyncData, no message, no fetch. Tombstone and localStorage
// calls are fine.
//
// opts.owner: the account the caller's earlier step belonged to (a deferred change: an Undo window). When the
// computer now belongs to another account, nothing is read or written and this rejects with syncOwnerChanged.
// That check is made inside the lock, in the same section as the change.
// An interrupted account switch (SYNC_RESET_KEY) is completed first, before anything is read.
var lastSyncMutationOwner = "";

// The owner the most recent mutateSyncData of this page saw (see beginDeferredSyncChange).
function getLastSyncMutationOwner() {
    return lastSyncMutationOwner;
}

async function mutateSyncData(keys, change, opts) {
    // initSync takes the lock itself, so wait for it before taking it here.
    if (typeof waitForSyncReady === "function") await waitForSyncReady();
    var guardOwner = opts && typeof opts.owner === "string" ? opts.owner : "";
    var dirty = [];
    var result;
    await runUnderLocalDataLock(async function () {
        var got = await syncGetMany(keys.concat([SYNC_OWNER_KEY, SYNC_RESET_KEY]));
        if (got[SYNC_RESET_KEY] && typeof settleSyncTransitionLocked === "function") await settleSyncTransitionLocked();
        var owner = typeof got[SYNC_OWNER_KEY] === "string" ? got[SYNC_OWNER_KEY] : "";
        lastSyncMutationOwner = owner;
        if (guardOwner && owner && guardOwner !== owner) {
            var changed = new Error("The account on this computer changed.");
            changed.syncOwnerChanged = true;
            throw changed;
        }
        var out = await change(got);
        if (!out) return;
        result = out.result;
        var set = out.set;
        if (set && Object.keys(set).length > 0) {
            await syncSetUnlocked(set);
            dirty = Array.isArray(out.dirty) ? out.dirty.slice() : [];
            if (typeof markSyncDirty === "function") {
                for (var i = 0; i < dirty.length; i++) markSyncDirty(dirty[i]);
            }
        }
    });
    if (dirty.length > 0 && typeof autoSync === "function") autoSync();
    return result;
}

if (typeof initSync === "function") {
    initSync();
}
