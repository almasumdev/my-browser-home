// Bookmarks bar: chips, fit, the "N more" menu and the folder menus.
// Menus open through gOpenSurface (glass/glass-ui.js). Right-click menus, deletes with
// Undo and drag reorder live in bookmarks-bar-interactions.js.

var BAR_MENU_WIDTH = 280;

var _barData = { folders: [], bookmarks: [], localLinks: {} };
var _barRoot = { folders: [], bookmarks: [] };       // root items, sorted
var _barOverflow = { folders: [], bookmarks: [] };   // root items that sit behind "N more"
var _barChips = null;                                  // elements built by the last render
var _barVersion = 0;
var _barLayoutKey = "";
var _barRenderSeq = 0;
var _barMenu = null;

function findBarFolder(id) {
    if (!id) return null;
    for (var i = 0; i < _barData.folders.length; i++) {
        if (_barData.folders[i] && _barData.folders[i].id === id) return _barData.folders[i];
    }
    return null;
}

function listBarChildren(folderId) {
    var scope = folderId || null;
    var childFolders = [];
    var childBookmarks = [];
    var i;
    for (i = 0; i < _barData.folders.length; i++) {
        var f = _barData.folders[i];
        if (f && (f.parentId || null) === scope) childFolders.push(f);
    }
    for (i = 0; i < _barData.bookmarks.length; i++) {
        var b = _barData.bookmarks[i];
        if (b && (b.folderId || null) === scope) childBookmarks.push(b);
    }
    childFolders.sort(compareBookmarkSyncItems);
    childBookmarks.sort(compareBookmarkSyncItems);
    return { folders: childFolders, bookmarks: childBookmarks };
}

function barResolveUrl(bm, localLinks) {
    var url = typeof getResolvedItemUrl === "function" ? getResolvedItemUrl(bm, localLinks) : bm.url;
    return url || bm.url || "";
}

function barPreventMiddleDown(e) {
    if (e.button === 1) e.preventDefault();
}

// === Render ===
async function renderBookmarkBar(options) {
    options = options || {};
    var seq = ++_barRenderSeq;
    var readBookmarks = options.useCachedData ? getBookmarksCached : getBookmarks;
    var readFolders = options.useCachedData ? getFoldersCached : getFolders;

    var bookmarks = await readBookmarks();
    if (!Array.isArray(bookmarks)) bookmarks = [];
    var folders = await readFolders();
    if (!Array.isArray(folders)) folders = [];
    var localLinks = await getBookmarkLocalLinks();

    // A newer render started while we were reading. It will paint.
    if (seq !== _barRenderSeq) return;
    var container = getBarItemsEl();
    if (!container) return;

    _barData = { folders: folders, bookmarks: bookmarks, localLinks: localLinks || {} };

    var rootFolders = [];
    var rootBookmarks = [];
    for (var i = 0; i < folders.length; i++) {
        if (folders[i] && (folders[i].parentId || null) === null) rootFolders.push(folders[i]);
    }
    for (var j = 0; j < bookmarks.length; j++) {
        if (bookmarks[j] && (bookmarks[j].folderId || null) === null) rootBookmarks.push(bookmarks[j]);
    }
    rootFolders.sort(compareBookmarkSyncItems);
    rootBookmarks.sort(compareBookmarkSyncItems);
    _barRoot = { folders: rootFolders, bookmarks: rootBookmarks };

    _barVersion++;
    _barChips = buildBarChips();
    layoutBookmarkBar(true);

    // Upgrade bar favicons from the cache (and persist for sync)
    setTimeout(function () {
        if (typeof refreshAllFaviconsFromCache === "function") refreshAllFaviconsFromCache();
    }, 100);
}

function buildBarChips() {
    var chips = { folders: [], bookmarks: [], sep: null, more: null, empty: null };
    if (_barRoot.folders.length === 0 && _barRoot.bookmarks.length === 0) {
        chips.empty = buildBarEmpty();
        return chips;
    }
    for (var f = 0; f < _barRoot.folders.length; f++) {
        chips.folders.push(buildBarFolderChip(_barRoot.folders[f], f));
    }
    for (var b = 0; b < _barRoot.bookmarks.length; b++) {
        chips.bookmarks.push(buildBarBookmarkChip(_barRoot.bookmarks[b], b));
    }
    chips.sep = document.createElement("span");
    chips.sep.className = "g-bar-divider bar-sep";
    chips.sep.setAttribute("aria-hidden", "true");
    chips.more = buildBarMoreChip();
    return chips;
}

function buildBarEmpty() {
    var wrap = document.createElement("div");
    wrap.className = "bar-empty";
    wrap.appendChild(gEl("span", "bar-empty-text", "Your bookmarks show up here."));
    var add = gButton({ kind: "quiet", label: "Add bookmark", icon: "plus", small: true });
    add.addEventListener("click", function () {
        if (typeof openBookmarkPopup === "function") {
            openBookmarkPopup({ mode: "add", trigger: getBookmarkBtnEl() });
        }
    });
    wrap.appendChild(add);
    return wrap;
}

function buildBarFolderChip(folder, idx) {
    var chip = document.createElement("button");
    chip.type = "button";
    chip.className = "bookmark-bar-item bar-chip bm-bar-folder";
    chip.draggable = true;
    chip.dataset.folderId = folder.id;
    chip.dataset.folderIdx = idx;
    chip.title = folder.name;
    chip.setAttribute("aria-label", folder.name);
    chip.setAttribute("aria-haspopup", "menu");
    chip.setAttribute("aria-expanded", "false");

    var glyph = gIcon("folder", 18);
    glyph.classList.add("bar-chip-glyph");
    var label = gEl("span", "bar-chip-label", folder.name);
    var chev = gIcon("chevron-down", 14);
    chev.classList.add("bar-chip-chev");
    chip.appendChild(glyph);
    chip.appendChild(label);
    chip.appendChild(chev);

    chip.addEventListener("mousedown", barPreventMiddleDown);

    chip.addEventListener("click", function (e) {
        e.preventDefault();
        e.stopPropagation();
        if (chip.classList.contains("dragging")) return;
        openBarMenu({ type: "folder", id: folder.id }, chip);
    });

    chip.addEventListener("auxclick", function (e) {
        if (e.button !== 1 || chip.classList.contains("dragging")) return;
        e.preventDefault();
        e.stopPropagation();
        closeBarMenu();
        openFolderBookmarksSnapshotInNewTabs(folder.id, _barData.folders, _barData.bookmarks, _barData.localLinks);
    });

    chip.addEventListener("contextmenu", function (e) {
        e.preventDefault();
        e.stopPropagation();
        showFolderContextMenu(chip, folder, _barData.folders, _barData.bookmarks, _barData.localLinks);
    });

    wireBarDragReorder(chip, "folder", idx);
    return chip;
}

function buildBarBookmarkChip(bm, idx) {
    var localLinks = _barData.localLinks;
    var url = barResolveUrl(bm, localLinks);
    var chip = document.createElement("button");
    chip.type = "button";
    chip.className = "bookmark-bar-item bar-chip bm-bar-bookmark";
    chip.draggable = true;
    chip.dataset.bmIdx = idx;
    chip.dataset.bmId = bm.id;
    chip.title = bm.name;
    chip.setAttribute("aria-label", bm.name);

    var favicon = document.createElement("img");
    favicon.className = "bar-chip-fav bm-favicon";
    favicon.draggable = false;
    favicon.alt = "";
    favicon.dataset.bmId = bm.id;
    favicon.dataset.faviconKind = "bookmark";
    favicon.dataset.bmUrl = url;
    setFaviconWithFallback(favicon, url);

    chip.appendChild(favicon);
    chip.appendChild(gEl("span", "bar-chip-label", bm.name));

    chip.addEventListener("mousedown", barPreventMiddleDown);

    chip.addEventListener("click", function () {
        if (chip.classList.contains("dragging")) return;
        if (typeof openSavedItemInCurrentTab === "function") {
            openSavedItemInCurrentTab("bookmark", bm.id, url);
        } else if (isSafeNavigationUrl(url)) {
            window.location.href = url;
        }
    });

    chip.addEventListener("auxclick", function (e) {
        if (e.button !== 1 || chip.classList.contains("dragging")) return;
        e.preventDefault();
        e.stopPropagation();
        openBookmarkInNewTab(bm, _barData.localLinks);
    });

    chip.addEventListener("contextmenu", function (e) {
        e.preventDefault();
        e.stopPropagation();
        showBookmarkContextMenu(chip, bm, _barData.localLinks);
    });

    wireBarDragReorder(chip, "bookmark", idx);
    return chip;
}

function buildBarMoreChip() {
    var chip = document.createElement("button");
    chip.type = "button";
    chip.className = "bar-chip bar-more";
    chip.setAttribute("aria-haspopup", "menu");
    chip.setAttribute("aria-expanded", "false");
    chip.appendChild(gEl("span", "bar-chip-label", "0 more"));
    var chev = gIcon("chevron-down", 14);
    chev.classList.add("bar-chip-chev");
    chip.appendChild(chev);
    chip.addEventListener("click", function (e) {
        e.preventDefault();
        e.stopPropagation();
        openBarMenu({ type: "more" }, chip);
    });
    return chip;
}

// === Fit ===
// Folders first, then as many bookmarks as fit, then "N more". The visible chips are always a
// prefix of [folders..., bookmarks...], so a chip's data index is its real position.
function layoutBookmarkBar(force) {
    var container = getBarItemsEl();
    var chips = _barChips;
    if (!container || !chips) return;

    if (chips.empty) {
        if (container.firstChild !== chips.empty || container.childNodes.length !== 1) {
            container.replaceChildren(chips.empty);
        }
        _barOverflow = { folders: [], bookmarks: [] };
        reconcileBarMenu();
        return;
    }

    var cs = getComputedStyle(container);
    var avail = container.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
    var key = avail + "|" + window.innerWidth + "|" + _barVersion;
    if (!force && key === _barLayoutKey) return;
    _barLayoutKey = key;

    var active = document.activeElement;
    var activeChip = active && container.contains(active) ? active : null;

    var all = chips.folders.concat(chips.bookmarks);
    var folderCount = chips.folders.length;
    var n = all.length;

    // Put everything in, measure, then take out what does not fit.
    container.replaceChildren();
    var i;
    for (i = 0; i < chips.folders.length; i++) container.appendChild(chips.folders[i]);
    if (folderCount > 0 && chips.bookmarks.length > 0) container.appendChild(chips.sep);
    for (i = 0; i < chips.bookmarks.length; i++) container.appendChild(chips.bookmarks[i]);
    chips.more.querySelector(".bar-chip-label").textContent = n + " more";
    container.appendChild(chips.more);

    // The bar is hidden at 600px and below. Keep every chip in place for when it comes back.
    if (avail <= 0) {
        _barOverflow = { folders: [], bookmarks: [] };
        reconcileBarMenu();
        return;
    }

    var gap = parseFloat(cs.columnGap) || parseFloat(cs.gap) || 0;
    var widths = [];
    for (i = 0; i < n; i++) widths.push(all[i].offsetWidth);
    var moreW = chips.more.offsetWidth;
    var sepOuter = 0;
    if (chips.sep.parentNode) {
        var sepStyle = getComputedStyle(chips.sep);
        sepOuter = chips.sep.offsetWidth + (parseFloat(sepStyle.marginLeft) || 0) + (parseFloat(sepStyle.marginRight) || 0);
    }

    var best = 0;
    for (var k = n; k >= 0; k--) {
        var total = 0;
        var count = 0;
        for (var m = 0; m < k; m++) {
            total += widths[m];
            count++;
        }
        if (folderCount > 0 && k > folderCount && chips.sep.parentNode) {
            total += sepOuter;
            count++;
        }
        if (k < n) {
            total += moreW;
            count++;
        }
        if (count > 1) total += (count - 1) * gap;
        if (total <= avail) {
            best = k;
            break;
        }
    }

    for (i = best; i < n; i++) all[i].remove();
    if (!(folderCount > 0 && best > folderCount)) chips.sep.remove();
    if (best >= n) {
        chips.more.remove();
    } else {
        chips.more.querySelector(".bar-chip-label").textContent = (n - best) + " more";
    }

    _barOverflow = {
        folders: _barRoot.folders.slice(Math.min(best, folderCount)),
        bookmarks: _barRoot.bookmarks.slice(best > folderCount ? best - folderCount : 0)
    };

    if (activeChip && activeChip.isConnected) activeChip.focus({ preventScroll: true });
    reconcileBarMenu();
}

// === Folder and More menus ===
function getBarChipForFolder(folderId) {
    if (!_barChips) return null;
    for (var i = 0; i < _barChips.folders.length; i++) {
        var chip = _barChips.folders[i];
        if (chip.dataset.folderId === folderId && chip.isConnected) return chip;
    }
    return null;
}

function closeBarMenu() {
    var s = typeof gCurrentSurface === "function" ? gCurrentSurface() : null;
    if (_barMenu && s && s.el === _barMenu.el) gCloseSurface("api");
    else _barMenu = null;
}

// root: {type:'folder', id} for a folder chip, {type:'more'} for the "N more" chip.
function openBarMenu(root, trigger) {
    var menu = {
        type: root.type,
        rootId: root.id || null,
        path: root.type === "folder" ? [root.id] : [],
        trigger: trigger,
        el: gEl("div", "g-menu glass bar-menu"),
        scroll: null,
        openedAt: Date.now()
    };
    menu.el.setAttribute("role", "menu");
    _barMenu = menu;
    if (!renderBarMenuContent(menu)) {
        _barMenu = null;
        return;
    }

    menu.el.addEventListener("keydown", function (e) {
        if (e.key === "ArrowLeft" && barMenuCanGoBack(menu)) {
            e.preventDefault();
            e.stopPropagation();
            barMenuGoBack(menu);
        } else if (e.key === "ArrowRight") {
            var a = document.activeElement;
            if (a && a.classList && a.classList.contains("bar-menu-folder")) {
                e.preventDefault();
                e.stopPropagation();
                a.click();
            }
        }
    });

    gOpenSurface(menu.el, {
        trigger: trigger,
        kind: "menu",
        align: root.type === "more" ? "end" : "start",
        width: BAR_MENU_WIDTH,
        onClose: function () {
            if (_barMenu === menu) _barMenu = null;
        }
    });
    requestAnimationFrame(function () { updateBarMenuFade(menu.scroll); });
}

// gPlace measures the menu while it is still scaling in (0.98), so wait for the animation
// to finish before re-placing a menu that was just opened.
function refreshBarMenuPlacement(menu) {
    var wait = 240 - (Date.now() - menu.openedAt);
    if (wait <= 0) {
        gRefreshSurface();
        return;
    }
    setTimeout(function () {
        var s = typeof gCurrentSurface === "function" ? gCurrentSurface() : null;
        if (s && s.el === menu.el) gRefreshSurface();
    }, wait);
}

function barMenuCanGoBack(menu) {
    return menu.path.length > (menu.type === "folder" ? 1 : 0);
}

function barMenuGoBack(menu) {
    if (!barMenuCanGoBack(menu)) return;
    menu.path.pop();
    finishBarMenuNavigation(menu);
}

function finishBarMenuNavigation(menu) {
    if (!renderBarMenuContent(menu)) {
        gCloseSurface("outside");
        return;
    }
    refreshBarMenuPlacement(menu);
    var first = menu.el.querySelector('[role="menuitem"]') || menu.el.querySelector("button");
    if (first) first.focus({ preventScroll: true });
    requestAnimationFrame(function () { updateBarMenuFade(menu.scroll); });
}

function updateBarMenuFade(scroll) {
    if (!scroll || !scroll.isConnected) return;
    scroll.classList.toggle("bar-fade", scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight > 2);
}

// Fills the menu from the current data. When the folder being viewed (or one of its
// ancestors) is gone, the view moves up to the nearest folder that still exists.
// Returns false when nothing is left to show (the root folder was deleted, or no overflow).
function renderBarMenuContent(menu) {
    var path = [];
    for (var p = 0; p < menu.path.length; p++) {
        var step = findBarFolder(menu.path[p]);
        if (!step) break;
        if (p > 0 && (step.parentId || null) !== path[p - 1]) break;
        path.push(menu.path[p]);
    }
    menu.path = path;
    if (menu.type === "folder" && path.length === 0) return false;

    var current = path.length ? findBarFolder(path[path.length - 1]) : null;
    var kids;
    if (current) {
        kids = listBarChildren(current.id);
    } else {
        kids = _barOverflow;
        if (kids.folders.length === 0 && kids.bookmarks.length === 0) return false;
    }

    var el = menu.el;
    var parts = [];

    if (current) {
        var head = gEl("div", "g-menu-head bar-menu-head");
        if (barMenuCanGoBack(menu)) {
            var back = gButton({ icon: "chevron-left", ariaLabel: "Back", small: true });
            back.addEventListener("click", function () { barMenuGoBack(menu); });
            head.appendChild(back);
        }
        var title = gEl("span", "bar-menu-title", current.name);
        title.title = current.name;
        head.appendChild(title);
        var total = countFolderBookmarks(current.id, _barData.folders, _barData.bookmarks);
        if (total > 0) {
            var openAll = gButton({ kind: "quiet", label: "Open all " + total, icon: "external-link", small: true });
            openAll.addEventListener("click", function () {
                gCloseSurface("select");
                openFolderBookmarksSnapshotInNewTabs(current.id, _barData.folders, _barData.bookmarks, _barData.localLinks);
            });
            head.appendChild(openAll);
        }
        parts.push(head);
        var sep = gEl("div", "g-sep");
        sep.setAttribute("role", "separator");
        parts.push(sep);
    }

    var scroll = gEl("div", "g-menu-scroll g-scroll bar-menu-scroll");
    if (kids.folders.length === 0 && kids.bookmarks.length === 0) {
        scroll.appendChild(gEl("p", "bar-menu-empty", "This folder is empty."));
    } else {
        for (var f = 0; f < kids.folders.length; f++) scroll.appendChild(buildBarMenuFolderItem(menu, kids.folders[f]));
        for (var b = 0; b < kids.bookmarks.length; b++) scroll.appendChild(buildBarMenuBookmarkItem(kids.bookmarks[b]));
    }
    scroll.addEventListener("scroll", function () { updateBarMenuFade(scroll); }, { passive: true });
    parts.push(scroll);
    menu.scroll = scroll;

    el.setAttribute("aria-label", current ? current.name : "More bookmarks");
    el.replaceChildren.apply(el, parts);
    return true;
}

function buildBarMenuFolderItem(menu, folder) {
    var item = document.createElement("button");
    item.type = "button";
    item.className = "g-menu-item bar-menu-folder";
    item.setAttribute("role", "menuitem");
    var ico = gIcon("folder", 18);
    ico.classList.add("g-menu-ico", "bar-menu-folder-ico");
    item.appendChild(ico);
    item.appendChild(gEl("span", "g-menu-label", folder.name));
    var chev = gIcon("chevron-right", 16);
    chev.classList.add("g-menu-chev");
    item.appendChild(chev);

    item.addEventListener("mousedown", barPreventMiddleDown);
    item.addEventListener("click", function () {
        menu.path.push(folder.id);
        finishBarMenuNavigation(menu);
    });
    item.addEventListener("auxclick", function (e) {
        if (e.button !== 1) return;
        e.preventDefault();
        e.stopPropagation();
        gCloseSurface("select");
        openFolderBookmarksSnapshotInNewTabs(folder.id, _barData.folders, _barData.bookmarks, _barData.localLinks);
    });
    return item;
}

function buildBarMenuBookmarkItem(bm) {
    var url = barResolveUrl(bm, _barData.localLinks);
    var item = document.createElement("button");
    item.type = "button";
    item.className = "g-menu-item bar-menu-bookmark";
    item.setAttribute("role", "menuitem");
    item.dataset.bmId = bm.id;

    var favicon = document.createElement("img");
    favicon.className = "bar-menu-fav";
    favicon.draggable = false;
    favicon.alt = "";
    favicon.dataset.bmId = bm.id;
    favicon.dataset.faviconKind = "bookmark";
    favicon.dataset.bmUrl = url;
    setFaviconWithFallback(favicon, url);
    item.appendChild(favicon);
    item.appendChild(gEl("span", "g-menu-label", bm.name));
    item.title = bm.name;

    item.addEventListener("mousedown", barPreventMiddleDown);
    item.addEventListener("click", function () {
        gCloseSurface("select");
        if (typeof openSavedItemInCurrentTab === "function") {
            openSavedItemInCurrentTab("bookmark", bm.id, url);
        } else if (isSafeNavigationUrl(url)) {
            window.location.href = url;
        }
    });
    item.addEventListener("auxclick", function (e) {
        if (e.button !== 1) return;
        e.preventDefault();
        e.stopPropagation();
        openBookmarkInNewTab(bm, _barData.localLinks);
    });
    return item;
}

// After the bar is rebuilt or re-fitted: point the open menu at the chip that now exists,
// and refresh its content (this is where a folder deleted on another computer moves the
// view up to the nearest folder that is still there).
function reconcileBarMenu() {
    var menu = _barMenu;
    if (!menu) return;
    var s = typeof gCurrentSurface === "function" ? gCurrentSurface() : null;
    if (!s || s.el !== menu.el) {
        _barMenu = null;
        return;
    }

    var trigger = null;
    if (menu.type === "folder") {
        if (!findBarFolder(menu.rootId)) {
            gCloseSurface("outside");
            return;
        }
        trigger = getBarChipForFolder(menu.rootId) || (_barChips && _barChips.more && _barChips.more.isConnected ? _barChips.more : null);
    } else {
        trigger = _barChips && _barChips.more && _barChips.more.isConnected ? _barChips.more : null;
    }
    if (!trigger) {
        gCloseSurface("outside");
        return;
    }

    if (trigger !== menu.trigger) {
        if (menu.trigger) menu.trigger.setAttribute("aria-expanded", "false");
        menu.trigger = trigger;
        s.trigger = trigger;
        trigger.setAttribute("aria-expanded", "true");
    }

    var hadFocusInside = menu.el.contains(document.activeElement);
    var scrollTop = menu.scroll ? menu.scroll.scrollTop : 0;
    var pathBefore = menu.path.join("/");
    if (!renderBarMenuContent(menu)) {
        gCloseSurface("outside");
        return;
    }
    refreshBarMenuPlacement(menu);
    if (menu.scroll && menu.path.join("/") === pathBefore) menu.scroll.scrollTop = scrollTop;
    if (hadFocusInside && !menu.el.contains(document.activeElement)) {
        var first = menu.el.querySelector('[role="menuitem"]') || menu.el.querySelector("button");
        if (first) first.focus({ preventScroll: true });
    }
    requestAnimationFrame(function () { updateBarMenuFade(menu.scroll); });
}
