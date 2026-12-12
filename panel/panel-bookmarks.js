/*
 * Side panel, Bookmarks tab. Needs glass-ui.js, icons.js, bookmarks-store.js, bookmark-views.js, favicon-page.js
 * and utils.js. Builds #panel-bookmarks the first time the tab is shown:
 *   - a "This page" card (save the active tab, or paste a link when the tab has no usable address),
 *   - a search field, with results across every folder,
 *   - the bookmark browser (folders, rows, add and edit), hosted in the panel.
 * The active tab comes only from chrome.tabs.query, never from storage or a message. A click opens a bookmark in
 * the active tab through the service worker (openSavedItemInTab), Ctrl, Cmd or middle click in a new tab.
 * The tab refreshes on storage changes, on tab changes and when it becomes the shown tab.
 * panel.js loads after this file and fires 'paneltabchange'.
 */

var PANEL_BM_REFRESH_MS = 150;
var PANEL_BM_SEARCH_MS = 60;
var PANEL_BM_RESULT_LIMIT = 100;

var panelBm = {
  built: false,
  pane: null,
  page: null,
  pageSig: "",
  pageSeq: 0,
  pageMode: "save",
  searchBar: null,
  input: null,
  clearBtn: null,
  addBtn: null,
  results: null,
  resultsSeq: 0,
  list: null,
  browser: null,
  query: "",
  view: null,
  folderId: null,
  uid: 0,
  refreshTimer: null,
  tabTimer: null,
  searchTimer: null
};

document.addEventListener("paneltabchange", function (e) {
  if (!e.detail || e.detail.tab !== "bookmarks") return;
  if (!panelBm.built) buildPanelBookmarks();
  else panelBmRefreshAll();
});

function panelBmVisible() {
  var pane = document.getElementById("panel-bookmarks");
  return !!pane && !pane.hidden;
}

/* ===== Active tab ===== */

// {id, url, title} of the tab the user is looking at, or null. Asked fresh every time it is needed.
function panelBmQueryActiveTab() {
  return new Promise(function (resolve) {
    try {
      if (typeof chrome === "undefined" || !chrome.tabs || typeof chrome.tabs.query !== "function") { resolve(null); return; }
      chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
        void chrome.runtime.lastError;
        var tab = tabs && tabs[0];
        resolve(tab ? {
          id: tab.id,
          url: typeof tab.url === "string" ? tab.url : "",
          title: typeof tab.title === "string" ? tab.title : ""
        } : null);
      });
    } catch (e) {
      resolve(null);
    }
  });
}

// kind 'page' (a web page that can be saved), 'unsafe' (an address we do not save) or 'none' (no address at all).
function panelBmReadTab(tab) {
  if (!tab || !tab.url) return { kind: "none" };
  if (!/^https?:\/\//i.test(tab.url) || !isSafeNavigationUrl(tab.url)) return { kind: "unsafe" };
  var host = bvHostOf(tab.url);
  var title = String(tab.title || "").trim();
  if (!title || title === tab.url) title = bvNameFromUrl(tab.url) || host;
  return { kind: "page", url: tab.url, title: title.slice(0, 200), host: host };
}

/* ===== Build ===== */

function buildPanelBookmarks() {
  panelBm.built = true;
  var pane = document.getElementById("panel-bookmarks");
  panelBm.pane = pane;
  pane.textContent = "";

  panelBm.page = gEl("section", "glass pbm-card pbm-page");
  panelBm.page.setAttribute("aria-label", "This page");
  panelBm.page.appendChild(panelBmPageSkeleton());
  pane.appendChild(panelBm.page);

  pane.appendChild(panelBmBuildSearch());

  panelBm.results = gEl("section", "glass pbm-card pbm-results");
  panelBm.results.setAttribute("aria-label", "Search results");
  panelBm.results.hidden = true;
  pane.appendChild(panelBm.results);

  panelBm.list = gEl("section", "glass pbm-card pbm-list");
  panelBm.list.setAttribute("aria-label", "Bookmarks");
  pane.appendChild(panelBm.list);
  panelBm.browser = createBookmarkBrowser(panelBm.list, {
    host: "panel",
    rootHeader: false,
    showAddButton: true,
    toastContainer: panelToastContainer(),
    onOpen: function (bm, ev) { panelBmOpen(bm, ev); },
    onNavigate: panelBmOnNavigate,
    get emptyText() { return panelBmEmptyText(); }
  });

  panelBmWatchTabs();
  panelBmRenderPage();
}

function panelBmEmptyText() {
  var inFolder = !!panelBm.folderId;
  var first = panelBm.pageMode === "save"
    ? (inFolder ? "Press Save above to save the page you are on in this folder." : "Press Save above to save the page you are on.")
    : "Paste a link above to save it.";
  return inFolder ? first : first + " Press Alt+B to open this panel on any page.";
}

function panelBmOnNavigate(state) {
  panelBm.view = state.view;
  panelBm.folderId = state.folderId || null;
  panelBmUpdateMode();
}

// Which blocks show: the list, the search results, or only the form (edit replaces the other blocks).
function panelBmUpdateMode() {
  if (!panelBm.built) return;
  var editing = panelBm.view === "form";
  var searching = !editing && panelBm.query.trim() !== "";
  panelBm.pane.classList.toggle("pbm--editing", editing);
  panelBm.page.hidden = editing;
  panelBm.searchBar.hidden = editing;
  panelBm.results.hidden = !searching;
  panelBm.list.hidden = searching;
  // Inside a folder the browser has its own header with a plus button.
  panelBm.addBtn.hidden = !!panelBm.folderId;
  if (panelBm.clearBtn) panelBm.clearBtn.hidden = panelBm.input.value === "";
}

/* ===== Search field ===== */

function panelBmBuildSearch() {
  var bar = gEl("div", "pbm-searchbar");
  panelBm.searchBar = bar;

  var field = gEl("div", "pbm-search");
  field.appendChild(gIcon("search", 16));
  var input = gEl("input", "pbm-search-input");
  input.type = "search";
  input.placeholder = "Search bookmarks";
  input.setAttribute("aria-label", "Search bookmarks");
  input.autocomplete = "off";
  input.spellcheck = false;
  panelBm.input = input;
  field.appendChild(input);

  var clear = gEl("button", "pbm-search-clear");
  clear.type = "button";
  clear.setAttribute("aria-label", "Clear search");
  clear.title = "Clear search";
  clear.appendChild(gIcon("x", 14));
  clear.hidden = true;
  clear.addEventListener("click", function () {
    input.value = "";
    panelBmSearchChanged();
    input.focus();
  });
  panelBm.clearBtn = clear;
  field.appendChild(clear);
  bar.appendChild(field);

  var add = gButton({ kind: "quiet", icon: "plus", ariaLabel: "New bookmark or folder" });
  add.classList.add("pbm-add");
  add.addEventListener("click", function () {
    if (panelBm.browser) panelBm.browser.showAdd({});
  });
  panelBm.addBtn = add;
  bar.appendChild(add);

  input.addEventListener("input", function () {
    panelBm.clearBtn.hidden = input.value === "";
    clearTimeout(panelBm.searchTimer);
    panelBm.searchTimer = setTimeout(panelBmSearchChanged, PANEL_BM_SEARCH_MS);
  });
  input.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && input.value !== "") {
      e.preventDefault();
      input.value = "";
      panelBmSearchChanged();
    }
  });
  return bar;
}

function panelBmSearchChanged() {
  clearTimeout(panelBm.searchTimer);
  panelBm.query = panelBm.input.value;
  panelBmUpdateMode();
  panelBmRenderResults();
}

function panelBmFolderPath(folderId, byId) {
  var names = [];
  var seen = {};
  var cur = folderId ? byId[folderId] : null;
  while (cur && !seen[cur.id]) {
    seen[cur.id] = true;
    names.unshift(cur.name);
    cur = cur.parentId ? byId[cur.parentId] : null;
  }
  return names.length ? names.join(" / ") : "Bookmarks";
}

async function panelBmRenderResults() {
  var q = panelBm.query.trim();
  var my = ++panelBm.resultsSeq;
  if (!q) { panelBm.results.replaceChildren(); return; }

  var folders = [];
  var bookmarks = [];
  var links = {};
  try {
    folders = bvOnlyItems(await getFolders());
    bookmarks = bvOnlyItems(await getBookmarks());
    links = (await getBookmarkLocalLinks()) || {};
  } catch (e) {}
  if (my !== panelBm.resultsSeq) return;

  var byId = {};
  folders.forEach(function (f) { byId[f.id] = f; });
  var lower = q.toLowerCase();
  var nameHits = [];
  var urlHits = [];
  bookmarks.forEach(function (b) {
    if (String(b.name || "").toLowerCase().indexOf(lower) !== -1) nameHits.push(b);
    else if (String(b.url || "").toLowerCase().indexOf(lower) !== -1) urlHits.push(b);
  });
  var hits = nameHits.concat(urlHits);

  var box = panelBm.results;
  box.replaceChildren();
  if (!hits.length) {
    var empty = gEl("div", "bv-empty");
    var ico = gEl("div", "bv-empty-ico");
    ico.appendChild(gIcon("search", 22));
    empty.appendChild(ico);
    empty.appendChild(gEl("p", "bv-empty-title", "Nothing matches"));
    empty.appendChild(gEl("p", "bv-empty-text", "Try a shorter word, or search by the site address."));
    empty.setAttribute("role", "status");
    box.appendChild(empty);
    return;
  }

  var shown = hits.slice(0, PANEL_BM_RESULT_LIMIT);
  var label = gEl("p", "g-section-label", hits.length === 1 ? "1 result" : hits.length + " results");
  label.setAttribute("role", "status");
  box.appendChild(label);
  var list = gEl("div", "pbm-results-list g-scroll");
  shown.forEach(function (bm) {
    list.appendChild(createBookmarkRow(bm, {
      localLinks: links,
      subtitle: "In " + panelBmFolderPath(bm.folderId, byId),
      highlight: q,
      onOpen: function (b, ev) { panelBmOpen(b, ev, links); },
      onEdit: function (b) { if (panelBm.browser) panelBm.browser.showEdit(b.id); },
      onDelete: panelBmDeleteBookmark
    }));
  });
  box.appendChild(list);
}

async function panelBmDeleteBookmark(bm) {
  var handle = null;
  try { handle = await softDeleteBookmark(bm.id); } catch (e) {}
  panelBmRefreshAll();
  if (!handle) return;
  var box = panelToastContainer();
  gToast({
    text: "Deleted " + handle.label,
    icon: "trash",
    handle: bvToastHandle(handle, box, panelBmRefreshAll),
    container: box
  });
}

/* ===== This page card ===== */

function panelBmPageSkeleton() {
  var row = gEl("div", "pbm-page-row");
  row.setAttribute("aria-hidden", "true");
  row.appendChild(gEl("span", "g-skel pbm-skel-fav"));
  var text = gEl("div", "pbm-page-text");
  text.appendChild(gEl("span", "g-skel pbm-skel-line pbm-skel-line--a"));
  text.appendChild(gEl("span", "g-skel pbm-skel-line pbm-skel-line--b"));
  row.appendChild(text);
  return row;
}

function panelBmFavicon(url) {
  var wrap = gEl("span", "pbm-fav");
  var img = document.createElement("img");
  img.alt = "";
  img.draggable = false;
  img.addEventListener("error", function () { wrap.replaceChildren(gIcon("link", 18)); });
  img.src = "/_favicon/?pageUrl=" + encodeURIComponent(url) + "&size=32";
  wrap.appendChild(img);
  return wrap;
}

async function panelBmRenderPage() {
  if (!panelBm.page) return;
  var my = ++panelBm.pageSeq;
  var tab = await panelBmQueryActiveTab();
  var info = panelBmReadTab(tab);
  var matches = [];
  if (info.kind === "page") {
    try { matches = await findBookmarksByUrl(info.url); } catch (e) {}
  }
  if (my !== panelBm.pageSeq) return;

  var sig = info.kind === "page"
    ? ["page", info.url, info.title, matches.length ? matches[0].id : ""].join("|")
    : "paste:" + info.kind;
  if (sig === panelBm.pageSig) return;
  panelBm.pageSig = sig;
  panelBm.pageMode = info.kind === "page" ? "save" : "paste";

  if (info.kind === "page") panelBmShowPage(info, matches.length ? matches[0] : null);
  else panelBmShowPaste(info.kind);
}

function panelBmShowPage(info, saved) {
  var card = panelBm.page;
  card.replaceChildren();
  var row = gEl("div", "pbm-page-row");
  row.appendChild(panelBmFavicon(info.url));
  var text = gEl("div", "pbm-page-text");
  text.appendChild(gEl("p", "pbm-page-title", info.title));
  text.appendChild(gEl("p", "pbm-page-sub", info.host));
  row.appendChild(text);

  var act = gEl("div", "pbm-page-act");
  if (saved) {
    var tag = gEl("span", "pbm-saved");
    tag.appendChild(gIcon("check", 16));
    tag.appendChild(gEl("span", "", "Saved"));
    act.appendChild(tag);
    var edit = gButton({ kind: "quiet", icon: "pencil", ariaLabel: "Edit bookmark" });
    edit.addEventListener("click", function () {
      if (panelBm.browser) panelBm.browser.showEdit(saved.id);
    });
    act.appendChild(edit);
  } else {
    var save = gButton({ kind: "primary", label: "Save", icon: "plus", small: true });
    save.addEventListener("click", async function () {
      save.disabled = true;
      try {
        await panelBmAdd(info.url, info.title);
      } catch (err) {
        save.disabled = false;
        gToast({ text: "Couldn't save. Try again.", container: panelToastContainer() });
      }
    });
    act.appendChild(save);
  }
  row.appendChild(act);
  card.appendChild(row);
}

function panelBmShowPaste(kind) {
  var card = panelBm.page;
  card.replaceChildren();
  var uid = ++panelBm.uid;

  var row = gEl("div", "pbm-page-row");
  var ico = gEl("span", "pbm-fav");
  ico.appendChild(gIcon("link", 18));
  row.appendChild(ico);
  var text = gEl("div", "pbm-page-text");
  text.appendChild(gEl("p", "pbm-page-title", "Save a link"));
  text.appendChild(gEl("p", "pbm-page-sub pbm-page-sub--wrap",
    kind === "unsafe" ? "This page can't be saved. Paste a link instead." : "Paste a link to save it."));
  row.appendChild(text);
  card.appendChild(row);

  var form = gEl("form", "pbm-paste");
  form.noValidate = true;
  var linkF = bvFieldRow(uid, "plink", "Link", { type: "url", placeholder: "https://example.com" });
  var nameF = bvFieldRow(uid, "pname", "Name", { optional: true, placeholder: "Name" });
  var submit = gEl("button", "g-btn g-btn--primary g-btn--block");
  submit.type = "submit";
  submit.appendChild(gEl("span", "g-btn-label", "Save"));
  form.appendChild(linkF.row);
  form.appendChild(nameF.row);
  form.appendChild(submit);
  card.appendChild(form);
  if (kind === "none") {
    card.appendChild(gEl("p", "g-hint pbm-paste-hint",
      "To save the page you are on with one click, allow tab access in the extension settings."));
  }

  form.addEventListener("submit", async function (e) {
    e.preventDefault();
    bvClearError(linkF);
    bvClearError(nameF);
    var r = bvNormalizeLink(linkF.input.value);
    if (r.error) {
      bvShowError(linkF, bvLinkMessage(r.error));
      linkF.input.focus();
      return;
    }
    var name = nameF.input.value.trim() || bvNameFromUrl(r.url);
    if (!name) {
      bvShowError(nameF, BV_MSG_NAME_EMPTY);
      nameF.input.focus();
      return;
    }
    submit.disabled = true;
    try {
      await panelBmAdd(r.url, name);
      linkF.input.value = "";
      nameF.input.value = "";
    } catch (err) {
      bvShowError(linkF, err && err.message ? err.message : "Couldn't save. Try again.");
      linkF.input.focus();
    }
    submit.disabled = false;
  });
}

// The folder a new bookmark goes into: the one the list is showing (the top level while searching).
async function panelBmTargetFolder() {
  var id = panelBm.query.trim() ? null : panelBm.folderId;
  if (!id) return { id: null, name: "Bookmarks" };
  var folders = bvOnlyItems(await getFolders());
  for (var i = 0; i < folders.length; i++) {
    if (folders[i].id === id) return { id: id, name: folders[i].name };
  }
  return { id: null, name: "Bookmarks" };
}

async function panelBmAdd(url, name) {
  var folder = await panelBmTargetFolder();
  var made = await addBookmark({ url: url, name: name, folderId: folder.id, localUrl: "" });
  var box = panelToastContainer();
  gToast({
    text: "Added to " + folder.name,
    icon: "check",
    handle: bvToastHandle(made.handle, box, panelBmRefreshAll),
    container: box
  });
  panelBmRefreshAll();
}

/* ===== Opening ===== */

// ev: {newTab, url}. A plain click goes to the active tab, Ctrl, Cmd or middle click to a new tab.
async function panelBmOpen(bm, ev, localLinks) {
  var url = ev && ev.url ? ev.url : "";
  if (!url && typeof getResolvedItemUrl === "function") url = getResolvedItemUrl(bm, localLinks);
  url = url || bm.url;
  if (!url || !isSafeNavigationUrl(url)) return;

  var opened;
  if (ev && ev.newTab) {
    opened = await openSavedItemInNewTab("bookmark", bm.id, url);
  } else {
    var tab = await panelBmQueryActiveTab();
    if (tab && Number.isInteger(tab.id)) opened = await openSavedItemInTab(tab.id, "bookmark", bm.id, url);
    else opened = await openSavedItemInNewTab("bookmark", bm.id, url);
  }
  if (!opened) gToast({ text: "Couldn't open that link.", container: panelToastContainer() });
}

/* ===== Live updates ===== */

function panelBmRefreshAll() {
  if (!panelBm.built) return;
  panelBmRenderPage();
  if (panelBm.browser) {
    var r = panelBm.browser.refresh();
    if (r && typeof r.catch === "function") r.catch(function () {});
  }
  if (panelBm.query.trim()) panelBmRenderResults();
}

function panelBmRefreshSoon() {
  clearTimeout(panelBm.refreshTimer);
  panelBm.refreshTimer = setTimeout(panelBmRefreshAll, PANEL_BM_REFRESH_MS);
}

function panelBmPageSoon() {
  clearTimeout(panelBm.tabTimer);
  panelBm.tabTimer = setTimeout(function () {
    if (panelBm.built && panelBmVisible()) panelBmRenderPage();
  }, PANEL_BM_REFRESH_MS);
}

function panelBmWatchTabs() {
  if (typeof chrome === "undefined" || !chrome.tabs) return;
  if (chrome.tabs.onActivated) chrome.tabs.onActivated.addListener(panelBmPageSoon);
  if (chrome.tabs.onUpdated) {
    chrome.tabs.onUpdated.addListener(function (tabId, info, tab) {
      if (!info || !(info.url || info.title || info.status === "complete")) return;
      if (tab && tab.active === false) return;
      panelBmPageSoon();
    });
  }
}

chrome.storage.onChanged.addListener(function (changes, areaName) {
  if (areaName !== "local" || !panelBm.built || !panelBmVisible()) return;
  var linkKey = typeof BOOKMARK_LOCAL_LINKS_STORAGE_KEY !== "undefined" ? BOOKMARK_LOCAL_LINKS_STORAGE_KEY : "";
  if (changes.bookmarks || changes.bookmarkFolders || (linkKey && changes[linkKey])) panelBmRefreshSoon();
});

document.addEventListener("visibilitychange", function () {
  if (!document.hidden && panelBm.built && panelBmVisible()) panelBmRenderPage();
});

// Saved icons arrive after the rows were drawn (the favicon store changed).
if (typeof ITEM_FAVICON_CHANGED_EVENT !== "undefined") {
  window.addEventListener(ITEM_FAVICON_CHANGED_EVENT, function () {
    var imgs = document.querySelectorAll('#panel-bookmarks img[data-favicon-kind="bookmark"][data-bm-id]');
    for (var i = 0; i < imgs.length; i++) setFaviconWithFallback(imgs[i], imgs[i].dataset.bmUrl);
  });
}
