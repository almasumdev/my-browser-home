// === Live favicon refresh: try to upgrade icons from cached real favicons ===
// Every bookmark favicon on the page (bar, menus, popup, panel rows) carries
// data-bm-id, data-favicon-kind="bookmark" and data-bm-url.
var BOOKMARK_FAVICON_SELECTOR = 'img[data-favicon-kind="bookmark"][data-bm-id]';

function refreshAllFaviconsFromCache() {
    var imgs = document.querySelectorAll(BOOKMARK_FAVICON_SELECTOR);
    for (var i = 0; i < imgs.length; i++) {
        var url = imgs[i].dataset.bmUrl;
        if (url) refreshFaviconFromCache(imgs[i], url);
    }
}

async function refreshRenderedBookmarkIcons() {
    var bookmarks = await getBookmarksCached();
    if (!Array.isArray(bookmarks)) return;

    var localLinks = await getBookmarkLocalLinks();
    var byId = {};
    for (var i = 0; i < bookmarks.length; i++) {
        if (bookmarks[i] && bookmarks[i].id) byId[bookmarks[i].id] = bookmarks[i];
    }

    var imgs = document.querySelectorAll(BOOKMARK_FAVICON_SELECTOR);
    for (var j = 0; j < imgs.length; j++) {
        var bookmark = byId[imgs[j].dataset.bmId || ""];
        if (!bookmark) continue;

        var url = typeof getResolvedItemUrl === "function"
            ? getResolvedItemUrl(bookmark, localLinks)
            : bookmark.url;
        if (!url) continue;

        imgs[j].dataset.bmUrl = url;
        setFaviconWithFallback(imgs[j], url);
    }
}

window.addEventListener("syncitemmetaupdated", async function (event) {
    var detail = event && event.detail ? event.detail : null;
    if (detail && Array.isArray(detail.metadataOnlyKeys) && detail.metadataOnlyKeys.indexOf("bookmarks") === -1) {
        return;
    }

    await refreshRenderedBookmarkIcons();
    refreshAllFaviconsFromCache();
    await backfillBookmarkFaviconsFromCache();
});

window.addEventListener(ITEM_FAVICON_CHANGED_EVENT, function () {
    refreshAllFaviconsFromCache();
});

chrome.storage.onChanged.addListener(function (changes, areaName) {
    if (areaName !== "local") return;
    if (typeof BOOKMARK_LOCAL_LINKS_STORAGE_KEY !== "undefined" && changes[BOOKMARK_LOCAL_LINKS_STORAGE_KEY]) {
        (async function () {
            await renderBookmarkBar();
            if (typeof refreshBookmarkPopup === "function") refreshBookmarkPopup();
            refreshAllFaviconsFromCache();
            await backfillBookmarkFaviconsFromCache();
        })();
        return;
    }
    if (!changes[ITEM_FAVICON_STORE_STORAGE_KEY]) return;
    refreshAllFaviconsFromCache();
});

// === Fit: recalculate when the window or the bar changes size, and when fonts arrive ===
var _barFitTimer = null;
function scheduleBookmarkBarFit() {
    clearTimeout(_barFitTimer);
    _barFitTimer = setTimeout(function () { layoutBookmarkBar(false); }, 100);
}

window.addEventListener("resize", scheduleBookmarkBarFit);
// The sync and account buttons fill in after load and change how much room the chips have.
if (typeof ResizeObserver === "function") {
    var barItemsEl = getBarItemsEl();
    if (barItemsEl) new ResizeObserver(scheduleBookmarkBarFit).observe(barItemsEl);
}
if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(function () { layoutBookmarkBar(true); });
}

// === Init ===
window.addEventListener("syncdataloaded", async function (event) {
    var detail = event && event.detail ? event.detail : null;
    if (detail && Array.isArray(detail.structuralKeys)) {
        var touchesBookmarks = detail.structuralKeys.indexOf("bookmarks") !== -1;
        var touchesFolders = detail.structuralKeys.indexOf("bookmarkFolders") !== -1;
        if (!touchesBookmarks && !touchesFolders) return;
    }

    await repairBookmarkHierarchy();
    await renderBookmarkBar();
    if (typeof refreshBookmarkPopup === "function") refreshBookmarkPopup();
    refreshAllFaviconsFromCache();
    await backfillBookmarkFaviconsFromCache();
});

(async function initBookmarks() {
    await renderBookmarkBar({ useCachedData: true });
    refreshAllFaviconsFromCache();

    if (typeof waitForSyncReady === "function") await waitForSyncReady();
    await repairBookmarkHierarchy();
    await renderBookmarkBar();
    refreshAllFaviconsFromCache();
    await backfillBookmarkFaviconsFromCache();
})();
