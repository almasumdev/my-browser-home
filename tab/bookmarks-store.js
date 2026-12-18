// Bookmarks and folders data layer. No DOM access and no UI state in this file,
// so the new tab page and the side panel can both load it.
// Needs: sync.js, sync-auth.js, sync-merge.js, sync-runtime.js, storage.js,
// sync-defer.js and utils.js loaded first.

// === Storage ===
async function getBookmarks() {
    if (typeof waitForSyncReady === "function") await waitForSyncReady();
    return (await syncGet("bookmarks")) || [];
}
async function getBookmarksCached() {
    return (await syncGet("bookmarks")) || [];
}
async function setBookmarks(val) {
    await syncSet({ bookmarks: val });
    if (typeof logSyncEvent === "function" && typeof summarizeSyncItems === "function") {
        logSyncEvent("local", "bookmarks-updated", {
            bookmarks: summarizeSyncItems(val, function (item) { return item && item.folderId; }, function (item) { return !!(item && item.url); })
        });
    }
    if (typeof markSyncDirty === "function") markSyncDirty("bookmarks");
    if (typeof autoSync === "function") autoSync();
}

async function setBookmarksLocalOnly(val) {
    await syncSet({ bookmarks: val });
}

async function getBookmarkLocalLinks() {
    return typeof readLocalLinkMap === "function" ? await readLocalLinkMap("bookmarks") : {};
}

async function setBookmarkLocalLink(bookmarkId, url) {
    if (!bookmarkId || typeof updateLocalLinkValue !== "function") return;
    await updateLocalLinkValue("bookmarks", bookmarkId, url);
}

async function clearBookmarkLocalLink(bookmarkId) {
    if (!bookmarkId || typeof updateLocalLinkValue !== "function") return;
    await updateLocalLinkValue("bookmarks", bookmarkId, "");
}
async function getFolders() {
    if (typeof waitForSyncReady === "function") await waitForSyncReady();
    return (await syncGet("bookmarkFolders")) || [];
}
async function getFoldersCached() {
    return (await syncGet("bookmarkFolders")) || [];
}
async function setFolders(val) {
    await syncSet({ bookmarkFolders: val });
    if (typeof logSyncEvent === "function" && typeof summarizeSyncItems === "function") {
        logSyncEvent("local", "bookmark-folders-updated", {
            bookmarkFolders: summarizeSyncItems(val, function (item) { return item && item.parentId; }, function (item) { return !!(item && item.name); })
        });
    }
    if (typeof markSyncDirty === "function") markSyncDirty("bookmarkFolders");
    if (typeof autoSync === "function") autoSync();
}

async function setFoldersLocalOnly(val) {
    await syncSet({ bookmarkFolders: val });
}

// === Locked read-change-write ===
// Every change to the bookmarks or folders goes through these (mutateSyncData, storage.js), so another page
// or the service worker cannot overwrite it. change edits the lists in place and returns false to write
// nothing; any other return value is what the update resolves with (undefined when nothing was written).
// A throw from change reaches the caller and nothing is written. opts.localOnly skips the dirty flag (a
// change that commits later). Inside change: no await, no syncSet, no mutateSyncData, no getBookmarks or
// getFolders, no message, no fetch. Tombstones and queueSyncAfterUndo are fine there.
// Nothing here runs at load time: the service worker loads this file without storage.js.
function updateBookmarkLists(keys, change, opts) {
    var localOnly = !!(opts && opts.localOnly);
    var logged = null;
    return mutateSyncData(keys, function (got) {
        var lists = {};
        for (var i = 0; i < keys.length; i++) lists[keys[i]] = Array.isArray(got[keys[i]]) ? got[keys[i]] : [];
        var touched = {};
        var result = change(lists, function (key) { touched[key] = true; });
        if (result === false) return null;
        var set = {};
        var dirty = [];
        for (var k in touched) {
            if (!Object.prototype.hasOwnProperty.call(touched, k)) continue;
            set[k] = lists[k];
            if (!localOnly) dirty.push(k);
        }
        logged = dirty.length > 0 ? lists : null;
        return { set: set, dirty: dirty, result: result };
    }, opts).then(function (result) {
        if (logged && typeof logSyncEvent === "function" && typeof summarizeSyncItems === "function") {
            if (logged.bookmarks && keys.indexOf("bookmarks") !== -1) {
                logSyncEvent("local", "bookmarks-updated", {
                    bookmarks: summarizeSyncItems(logged.bookmarks, function (item) { return item && item.folderId; }, function (item) { return !!(item && item.url); })
                });
            }
            if (logged.bookmarkFolders && keys.indexOf("bookmarkFolders") !== -1) {
                logSyncEvent("local", "bookmark-folders-updated", {
                    bookmarkFolders: summarizeSyncItems(logged.bookmarkFolders, function (item) { return item && item.parentId; }, function (item) { return !!(item && item.name); })
                });
            }
        }
        return result;
    });
}

// change(list). Writes the bookmarks list.
function updateBookmarks(change, opts) {
    return updateBookmarkLists(["bookmarks"], function (lists, touch) {
        var result = change(lists.bookmarks);
        if (result !== false) touch("bookmarks");
        return result;
    }, opts);
}

// change(list). Writes the folders list.
function updateFolders(change, opts) {
    return updateBookmarkLists(["bookmarkFolders"], function (lists, touch) {
        var result = change(lists.bookmarkFolders);
        if (result !== false) touch("bookmarkFolders");
        return result;
    }, opts);
}

// change(folders, bookmarks, touch). Both lists are read together; only the ones the change flags with
// touch("bookmarkFolders") or touch("bookmarks") are written (in one write) and marked dirty.
function updateBookmarksAndFolders(change, opts) {
    return updateBookmarkLists(["bookmarkFolders", "bookmarks"], function (lists, touch) {
        return change(lists.bookmarkFolders, lists.bookmarks, touch);
    }, opts);
}

// Replaces the contents of a list in place (the helpers write the list they handed out).
function replaceListContents(list, next) {
    list.splice(0, list.length);
    Array.prototype.push.apply(list, next);
}

function addDeletedTombstones(collectionKey, ids, timestamp) {
    if (typeof addDeletedSyncTombstones !== "function") return;
    addDeletedSyncTombstones(collectionKey, ids, timestamp);
}

// === Ordering helpers ===
function getBookmarkScopeKey(value) {
    return value === undefined || value === null ? "__root__" : String(value);
}

function compareBookmarkSyncItems(a, b) {
    return typeof compareSyncItems === "function" ? compareSyncItems(a, b) : 0;
}

function normalizeScopedItems(items, scopeField, scopeValues, updatedAt) {
    if (!Array.isArray(items)) return items;
    if (typeof assignScopedSyncPositions === "function") {
        assignScopedSyncPositions(items, scopeField, scopeValues);
        return items;
    }
    return items;
}

function getNextScopedOrderKey(items, scopeField, scopeValue) {
    if (typeof getNextScopedSyncOrderKey === "function") {
        return getNextScopedSyncOrderKey(items, scopeField, scopeValue);
    }
    return formatSyncOrderKey(SYNC_ORDER_KEY_GAP);
}

function reorderScopedItems(items, scopeField, scopeValue, fromIdx, toIdx, mode) {
    if (!Array.isArray(items)) return false;
    var siblings = [];
    var targetScope = getBookmarkScopeKey(scopeValue);
    for (var i = 0; i < items.length; i++) {
        if (!items[i]) continue;
        if (getBookmarkScopeKey(items[i][scopeField]) === targetScope) siblings.push(items[i]);
    }
    siblings.sort(compareBookmarkSyncItems);
    if (mode === "swap") {
        return typeof swapSyncOrderItems === "function" ? swapSyncOrderItems(siblings, fromIdx, toIdx) : false;
    }
    var insertAt = fromIdx < toIdx ? toIdx - 1 : toIdx;
    return typeof moveSyncOrderItem === "function" ? moveSyncOrderItem(siblings, fromIdx, insertAt) : false;
}

function collectFolderSubtreeIds(folderId, folders) {
    var queue = [folderId];
    var seen = {};
    var ids = [];
    while (queue.length > 0) {
        var currentId = queue.shift();
        if (!currentId || seen[currentId]) continue;
        seen[currentId] = true;
        ids.push(currentId);
        for (var i = 0; i < folders.length; i++) {
            if (folders[i] && folders[i].parentId === currentId) {
                queue.push(folders[i].id);
            }
        }
    }
    return ids;
}

function cloneBookmarkStoreValue(value) {
    return value === undefined ? value : JSON.parse(JSON.stringify(value));
}

function assertSafeSavedLinks(url, localUrl) {
    if (typeof isSafeNavigationUrl !== "function") return;
    if (!isSafeNavigationUrl(url) || (localUrl && !isSafeNavigationUrl(localUrl))) {
        throw new Error("This link type isn't supported. Use a web link (http or https).");
    }
}

// === Folder delete rules ===
// Applies today's folder delete rules to the arrays in place: the folder and its
// subfolders go, and every bookmark inside them moves to the deleted folder's
// parent. Returns a plan (with the data needed to undo it), or null when the
// folder does not exist. Does not save anything.
function applyFolderDeleteLocally(folderId, allFolders, allBookmarks, now) {
    var targetFolder = null;
    for (var i = 0; i < allFolders.length; i++) {
        if (allFolders[i] && allFolders[i].id === folderId) {
            targetFolder = allFolders[i];
            break;
        }
    }
    if (!targetFolder) return null;

    var parentId = targetFolder.parentId || null;
    var subtreeIds = collectFolderSubtreeIds(folderId, allFolders);
    var subtreeSet = {};
    for (var j = 0; j < subtreeIds.length; j++) subtreeSet[subtreeIds[j]] = true;

    var remainingFolders = [];
    var removedFolders = [];
    for (var k = 0; k < allFolders.length; k++) {
        if (!allFolders[k] || !subtreeSet[allFolders[k].id]) {
            remainingFolders.push(allFolders[k]);
        } else {
            removedFolders.push(cloneBookmarkStoreValue(allFolders[k]));
        }
    }

    var movedBookmarks = [];
    for (var m = 0; m < allBookmarks.length; m++) {
        if (allBookmarks[m] && allBookmarks[m].folderId && subtreeSet[allBookmarks[m].folderId]) {
            movedBookmarks.push(allBookmarks[m]);
        }
    }

    movedBookmarks.sort(compareBookmarkSyncItems);
    var moved = [];
    var nextOrderValue = getSyncOrderValue(getNextScopedOrderKey(allBookmarks, "folderId", parentId));
    for (var n = 0; n < movedBookmarks.length; n++) {
        var entry = {
            id: movedBookmarks[n].id,
            folderId: movedBookmarks[n].folderId,
            orderKey: movedBookmarks[n].orderKey,
            position: movedBookmarks[n].position,
            updatedAt: movedBookmarks[n].updatedAt
        };
        movedBookmarks[n].folderId = parentId;
        movedBookmarks[n].orderKey = formatSyncOrderKey(nextOrderValue);
        nextOrderValue += SYNC_ORDER_KEY_GAP;
        movedBookmarks[n].updatedAt = now;
        entry.afterOrderKey = movedBookmarks[n].orderKey;
        entry.afterUpdatedAt = now;
        moved.push(entry);
    }

    normalizeScopedItems(remainingFolders, "parentId", parentId, now);
    if (movedBookmarks.length > 0) {
        normalizeScopedItems(allBookmarks, "folderId", parentId, now);
    }

    return {
        targetFolder: targetFolder,
        parentId: parentId,
        subtreeIds: subtreeIds,
        subtreeSet: subtreeSet,
        removedFolders: removedFolders,
        remainingFolders: remainingFolders,
        moved: moved
    };
}

async function repairBookmarkHierarchy() {
    var changed = await updateBookmarksAndFolders(function (folders, bookmarks, touch) {
        var knownFolderIds = {};
        for (var i = 0; i < folders.length; i++) {
            if (folders[i] && folders[i].id) knownFolderIds[folders[i].id] = true;
        }

        var changedFolders = false;
        var changedBookmarks = false;
        var now = Date.now();

        for (var j = 0; j < folders.length; j++) {
            if (folders[j] && folders[j].parentId && !knownFolderIds[folders[j].parentId]) {
                folders[j].parentId = null;
                folders[j].updatedAt = now;
                changedFolders = true;
            }
        }

        for (var k = 0; k < bookmarks.length; k++) {
            if (bookmarks[k] && bookmarks[k].folderId && !knownFolderIds[bookmarks[k].folderId]) {
                bookmarks[k].folderId = null;
                bookmarks[k].updatedAt = now;
                changedBookmarks = true;
            }
        }

        if (!changedFolders && !changedBookmarks) return false;
        if (changedFolders) {
            normalizeScopedItems(folders, "parentId", null, now);
            touch("bookmarkFolders");
        }
        if (changedBookmarks) {
            normalizeScopedItems(bookmarks, "folderId", null, now);
            touch("bookmarks");
        }
        return true;
    });
    return !!changed;
}

// === Collect all bookmarks in a folder (recursive) ===
async function getAllBookmarksInFolder(folderId) {
    var all = await getBookmarks();
    var folders = await getFolders();
    var result = [];
    var childFolderIds = [folderId];
    while (childFolderIds.length > 0) {
        var fid = childFolderIds.shift();
        for (var i = 0; i < all.length; i++) {
            if ((all[i].folderId || null) === fid) result.push(all[i]);
        }
        for (var j = 0; j < folders.length; j++) {
            if ((folders[j].parentId || null) === fid) childFolderIds.push(folders[j].id);
        }
    }
    return result;
}

// === Reading helpers ===

// One level of the tree, each list sorted by order. parentId null or undefined
// means the root. Resolves to { folders, bookmarks }.
async function listLevel(parentId) {
    var scope = parentId || null;
    var folders = await getFolders();
    if (!Array.isArray(folders)) folders = [];
    var all = await getBookmarks();
    if (!Array.isArray(all)) all = [];

    var levelFolders = [];
    for (var i = 0; i < folders.length; i++) {
        if (folders[i] && (folders[i].parentId || null) === scope) levelFolders.push(folders[i]);
    }
    levelFolders.sort(compareBookmarkSyncItems);

    var levelBookmarks = [];
    for (var j = 0; j < all.length; j++) {
        if (all[j] && (all[j].folderId || null) === scope) levelBookmarks.push(all[j]);
    }
    levelBookmarks.sort(compareBookmarkSyncItems);

    return { folders: levelFolders, bookmarks: levelBookmarks };
}

// Direct children of a folder: its subfolders plus its bookmarks (a number).
function countFolderItems(folderId, folders, bookmarks) {
    var scope = folderId || null;
    var count = 0;
    var i;
    if (Array.isArray(folders)) {
        for (i = 0; i < folders.length; i++) {
            if (folders[i] && (folders[i].parentId || null) === scope) count++;
        }
    }
    if (Array.isArray(bookmarks)) {
        for (i = 0; i < bookmarks.length; i++) {
            if (bookmarks[i] && (bookmarks[i].folderId || null) === scope) count++;
        }
    }
    return count;
}

// Every bookmark inside a folder and all of its subfolders (a number). This is
// the N in "Open all N".
function countFolderBookmarks(folderId, folders, bookmarks) {
    if (!folderId || !Array.isArray(bookmarks)) return 0;
    var ids = collectFolderSubtreeIds(folderId, Array.isArray(folders) ? folders : []);
    var set = {};
    for (var i = 0; i < ids.length; i++) set[ids[i]] = true;
    var count = 0;
    for (var j = 0; j < bookmarks.length; j++) {
        if (bookmarks[j] && bookmarks[j].folderId && set[bookmarks[j].folderId]) count++;
    }
    return count;
}

// Bookmarks in list whose link matches url (the fragment is ignored). Pure, returns an array.
function matchBookmarksByUrl(list, url) {
    var wanted = typeof normalizeFaviconUrl === "function" ? normalizeFaviconUrl(url) : String(url || "");
    if (!wanted || !Array.isArray(list)) return [];
    var matches = [];
    for (var i = 0; i < list.length; i++) {
        if (!list[i] || !list[i].url) continue;
        var candidate = typeof normalizeFaviconUrl === "function" ? normalizeFaviconUrl(list[i].url) : String(list[i].url);
        if (candidate === wanted) matches.push(list[i]);
    }
    return matches;
}

// Bookmarks whose link matches url (the fragment is ignored). Resolves to an array.
async function findBookmarksByUrl(url) {
    var wanted = typeof normalizeFaviconUrl === "function" ? normalizeFaviconUrl(url) : String(url || "");
    if (!wanted) return [];
    var all = await getBookmarks();
    if (!Array.isArray(all)) return [];
    return matchBookmarksByUrl(all, url);
}

// === Add, edit ===

// Builds a new bookmark record for the list `all` (not added to it). Pure apart
// from the id. `fields` is { name, url, folderId }; the caller validates them.
function createBookmarkRecord(all, fields, now) {
    var folderId = fields.folderId || null;
    return {
        id: crypto.randomUUID(), name: fields.name, url: fields.url,
        folderId: folderId,
        orderKey: getNextScopedOrderKey(all, "folderId", folderId),
        position: 0,
        updatedAt: now
    };
}

// Applies an edit to the bookmark with this id inside `all`, in place. Fields left
// undefined keep their value; a name or link that is empty after trimming is
// ignored. Returns the item, or null when the id is not in the list. The caller
// validates the values first.
function applyBookmarkEdit(all, id, fields, now) {
    if (!Array.isArray(all)) return null;
    fields = fields || {};
    var existing = null;
    for (var i = 0; i < all.length; i++) {
        if (all[i] && all[i].id === id) {
            existing = all[i];
            break;
        }
    }
    if (!existing) return null;

    if (fields.name !== undefined) {
        var name = String(fields.name).trim();
        if (name) existing.name = name;
    }
    if (fields.url !== undefined) {
        var url = String(fields.url).trim();
        if (url) existing.url = url;
    }
    existing.updatedAt = now;
    if (fields.folderId !== undefined) {
        var parentId = fields.folderId || null;
        var oldParentId = existing.folderId || null;
        if (oldParentId !== parentId) {
            existing.folderId = parentId;
            existing.orderKey = getNextScopedOrderKey(all, "folderId", parentId);
            normalizeScopedItems(all, "folderId", [oldParentId, parentId], now);
        }
    }
    return existing;
}

// Removes the bookmark with this id from `all`, in place, and renumbers its old
// folder. Returns { removed, index, scope }, or null when it is not in the list.
function removeBookmarkFromList(all, id, now) {
    if (!Array.isArray(all) || !id) return null;
    var index = -1;
    for (var i = 0; i < all.length; i++) {
        if (all[i] && all[i].id === id) {
            index = i;
            break;
        }
    }
    if (index === -1) return null;
    var removed = all.splice(index, 1)[0];
    var scope = removed.folderId || null;
    normalizeScopedItems(all, "folderId", scope, now);
    return { removed: removed, index: index, scope: scope };
}

// Adds a bookmark locally only. The returned handle commits (marks dirty) after
// the undo window; handle.undo() removes it again and writes a tombstone.
// Resolves to { id, handle }. Throws on a missing name or link, or an unsafe link.
async function addBookmark(opts) {
    opts = opts || {};
    var name = String(opts.name || "").trim();
    var url = String(opts.url || "").trim();
    var folderId = opts.folderId || null;
    var localUrl = typeof normalizeLocalOverrideUrl === "function"
        ? normalizeLocalOverrideUrl(opts.localUrl || "", url)
        : String(opts.localUrl || "").trim();
    if (!name || !url) throw new Error("A bookmark needs a name and a link.");
    assertSafeSavedLinks(url, localUrl);

    var created = await updateBookmarks(function (all) {
        var record = createBookmarkRecord(all, { name: name, url: url, folderId: folderId }, Date.now());
        all.push(record);
        return record;
    }, { localOnly: true });
    if (localUrl) await setBookmarkLocalLink(created.id, localUrl);

    var id = created.id;
    var handle = beginDeferredSyncChange({
        keys: ["bookmarks"],
        commitNow: function () {},
        commitLater: function () { return Promise.resolve(); },
        revert: async function () {
            // Removed and tombstoned in one locked step. Already deleted elsewhere: it is gone locally,
            // nothing more to write.
            var deletedElsewhere = false;
            await updateBookmarks(function (current) {
                var next = current.filter(function (item) { return !(item && item.id === id); });
                replaceListContents(current, next);
                normalizeScopedItems(current, "folderId", folderId, Date.now());
                deletedElsewhere = isSyncIdTombstoned("bookmarks", id);
                if (!deletedElsewhere) {
                    addDeletedTombstones("bookmarks", [id], Date.now());
                    queueSyncAfterUndo(["bookmarks"]);
                }
            }, { localOnly: true, owner: handle.owner });
            await clearBookmarkLocalLink(id);
            return !deletedElsewhere;
        }
    });
    return { id: id, handle: handle };
}

// Adds a folder locally only (name capped at 30 characters). Same handle rules
// as addBookmark. Resolves to { id, handle }.
async function addFolder(opts) {
    opts = opts || {};
    var name = String(opts.name || "").trim().slice(0, 30);
    var parentId = opts.parentId || null;
    if (!name) throw new Error("A folder needs a name.");

    var created = await updateFolders(function (allFolders) {
        var record = {
            id: crypto.randomUUID(), name: name,
            parentId: parentId,
            orderKey: getNextScopedOrderKey(allFolders, "parentId", parentId),
            position: 0,
            updatedAt: Date.now()
        };
        allFolders.push(record);
        return record;
    }, { localOnly: true });

    var id = created.id;
    var handle = beginDeferredSyncChange({
        keys: ["bookmarkFolders"],
        commitNow: function () {},
        commitLater: function () { return Promise.resolve(); },
        revert: async function () {
            // Something may have been added or moved into the folder during the
            // window, so apply the normal folder delete rules to what is in it now.
            // Both lists change in one locked step.
            var deletedElsewhere = false;
            await updateBookmarksAndFolders(function (currentFolders, currentBookmarks, touch) {
                deletedElsewhere = isSyncIdTombstoned("bookmarkFolders", id);
                var plan = applyFolderDeleteLocally(id, currentFolders, currentBookmarks, Date.now());
                var keys = [];
                if (plan) {
                    replaceListContents(currentFolders, plan.remainingFolders);
                    touch("bookmarkFolders");
                    if (plan.moved.length > 0) {
                        touch("bookmarks");
                        keys.push("bookmarks");
                    }
                    addDeletedTombstones("bookmarkFolders", plan.subtreeIds, Date.now());
                    keys.push("bookmarkFolders");
                } else if (!deletedElsewhere) {
                    addDeletedTombstones("bookmarkFolders", [id], Date.now());
                    keys.push("bookmarkFolders");
                }
                if (keys.length > 0) queueSyncAfterUndo(keys);
                if (!plan) return false;
            }, { localOnly: true, owner: handle.owner });
            return !deletedElsewhere;
        }
    });
    return { id: id, handle: handle };
}

// Edits a bookmark (today's edit path). Marks dirty at once, no undo. Fields that
// are left undefined keep their current value. Resolves to true, or false when
// the bookmark no longer exists. Throws on an empty name or link, or an unsafe link.
async function updateBookmark(bookmarkId, fields) {
    fields = fields || {};
    // Read before the lock: the local links live outside the synced data.
    var localLinks = await getBookmarkLocalLinks();

    var found = await updateBookmarks(function (all) {
        var existing = null;
        for (var i = 0; i < all.length; i++) {
            if (all[i] && all[i].id === bookmarkId) {
                existing = all[i];
                break;
            }
        }
        if (!existing) return false;

        var name = fields.name !== undefined ? String(fields.name).trim() : existing.name;
        var url = fields.url !== undefined ? String(fields.url).trim() : existing.url;
        var currentLocalUrl = typeof getLocalLinkValue === "function" ? getLocalLinkValue(localLinks, existing.id) : "";
        var localUrl = currentLocalUrl;
        if (fields.localUrl !== undefined) {
            localUrl = typeof normalizeLocalOverrideUrl === "function"
                ? normalizeLocalOverrideUrl(fields.localUrl || "", url)
                : String(fields.localUrl || "").trim();
        }
        if (!name || !url) throw new Error("A bookmark needs a name and a link.");
        assertSafeSavedLinks(url, localUrl);

        var parentId = fields.folderId !== undefined ? (fields.folderId || null) : (existing.folderId || null);
        applyBookmarkEdit(all, existing.id, { name: name, url: url, folderId: parentId }, Date.now());
        return { id: existing.id, localUrl: localUrl };
    });
    if (!found) return false;
    if (fields.localUrl !== undefined) await setBookmarkLocalLink(found.id, found.localUrl);
    return true;
}

// === Soft delete (Undo window) ===

// Removes a bookmark locally only. No tombstone and no dirty flag are written
// until the handle commits. Resolves to a handle (handle.label is the name), or
// null when the bookmark does not exist.
async function softDeleteBookmark(bookmarkId) {
    if (!bookmarkId) return null;

    var plan = await updateBookmarks(function (all) {
        var removedPlan = removeBookmarkFromList(all, bookmarkId, Date.now());
        if (!removedPlan) return false;
        removedPlan.snapshot = cloneBookmarkStoreValue(removedPlan.removed);
        return removedPlan;
    }, { localOnly: true });
    if (!plan) return null;

    var index = plan.index;
    var snapshot = plan.snapshot;
    var scope = plan.scope;

    var handle = beginDeferredSyncChange({
        keys: ["bookmarks"],
        commitNow: function () {
            addDeletedTombstones("bookmarks", [bookmarkId], Date.now());
        },
        commitLater: async function () {
            // A merge may have brought it back before the tombstone existed.
            await updateBookmarks(function (current) {
                var next = current.filter(function (item) { return !(item && item.id === bookmarkId); });
                if (next.length === current.length) return false;
                replaceListContents(current, next);
                normalizeScopedItems(current, "folderId", scope, Date.now());
            }, { localOnly: true, owner: handle.owner });
            await clearBookmarkLocalLink(bookmarkId);
        },
        revert: async function () {
            var answer = true;
            await updateBookmarks(function (current) {
                // Deleted on another page meanwhile: do not bring it back.
                if (isSyncIdTombstoned("bookmarks", bookmarkId)) {
                    answer = false;
                    return false;
                }
                // A pull brought it back already: keep the current one.
                for (var c = 0; c < current.length; c++) {
                    if (current[c] && current[c].id === bookmarkId) return false;
                }
                var restored = cloneBookmarkStoreValue(snapshot);
                restored.updatedAt = Date.now();
                current.splice(Math.min(index, current.length), 0, restored);
                normalizeScopedItems(current, "folderId", scope, Date.now());
                queueSyncAfterUndo(["bookmarks"]);
            }, { localOnly: true, owner: handle.owner });
            return answer;
        }
    });
    handle.label = snapshot.name;
    return handle;
}

// Deletes a folder locally only, with today's rules: subfolders are deleted and
// their bookmarks move to the parent folder. Resolves to a handle with .label
// (the folder name) and .movedCount, or null when the folder does not exist.
async function softDeleteFolder(folderId) {
    if (!folderId) return null;

    // Both lists change in one locked step.
    var plan = await updateBookmarksAndFolders(function (allFolders, allBookmarks, touch) {
        var applied = applyFolderDeleteLocally(folderId, allFolders, allBookmarks, Date.now());
        if (!applied) return false;
        replaceListContents(allFolders, applied.remainingFolders);
        touch("bookmarkFolders");
        if (applied.moved.length > 0) touch("bookmarks");
        return applied;
    }, { localOnly: true });
    if (!plan) return null;

    var keys = ["bookmarkFolders"];
    if (plan.moved.length > 0) keys.push("bookmarks");

    var handle = beginDeferredSyncChange({
        keys: keys,
        commitNow: function () {
            addDeletedTombstones("bookmarkFolders", plan.subtreeIds, Date.now());
        },
        commitLater: async function () {
            // A merge may have brought deleted folders back before the tombstone existed.
            var removedAny = false;
            await updateFolders(function (current) {
                var next = current.filter(function (item) { return !(item && plan.subtreeSet[item.id]); });
                if (next.length === current.length) return false;
                normalizeScopedItems(next, "parentId", plan.parentId, Date.now());
                replaceListContents(current, next);
                removedAny = true;
            }, { localOnly: true, owner: handle.owner });
            if (removedAny) await repairBookmarkHierarchy();
        },
        revert: async function () {
            var answer = false;
            await updateBookmarksAndFolders(function (folders, bookmarks, touch) {
                // Deleted on another page meanwhile: do not bring it back.
                if (isSyncIdTombstoned("bookmarkFolders", plan.targetFolder.id)) return false;

                var have = {};
                for (var f = 0; f < folders.length; f++) {
                    if (folders[f] && folders[f].id) have[folders[f].id] = true;
                }
                // Restore folders whose parent is present, repeating until every
                // subfolder has its parent back. Folders deleted elsewhere stay deleted.
                var pending = [];
                for (var r = 0; r < plan.removedFolders.length; r++) {
                    var original = plan.removedFolders[r];
                    if (!have[original.id] && !isSyncIdTombstoned("bookmarkFolders", original.id)) pending.push(original);
                }
                var folderScopes = [];
                var foldersRestored = false;
                var progress = true;
                while (progress && pending.length > 0) {
                    progress = false;
                    var waiting = [];
                    for (var p = 0; p < pending.length; p++) {
                        var parentOfOriginal = pending[p].parentId || null;
                        if (parentOfOriginal === null || have[parentOfOriginal]) {
                            var restoredFolder = cloneBookmarkStoreValue(pending[p]);
                            restoredFolder.updatedAt = Date.now();
                            folders.push(restoredFolder);
                            have[restoredFolder.id] = true;
                            folderScopes.push(parentOfOriginal);
                            foldersRestored = true;
                            progress = true;
                        } else {
                            waiting.push(pending[p]);
                        }
                    }
                    pending = waiting;
                }
                var undoKeys = [];
                if (foldersRestored) {
                    normalizeScopedItems(folders, "parentId", folderScopes, Date.now());
                    touch("bookmarkFolders");
                    undoKeys.push("bookmarkFolders");
                }

                if (plan.moved.length > 0) {
                    var movedById = {};
                    for (var m = 0; m < plan.moved.length; m++) movedById[plan.moved[m].id] = plan.moved[m];
                    var bookmarkScopes = [plan.parentId];
                    var bookmarksRestored = false;
                    for (var b = 0; b < bookmarks.length; b++) {
                        var bm = bookmarks[b];
                        var entry = bm && movedById[bm.id];
                        // Only restore a bookmark that still sits where the delete put it,
                        // and whose folder is back.
                        if (!entry || (bm.folderId || null) !== plan.parentId || bm.orderKey !== entry.afterOrderKey) continue;
                        if (!have[entry.folderId]) continue;
                        bm.folderId = entry.folderId;
                        bm.orderKey = entry.orderKey;
                        bm.position = entry.position;
                        bm.updatedAt = Date.now();
                        bookmarkScopes.push(entry.folderId || null);
                        bookmarksRestored = true;
                    }
                    if (bookmarksRestored) {
                        normalizeScopedItems(bookmarks, "folderId", bookmarkScopes, Date.now());
                        touch("bookmarks");
                        undoKeys.push("bookmarks");
                    }
                }
                if (undoKeys.length > 0) queueSyncAfterUndo(undoKeys);
                answer = !!have[plan.targetFolder.id];
            }, { localOnly: true, owner: handle.owner });
            return answer;
        }
    });
    handle.label = plan.targetFolder.name;
    handle.movedCount = plan.moved.length;
    return handle;
}
