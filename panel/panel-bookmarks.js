/*
 * Side panel, Bookmarks tab. Needs glass-ui.js, icons.js, bookmarks-store.js, bookmark-views.js, favicon-page.js
 * and utils.js. Builds #panel-bookmarks the first time the tab is shown:
 *   - a "This page" card (save the active tab, or paste a link when the tab has no usable address),
 *   - a search field, with results across every folder,
 *   - the bookmark browser (folders, rows, add and edit), hosted in the panel.
 * The active tab comes only from chrome.tabs.query, never from storage or a message. A click opens a bookmark in
 * the active tab through the service worker (openSavedItemInTab), Ctrl, Cmd or middle click in a new tab.
 * The tab refreshes on storage changes, on tab changes and when it becomes the shown tab.
 * panelBmRequestEdit(id) opens the edit form of one bookmark (the Rename link in the bar's save bubble asks for it).
 * The last card, "Bar on web pages", edits the page bar settings (content/page-bar-core.js, loaded before this file):
 * On or Off, and the sites the bar is hidden on.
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
  searchTimer: null,
  pb: null,
  pbQueue: Promise.resolve()
};

var PANEL_PB_HINTS = {
  always: "Move the pointer to the top right corner of a page and click the bookmark icon. Press Alt+Shift+M to open it.",
  off: "The bar is off on all sites."
};
var PANEL_PB_LABELS = { always: "On", off: "Off" };
var PANEL_PB_MORE_MS = 230; // matches .pbm-pb-more in panel.css

// The "info" icon from the same Lucide set as tab/glass/icons.js, added here so the shared file stays as it is.
if (typeof G_ICON_DATA !== "undefined" && !G_ICON_DATA.info) {
  G_ICON_DATA.info = [["circle", { cx: "12", cy: "12", r: "10" }], ["path", { d: "M12 16v-4" }], ["path", { d: "M12 8h.01" }]];
}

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

  // One card for the bookmarks: the search row on top, then the list or the search results under it.
  var books = gEl("div", "glass pbm-card pbm-books");
  pane.appendChild(books);
  books.appendChild(panelBmBuildSearch());

  panelBm.results = gEl("section", "pbm-results");
  panelBm.results.setAttribute("aria-label", "Search results");
  panelBm.results.hidden = true;
  books.appendChild(panelBm.results);

  panelBm.list = gEl("section", "pbm-list");
  panelBm.list.setAttribute("aria-label", "Bookmarks");
  books.appendChild(panelBm.list);
  panelBm.browser = createBookmarkBrowser(panelBm.list, {
    host: "panel",
    rootHeader: false,
    showAddButton: true,
    toastContainer: panelToastContainer(),
    onOpen: function (bm, ev) { panelBmOpen(bm, ev); },
    onNavigate: panelBmOnNavigate,
    get emptyText() { return panelBmEmptyText(); }
  });

  pane.appendChild(panelBmBuildPageBar());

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
  if (panelBm.pb) panelBm.pb.card.hidden = editing;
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

function panelBmFavicon(url, title) {
  var wrap = gEl("span", "pbm-fav");
  var img = document.createElement("img");
  img.alt = "";
  img.draggable = false;
  setFaviconWithFallback(img, url, { name: title });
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
  row.appendChild(panelBmFavicon(info.url, info.title));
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

/* ===== Bar on web pages card ===== */

function panelBmBuildPageBar() {
  var card = gEl("section", "glass pbm-card pbm-pagebar");
  card.setAttribute("aria-label", "Bar on web pages");
  // Title with a small info button. The hint sits closed under the On/Off control until the button opens it.
  var head = gEl("div", "pbm-pb-head");
  head.appendChild(gEl("h2", "g-title", "Bar on web pages"));
  var infoBtn = gButton({ icon: "info", ariaLabel: "About the bar on web pages" });
  infoBtn.classList.add("pbm-pb-info");
  infoBtn.replaceChildren(gIcon("info", 16));
  infoBtn.setAttribute("aria-expanded", "false");
  infoBtn.setAttribute("aria-controls", "pbm-pb-more");
  infoBtn.addEventListener("click", function () { panelBmPbToggleHint(); });
  head.appendChild(infoBtn);
  card.appendChild(head);

  var seg = gSeg({
    role: "radiogroup",
    label: "Show the bar",
    items: PAGE_BAR_MODES.map(function (mode) { return { value: mode, text: PANEL_PB_LABELS[mode] }; }),
    onChange: function (mode) { panelBmPbChoose(mode); }
  });
  var group = seg.el;
  // more is the grid that grows and shrinks; clip is its one row and cuts off the hint, gap included.
  var more = gEl("div", "pbm-pb-more");
  more.id = "pbm-pb-more";
  more.hidden = true;
  var clip = gEl("div", "pbm-pb-clip");
  var hint = gEl("p", "g-hint pbm-pb-hint");
  hint.id = "pbm-pb-hint";
  clip.appendChild(hint);
  more.appendChild(clip);
  more.addEventListener("transitionend", function (e) {
    if (e.target === more && e.propertyName === "grid-template-rows") panelBmPbHintSettle();
  });
  group.setAttribute("aria-describedby", hint.id);

  card.appendChild(group);
  card.appendChild(more);

  var hiddenBox = panelBmPbSiteBox("Hidden on these sites", "pbm-pb-sites-label");
  card.appendChild(hiddenBox.sites);

  panelBm.pb = {
    card: card, seg: seg, hint: hint, more: more, infoBtn: infoBtn, moreTimer: null,
    hiddenBox: hiddenBox,
    settings: pbSanitizeSettings(null)
  };
  panelBmPbLoad();
  return card;
}

// Opens or closes the hint. Open and close are the same transition run both ways, so a second click mid-way
// turns it around from where it is. The box is hidden only once the close has finished.
// With reduced motion it simply shows or hides.
function panelBmPbToggleHint() {
  var pb = panelBm.pb;
  if (!pb) return;
  var open = pb.infoBtn.getAttribute("aria-expanded") !== "true";
  var still = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  pb.infoBtn.setAttribute("aria-expanded", open ? "true" : "false");
  clearTimeout(pb.moreTimer);
  pb.moreTimer = null;

  if (open) {
    if (pb.more.hidden) {
      pb.more.hidden = false;
      if (!still) void pb.more.offsetHeight; // start from the closed height
    }
    pb.more.classList.add("is-open");
    return;
  }
  pb.more.classList.remove("is-open");
  if (still) { panelBmPbHintSettle(); return; }
  pb.moreTimer = setTimeout(panelBmPbHintSettle, PANEL_PB_MORE_MS + 100); // in case transitionend never comes
}

// After a close: hide the empty box. Does nothing if the hint was opened again meanwhile.
function panelBmPbHintSettle() {
  var pb = panelBm.pb;
  if (!pb) return;
  clearTimeout(pb.moreTimer);
  pb.moreTimer = null;
  if (pb.infoBtn.getAttribute("aria-expanded") !== "true") pb.more.hidden = true;
}

function panelBmPbSiteBox(labelText, labelId) {
  var sites = gEl("div", "pbm-pb-sites");
  var label = gEl("p", "g-section-label pbm-pb-label", labelText);
  label.id = labelId;
  var list = gEl("ul", "pbm-pb-list");
  list.setAttribute("aria-labelledby", label.id);
  sites.appendChild(label);
  sites.appendChild(list);
  sites.hidden = true;
  return { sites: sites, list: list, key: null };
}

function panelBmPbRead() {
  return new Promise(function (resolve) {
    try {
      chrome.storage.local.get(PAGE_BAR_SETTINGS_KEY, function (res) {
        void chrome.runtime.lastError;
        resolve(pbSanitizeSettings(res ? res[PAGE_BAR_SETTINGS_KEY] : null));
      });
    } catch (e) {
      resolve(pbSanitizeSettings(null));
    }
  });
}

function panelBmPbWrite(settings) {
  return new Promise(function (resolve, reject) {
    var data = {};
    data[PAGE_BAR_SETTINGS_KEY] = pbSanitizeSettings(settings);
    try {
      chrome.storage.local.set(data, function () {
        if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
        else resolve();
      });
    } catch (e) {
      reject(e);
    }
  });
}

async function panelBmPbLoad() {
  var settings = await panelBmPbRead();
  panelBmPbRender(settings);
}

// Reads fresh, changes it, writes it back. One write at a time, so quick clicks never overwrite each other.
function panelBmPbUpdate(change) {
  panelBm.pbQueue = panelBm.pbQueue.then(async function () {
    try {
      var settings = await panelBmPbRead();
      change(settings);
      settings = pbSanitizeSettings(settings);
      await panelBmPbWrite(settings);
      panelBmPbRender(settings);
    } catch (e) {
      gToast({ text: "Couldn't save. Try again.", container: panelToastContainer() });
      panelBmPbLoad();
    }
  });
  return panelBm.pbQueue;
}

function panelBmPbChoose(mode) {
  if (PAGE_BAR_MODES.indexOf(mode) === -1) return;
  if (panelBm.pb) panelBmPbRender({ mode: mode, hiddenSites: panelBm.pb.settings.hiddenSites });
  panelBmPbUpdate(function (s) { s.mode = mode; });
}

function panelBmPbShow(site) {
  var wanted = pbNormalizeSite(site);
  panelBmPbUpdate(function (s) {
    s.hiddenSites = s.hiddenSites.filter(function (h) { return h !== wanted; });
  });
}

// Draws the list of hosts, each with a quiet button. The focus stays on the list when a row goes (the same row, or the one before).
function panelBmPbFill(box, sites, buttonLabel, ariaPrefix, onClick, fallbackFocus) {
  var key = sites.join("\n");
  if (box.key === key) return;
  box.key = key;
  var hadFocus = box.list.contains(document.activeElement);
  var focusedAt = hadFocus ? Array.prototype.indexOf.call(box.list.children, document.activeElement.closest("li")) : -1;

  box.list.replaceChildren();
  sites.forEach(function (site) {
    var row = gEl("li", "pbm-pb-site");
    var host = gEl("span", "pbm-pb-host", site);
    host.title = site;
    row.appendChild(host);
    var btn = gButton({ kind: "quiet", label: buttonLabel, small: true, ariaLabel: ariaPrefix + site });
    btn.classList.add("pbm-pb-show");
    btn.addEventListener("click", function () { onClick(site); });
    row.appendChild(btn);
    box.list.appendChild(row);
  });
  box.sites.hidden = sites.length === 0;

  if (hadFocus) {
    var rows = box.list.children;
    var target = rows.length ? rows[Math.min(Math.max(focusedAt, 0), rows.length - 1)].querySelector("button") : fallbackFocus;
    if (target) target.focus();
  }
}

function panelBmPbRender(settings) {
  var pb = panelBm.pb;
  if (!pb) return;
  settings = pbSanitizeSettings(settings);
  pb.settings = settings;

  pb.seg.set(settings.mode);
  pb.hint.textContent = PANEL_PB_HINTS[settings.mode];

  var fallback = pb.seg.buttons[PAGE_BAR_MODES.indexOf(settings.mode)];
  panelBmPbFill(pb.hiddenBox, settings.hiddenSites, "Show", "Show the bar on ", panelBmPbShow, fallback);
}

chrome.storage.onChanged.addListener(function (changes, areaName) {
  if (areaName !== "local" || !panelBm.pb || !changes[PAGE_BAR_SETTINGS_KEY]) return;
  panelBmPbRender(changes[PAGE_BAR_SETTINGS_KEY].newValue);
});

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

/* ===== Edit request (the Rename link of the bar on web pages) ===== */

var panelBmEditSeq = 0;

// Opens the edit form of one bookmark and puts the cursor in its name. The bookmarks tab is shown first. When the
// bookmark is gone the list shows instead, with a short note.
async function panelBmRequestEdit(id) {
  if (typeof id !== "string" || !id) return;
  var seq = ++panelBmEditSeq;
  if (typeof panelSelectTab === "function") panelSelectTab("bookmarks", { persist: false });
  if (!panelBm.built) buildPanelBookmarks();
  var browser = panelBm.browser;
  if (!browser) return;
  try { await browser.ready; } catch (e) {}
  if (seq !== panelBmEditSeq || browser !== panelBm.browser) return;
  var there = false;
  try {
    there = bvOnlyItems(await getBookmarks()).some(function (b) { return b && b.id === id; });
  } catch (e) {}
  if (seq !== panelBmEditSeq || browser !== panelBm.browser) return;
  if (!there) {
    browser.showEdit(null);
    gToast({ text: "This bookmark was already removed.", container: panelToastContainer() });
    return;
  }
  browser.showEdit(id);
  panelBmFocusName(seq, 0);
}

// The form fills its fields after it loads and then puts the cursor in the link field. Wait for the name field to be
// usable, then take the cursor there. Gives up after about two seconds.
function panelBmFocusName(seq, tries) {
  if (seq !== panelBmEditSeq || !panelBm.list) return;
  var field = panelBm.list.querySelector('.bv-form input[id^="bv-name-"]');
  if (field && !field.disabled) {
    try {
      field.focus({ preventScroll: true });
      field.select();
    } catch (e) {}
    return;
  }
  if (tries < 40) setTimeout(function () { panelBmFocusName(seq, tries + 1); }, 50);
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

