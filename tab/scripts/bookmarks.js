var bookmarkBarItems = document.getElementById("bookmark-bar-items");
var bookmarkBtn = document.getElementById("bookmark-btn");

// === Bar rendering ===
async function backfillBookmarkFaviconsFromCache() {
    if (typeof captureMissingSavedItemFavicons !== "function") return false;
    return (await captureMissingSavedItemFavicons("bookmark")) > 0;
}
