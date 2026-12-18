// The service worker reads only chrome.storage.local, while older versions kept these lists in localStorage
// as well. A collection that is missing from chrome.storage.local (never written there) but present in
// localStorage is copied over once, so the bookmark bar button does not start from an empty list.
var LOCAL_COPY_KEYS = ["bookmarks", "bookmarkFolders", "shortcuts"];

async function copyLocalStorageToStorageLocal() {
    if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.local) return;
    if (typeof localStorage === "undefined") return;
    var existing = await new Promise(function (resolve) {
        chrome.storage.local.get(LOCAL_COPY_KEYS, function (items) { resolve(items || {}); });
    });
    var copy = {};
    var found = false;
    for (var i = 0; i < LOCAL_COPY_KEYS.length; i++) {
        var key = LOCAL_COPY_KEYS[i];
        if (existing[key] !== undefined) continue;
        var raw = localStorage.getItem(key);
        if (!raw) continue;
        try {
            var parsed = JSON.parse(raw);
            if (!Array.isArray(parsed)) continue;
            copy[key] = parsed;
            found = true;
        } catch (e) {}
    }
    if (!found) return;
    if (typeof rememberLocalSyncWrite === "function") rememberLocalSyncWrite(copy);
    await new Promise(function (resolve) {
        chrome.storage.local.set(copy, function () {
            if (chrome.runtime && chrome.runtime.lastError) console.warn("storage.local.set failed:", chrome.runtime.lastError.message);
            resolve();
        });
    });
}

async function initSync() {
    if (initialSyncPromise) return initialSyncPromise;
    initialSyncPromise = (async function () {
    try { await copyLocalStorageToStorageLocal(); } catch (e) {}
    var cached = JSON.parse(localStorage.getItem("_fbu") || "null");
    if (cached && cached.token) {
        currentUser = cached;
        syncId = currentUser.uid;
        docPath = "users/" + syncId + "/data/main";
    }
    // Changes the service worker saved (bookmark bar button) while no page was open.
    if (typeof drainSyncOutbox === "function") {
        try { await drainSyncOutbox(); } catch (e) {}
    }
    syncInitialized = true;
    if (typeof updateSyncUI === "function") updateSyncUI(currentUser);
    if (currentUser && hasDirtySyncState()) autoSync({ reason: "resume-pending" });
    })();
    return initialSyncPromise;
}

// The AI tools (ai-rails-store.js) sync only on pages that load that file. Elsewhere they are left alone.
function syncAiRailsLoaded() {
    return typeof aiRailsToSyncItems === "function" && typeof aiRailsFromSyncItems === "function" &&
        typeof sanitizeAiRailsAll === "function";
}

// Merges the AI tools like any other collection, on flat items with a side. Items that lost to another one
// for the same site (two computers added it at once) get a tombstone, so every computer keeps the same one.
function buildAiRailsMergeState(localValue, remoteDocs, localDeleted) {
    if (!syncAiRailsLoaded()) {
        return { loaded: false, local: null, merged: null, state: { remoteItems: [], mergedItems: [], mergedDeleted: localDeleted || {} } };
    }
    // The whole list, never cut to six: the limit is for adding and for showing, not for sync (a cut here
    // would delete an item on one computer while sync says it succeeded).
    var local = sanitizeAiRailsAll(localValue);
    var state = mergeRemoteSyncCollection("aiRails", aiRailsToSyncItems(local), remoteDocs || [], localDeleted || {});
    var back = aiRailsFromSyncItems(state.mergedItems);
    if (back.dropped.length) {
        var now = Date.now();
        for (var i = 0; i < back.dropped.length; i++) {
            if (!Object.prototype.hasOwnProperty.call(state.mergedDeleted, back.dropped[i])) state.mergedDeleted[back.dropped[i]] = now;
        }
    }
    state.mergedItems = aiRailsToSyncItems(back.rails);
    return { loaded: true, local: local, merged: back.rails, state: state };
}

function localSyncRevision(shortcuts, bookmarks, folders, bg, aiRailsRaw) {
    return JSON.stringify([shortcuts, bookmarks, folders, bg === undefined ? null : bg, aiRailsRaw === undefined ? null : aiRailsRaw]);
}

// The five stored values a merge reads, in the order of SYNC_REVISION_KEYS, from one read of the storage so
// they all belong to the same moment. aiRails only on a page that merges it (withAiRails).
var SYNC_REVISION_KEYS = ["shortcuts", "bookmarks", "bookmarkFolders", "customBg", "aiRails"];

async function readLocalSyncParts(withAiRails) {
    var keys = SYNC_REVISION_KEYS.slice(0, withAiRails ? 5 : 4);
    var got = {};
    if (typeof syncGetMany === "function") {
        got = await syncGetMany(keys);
    } else {
        for (var i = 0; i < keys.length; i++) got[keys[i]] = await syncGet(keys[i]);
    }
    return [
        got.shortcuts || [],
        got.bookmarks || [],
        got.bookmarkFolders || [],
        got.customBg === undefined ? null : got.customBg,
        withAiRails && got.aiRails !== undefined ? got.aiRails : null
    ];
}

async function readLocalSyncRevision(withAiRails) {
    var parts = await readLocalSyncParts(withAiRails);
    return localSyncRevision(parts[0], parts[1], parts[2], parts[3], parts[4]);
}

// Shortcuts from the first versions have no id. The merge gives them one, but only in memory, and a merge
// that changes nothing else never saved it: the next sync made another id and the shortcut was there twice.
// The ids are saved once here, before anything is merged (the caller holds the sync lock).
async function persistMissingSyncItemIds() {
    var keys = ["shortcuts", "bookmarks", "bookmarkFolders"];
    var got = {};
    if (typeof syncGetMany === "function") {
        got = await syncGetMany(keys);
    } else {
        for (var k = 0; k < keys.length; k++) got[keys[k]] = await syncGet(keys[k]);
    }
    var write = null;
    for (var i = 0; i < keys.length; i++) {
        var list = got[keys[i]];
        if (!Array.isArray(list)) continue;
        var changed = false;
        for (var j = 0; j < list.length; j++) {
            if (list[j] && typeof list[j] === "object" && !list[j].id) {
                list[j].id = crypto.randomUUID();
                changed = true;
            }
        }
        if (changed) {
            if (!write) write = {};
            write[keys[i]] = list;
        }
    }
    if (write) await syncSet(write);
}

async function buildSyncMergeState(remoteSnapshot, source) {
    source = source || "sync";
    if (typeof drainSyncOutbox === "function") {
        try { await drainSyncOutbox(); } catch (e) {}
    }
    await persistMissingSyncItemIds();
    var localShortcuts = (await syncGet("shortcuts")) || [];
    var localBookmarks = (await syncGet("bookmarks")) || [];
    var localFolders = (await syncGet("bookmarkFolders")) || [];
    var localBg = await syncGet("customBg");
    if (localBg === undefined) localBg = null;
    var localAiRailsRaw = syncAiRailsLoaded() ? await syncGet("aiRails") : null;
    var localDeletedState = getDeletedSyncTombstoneState();
    // What was read, as text, before the merge changes any of it (the merge fixes up items in place).
    // applyMergedSyncState compares it with storage again just before it writes.
    var localRevision = localSyncRevision(localShortcuts, localBookmarks, localFolders, localBg, localAiRailsRaw);

    var shortcutState = mergeRemoteSyncCollection("shortcuts", localShortcuts, remoteSnapshot.shortcuts || [], localDeletedState.shortcuts || {});
    var bookmarkState = mergeRemoteSyncCollection("bookmarks", localBookmarks, remoteSnapshot.bookmarks || [], localDeletedState.bookmarks || {});
    var folderState = mergeRemoteSyncCollection("bookmarkFolders", localFolders, remoteSnapshot.bookmarkFolders || [], localDeletedState.bookmarkFolders || {});
    var aiRails = buildAiRailsMergeState(localAiRailsRaw, remoteSnapshot.aiRails, localDeletedState.aiRails);

    var mergedDeletedState = {
        shortcuts: shortcutState.mergedDeleted,
        bookmarks: bookmarkState.mergedDeleted,
        bookmarkFolders: folderState.mergedDeleted,
        aiRails: aiRails.state.mergedDeleted
    };
    // Collections where a remote record was refused by the stamp check (a clock far ahead, a bad deletedAt).
    // Those records are left alone, so the sync is incomplete and these keys stay dirty.
    var rejectedKeys = [];
    var rejectCheck = [["shortcuts", shortcutState], ["bookmarks", bookmarkState], ["bookmarkFolders", folderState]];
    if (aiRails.loaded) rejectCheck.push(["aiRails", aiRails.state]);
    for (var rc = 0; rc < rejectCheck.length; rc++) {
        if (rejectCheck[rc][1].rejectedIds && Object.keys(rejectCheck[rc][1].rejectedIds).length > 0) rejectedKeys.push(rejectCheck[rc][0]);
    }
    var remoteBg = remoteSnapshot.settings && Object.prototype.hasOwnProperty.call(remoteSnapshot.settings, "customBg") ? remoteSnapshot.settings.customBg : null;
    var dirtyBgStamp = isSyncDirty("customBg") ? Date.now() : null;
    var remoteBgUpdatedAt = remoteSnapshot.settings && remoteSnapshot.settings.updatedAt ? remoteSnapshot.settings.updatedAt : null;
    var mergedBg = localBg;
    if (localBg !== remoteBg && !dirtyBgStamp && remoteBgUpdatedAt !== null) {
        mergedBg = remoteBg;
    } else if (localBg === remoteBg) {
        mergedBg = localBg;
    } else if (!dirtyBgStamp && remoteBgUpdatedAt === null) {
        mergedBg = localBg;
    }

    logSyncEvent(source, "start", {
        local: summarizeSyncState(localShortcuts, localBookmarks, localFolders, null, localBg),
        remote: summarizeSyncState(shortcutState.remoteItems, bookmarkState.remoteItems, folderState.remoteItems, null, remoteBg)
    });

    return {
        localRevision: localRevision,
        localShortcuts: localShortcuts,
        localBookmarks: localBookmarks,
        localFolders: localFolders,
        localBg: localBg,
        localDeletedState: localDeletedState,
        mergedShortcuts: shortcutState.mergedItems,
        mergedBookmarks: bookmarkState.mergedItems,
        mergedFolders: folderState.mergedItems,
        mergedBg: mergedBg,
        mergedDeletedState: mergedDeletedState,
        shortcutState: shortcutState,
        bookmarkState: bookmarkState,
        folderState: folderState,
        remoteBg: remoteBg,
        aiRailsLoaded: aiRails.loaded,
        localAiRails: aiRails.local,
        mergedAiRails: aiRails.merged,
        aiRailsState: aiRails.state,
        rejectedKeys: rejectedKeys
    };
}

// The merged tombstones plus any tombstone that was added (or made newer) in
// storage after the merge read its snapshot. Tombstones the merge pruned for age
// stay pruned: they are in the snapshot, so they are not added back.
function unionTombstonesAddedSinceSnapshot(snapshotState, mergedState, currentState) {
    var result = normalizeSyncTombstoneState(mergedState);
    var snapshot = normalizeSyncTombstoneState(snapshotState);
    var current = normalizeSyncTombstoneState(currentState);
    for (var i = 0; i < SYNC_COLLECTION_KEYS.length; i++) {
        var collectionKey = SYNC_COLLECTION_KEYS[i];
        for (var id in current[collectionKey]) {
            var stamp = current[collectionKey][id];
            var isNew = snapshot[collectionKey][id] === undefined || stamp > snapshot[collectionKey][id];
            if (isNew && (result[collectionKey][id] === undefined || stamp > result[collectionKey][id])) {
                result[collectionKey][id] = stamp;
            }
        }
    }
    return result;
}

// session ({ uid, gen } from getSyncSession) is the sign-in the merge was made for. It is checked again right
// before the local write: another account's data must never be written while the person has switched. When it
// no longer matches, nothing is written (the result has aborted: true) and every dirty flag stays.
async function applyMergedSyncState(mergeState, source, session) {
    source = source || "sync";
    if (session && !syncSessionMatches(session)) return { aborted: true, changed: false };
    var uiRefresh = buildSyncUiRefreshDetail({
        shortcuts: mergeState.localShortcuts,
        bookmarks: mergeState.localBookmarks,
        bookmarkFolders: mergeState.localFolders,
        customBg: mergeState.localBg
    }, {
        shortcuts: mergeState.mergedShortcuts,
        bookmarks: mergeState.mergedBookmarks,
        bookmarkFolders: mergeState.mergedFolders,
        customBg: mergeState.mergedBg
    });
    var mergedSummary = summarizeSyncState(
        mergeState.mergedShortcuts,
        mergeState.mergedBookmarks,
        mergeState.mergedFolders,
        null,
        mergeState.mergedBg
    );
    var localBefore = JSON.stringify({
        s: mergeState.localShortcuts,
        b: mergeState.localBookmarks,
        f: mergeState.localFolders,
        bg: mergeState.localBg,
        a: mergeState.localAiRails,
        d: mergeState.localDeletedState
    });
    var mergedAfter = JSON.stringify({
        s: mergeState.mergedShortcuts,
        b: mergeState.mergedBookmarks,
        f: mergeState.mergedFolders,
        bg: mergeState.mergedBg,
        a: mergeState.mergedAiRails,
        d: mergeState.mergedDeletedState
    });

    if (localBefore === mergedAfter) {
        logSyncEvent(source, "noop", { merged: mergedSummary, reason: "already-current" });
        return {
            changed: false,
            summary: mergedSummary,
            uiRefresh: uiRefresh
        };
    }

    // Something was saved after this merge read its snapshot (a quick edit in the panel or another tab).
    // Writing the merge now would put the old value back over it, so write nothing and let the caller merge again.
    if (typeof mergeState.localRevision === "string") {
        var currentRevision = await readLocalSyncRevision(mergeState.aiRailsLoaded);
        if (currentRevision !== mergeState.localRevision) {
            logSyncEvent(source, "stale", { reason: "local-changed-during-merge" });
            return { changed: false, stale: true, summary: mergedSummary, uiRefresh: uiRefresh };
        }
    }
    // No await between this check and the write below.
    if (session && !syncSessionMatches(session)) {
        logSyncEvent(source, "aborted", { reason: "account-changed" });
        return { aborted: true, changed: false };
    }

    var mergedWrite = {
        shortcuts: mergeState.mergedShortcuts,
        bookmarks: mergeState.mergedBookmarks,
        bookmarkFolders: mergeState.mergedFolders,
        customBg: mergeState.mergedBg
    };
    if (mergeState.aiRailsLoaded) mergedWrite.aiRails = mergeState.mergedAiRails;
    await syncSet(mergedWrite);
    // Re-read the tombstones just before writing so one another page committed
    // while this merge was running is not overwritten.
    setDeletedSyncTombstones(unionTombstonesAddedSinceSnapshot(
        mergeState.localDeletedState,
        mergeState.mergedDeletedState,
        getDeletedSyncTombstoneState()
    ));
    logSyncEvent(source, "applied", {
        merged: mergedSummary,
        deleted: {
            shortcuts: Object.keys(mergeState.mergedDeletedState.shortcuts || {}).sort(),
            bookmarks: Object.keys(mergeState.mergedDeletedState.bookmarks || {}).sort(),
            bookmarkFolders: Object.keys(mergeState.mergedDeletedState.bookmarkFolders || {}).sort()
        }
    });
    dispatchSyncUiRefresh(uiRefresh);
    return {
        changed: true,
        summary: mergedSummary,
        uiRefresh: uiRefresh
    };
}

// The dirty keys a finished merge may clear. aiRails only when this page merged it (it loads ai-rails-store.js).
function syncClearableDirtyKeys(mergeState) {
    var keys = ["shortcuts", "bookmarks", "bookmarkFolders", "customBg"];
    if (mergeState && mergeState.aiRailsLoaded) keys.push("aiRails");
    return keys;
}

// Merges the remote snapshot into local storage. When local data was saved while the merge ran, the merge is
// done again on the new local data (a few tries) instead of overwriting it. Resolves to null when the signed-in
// session (uid and sign-in id) changed meanwhile: nothing is written then.
var SYNC_MERGE_ATTEMPTS = 3;

async function mergeAndApplyRemoteSnapshot(remoteSnapshot, source, session) {
    for (var attempt = 0; attempt < SYNC_MERGE_ATTEMPTS; attempt++) {
        if (!syncSessionMatches(session)) return null;
        var mergeState = await buildSyncMergeState(remoteSnapshot, source);
        if (!syncSessionMatches(session)) return null;
        var applied = await applyMergedSyncState(mergeState, source, session);
        if (applied.aborted) return null;
        if (!applied.stale) return { mergeState: mergeState, applied: applied };
    }
    throw new Error("Your data kept changing while syncing. It will try again.");
}

// What local storage holds right after a finished merge: the merged values when it wrote them, else what it read.
function expectedLocalPartsAfterMerge(mergeState, applied) {
    if (!applied.changed) return JSON.parse(mergeState.localRevision);
    return [
        mergeState.mergedShortcuts,
        mergeState.mergedBookmarks,
        mergeState.mergedFolders,
        mergeState.mergedBg === undefined ? null : mergeState.mergedBg,
        mergeState.aiRailsLoaded ? mergeState.mergedAiRails : null
    ];
}

// The dirty keys that may be cleared once a sync has pushed (or found nothing to push): only those whose value
// in local storage is still the one that was merged and pushed. A key that was saved again meanwhile (in this
// page or another) stays dirty, so its newer value is pushed by the next sync.
async function syncKeysSafeToClear(mergeState, applied) {
    var allowed = syncClearableDirtyKeys(mergeState);
    var expected = expectedLocalPartsAfterMerge(mergeState, applied);
    var current = await readLocalSyncParts(mergeState.aiRailsLoaded);
    var keys = [];
    var rejectedKeys = mergeState && Array.isArray(mergeState.rejectedKeys) ? mergeState.rejectedKeys : [];
    for (var i = 0; i < SYNC_REVISION_KEYS.length; i++) {
        if (allowed.indexOf(SYNC_REVISION_KEYS[i]) === -1) continue;
        // A collection with a refused remote record is not done: its dirty flag stays.
        if (rejectedKeys.indexOf(SYNC_REVISION_KEYS[i]) !== -1) continue;
        if (JSON.stringify(expected[i]) === JSON.stringify(current[i])) keys.push(SYNC_REVISION_KEYS[i]);
    }
    return keys;
}

// Ends a sync that went through: "synced", or the error state when a remote record was left alone because its
// timestamp could not be trusted (the same state a failed write leaves, so the retry button and the retries show).
function finishSyncStatus(mergeState, source) {
    if (mergeState && Array.isArray(mergeState.rejectedKeys) && mergeState.rejectedKeys.length > 0) {
        logSyncEvent(source, "incomplete", { reason: "remote-records-refused", collections: mergeState.rejectedKeys });
        setSyncIcon("error");
        return false;
    }
    setSyncIcon("synced");
    return true;
}

// Runs the remote writes a few at a time. The signed-in session is checked before every batch: when it
// changed, the rest is not sent (returns false) and nothing is marked as synced.
var SYNC_WRITE_BATCH = 20;

async function runSyncWriteBatches(jobs, session) {
    for (var i = 0; i < jobs.length; i += SYNC_WRITE_BATCH) {
        if (!syncSessionMatches(session)) return false;
        // Every write of the batch settles before an error goes up: the caller releases the sync lock after
        // this, and a write still on its way would land after the next sync pushed something newer.
        await syncSettleAll(jobs.slice(i, i + SYNC_WRITE_BATCH).map(function (job) {
            return fbSet(job.path, job.obj);
        }));
    }
    return true;
}

// The whole push (merge, local write, remote writes, dirty flags) runs under the sync lock, so two pages of
// the extension never push at once.
async function fbSaveAll() {
    var session = getSyncSession();
    if (!session) return;
    return withSyncLock(function () { return fbSaveAllLocked(session); });
}

async function fbSaveAllLocked(session) {
    // Waiting for the lock can take a while: the sign-in may have changed.
    if (!syncSessionMatches(session)) return;
    if (typeof commitAllDeferredSyncChanges === "function") commitAllDeferredSyncChanges();
    var dirtySnapshotAt = Date.now();
    var iconBefore = "";
    try { iconBefore = localStorage.getItem("_syncState") || ""; } catch (e) {}
    setSyncIcon("syncing");
    try {
        syncId = session.uid;
        docPath = getLegacySyncDocPath(syncId);

        var remoteSnapshot = await loadRemoteSyncSnapshot(syncId);
        var merged = await mergeAndApplyRemoteSnapshot(remoteSnapshot, "push", session);
        // Signed out, or another account, while this ran (in another tab): nothing is uploaded.
        if (!merged || !syncSessionMatches(session)) {
            if (iconBefore) setSyncIcon(iconBefore);
            return;
        }
        var mergeState = merged.mergeState;
        var applied = merged.applied;
        var shortcutWrites = getCollectionRemoteWrites("shortcuts", mergeState.mergedShortcuts, mergeState.shortcutState.mergedDeleted, remoteSnapshot.shortcuts || [], mergeState.shortcutState.rejectedIds);
        var bookmarkWrites = getCollectionRemoteWrites("bookmarks", mergeState.mergedBookmarks, mergeState.bookmarkState.mergedDeleted, remoteSnapshot.bookmarks || [], mergeState.bookmarkState.rejectedIds);
        var folderWrites = getCollectionRemoteWrites("bookmarkFolders", mergeState.mergedFolders, mergeState.folderState.mergedDeleted, remoteSnapshot.bookmarkFolders || [], mergeState.folderState.rejectedIds);
        var aiRailWrites = mergeState.aiRailsLoaded
            ? getCollectionRemoteWrites("aiRails", mergeState.aiRailsState.mergedItems, mergeState.aiRailsState.mergedDeleted, remoteSnapshot.aiRails || [], mergeState.aiRailsState.rejectedIds)
            : { upserts: [], tombstones: [] };
        var settingsUpdatedAt = mergeState.mergedBg === mergeState.remoteBg && remoteSnapshot.settings && remoteSnapshot.settings.updatedAt
            ? remoteSnapshot.settings.updatedAt
            : (isSyncDirty("customBg") ? Date.now() : (remoteSnapshot.settings && remoteSnapshot.settings.updatedAt ? remoteSnapshot.settings.updatedAt : Date.now()));
        var expectedSettings = buildSyncSettingsDocument(mergeState.mergedBg, settingsUpdatedAt);
        var writeJobs = [];
        var collectionWrites = {
            shortcuts: shortcutWrites,
            bookmarks: bookmarkWrites,
            bookmarkFolders: folderWrites,
            aiRails: aiRailWrites
        };

        for (var collectionKey in collectionWrites) {
            if (!Object.prototype.hasOwnProperty.call(collectionWrites, collectionKey)) continue;
            var collectionWrite = collectionWrites[collectionKey];
            for (var i = 0; i < collectionWrite.upserts.length; i++) {
                writeJobs.push({ path: getSyncItemDocPath(syncId, collectionKey, collectionWrite.upserts[i].id), obj: collectionWrite.upserts[i] });
            }
            for (var j = 0; j < collectionWrite.tombstones.length; j++) {
                writeJobs.push({ path: getSyncItemDocPath(syncId, collectionKey, collectionWrite.tombstones[j].id), obj: collectionWrite.tombstones[j] });
            }
        }

        if (!syncDocMatches(remoteSnapshot.settings, expectedSettings)) {
            writeJobs.push({ path: getSyncSettingsDocPath(syncId), obj: expectedSettings });
        }

        if (writeJobs.length === 0 && !applied.changed) {
            logSyncEvent("push", "noop", { reason: "no-item-writes" });
            clearSyncDirty(await syncKeysSafeToClear(mergeState, applied), dirtySnapshotAt);
            finishSyncStatus(mergeState, "push");
            return;
        }

        try {
            var sent = await runSyncWriteBatches(writeJobs, session);
            if (!sent) {
                logSyncEvent("push", "aborted", { reason: "account-changed" });
                if (iconBefore) setSyncIcon(iconBefore);
                return;
            }
            lastWrittenHash = JSON.stringify({
                shortcuts: mergeState.mergedShortcuts,
                bookmarks: mergeState.mergedBookmarks,
                bookmarkFolders: mergeState.mergedFolders,
                customBg: mergeState.mergedBg,
                aiRails: mergeState.mergedAiRails,
                deleted: mergeState.mergedDeletedState
            });
            lastSeenRemoteRevision = settingsUpdatedAt;
            logSyncEvent("push", "success", {
                writes: writeJobs.length,
                shortcuts: shortcutWrites.upserts.length + shortcutWrites.tombstones.length,
                bookmarks: bookmarkWrites.upserts.length + bookmarkWrites.tombstones.length,
                bookmarkFolders: folderWrites.upserts.length + folderWrites.tombstones.length,
                aiRails: aiRailWrites.upserts.length + aiRailWrites.tombstones.length
            });
            clearSyncDirty(await syncKeysSafeToClear(mergeState, applied), dirtySnapshotAt);
            finishSyncStatus(mergeState, "push");
        } catch (e) {
            logSyncEvent("push", "error", {
                message: e && e.message ? e.message : String(e)
            });
            setSyncIcon("error");
            return;
        }
    } catch (e) {
        setSyncIcon("error");
        throw e;
    }
}

async function fbLoadAll() {
    var session = getSyncSession();
    if (!session) return;
    syncId = session.uid;
    docPath = getLegacySyncDocPath(syncId);
    if (hasDirtySyncState()) {
        logSyncEvent("pull", "skip", { reason: "local-dirty" });
        return;
    }
    return withSyncLock(function () { return fbLoadAllLocked(session); });
}

async function fbLoadAllLocked(session) {
    if (!syncSessionMatches(session)) return;
    // Another page may have saved something while this one waited for the lock.
    if (hasDirtySyncState()) {
        logSyncEvent("pull", "skip", { reason: "local-dirty" });
        return;
    }
    var dirtySnapshotAt = Date.now();
    try {
        var remoteSnapshot = await loadRemoteSyncSnapshot(session.uid);
        var merged = await mergeAndApplyRemoteSnapshot(remoteSnapshot, "pull", session);
        if (!merged) return;
        clearSyncDirty(await syncKeysSafeToClear(merged.mergeState, merged.applied), dirtySnapshotAt);
        finishSyncStatus(merged.mergeState, "pull");
    } catch (e) {
        logSyncEvent("pull", "error", { docPath: docPath, message: e && e.message ? e.message : String(e) });
        setSyncIcon("error");
    }
}

// === Sync lock: prevent concurrent save/load ===
var syncBusy = false;
var lastWrittenHash = "";

// === Auto sync ===
var autoSyncTimer = null;
var autoSyncRetries = 0;
var AUTO_SAVE_DEBOUNCE_MS = 10000;
var pendingChanges = false;

function scheduleAutoSync(delayMs) {
    clearTimeout(autoSyncTimer);
    autoSyncTimer = setTimeout(function () {
        autoSyncTimer = null;
        return doAutoSave();
    }, delayMs);
}

function autoSync(options) {
    options = options || {};
    if (!hasDirtySyncState()) return;

    pendingChanges = true;
    autoSyncRetries = 0;

    if (!getSyncId()) {
        logSyncEvent("auto", "queued", {
            reason: options.reason || "signed-out",
            dirtyKeys: getDirtySyncKeys()
        });
        return;
    }

    scheduleAutoSync(typeof options.delayMs === "number" ? options.delayMs : AUTO_SAVE_DEBOUNCE_MS);
    logSyncEvent("auto", "queued", {
        reason: options.reason || "local-change",
        delayMs: typeof options.delayMs === "number" ? options.delayMs : AUTO_SAVE_DEBOUNCE_MS,
        dirtyKeys: getDirtySyncKeys()
    });
}

async function doAutoSave() {
    if (!syncInitialized) {
        if (initialSyncPromise) {
            try { await initialSyncPromise; } catch (e) {}
        }
        if (!syncInitialized) {
            autoSyncTimer = setTimeout(function () { doAutoSave(); }, 500);
            return;
        }
    }
    if (!getSyncId()) {
        pendingChanges = hasDirtySyncState();
        return;
    }
    if (syncBusy) {
        // A pull is in flight; retry shortly so we don't drop the change.
        autoSyncTimer = setTimeout(function () { doAutoSave(); }, 500);
        return;
    }
    if (!pendingChanges && !hasDirtySyncState()) return;
    syncBusy = true;
    pendingChanges = false;
    try {
        await fbSaveAll();
        if (hasDirtySyncState()) throw new Error("Auto sync incomplete");
        autoSyncRetries = 0;
    } catch (e) {
        pendingChanges = hasDirtySyncState();
        autoSyncRetries++;
        if (autoSyncRetries <= 2) {
            // Release the lock during back-off so the realtime listener can
            // still apply remote updates that arrive while we wait.
            syncBusy = false;
            scheduleAutoSync(autoSyncRetries * 3000);
            return;
        }
        logSyncEvent("auto", "error", {
            message: e && e.message ? e.message : String(e),
            dirtyKeys: getDirtySyncKeys()
        });
        setSyncIcon("error");
        autoSyncRetries = 0;
    }
    syncBusy = false;
    await flushPendingRemoteDoc();
}

// === Load remote changes on tab open ===
async function pullFromRemote() {
    if (!getSyncId() || syncBusy) return;
    if (hasDirtySyncState()) {
        logSyncEvent("pull", "skip", { reason: "local-dirty" });
        return;
    }
    syncBusy = true;
    try {
        await fbLoadAll();
    } catch (e) {
        logSyncEvent("pull", "error", { message: e && e.message ? e.message : String(e) });
    }
    syncBusy = false;
}

// Manual sync only: automatic focus and periodic remote pulls are disabled.

// Cross-tab / cross-instance refresh: when chrome.storage.local changes
// (e.g. another tab in the same browser saved a shortcut, or the
// extension's background script updated something), let listeners
// rerender. Debounced so a burst of writes triggers one render.
var _onChangedTimer = null;
var _pendingOnChangedRefresh = createSyncUiRefreshDetail();
// aiRails is here so the pending-write note that storage.js keeps for every write is used up by the change
// event. The refresh it may cause ("syncdataloaded" with the key aiRails) is ignored by the bookmark,
// shortcut and theme listeners, which look for their own keys; the AI tools redraw from storage.onChanged.
var _SYNCED_KEYS = ["shortcuts", "bookmarks", "bookmarkFolders", "customBg", "aiRails"];
if (chrome && chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener(function (changes, areaName) {
        if (areaName !== "local") return;
        if (typeof SYNC_OUTBOX_KEY !== "undefined" && typeof drainSyncOutbox === "function" && changes && changes[SYNC_OUTBOX_KEY]) {
            drainSyncOutbox().then(function (applied) {
                if (applied) autoSync();
            });
        }
        var refreshDetail = buildStorageSyncUiRefreshDetail(changes);
        if (!hasSyncUiRefresh(refreshDetail)) return;
        _pendingOnChangedRefresh = mergeSyncUiRefreshDetail(_pendingOnChangedRefresh, refreshDetail);
        clearTimeout(_onChangedTimer);
        _onChangedTimer = setTimeout(function () {
            var nextRefresh = _pendingOnChangedRefresh;
            _pendingOnChangedRefresh = createSyncUiRefreshDetail();
            dispatchSyncUiRefresh(nextRefresh);
        }, 200);
    });
}

// === Icon & user ===
function setSyncIcon(state) {
    try {
        localStorage.setItem("_syncState", state);
        if (state === "synced") localStorage.setItem("_lastSyncedAt", String(Date.now()));
    } catch (e) {}
    try {
        if (typeof window !== "undefined" && typeof window.dispatchEvent === "function" && typeof CustomEvent === "function") {
            window.dispatchEvent(new CustomEvent("syncstatechange", { detail: { state: state } }));
        }
    } catch (e) {}
    var btn = document.getElementById("sync-btn");
    if (!btn) return;
    btn.classList.remove("synced", "error");
    if (state === "synced") btn.classList.add("synced");
    else if (state === "error") btn.classList.add("error");
}

function getCurrentUser() {
    return currentUser;
}
