// Deferred sync changes (the Undo window).
//
// A soft delete (or a deferred add) changes local data only. Nothing is written
// to the tombstone state or the dirty state until the change is committed, so a
// restore never has to be pushed: the remote never saw the change.
//
//   handle = beginDeferredSyncChange({
//     keys: ["bookmarks"],          // sync keys marked dirty on commit
//     commitNow: function () {},    // sync, localStorage only (tombstones)
//     commitLater: function () {},  // may return a Promise (cleanup, re-filter)
//     revert: function () {}        // may return a Promise (Undo)
//   });
//
// commit() runs once: commitNow, then markSyncDirty for each key, then
// commitLater, then autoSync. undo() resolves to false once committed, and also
// when revert() resolves to false (the item was deleted elsewhere meanwhile). A refused Undo puts the
// handle back to waiting, so the change still commits after the usual time.
// A timer commits after SYNC_DEFER_MS. commitAllDeferredSyncChanges() commits
// every open handle at once; it runs on pagehide and at the start of fbSaveAll.
// Switching tabs does not commit, so Undo survives it.
var SYNC_DEFER_MS = 5000;
var deferredSyncEntries = [];

function removeDeferredSyncEntry(entry) {
    var index = deferredSyncEntries.indexOf(entry);
    if (index !== -1) deferredSyncEntries.splice(index, 1);
}

// True when this id has a tombstone in storage, written by this page or by
// another page or tab that shares the same storage.
function isSyncIdTombstoned(collectionKey, id) {
    if (!id || typeof getDeletedSyncTombstones !== "function") return false;
    return getDeletedSyncTombstones(collectionKey)[id] !== undefined;
}

// An Undo is a fresh user edit: mark the keys dirty and queue a sync so the
// restored state wins over anything another page pushed in the meantime.
function queueSyncAfterUndo(keys) {
    for (var i = 0; i < keys.length; i++) {
        if (typeof markSyncDirty === "function") markSyncDirty(keys[i]);
    }
    if (typeof autoSync === "function") autoSync();
}

function logDeferredSyncError(stage, error) {
    if (typeof logSyncEvent === "function") {
        logSyncEvent("defer", "error", {
            stage: stage,
            message: error && error.message ? error.message : String(error)
        });
    }
}

// Runs the synchronous part (commitNow + dirty flags) immediately and returns a
// Promise for the async part. Resolves true when this call did the commit.
function runDeferredSyncCommit(entry) {
    if (entry.done) return Promise.resolve(false);
    entry.done = true;
    if (entry.timer) {
        clearTimeout(entry.timer);
        entry.timer = null;
    }
    removeDeferredSyncEntry(entry);

    try {
        entry.commitNow();
    } catch (e) {
        logDeferredSyncError("commitNow", e);
    }
    for (var i = 0; i < entry.keys.length; i++) {
        try {
            if (typeof markSyncDirty === "function") markSyncDirty(entry.keys[i]);
        } catch (e) {
            logDeferredSyncError("markSyncDirty", e);
        }
    }

    var later;
    try {
        later = Promise.resolve(entry.commitLater());
    } catch (e) {
        later = Promise.reject(e);
    }
    return later.catch(function (e) {
        logDeferredSyncError("commitLater", e);
    }).then(function () {
        return true;
    });
}

function beginDeferredSyncChange(opts) {
    opts = opts || {};
    var noop = function () {};
    var entry = {
        keys: Array.isArray(opts.keys) ? opts.keys.slice() : [],
        commitNow: typeof opts.commitNow === "function" ? opts.commitNow : noop,
        commitLater: typeof opts.commitLater === "function" ? opts.commitLater : noop,
        revert: typeof opts.revert === "function" ? opts.revert : noop,
        done: false,
        timer: null
    };

    var handle = {
        commit: function () {
            return runDeferredSyncCommit(entry).then(function (didCommit) {
                if (didCommit && typeof autoSync === "function") autoSync();
                return didCommit;
            });
        },
        undo: async function () {
            if (entry.done) return false;
            entry.done = true;
            if (entry.timer) {
                clearTimeout(entry.timer);
                entry.timer = null;
            }
            removeDeferredSyncEntry(entry);
            var restored = false;
            try {
                restored = (await entry.revert()) !== false;
            } catch (e) {
                logDeferredSyncError("revert", e);
            }
            // A refused Undo must not leave the change open forever (the deletion would never get its
            // tombstone): the handle goes back to waiting and commits after the usual time.
            if (!restored) {
                entry.done = false;
                arm();
            }
            return restored;
        },
        isDone: function () {
            return entry.done;
        }
    };

    function arm() {
        deferredSyncEntries.push(entry);
        entry.timer = setTimeout(function () {
            entry.timer = null;
            handle.commit();
        }, SYNC_DEFER_MS);
    }
    arm();
    return handle;
}

function commitAllDeferredSyncChanges() {
    var pending = deferredSyncEntries.slice();
    if (pending.length === 0) return Promise.resolve(0);
    var laters = [];
    for (var i = 0; i < pending.length; i++) {
        laters.push(runDeferredSyncCommit(pending[i]));
    }
    return Promise.all(laters).then(function () {
        if (typeof autoSync === "function") autoSync();
        return pending.length;
    });
}

if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("pagehide", function () {
        commitAllDeferredSyncChanges();
    });
}
