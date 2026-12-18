// The service worker reads only chrome.storage.local, while older versions kept these lists in localStorage
// as well. A collection that is missing from chrome.storage.local (never written there) but present in
// localStorage is copied over once, so the bookmark bar button does not start from an empty list.
var LOCAL_COPY_KEYS = ["bookmarks", "bookmarkFolders", "shortcuts"];

async function copyLocalStorageToStorageLocal() {
    if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.local) return;
    if (typeof localStorage === "undefined") return;
    // A failed read is an error, not "nothing there": copying then could put old localStorage lists over
    // collections that exist.
    var existing = await new Promise(function (resolve, reject) {
        chrome.storage.local.get(LOCAL_COPY_KEYS, function (items) {
            if (chrome.runtime && chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message || "storage.local.get failed"));
            else resolve(items || {});
        });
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

// Whose data the local collections are: the uid of the account they were last synced with (SYNC_OWNER_KEY, in
// chrome.storage.local next to the data, never mirrored to localStorage). A merge only writes when it matches the
// signed-in uid. Nothing ever empties the local data on a sign-in: signing in to another account leaves the items
// as they are, and no merge, upload or pull writes anything until the person chooses "Add them to this account"
// (adoptLocalSyncDataForSignedInAccount) or signs back in to the owner.

// Reads the owner. REJECTS when the read failed: an unreadable owner is never "no owner".
async function readSyncOwnerStateLocked() {
    var got = await syncGetMany([SYNC_OWNER_KEY]);
    var owner = typeof got[SYNC_OWNER_KEY] === "string" ? got[SYNC_OWNER_KEY] : "";
    // What this page knows of the owner (the pagehide commit of a deferred change checks it without a read).
    if (owner) syncPageOwner = owner;
    return { owner: owner };
}

// Upgrade: a computer that was already signed in has no owner mark yet. Its local data belongs to the
// signed-in account, so mark it. Signed out (no owner, no sign-in): nothing is marked, and the first sign-in
// adopts the local data as it always did. The caller holds the local data lock.
async function adoptStoredOwnerLocked() {
    var state = await readSyncOwnerStateLocked();
    var stored = typeof readStoredSyncSession === "function" ? readStoredSyncSession() : null;
    if (!stored || !stored.uid || state.owner) return;
    var write = {};
    write[SYNC_OWNER_KEY] = stored.uid;
    await syncSetUnlocked(write);
}

// Everything that belongs to one account is dropped from this page's memory: the dirty marks (the stored ones
// are the truth and are re-read), the autosave timer and its retries, a queued remote document. Runs when the
// signed-in account changes or the owner of the data changes, in this page or another one.
var syncPageOwner = null;

function resetSyncPageState() {
    syncDirty = {};
    clearTimeout(autoSyncTimer);
    autoSyncTimer = null;
    pendingChanges = false;
    autoSyncRetries = 0;
    lastWrittenHash = "";
    lastSeenRemoteRevision = null;
    clearPendingRemoteDoc();
}

// The upgrade mark of a signed-in computer could not be written at startup (a failed storage read or write):
// try again every 2 seconds, up to 5 times. Until it is there, claimLocalDataForSignIn gives the items to the
// account that was signed in before, never to a new one.
var ADOPT_OWNER_RETRIES = 5;
var ADOPT_OWNER_RETRY_MS = 2000;

function retryAdoptStoredOwner(attempt) {
    if (attempt > ADOPT_OWNER_RETRIES) return;
    setTimeout(function () {
        return withLocalDataLock(adoptStoredOwnerLocked).catch(function () {
            retryAdoptStoredOwner(attempt + 1);
        });
    }, ADOPT_OWNER_RETRY_MS);
}

async function initSync() {
    if (initialSyncPromise) return initialSyncPromise;
    initialSyncPromise = (async function () {
    // The copy, the owner mark and the outbox drain all touch local data, so they run under the local data lock.
    // The drain applies what the service worker saved while no page was open (tombstones, dirty flags).
    var adoptFailed = false;
    try {
        await withLocalDataLock(async function () {
            try { await copyLocalStorageToStorageLocal(); } catch (e) {}
            try { await adoptStoredOwnerLocked(); } catch (e) { adoptFailed = true; }
            try { if (typeof drainSyncOutboxLocked === "function") await drainSyncOutboxLocked(); } catch (e) {}
        });
    } catch (e) {}
    var cached = JSON.parse(localStorage.getItem("_fbu") || "null");
    if (cached && cached.token) {
        currentUser = cached;
        syncId = currentUser.uid;
        docPath = "users/" + syncId + "/data/main";
    }
    syncInitialized = true;
    if (adoptFailed) retryAdoptStoredOwner(1);
    if (typeof updateSyncUI === "function") updateSyncUI(currentUser);
    if (currentUser && hasDirtySyncState()) autoSync({ reason: "resume-pending" });
    })();
    return initialSyncPromise;
}

// ===== Signing in on a computer that holds another account's items =====
// The sign-in stores the session and never touches the local data. With no owner yet (a fresh computer, or a
// signed-out one from before owner marks existed) the local data goes to the account that signs in, as it
// always did, but only after the owner was read successfully. With another owner the items stay where they are
// and nothing is merged, uploaded or pulled (checkSyncOwner / claimSyncOwnerLocked report the mismatch).

// The sign-in step of signIn(): reads the owner (a failed read fails the sign-in: no adoption, no sync), marks
// the local data as the new account's when it had no owner, and writes "_fbu" inside the same lock section.
// Resolves { mismatch } (true when the items belong to another account).
async function claimLocalDataForSignIn(next) {
    return withLocalDataLock(async function () {
        var owner = (await readSyncOwnerStateLocked()).owner;
        if (!owner) {
            // No owner mark. When someone was signed in here before this sign-in (the upgrade mark could not be
            // written at startup), the items are that account's, not the new one's.
            var previous = typeof readStoredSyncSession === "function" ? readStoredSyncSession() : null;
            owner = previous && previous.uid ? previous.uid : next.uid;
            var write = {};
            write[SYNC_OWNER_KEY] = owner;
            await syncSetUnlocked(write);
        }
        localStorage.setItem("_fbu", JSON.stringify(next));
        syncPageOwner = owner;
        resetSyncPageState();
        return { mismatch: owner !== next.uid };
    });
}

// True when the signed-in account is not the owner of this computer's items. False when signed out or when the
// owner cannot be read.
async function hasSyncOwnerMismatch() {
    var session = getSyncSession();
    if (!session) return false;
    try {
        var got = await syncGetMany([SYNC_OWNER_KEY]);
        var owner = typeof got[SYNC_OWNER_KEY] === "string" ? got[SYNC_OWNER_KEY] : "";
        return !!owner && owner !== session.uid;
    } catch (e) {
        return false;
    }
}

// "Add them to this account": the person chose it. The items on this computer become the signed-in account's
// and a normal sync merges them into it, like a first sign-in. Resolves the outcome of that sync, or throws.
async function adoptLocalSyncDataForSignedInAccount() {
    var session = getSyncSession();
    if (!session) throw new Error("Not signed in.");
    await withLocalDataLock(async function () {
        if (!syncSessionMatches(session)) throw syncAccountChangedError();
        var write = {};
        write[SYNC_OWNER_KEY] = session.uid;
        await syncSetUnlocked(write);
        // Only the items are added. The other account's deletions and its unsent background are not carried over:
        // they would delete or overwrite things of this account.
        setDeletedSyncTombstones(createEmptySyncTombstoneState());
        clearSyncDirty(["customBg"]);
        syncPageOwner = session.uid;
    });
    resetSyncPageState();
    var outcome = await fbSaveAll();
    if (typeof hasDirtySyncState === "function" && hasDirtySyncState()) autoSync({ reason: "adopt" });
    return outcome;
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

// Items from the first versions have no id, and some have no updatedAt. The merge could invent both in memory,
// but a merge that changed nothing else never saved them: the next sync made another id (the item was there
// twice), and a fresh "now" stamp could beat a newer edit from another computer. So both are saved once, here,
// before anything is merged. The caller holds the local data lock and the sync lock.
//
// An id-less item first looks for its counterpart on the remote (version 2.3.0 uploaded such items under an
// id it never saved): the same stable fields, one to one, and it takes that id and stamp. Only an item
// without a counterpart gets a new id. An item without a usable updatedAt gets LEGACY_SYNC_STAMP, so any
// real edit on the remote wins over it.
var LEGACY_SYNC_STAMP = 1;

function isUsableSyncStamp(value) {
    return typeof value === "number" && isFinite(value) && value > 0;
}

// What identifies an item from the first versions apart from its id.
function legacySyncMatchKey(collectionKey, item) {
    if (collectionKey === "bookmarkFolders") return JSON.stringify([item.name || "", item.parentId || null]);
    if (collectionKey === "bookmarks") return JSON.stringify([item.url || "", item.name || "", item.folderId || null]);
    return JSON.stringify([item.url || "", item.name || ""]);
}

// Resolves the keys whose records were changed (a new id or stamp), so the caller can redraw the screens.
async function persistMissingSyncItemMetadata(remoteSnapshot) {
    var keys = ["shortcuts", "bookmarks", "bookmarkFolders"];
    var got = await syncGetMany(keys);
    var now = Date.now();
    var write = null;
    for (var i = 0; i < keys.length; i++) {
        var key = keys[i];
        var list = got[key];
        if (!Array.isArray(list)) continue;
        var groups = null;
        var needsId = false;
        for (var n = 0; n < list.length; n++) {
            if (list[n] && typeof list[n] === "object" && !list[n].id) { needsId = true; break; }
        }
        if (needsId) {
            // Remote items nobody here has the id of, grouped by their stable fields.
            var localIds = newSyncMap();
            for (var l = 0; l < list.length; l++) {
                if (list[l] && typeof list[l] === "object" && list[l].id) localIds[list[l].id] = true;
            }
            var remote = getRemoteVisibleSyncItems(remoteSnapshot && remoteSnapshot[key], key, now);
            groups = newSyncMap();
            for (var r = 0; r < remote.length; r++) {
                if (syncHasOwn(localIds, remote[r].id)) continue;
                var groupKey = legacySyncMatchKey(key, remote[r]);
                if (!syncHasOwn(groups, groupKey)) groups[groupKey] = [];
                groups[groupKey].push(remote[r]);
            }
            for (var gk in groups) {
                if (syncHasOwn(groups, gk)) groups[gk].sort(compareSyncItems);
            }
        }
        var changed = false;
        for (var j = 0; j < list.length; j++) {
            var item = list[j];
            if (!item || typeof item !== "object") continue;
            if (!item.id) {
                var group = groups ? groups[legacySyncMatchKey(key, item)] : null;
                var counterpart = group && group.length ? group.shift() : null;
                if (counterpart) {
                    // The record it was uploaded as: the synced fields come from the remote (a newer order or
                    // name there must not be undone by this old copy), local-only fields stay.
                    for (var field in counterpart) {
                        if (!syncHasOwn(counterpart, field)) continue;
                        if (field === "position" || field === "deletedAt" || field === "rev") continue;
                        item[field] = cloneSyncValue(counterpart[field]);
                    }
                } else {
                    item.id = crypto.randomUUID();
                }
                changed = true;
            }
            if (!isUsableSyncStamp(item.updatedAt)) {
                item.updatedAt = LEGACY_SYNC_STAMP;
                changed = true;
            }
        }
        if (changed) {
            if (!write) write = {};
            write[key] = list;
        }
    }
    // A failed write throws: the sync stops and every dirty flag stays.
    if (write) await syncSetUnlocked(write);
    return write ? Object.keys(write) : [];
}

// The caller holds the local data lock (mergeAndApplyRemoteSnapshot), so the five values are read once and
// nobody writes them until the merge has been applied.
async function buildSyncMergeState(remoteSnapshot, source) {
    source = source || "sync";
    var aiRailsLoaded = syncAiRailsLoaded();
    var parts = await readLocalSyncParts(aiRailsLoaded);
    var localShortcuts = parts[0];
    var localBookmarks = parts[1];
    var localFolders = parts[2];
    var localBg = parts[3];
    var localAiRailsRaw = aiRailsLoaded ? parts[4] : null;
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
    // Those records are left alone, so the sync is incomplete and these keys stay dirty (only for ids that this
    // computer has too; see mergeRemoteSyncCollection).
    var rejectedKeys = [];
    var rejectCheck = [["shortcuts", shortcutState], ["bookmarks", bookmarkState], ["bookmarkFolders", folderState]];
    if (aiRails.loaded) rejectCheck.push(["aiRails", aiRails.state]);
    for (var rc = 0; rc < rejectCheck.length; rc++) {
        if (rejectCheck[rc][1].rejectedLocal) rejectedKeys.push(rejectCheck[rc][0]);
    }
    var remoteBg = remoteSnapshot.settings && Object.prototype.hasOwnProperty.call(remoteSnapshot.settings, "customBg") ? remoteSnapshot.settings.customBg : null;
    // The background is one value with one time. A background that is waiting to be uploaded was chosen at the
    // time customBg was marked dirty (persistThemeChoice), and that time stays the same however often the
    // push is tried again: a remote choice that is newer wins over it, an older one loses. (Never "now" again.)
    var dirtyBgStamp = isSyncDirty("customBg") ? (getSyncDirtyStamp("customBg") || Date.now()) : null;
    var remoteBgUpdatedAt = remoteSnapshot.settings && remoteSnapshot.settings.updatedAt ? remoteSnapshot.settings.updatedAt : null;
    var mergedBg = localBg;
    if (localBg === remoteBg) {
        mergedBg = localBg;
    } else if (dirtyBgStamp) {
        mergedBg = remoteBgUpdatedAt !== null && remoteBgUpdatedAt > dirtyBgStamp ? remoteBg : localBg;
    } else if (remoteBgUpdatedAt !== null) {
        mergedBg = remoteBg;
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
        dirtyBgStamp: dirtyBgStamp,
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
// The caller holds the local data lock, so the write below uses syncSetUnlocked and the screen refresh is not
// dispatched here: the caller sends result.uiRefresh once the lock is released.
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
    await syncSetUnlocked(mergedWrite);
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

// Is the local data of the signed-in account? "ok" (a computer that never had an owner, a fresh install or one
// that was signed out when this version arrived, gives its data to this account here), or "mismatch". The
// caller holds the local data lock. Rejects when the owner could not be read.
async function claimSyncOwnerLocked(session) {
    var owner = (await readSyncOwnerStateLocked()).owner;
    if (!owner) {
        var ownerWrite = {};
        ownerWrite[SYNC_OWNER_KEY] = session.uid;
        await syncSetUnlocked(ownerWrite);
        return "ok";
    }
    return owner === session.uid ? "ok" : "mismatch";
}

// The same check, before anything is read from or written to the remote (a schema migration writes there):
// "ok", "mismatch", or "session" when the sign-in changed.
function checkSyncOwner(session) {
    return withLocalDataLock(async function () {
        if (!syncSessionMatches(session)) return "session";
        return claimSyncOwnerLocked(session);
    });
}

// Merges the remote snapshot into local storage, all under the local data lock: no other page (or the service
// worker) can save local data between reading it and writing the merge. The caller holds the sync lock, so the
// order is always mct-sync, then mct-local. Nothing inside the lock waits for the network or for either lock.
// When local data changed anyway (a writer outside the lock), the merge is done again on the new local data (a
// few tries) instead of overwriting it.
// Resolves to
//   null                    the signed-in session (uid and sign-in id) changed meanwhile: nothing is written
//   { ownerMismatch: true } the local data belongs to another account: nothing is written
//   { mergeState, applied } the merge is done
var SYNC_MERGE_ATTEMPTS = 3;

async function mergeAndApplyRemoteSnapshot(remoteSnapshot, source, session) {
    if (!syncSessionMatches(session)) return null;
    var metaKeys = [];
    var outcome = await withLocalDataLock(async function () {
        if (!syncSessionMatches(session)) return null;
        // The local data must belong to the account that is signed in.
        if ((await claimSyncOwnerLocked(session)) !== "ok") {
            logSyncEvent(source, "aborted", { reason: "owner-mismatch" });
            return { ownerMismatch: true };
        }
        // What the service worker saved meanwhile. A drain that fails stops the merge: without it a deletion
        // made there could come back.
        if (typeof drainSyncOutboxLocked === "function") await drainSyncOutboxLocked();
        metaKeys = await persistMissingSyncItemMetadata(remoteSnapshot);
        for (var attempt = 0; attempt < SYNC_MERGE_ATTEMPTS; attempt++) {
            if (!syncSessionMatches(session)) return null;
            var mergeState = await buildSyncMergeState(remoteSnapshot, source);
            if (!syncSessionMatches(session)) return null;
            var applied = await applyMergedSyncState(mergeState, source, session);
            if (applied.aborted) return null;
            if (!applied.stale) return { mergeState: mergeState, applied: applied };
        }
        throw new Error("Your data kept changing while syncing. It will try again.");
    });
    // After the lock is released: the screens redraw from storage.
    var refresh = outcome && outcome.applied && outcome.applied.changed ? outcome.applied.uiRefresh : null;
    if (metaKeys.length > 0) {
        // New ids were saved: the screens that drew the items without one must redraw, also when the merge itself
        // changed nothing (this page does not hear its own storage change).
        var metaRefresh = createSyncUiRefreshDetail();
        for (var m = 0; m < metaKeys.length; m++) pushUniqueSyncUiKey(metaRefresh.structuralKeys, metaKeys[m]);
        refresh = refresh ? mergeSyncUiRefreshDetail(refresh, metaRefresh) : metaRefresh;
    }
    if (refresh) dispatchSyncUiRefresh(refresh);
    return outcome;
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

// Clears the dirty flags of a finished sync. It runs under the local data lock and checks the session in it:
// a sign-in to another account (which also takes that lock) can only come before or after, never between the
// check and the clearing. Resolves true when the flags were cleared, false when the session changed.
async function finishSyncLocked(mergeState, applied, session, dirtySnapshotAt) {
    return withLocalDataLock(async function () {
        if (!syncSessionMatches(session)) return false;
        clearSyncDirty(await syncKeysSafeToClear(mergeState, applied), dirtySnapshotAt);
        return true;
    });
}

// finishSyncLocked, then the final state ("synced" or the error state). Resolves true only for "synced". When the
// session changed, nothing is reported as synced and the icon goes back to what it showed before (iconBefore,
// may be empty).
async function completeSync(mergeState, applied, session, dirtySnapshotAt, source, iconBefore) {
    var cleared = await finishSyncLocked(mergeState, applied, session, dirtySnapshotAt);
    if (cleared && syncSessionMatches(session)) {
        return finishSyncStatus(mergeState, source);
    }
    logSyncEvent(source, "aborted", { reason: "account-changed" });
    if (iconBefore) setSyncIcon(iconBefore);
    return false;
}

// Runs the remote writes a few at a time. The signed-in session is checked before every batch, and each write
// checks it again (fbSet). Resolves
//   "ok"        every write went through
//   "aborted"   the session changed: the rest is not sent and nothing is marked as synced
//   "conflict"  a document changed on another computer since it was read (a failed precondition): the rest is
//               not sent, and the caller reads the remote again and merges again
// A write that fails for any other reason throws (after every write of its batch settled).
var SYNC_WRITE_BATCH = 20;

async function runSyncWriteBatches(jobs, session) {
    for (var i = 0; i < jobs.length; i += SYNC_WRITE_BATCH) {
        if (!syncSessionMatches(session)) return "aborted";
        // Every write of the batch settles before anything is reported: the caller releases the sync lock after
        // this, and a write still on its way would land after the next sync pushed something newer.
        var results = await Promise.allSettled(jobs.slice(i, i + SYNC_WRITE_BATCH).map(function (job) {
            return fbSet(job.path, job.obj, true, { session: session, precondition: job.precondition || null });
        }));
        var failure = null;
        var accountChanged = false;
        var conflict = false;
        for (var k = 0; k < results.length; k++) {
            if (results[k].status !== "rejected") continue;
            var reason = results[k].reason;
            if (reason && reason.syncAccountChanged) accountChanged = true;
            else if (reason && reason.syncConflict) conflict = true;
            else if (!failure) failure = reason || new Error("Write failed");
        }
        if (failure) throw failure;
        if (accountChanged) return "aborted";
        if (conflict) return "conflict";
    }
    return "ok";
}

// The whole push (merge, local write, remote writes, dirty flags) runs under the sync lock, so two pages of
// the extension never push at once.
async function fbSaveAll() {
    var session = getSyncSession();
    if (!session) return;
    return withSyncLock(function () { return fbSaveAllLocked(session); });
}

// Another computer can change a document between the moment this one read the remote and the moment it
// writes. Every write says "only if it is still as I read it"; when one is refused, the whole push starts
// again from a fresh read (the merge then includes that change). After this many tries the push ends with the
// error state, the collections that still have writes to send are marked dirty, and a retry is scheduled
// (the automatic retry of doAutoSave, or a new one when this push was started by hand).
// Resolves "synced", "incomplete" (the error state: something is still to do) or "aborted" (the session changed).
var SYNC_PUSH_ATTEMPTS = 3;
var syncAutoSaveActive = false;
var syncUnsentKeys = [];

async function markSyncKeysDirtyForRetry(session, keys) {
    if (!keys.length) return;
    await withLocalDataLock(async function () {
        if (!syncSessionMatches(session)) return;
        for (var i = 0; i < keys.length; i++) markSyncDirty(keys[i]);
    });
}

async function fbSaveAllLocked(session) {
    // Waiting for the lock can take a while: the sign-in may have changed.
    if (!syncSessionMatches(session)) return "aborted";
    // The Undo windows of this page end now (their tombstones and dirty flags are written under the local lock).
    if (typeof commitAllDeferredSyncChanges === "function") {
        try { await commitAllDeferredSyncChanges(); } catch (e) {}
        if (!syncSessionMatches(session)) return "aborted";
    }
    var dirtySnapshotAt = Date.now();
    var iconBefore = "";
    try { iconBefore = localStorage.getItem("_syncState") || ""; } catch (e) {}
    setSyncIcon("syncing");
    try {
        syncId = session.uid;
        docPath = getLegacySyncDocPath(syncId);
        for (var attempt = 0; attempt < SYNC_PUSH_ATTEMPTS; attempt++) {
            var outcome = await pushSyncOnce(session, dirtySnapshotAt, iconBefore);
            if (outcome !== "conflict") return outcome;
            logSyncEvent("push", "conflict", { attempt: attempt + 1 });
        }
        logSyncEvent("push", "error", { message: "Documents kept changing on another computer." });
        setSyncIcon("error");
        // What was still to send is not forgotten, even when the push started with nothing dirty (a first
        // sign-in): those collections are dirty now, and the retry runs.
        await markSyncKeysDirtyForRetry(session, syncUnsentKeys);
        if (!syncAutoSaveActive && syncSessionMatches(session)) autoSync({ reason: "conflicts", delayMs: 5000, force: true });
        return "incomplete";
    } catch (e) {
        setSyncIcon("error");
        throw e;
    }
}

// One read, merge and write round. Resolves "done" (finished, or ended with the error state), "aborted" (the
// session changed) or "conflict" (a write was refused, read again).
async function pushSyncOnce(session, dirtySnapshotAt, iconBefore) {
    // Before anything is read or written on the remote (a schema migration writes there): is this computer's
    // data the signed-in account's?
    var ownerStatus = await checkSyncOwner(session);
    if (ownerStatus === "session") {
        if (iconBefore) setSyncIcon(iconBefore);
        return "aborted";
    }
    if (ownerStatus !== "ok") {
        setSyncIcon("error");
        return "incomplete";
    }
    var remoteSnapshot = await loadRemoteSyncSnapshot(session.uid, session);
    var merged = await mergeAndApplyRemoteSnapshot(remoteSnapshot, "push", session);
    if (merged && merged.ownerMismatch) {
        setSyncIcon("error");
        return "incomplete";
    }
    // Signed out, or another account, while this ran (in another tab): nothing is uploaded.
    if (!merged || !syncSessionMatches(session)) {
        if (iconBefore) setSyncIcon(iconBefore);
        return "aborted";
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
        : (mergeState.dirtyBgStamp ? mergeState.dirtyBgStamp : (remoteSnapshot.settings && remoteSnapshot.settings.updatedAt ? remoteSnapshot.settings.updatedAt : Date.now()));
    var expectedSettings = buildSyncSettingsDocument(mergeState.mergedBg, settingsUpdatedAt);
    var writeJobs = [];
    var collectionWrites = {
        shortcuts: shortcutWrites,
        bookmarks: bookmarkWrites,
        bookmarkFolders: folderWrites,
        aiRails: aiRailWrites
    };
    var updateTimes = remoteSnapshot.updateTimes || {};

    for (var collectionKey in collectionWrites) {
        if (!Object.prototype.hasOwnProperty.call(collectionWrites, collectionKey)) continue;
        var collectionWrite = collectionWrites[collectionKey];
        var docs = collectionWrite.upserts.concat(collectionWrite.tombstones);
        for (var i = 0; i < docs.length; i++) {
            writeJobs.push({
                key: collectionKey,
                path: getSyncItemDocPath(session.uid, collectionKey, docs[i].id),
                obj: docs[i],
                precondition: getSyncWritePrecondition(updateTimes[collectionKey], docs[i].id)
            });
        }
    }

    if (!syncDocMatches(remoteSnapshot.settings, expectedSettings)) {
        writeJobs.push({ path: getSyncSettingsDocPath(session.uid), obj: expectedSettings, precondition: getSyncDocPrecondition(updateTimes.settings) });
    }

    if (writeJobs.length === 0 && !applied.changed) {
        logSyncEvent("push", "noop", { reason: "no-item-writes" });
        return (await completeSync(mergeState, applied, session, dirtySnapshotAt, "push", iconBefore)) ? "synced" : "incomplete";
    }

    try {
        var sent = await runSyncWriteBatches(writeJobs, session);
        if (sent === "aborted") {
            logSyncEvent("push", "aborted", { reason: "account-changed" });
            if (iconBefore) setSyncIcon(iconBefore);
            return "aborted";
        }
        if (sent === "conflict") {
            // The collections of this round, for the dirty marks if the retries run out (not customBg: it keeps
            // its own dirty stamp).
            syncUnsentKeys = [];
            for (var u = 0; u < writeJobs.length; u++) {
                if (writeJobs[u].key && syncUnsentKeys.indexOf(writeJobs[u].key) === -1) syncUnsentKeys.push(writeJobs[u].key);
            }
            return "conflict";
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
        return (await completeSync(mergeState, applied, session, dirtySnapshotAt, "push", iconBefore)) ? "synced" : "incomplete";
    } catch (e) {
        logSyncEvent("push", "error", {
            message: e && e.message ? e.message : String(e)
        });
        setSyncIcon("error");
    }
    return "incomplete";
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
        var ownerStatus = await checkSyncOwner(session);
        if (ownerStatus === "session") return;
        if (ownerStatus !== "ok") {
            setSyncIcon("error");
            return;
        }
        var remoteSnapshot = await loadRemoteSyncSnapshot(session.uid, session);
        var merged = await mergeAndApplyRemoteSnapshot(remoteSnapshot, "pull", session);
        if (!merged) return;
        if (merged.ownerMismatch) {
            setSyncIcon("error");
            return;
        }
        await completeSync(merged.mergeState, merged.applied, session, dirtySnapshotAt, "pull", "");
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

// options.force: a retry for a push that ended with something unsent that has no dirty mark (only the background
// document, which keeps the time of its edit in the dirty stamp and must not be marked again).
function autoSync(options) {
    options = options || {};
    if (!hasDirtySyncState() && !options.force) return;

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
    syncAutoSaveActive = true;
    var saved;
    try {
        saved = await fbSaveAll();
        if (saved === "incomplete" || hasDirtySyncState()) throw new Error("Auto sync incomplete");
        autoSyncRetries = 0;
    } catch (e) {
        syncAutoSaveActive = false;
        // An incomplete push with nothing dirty (only the background document) still has to run again.
        pendingChanges = hasDirtySyncState() || saved === "incomplete";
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
    syncAutoSaveActive = false;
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
        // Another page switched the computer to another account: what this page remembers of the old one goes.
        if (changes && changes[SYNC_OWNER_KEY]) {
            var newOwner = changes[SYNC_OWNER_KEY].newValue || null;
            if (newOwner !== syncPageOwner) {
                syncPageOwner = newOwner;
                resetSyncPageState();
            }
        }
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
