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
    var expiresAt = Date.now() + LOCAL_SYNC_WRITE_TTL_MS;
    for (var key in obj) {
        if (!obj.hasOwnProperty(key) || !isAppSyncDataKey(key)) continue;
        if (!Array.isArray(pendingLocalSyncWrites[key])) pendingLocalSyncWrites[key] = [];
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

function syncSet(obj) {
    return new Promise(function (resolve) {
        rememberLocalSyncWrite(obj);
        chrome.storage.local.set(obj, function () {
            if (chrome.runtime.lastError) console.warn("storage.local.set failed:", chrome.runtime.lastError.message);
            for (var k in obj) {
                if (obj.hasOwnProperty(k)) {
                    try { localStorage.setItem(k, JSON.stringify(obj[k])); } catch (e) {}
                }
            }
            resolve();
        });
    });
}

if (typeof initSync === "function") {
    initSync();
}
