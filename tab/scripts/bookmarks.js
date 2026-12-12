// Favicon backfill for saved bookmarks (the bar and popup draw from the same cache).
async function backfillBookmarkFaviconsFromCache() {
    if (typeof captureMissingSavedItemFavicons !== "function") return false;
    return (await captureMissingSavedItemFavicons("bookmark")) > 0;
}
