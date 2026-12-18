function getBookmarkOpenUrl(bookmark, localLinks) {
    if (!bookmark) return "";
    return typeof getResolvedItemUrl === "function"
        ? (getResolvedItemUrl(bookmark, localLinks) || "")
        : (bookmark.url || "");
}

function collectBookmarksInFolderSnapshot(folderId, allFolders, allBookmarks) {
    if (!folderId || !Array.isArray(allFolders) || !Array.isArray(allBookmarks)) return [];

    var result = [];
    var pendingFolderIds = [folderId];
    while (pendingFolderIds.length > 0) {
        var currentFolderId = pendingFolderIds.shift();
        for (var i = 0; i < allBookmarks.length; i++) {
            if (allBookmarks[i] && (allBookmarks[i].folderId || null) === currentFolderId) {
                result.push(allBookmarks[i]);
            }
        }
        for (var j = 0; j < allFolders.length; j++) {
            if (allFolders[j] && (allFolders[j].parentId || null) === currentFolderId) {
                pendingFolderIds.push(allFolders[j].id);
            }
        }
    }

    return result;
}

function openBookmarksInNewTabs(bookmarks, localLinks) {
    if (!Array.isArray(bookmarks) || bookmarks.length === 0) return 0;

    var openedCount = 0;
    for (var i = 0; i < bookmarks.length; i++) {
        if (openBookmarkInNewTab(bookmarks[i], localLinks)) openedCount += 1;
    }
    return openedCount;
}

function openFolderBookmarksSnapshotInNewTabs(folderId, allFolders, allBookmarks, localLinks) {
    return openBookmarksInNewTabs(
        collectBookmarksInFolderSnapshot(folderId, allFolders, allBookmarks),
        localLinks
    );
}

function openBookmarkInNewTab(bookmark, localLinks) {
    var nextUrl = getBookmarkOpenUrl(bookmark, localLinks);
    if (!nextUrl || !isSafeNavigationUrl(nextUrl)) return false;
    if (typeof openSavedItemInNewTab === "function") {
        openSavedItemInNewTab("bookmark", bookmark.id, nextUrl);
    } else {
        window.open(nextUrl, "_blank");
    }
    return true;
}

async function openFolderBookmarksInNewTabs(folderId, localLinks) {
    if (!folderId) return 0;
    var allBm = await getAllBookmarksInFolder(folderId);
    if (!Array.isArray(allBm) || allBm.length === 0) return 0;

    var resolvedLocalLinks = localLinks;
    if (!resolvedLocalLinks && typeof getBookmarkLocalLinks === "function") {
        resolvedLocalLinks = await getBookmarkLocalLinks();
    }

    return openBookmarksInNewTabs(allBm, resolvedLocalLinks);
}

// === Lazy element lookups (no DOM access when this file loads) ===
function getBarItemsEl() {
    return document.getElementById("bookmark-bar-items");
}

function getBookmarkBtnEl() {
    return document.getElementById("bookmark-btn");
}

// === Delete with Undo ===
// Shows the page toast for a soft delete. The toast hands the handle's undo to us so that
// undo() resolving false ("already committed" or "deleted on another computer") is shown
// as a message instead of being treated as a success.
function showBarUndoToast(handle, text, afterChange) {
    var wrapped = {
        commit: function () { return handle.commit(); },
        isDone: function () { return typeof handle.isDone === "function" && handle.isDone(); },
        undo: async function () {
            var ok = false;
            try {
                ok = (await handle.undo()) !== false;
            } catch (err) {
                ok = false;
            }
            if (ok) {
                if (typeof afterChange === "function") await afterChange();
            } else {
                gToast({ text: "Couldn't undo. It was already removed.", icon: "trash" });
            }
            return ok;
        }
    };
    return gToast({ text: text, icon: "trash", handle: wrapped });
}

async function refreshBarAndPopup() {
    await renderBookmarkBar();
    if (typeof refreshBookmarkPopup === "function") refreshBookmarkPopup();
}

async function deleteBookmarkWithUndo(bm) {
    var handle = null;
    try {
        handle = await softDeleteBookmark(bm.id);
    } catch (err) {
        handle = null;
    }
    await refreshBarAndPopup();
    // null: it was already gone, nothing to undo.
    if (!handle) return;
    showBarUndoToast(handle, "Deleted " + (handle.label || bm.name), refreshBarAndPopup);
}

// === Right-click menus (gMenu, 240 wide, under the chip) ===
function restoreBarChipAfterMenu(chip) {
    if (!chip) return;
    if (chip.hasAttribute("aria-haspopup")) chip.setAttribute("aria-expanded", "false");
    else chip.removeAttribute("aria-expanded");
}

function showFolderContextMenu(chip, folder, allFolders, allBookmarks, localLinks) {
    var count = typeof countFolderBookmarks === "function"
        ? countFolderBookmarks(folder.id, allFolders, allBookmarks)
        : 0;
    var label = count === 0
        ? "No bookmarks to open"
        : (count === 1 ? "Open 1 in a new tab" : "Open all " + count + " in new tabs");
    gMenu({
        trigger: chip,
        anchorRect: chip.getBoundingClientRect(),
        width: 240,
        items: [{
            icon: "external-link",
            label: label,
            onSelect: function () {
                if (count > 0) openFolderBookmarksSnapshotInNewTabs(folder.id, allFolders, allBookmarks, localLinks);
            }
        }],
        onClose: function () { restoreBarChipAfterMenu(chip); }
    });
}

function showBookmarkContextMenu(chip, bm, localLinks) {
    gMenu({
        trigger: chip,
        anchorRect: chip.getBoundingClientRect(),
        width: 240,
        items: [
            {
                icon: "external-link",
                label: "Open in new tab",
                onSelect: function () { openBookmarkInNewTab(bm, localLinks); }
            },
            {
                icon: "pencil",
                label: "Edit",
                onSelect: function () {
                    if (typeof openBookmarkPopup === "function") {
                        openBookmarkPopup({ mode: "edit", id: bm.id, trigger: getBookmarkBtnEl() });
                    }
                }
            },
            {
                icon: "trash-2",
                label: "Delete",
                danger: true,
                separatorBefore: true,
                onSelect: function () { deleteBookmarkWithUndo(bm); }
            }
        ],
        onClose: function () { restoreBarChipAfterMenu(chip); }
    });
}

// === Bar drag reorder ===
var dragIndicator = null;
var currentDragType = null;

function getDragIndicator() {
    if (!dragIndicator) {
        dragIndicator = document.createElement("div");
        dragIndicator.className = "bm-drag-indicator";
        document.body.appendChild(dragIndicator);
    }
    return dragIndicator;
}

function hideDragIndicator() {
    if (dragIndicator) dragIndicator.style.display = "none";
}

// The 3 x 24 line sits on the edge of the target chip, centred on its height.
function showDragIndicator(rect, atStart) {
    var ind = getDragIndicator();
    ind.style.display = "block";
    ind.style.position = "fixed";
    ind.style.top = (rect.top + (rect.height - 24) / 2) + "px";
    if (atStart) {
        ind.style.left = (rect.left - 2) + "px";
    } else {
        ind.style.left = (rect.right - 2) + "px";
    }
}

function clearBarDragMarks(item) {
    item.classList.remove("drag-over", "drag-insert-before", "drag-insert-after");
}

function wireBarDragReorder(item, type, idx) {
    item.addEventListener("dragstart", function (e) {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", type + ":" + idx);
        currentDragType = type;
        // The lifted look goes into the drag image; the faded "in place" look is added a
        // moment later so the image itself is not faded.
        item.classList.add("is-lifting");
        setTimeout(function () {
            item.classList.remove("is-lifting");
            item.classList.add("dragging");
        }, 0);
    });

    item.addEventListener("dragend", function () {
        item.classList.remove("dragging", "is-lifting");
        currentDragType = null;
        hideDragIndicator();
        var container = getBarItemsEl();
        var all = container ? container.querySelectorAll(".bookmark-bar-item") : [];
        for (var i = 0; i < all.length; i++) {
            clearBarDragMarks(all[i]);
            all[i]._dragCounter = 0;
        }
    });

    item.addEventListener("dragover", function (e) {
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        if (currentDragType !== type || item.classList.contains("dragging")) {
            hideDragIndicator();
            return;
        }

        var rect = item.getBoundingClientRect();
        var relX = e.clientX - rect.left;
        var pct = relX / rect.width;

        clearBarDragMarks(item);

        if (pct < 0.25) {
            // Insert before
            item.classList.add("drag-insert-before");
            showDragIndicator(rect, true);
        } else if (pct > 0.75) {
            // Insert after
            item.classList.add("drag-insert-after");
            showDragIndicator(rect, false);
        } else {
            // Swap: highlight the item
            hideDragIndicator();
            item.classList.add("drag-over");
        }
    });

    item.addEventListener("dragenter", function (e) {
        e.preventDefault();
        if (currentDragType !== type) return;
        item._dragCounter = (item._dragCounter || 0) + 1;
    });

    item.addEventListener("dragleave", function () {
        item._dragCounter = (item._dragCounter || 0) - 1;
        if (item._dragCounter <= 0) {
            clearBarDragMarks(item);
            hideDragIndicator();
        }
    });

    item.addEventListener("drop", async function (e) {
        e.preventDefault();
        e.stopPropagation();
        item._dragCounter = 0;
        clearBarDragMarks(item);
        hideDragIndicator();
        if (typeof closeBarMenu === "function") closeBarMenu();

        var data = e.dataTransfer.getData("text/plain").split(":");
        var fromType = data[0];
        var fromIdx = parseInt(data[1], 10);
        if (isNaN(fromIdx) || fromType !== type) return;

        var rect = item.getBoundingClientRect();
        var relX = e.clientX - rect.left;
        var pct = relX / rect.width;

        // idx is this chip's position among the root folders (or root bookmarks).
        var toIdx = idx;

        var mode = "swap";
        if (pct < 0.25) {
            mode = "insert";
        } else if (pct > 0.75) {
            mode = "insert";
            toIdx = toIdx + 1;
        }

        if (fromIdx !== toIdx) {
            if (type === "folder") {
                await reorderRootFolders(fromIdx, toIdx, mode);
            } else {
                await reorderRootBookmarks(fromIdx, toIdx, mode);
            }
        }

        await renderBookmarkBar();
    });
}

async function reorderRootFolders(fromIdx, toIdx, mode) {
    await updateFolders(function (folders) {
        if (typeof reorderScopedItems === "function") {
            reorderScopedItems(folders, "parentId", null, fromIdx, toIdx, mode);
            normalizeScopedItems(folders, "parentId", null);
        }
    });
}

async function reorderRootBookmarks(fromIdx, toIdx, mode) {
    await updateBookmarks(function (all) {
        if (typeof reorderScopedItems === "function") {
            reorderScopedItems(all, "folderId", null, fromIdx, toIdx, mode);
            normalizeScopedItems(all, "folderId", null);
        }
    });
}
