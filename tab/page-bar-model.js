/*
 * What the bar on web pages gets to see of the bookmarks. Service worker only.
 * Needs utils.js, sync-auth.js, bookmarks-store.js and favicon-core.js loaded first.
 *
 * raw is { bookmarks, folders, localLinks }, as stored. The model has ids, names and letter icons
 * only. It never has a url, host, localUrl, orderKey or updatedAt: the content script runs inside
 * web pages (a host would show where a private or intranet bookmark points) and opening is done by
 * the service worker from an id.
 */

var PAGE_BAR_MAX_BOOKMARKS = 5000;
var PAGE_BAR_MAX_FOLDERS = 1000;
var PAGE_BAR_MAX_NAME = 200;
var PAGE_BAR_MAX_OPEN_ALL = 100;

function pageBarList(value) {
  return Array.isArray(value) ? value : [];
}

function pageBarId(item) {
  if (!item) return "";
  if (typeof item.id === "string") return item.id;
  return typeof item.id === "number" ? String(item.id) : "";
}

function pageBarName(value) {
  return typeof value === "string" ? value.trim().slice(0, PAGE_BAR_MAX_NAME) : "";
}

// A copy sorted the way the bar sorts (compareBookmarkSyncItems), without nulls.
function pageBarSorted(items) {
  var copy = [];
  for (var i = 0; i < items.length; i++) {
    if (items[i] && typeof items[i] === "object") copy.push(items[i]);
  }
  copy.sort(compareBookmarkSyncItems);
  return copy;
}

// The link a bookmark opens (a local override wins), or "" when it is missing or not safe to open.
function pageBarSafeUrl(bookmark, localLinks) {
  var url = getResolvedItemUrl(bookmark, localLinks);
  return typeof url === "string" && url && isSafeNavigationUrl(url) ? url : "";
}

function buildPageBarModel(raw) {
  raw = raw || {};
  var localLinks = normalizeLocalLinkMap(raw.localLinks);
  var folderItems = pageBarSorted(pageBarList(raw.folders));
  var bookmarkItems = pageBarSorted(pageBarList(raw.bookmarks));

  var folders = [];
  var seenFolders = {};
  var i;
  for (i = 0; i < folderItems.length && folders.length < PAGE_BAR_MAX_FOLDERS; i++) {
    var folderId = pageBarId(folderItems[i]);
    var folderName = pageBarName(folderItems[i].name);
    if (!folderId || !folderName || seenFolders[folderId]) continue;
    seenFolders[folderId] = true;
    folders.push({
      id: folderId,
      name: folderName,
      parentId: pageBarId({ id: folderItems[i].parentId }) || null,
      count: 0
    });
  }

  var bookmarks = [];
  var seenBookmarks = {};
  var counted = [];
  for (i = 0; i < bookmarkItems.length && bookmarks.length < PAGE_BAR_MAX_BOOKMARKS; i++) {
    var item = bookmarkItems[i];
    var id = pageBarId(item);
    if (!id || seenBookmarks[id]) continue;
    var url = pageBarSafeUrl(item, localLinks);
    if (!url) continue;
    seenBookmarks[id] = true;
    var name = pageBarName(item.name) || getFullDomain(url);
    var folderRef = pageBarId({ id: item.folderId }) || null;
    bookmarks.push({
      id: id,
      name: name,
      folderId: folderRef,
      fallback: buildLetterFavicon(url, name, "square")
    });
    counted.push({ id: id, folderId: folderRef });
  }

  // Counts only what the bar can open, so "Open all N" matches the bookmarks it lists.
  for (i = 0; i < folders.length; i++) {
    folders[i].count = countFolderBookmarks(folders[i].id, folders, counted);
  }
  return { folders: folders, bookmarks: bookmarks };
}

// The link of one bookmark by id, or "" when it does not exist or is not safe.
// Reads the same sorted order as buildPageBarModel, so when two bookmarks share an id the one the bar
// shows (the first sorted one with a safe link) is the one that opens.
function resolvePageBarBookmarkUrl(id, raw) {
  if (typeof id !== "string" || !id || !raw) return "";
  var localLinks = normalizeLocalLinkMap(raw.localLinks);
  var all = pageBarList(raw.bookmarks);
  var matches = [];
  for (var m = 0; m < all.length; m++) {
    if (all[m] && typeof all[m] === "object" && pageBarId(all[m]) === id) matches.push(all[m]);
  }
  // Sorting only the matches gives the same order as sorting everything.
  var list = pageBarSorted(matches);
  for (var i = 0; i < list.length; i++) {
    var url = pageBarSafeUrl(list[i], localLinks);
    if (url) return url;
  }
  return "";
}

// The safe links of every bookmark in a folder and its subfolders, at most PAGE_BAR_MAX_OPEN_ALL.
// Order follows the menu: a folder's own bookmarks first, then its subfolders, each sorted.
function pageBarFolderOpenList(folderId, raw) {
  if (typeof folderId !== "string" || !folderId || !raw) return [];
  var localLinks = normalizeLocalLinkMap(raw.localLinks);
  var folders = pageBarSorted(pageBarList(raw.folders));
  var bookmarks = pageBarSorted(pageBarList(raw.bookmarks));
  var known = false;
  for (var f = 0; f < folders.length; f++) {
    if (pageBarId(folders[f]) === folderId) { known = true; break; }
  }
  if (!known) return [];

  // collectFolderSubtreeIds guards against loops in the folder tree.
  var inTree = {};
  var treeIds = collectFolderSubtreeIds(folderId, folders);
  for (var t = 0; t < treeIds.length; t++) inTree[treeIds[t]] = true;

  var urls = [];
  var queue = [folderId];
  var visited = {};
  while (queue.length > 0 && urls.length < PAGE_BAR_MAX_OPEN_ALL) {
    var current = queue.shift();
    if (visited[current] || !inTree[current]) continue;
    visited[current] = true;
    var b;
    for (b = 0; b < bookmarks.length && urls.length < PAGE_BAR_MAX_OPEN_ALL; b++) {
      if (pageBarId({ id: bookmarks[b].folderId }) !== current) continue;
      var url = pageBarSafeUrl(bookmarks[b], localLinks);
      if (url) urls.push(url);
    }
    for (f = 0; f < folders.length; f++) {
      if (pageBarId({ id: folders[f].parentId }) === current) queue.push(pageBarId(folders[f]));
    }
  }
  return urls;
}
