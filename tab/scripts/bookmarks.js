var bookmarkBarItems = document.getElementById("bookmark-bar-items");
var bookmarkBtn = document.getElementById("bookmark-btn");
var bookmarkDropdown = document.getElementById("bookmark-dropdown");
var bookmarkDropdownContent = document.getElementById("bookmark-dropdown-content");

var editingBookmarkId = null;
var currentFolderId = null;
var folderPath = [];
var showAddForms = false;
var activeSubmenu = null;
var barFolderOpenId = null;

// === Bar rendering ===
async function backfillBookmarkFaviconsFromCache() {
    if (typeof captureMissingSavedItemFavicons !== "function") return false;
    return (await captureMissingSavedItemFavicons("bookmark")) > 0;
}
