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
// Every handle remembers the account that owned the local data when it began (handle.owner, from the locked
// step that made the change; or opts.owner). commit and undo check it inside the local data lock and drop the
// change when the computer's items were given to another account on purpose meanwhile ("Add them to this
// account"): an Undo must not put A's item into B's data, nor A's deletion become a tombstone of B. The stores pass handle.owner to updateX(change, { owner })
// in their revert and commitLater steps; mutateSyncData then refuses with syncOwnerChanged.
//
// commit() runs once: commitNow, then markSyncDirty for each key, then
// commitLater, then autoSync. commitNow and the dirty flags run under the local data lock (after the owner check);
// on pagehide they run at once instead (a page that closes cannot wait for a lock). An owner that cannot be read
// is retried, never taken as a verdict. undo() resolves to false once committed, and also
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

function deferredOwnerMatches(entryOwner, currentOwner) {
    return !(entryOwner && currentOwner && entryOwner !== currentOwner);
}

// The owner of the data, read under the local data lock. null when it could not be read.
async function readDeferredOwnerLocked() {
    try {
        if (typeof readSyncOwnerStateLocked === "function") return (await readSyncOwnerStateLocked()).owner;
        var got = await syncGetMany([SYNC_OWNER_KEY]);
        return typeof got[SYNC_OWNER_KEY] === "string" ? got[SYNC_OWNER_KEY] : "";
    } catch (e) {
        logDeferredSyncError("owner", e);
        return null;
    }
}

// commitNow and the dirty flags. Synchronous, localStorage only.
function applyDeferredCommitNow(entry) {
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
}

function runDeferredSyncCommitLater(entry) {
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

// Resolves true when this call did the commit, false when it was already done, the account changed (the
// computer's items were given to another account on purpose: the change is dropped) or the owner could not be
// read (the handle waits and tries again).
// sync (pagehide only): the first part runs at once, without the lock. The page cannot wait for a read, so only
// the owner this page already knows (syncPageOwner) is checked.
function runDeferredSyncCommit(entry, sync) {
    if (entry.done) return Promise.resolve(false);
    entry.done = true;
    if (entry.timer) {
        clearTimeout(entry.timer);
        entry.timer = null;
    }
    removeDeferredSyncEntry(entry);

    if (sync) {
        // The owner this page last saw (set at sign-in and by the owner change events): a change that belongs to
        // another account is dropped, as the locked path does.
        if (entry.owner && typeof syncPageOwner === "string" && syncPageOwner && syncPageOwner !== entry.owner) return Promise.resolve(false);
        applyDeferredCommitNow(entry);
        return runDeferredSyncCommitLater(entry);
    }
    var locked = typeof withLocalDataLock === "function"
        ? withLocalDataLock(async function () {
            var owner = await readDeferredOwnerLocked();
            if (owner === null) return "unreadable";
            if (!deferredOwnerMatches(entry.owner, owner)) return "changed";
            applyDeferredCommitNow(entry);
            return "done";
        })
        : Promise.resolve().then(function () { applyDeferredCommitNow(entry); return "done"; });
    return locked.then(function (state) {
        if (state === "unreadable") {
            // A storage read that failed is not a verdict: the change stays open and commits on the next try.
            logDeferredSyncError("commit", new Error("the account could not be read, trying again"));
            entry.done = false;
            if (entry.rearm) entry.rearm();
            return false;
        }
        if (state === "changed") {
            logDeferredSyncError("commit", new Error("dropped: the items on this computer were given to another account"));
            return false;
        }
        return runDeferredSyncCommitLater(entry);
    });
}

function beginDeferredSyncChange(opts) {
    opts = opts || {};
    var noop = function () {};
    var entry = {
        owner: typeof opts.owner === "string" ? opts.owner : (typeof getLastSyncMutationOwner === "function" ? getLastSyncMutationOwner() : ""),
        keys: Array.isArray(opts.keys) ? opts.keys.slice() : [],
        commitNow: typeof opts.commitNow === "function" ? opts.commitNow : noop,
        commitLater: typeof opts.commitLater === "function" ? opts.commitLater : noop,
        revert: typeof opts.revert === "function" ? opts.revert : noop,
        done: false,
        timer: null
    };

    var handle = {
        owner: entry.owner,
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
            var ownerChanged = false;
            try {
                restored = (await entry.revert()) !== false;
            } catch (e) {
                if (e && e.syncOwnerChanged) ownerChanged = true;
                logDeferredSyncError("revert", e);
            }
            // Another account owns the computer now: the change is dropped, not put back and not retried.
            if (ownerChanged) return false;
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
            return handle.commit();
        }, SYNC_DEFER_MS);
    }
    entry.rearm = arm;
    arm();
    return handle;
}

// sync: pagehide only (see runDeferredSyncCommit).
function commitAllDeferredSyncChanges(sync) {
    var pending = deferredSyncEntries.slice();
    if (pending.length === 0) return Promise.resolve(0);
    var laters = [];
    for (var i = 0; i < pending.length; i++) {
        laters.push(runDeferredSyncCommit(pending[i], sync === true));
    }
    return Promise.all(laters).then(function () {
        if (typeof autoSync === "function") autoSync();
        return pending.length;
    });
}

if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("pagehide", function () {
        commitAllDeferredSyncChanges(true);
    });
}
