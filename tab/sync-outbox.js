// Sync outbox. Loaded by pages and the service worker. No work at load time.
//
// Dirty flags and tombstones live in localStorage, which the service worker cannot
// reach. When the worker changes bookmarks it writes the change here instead, in
// the same chrome.storage.local set() as the data. Pages apply it to localStorage
// (tombstones and dirty flags) before every merge, then sync as usual.
//
// The worker only writes SYNC_OUTBOX_KEY. Pages only write SYNC_OUTBOX_ACK_KEY.
// Shape: { seq, owner, keys: { bookmarks: at }, tombstones: { bookmarks: { id: at } } }
// owner is the account the local data belonged to when the worker wrote it (_syncOwnerUid). A page only
// applies entries of the account that owns the data now; entries of another account are dropped (a
// deletion of one account must never become a tombstone of another). An entry without owner (written by an
// older version) applies to whoever owns the data.

var SYNC_OUTBOX_KEY = "_syncOutboxV1";
var SYNC_OUTBOX_ACK_KEY = "_syncOutboxAckV1";
var SYNC_OUTBOX_COLLECTIONS = ["shortcuts", "bookmarks", "bookmarkFolders"];
var SYNC_OUTBOX_MAX_ID_LENGTH = 100;
var SYNC_OUTBOX_MAX_IDS = 5000;

var syncOutboxDrainPromise = null;

function syncOutboxIsStamp(value) {
    return typeof value === "number" && isFinite(value) && value > 0;
}

function syncOutboxIsId(id) {
    return typeof id === "string" && id.length > 0 && id.length <= SYNC_OUTBOX_MAX_ID_LENGTH && id !== "__proto__";
}

// Id maps have no prototype, so an id such as "constructor" or "toString" is a plain key.
// Keeps the newest SYNC_OUTBOX_MAX_IDS ids of one collection. Returns a new map.
function syncOutboxCapIds(map) {
    var ids = Object.keys(map);
    if (ids.length <= SYNC_OUTBOX_MAX_IDS) return map;
    ids.sort(function (a, b) { return map[b] - map[a]; });
    var capped = Object.create(null);
    for (var i = 0; i < SYNC_OUTBOX_MAX_IDS; i++) capped[ids[i]] = map[ids[i]];
    return capped;
}

// Returns a cleaned copy of an outbox, or null when it has no usable seq.
function syncOutboxClean(outbox) {
    if (!outbox || typeof outbox !== "object") return null;
    if (typeof outbox.seq !== "number" || !isFinite(outbox.seq) || outbox.seq < 1 || Math.floor(outbox.seq) !== outbox.seq) return null;
    var cleaned = { seq: outbox.seq, keys: {}, tombstones: {} };
    if (typeof outbox.owner === "string" && outbox.owner) cleaned.owner = outbox.owner;
    var keys = outbox.keys && typeof outbox.keys === "object" ? outbox.keys : {};
    var tombstones = outbox.tombstones && typeof outbox.tombstones === "object" ? outbox.tombstones : {};
    for (var i = 0; i < SYNC_OUTBOX_COLLECTIONS.length; i++) {
        var coll = SYNC_OUTBOX_COLLECTIONS[i];
        if (Object.prototype.hasOwnProperty.call(keys, coll) && syncOutboxIsStamp(keys[coll])) cleaned.keys[coll] = keys[coll];
        var source = Object.prototype.hasOwnProperty.call(tombstones, coll) ? tombstones[coll] : null;
        if (!source || typeof source !== "object") continue;
        var map = Object.create(null);
        var ids = Object.keys(source);
        for (var j = 0; j < ids.length; j++) {
            if (syncOutboxIsId(ids[j]) && syncOutboxIsStamp(source[ids[j]])) map[ids[j]] = source[ids[j]];
        }
        map = syncOutboxCapIds(map);
        if (Object.keys(map).length > 0) cleaned.tombstones[coll] = map;
    }
    return cleaned;
}

function syncOutboxAckNumber(ack) {
    return typeof ack === "number" && isFinite(ack) && ack > 0 ? ack : 0;
}

// Pure. Returns a new outbox with `change` added: { keys: [...], tombstones: { coll: [ids] } }.
// A missing outbox, or one the pages already acknowledged, starts fresh. owner (optional): the account that owns
// the local data now. An unacknowledged outbox of another owner is not mixed in: it starts fresh (its entries
// belong to the other account and would be dropped by the pages anyway).
function syncOutboxAdd(outbox, ack, change, now, owner) {
    var ackNumber = syncOutboxAckNumber(ack);
    var stamp = syncOutboxIsStamp(now) ? now : Date.now();
    var current = syncOutboxClean(outbox);
    var ownerName = typeof owner === "string" ? owner : "";
    if (current && current.seq > ackNumber && ownerName && current.owner && current.owner !== ownerName) current = null;
    var next;
    if (!current || current.seq <= ackNumber) {
        var oldSeq = outbox && typeof outbox === "object" && typeof outbox.seq === "number" && isFinite(outbox.seq) ? outbox.seq : 0;
        next = { seq: Math.max(oldSeq, ackNumber) + 1, keys: {}, tombstones: {} };
    } else {
        next = current;
        next.seq = current.seq + 1;
    }
    if (ownerName) next.owner = ownerName;
    change = change && typeof change === "object" ? change : {};
    var keys = Array.isArray(change.keys) ? change.keys : [];
    for (var i = 0; i < keys.length; i++) {
        if (SYNC_OUTBOX_COLLECTIONS.indexOf(keys[i]) === -1) continue;
        next.keys[keys[i]] = Math.max(next.keys[keys[i]] || 0, stamp);
    }
    var tombstones = change.tombstones && typeof change.tombstones === "object" ? change.tombstones : {};
    for (var c = 0; c < SYNC_OUTBOX_COLLECTIONS.length; c++) {
        var coll = SYNC_OUTBOX_COLLECTIONS[c];
        var ids = Object.prototype.hasOwnProperty.call(tombstones, coll) ? tombstones[coll] : null;
        if (!Array.isArray(ids)) continue;
        var map = next.tombstones[coll] || Object.create(null);
        for (var j = 0; j < ids.length; j++) {
            if (!syncOutboxIsId(ids[j])) continue;
            map[ids[j]] = Math.max(map[ids[j]] || 0, stamp);
        }
        map = syncOutboxCapIds(map);
        if (Object.keys(map).length > 0) next.tombstones[coll] = map;
    }
    return next;
}

// Pure. A cleaned copy of the outbox when it is newer than ack, else null.
function syncOutboxPending(outbox, ack) {
    var cleaned = syncOutboxClean(outbox);
    if (!cleaned) return null;
    if (cleaned.seq <= syncOutboxAckNumber(ack)) return null;
    return cleaned;
}

function syncOutboxStorageGet(keys) {
    return new Promise(function (resolve, reject) {
        chrome.storage.local.get(keys, function (items) {
            if (chrome.runtime && chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
            else resolve(items || {});
        });
    });
}

function syncOutboxStorageSet(items) {
    return new Promise(function (resolve, reject) {
        chrome.storage.local.set(items, function () {
            if (chrome.runtime && chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
            else resolve();
        });
    });
}

// Pages only. Applies a pending outbox to localStorage (tombstones, then dirty flags), then writes the ack.
//
//   drainSyncOutboxLocked()  the caller holds the local data lock (mct-local). Resolves true when something was
//       applied, false when there was nothing to do (or no localStorage, as in the service worker). REJECTS when
//       the outbox could not be read or applied or acknowledged: the caller must not go on as if it was empty (an
//       account switch refuses, a merge stops). Safe to repeat: a failed run is applied again next time.
//   drainSyncOutbox()  takes the lock itself, one run at a time per page. Never rejects: false on a failure.
//
// Every drain runs under the lock, so two pages (or a page and the worker, which writes under it too) never
// apply the same entry at once, and no entry is read between a worker write and its ack.
function syncOutboxOwnerKey() {
    return typeof SYNC_OWNER_KEY === "string" ? SYNC_OWNER_KEY : "_syncOwnerUid";
}

async function drainSyncOutboxLocked() {
    if (typeof localStorage === "undefined") return false;
    if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.local) return false;
    var ownerKey = syncOutboxOwnerKey();
    var stored = await syncOutboxStorageGet([SYNC_OUTBOX_KEY, SYNC_OUTBOX_ACK_KEY, ownerKey]);
    var pending = syncOutboxPending(stored[SYNC_OUTBOX_KEY], stored[SYNC_OUTBOX_ACK_KEY]);
    if (!pending) return false;
    var dataOwner = typeof stored[ownerKey] === "string" ? stored[ownerKey] : "";
    var applies = !(pending.owner && dataOwner && pending.owner !== dataOwner);
    if (!applies) {
        console.warn("sync outbox: dropped entries of another account");
    } else {
        var coll;
        for (var c = 0; c < SYNC_OUTBOX_COLLECTIONS.length; c++) {
            coll = SYNC_OUTBOX_COLLECTIONS[c];
            var map = pending.tombstones[coll];
            if (!map) continue;
            for (var id in map) {
                if (Object.prototype.hasOwnProperty.call(map, id)) addDeletedSyncTombstones(coll, [id], map[id]);
            }
        }
        for (var key in pending.keys) {
            if (Object.prototype.hasOwnProperty.call(pending.keys, key)) markSyncDirty(key);
        }
    }
    var ackItems = {};
    ackItems[SYNC_OUTBOX_ACK_KEY] = pending.seq;
    await syncOutboxStorageSet(ackItems);
    return applies;
}

function drainSyncOutbox() {
    if (typeof localStorage === "undefined") return Promise.resolve(false);
    if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.local) return Promise.resolve(false);
    if (syncOutboxDrainPromise) return syncOutboxDrainPromise;
    syncOutboxDrainPromise = (async function () {
        try {
            if (typeof withLocalDataLock === "function") return await withLocalDataLock(drainSyncOutboxLocked);
            return await drainSyncOutboxLocked();
        } catch (e) {
            return false;
        }
    })().then(function (result) {
        syncOutboxDrainPromise = null;
        return result;
    });
    return syncOutboxDrainPromise;
}
