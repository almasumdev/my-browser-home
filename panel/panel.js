/*
 * Side panel shell: the tab bar, the backdrop and the requested-tab handoff.
 * Each tab's content lives in its own file (panel-bookmarks.js, panel-backgrounds.js,
 * panel-accounts.js and panel-ai.js). This file loads last.
 *
 * For the tab files:
 *   - A tab's container is #panel-<name>. It stays empty until the tab is first shown.
 *   - document fires 'paneltabchange' with detail {tab} each time a tab becomes the shown one.
 *   - panelToastContainer() is the element to pass to gToast({container}) so toasts sit
 *     12px inside the panel.
 *   - applyPanelBackdrop(entry) redraws the backdrop and the glass from a themeCache entry.
 */

var PANEL_TABS = ["bookmarks", "backgrounds", "accounts", "ai"];
var PANEL_DEFAULT_TAB = "bookmarks";
var PANEL_LAST_TAB_KEY = "panelLastTab";
// Requests are stored per window, as <key>:<windowId>, so a panel only ever takes the ones made for its own window.
// The plain tab key (no window) is the older form: any panel still takes it.
var PANEL_REQUESTED_TAB_KEY = "panelRequestedTab";
// {id, windowId}: the bar on web pages asks the panel to open straight into editing one bookmark.
var PANEL_REQUESTED_EDIT_KEY = "panelRequestedEdit";

var panelCurrentTab = null;
var panelReady = false;
var panelPendingRequest = null;
var panelPendingEdit = null;
var panelThemeReady = null;

function panelIsTab(name) {
  return typeof name === "string" && PANEL_TABS.indexOf(name) !== -1;
}

function panelToastContainer() {
  return document.getElementById("panel-root");
}

/* ===== Tabs ===== */

var panelTabsSeg = null;

// Shows one tab. opts.animate slides the content in (the person picked the tab), opts.persist === false skips
// remembering it as the last tab.
function panelSelectTab(name, opts) {
  opts = opts || {};
  if (!panelIsTab(name)) return;

  if (panelTabsSeg) panelTabsSeg.set(name);
  PANEL_TABS.forEach(function (tab) {
    var pane = document.getElementById("panel-" + tab);
    if (!pane) return;
    pane.hidden = tab !== name;
    if (tab === name && opts.animate && panelCurrentTab !== name) panelPaneEnter(pane);
  });

  if (panelCurrentTab === name) return;
  panelCurrentTab = name;
  if (opts.persist !== false) {
    var saved = {};
    saved[PANEL_LAST_TAB_KEY] = name;
    chrome.storage.local.set(saved, function () { void chrome.runtime.lastError; });
  }
  document.dispatchEvent(new CustomEvent("paneltabchange", { detail: { tab: name } }));
}

// A quick fade and lift for the pane that comes in. The pane moves (transform only) and its cards fade
// one by one, so no glass card loses its blur to a fading parent.
function panelPaneEnter(pane) {
  pane.classList.remove("panel-pane--enter");
  void pane.offsetWidth;
  pane.classList.add("panel-pane--enter");
}

function panelWireTabs() {
  var list = document.querySelector(".panel-tabs");
  panelTabsSeg = gSeg({
    root: list,
    onChange: function (name) { panelSelectTab(name, { animate: true }); }
  });
  PANEL_TABS.forEach(function (tab) {
    var pane = document.getElementById("panel-" + tab);
    if (pane) pane.addEventListener("animationend", function (e) {
      if (e.target === pane) pane.classList.remove("panel-pane--enter");
    });
  });
}

/* ===== Requested tab (the new tab page asks for one before it opens the panel) ===== */

// This window's key for a request, or null while the window of this panel is not known (then it takes none).
function panelWindowKey(base) {
  return typeof panelWindowId === "number" ? base + ":" + panelWindowId : null;
}

function panelClearRequest(keys) {
  var list = (keys || []).filter(function (key) { return typeof key === "string" && key; });
  if (!list.length) return;
  try {
    if (chrome.storage.session) chrome.storage.session.remove(list, function () { void chrome.runtime.lastError; });
  } catch (e) {}
}

function panelReadSession(key) {
  return new Promise(function (resolve) {
    try {
      if (!chrome.storage.session) { resolve(undefined); return; }
      chrome.storage.session.get(key, function (result) {
        void chrome.runtime.lastError;
        resolve(result ? result[key] : undefined);
      });
    } catch (e) {
      resolve(undefined);
    }
  });
}

function panelReadLastTab() {
  return new Promise(function (resolve) {
    chrome.storage.local.get(PANEL_LAST_TAB_KEY, function (result) {
      void chrome.runtime.lastError;
      resolve(result ? result[PANEL_LAST_TAB_KEY] : undefined);
    });
  });
}

function panelHandleRequest(value, key) {
  if (value === undefined || value === null) return;
  if (!panelReady) { panelPendingRequest = value; return; }
  if (panelIsTab(value)) panelSelectTab(value);
  panelClearRequest([key]);
}

// The edit request of the bar on web pages. It is stored under this window's own key, so only the panel of the window
// it was made in ever sees it. The bookmarks tab opens the edit form for that bookmark, or the list when it is gone.
function panelHandleEditRequest(value, key) {
  if (!value || typeof value !== "object") return;
  if (!panelReady) { panelPendingEdit = value; return; }
  panelClearRequest([key]);
  var id = value.id;
  if (typeof id !== "string" || !id || id.length > 200) return;
  if (typeof value.windowId === "number" && value.windowId !== panelWindowId) return;
  if (typeof panelBmRequestEdit === "function") panelBmRequestEdit(id);
}

/* ===== Open state (tells the service worker this window's panel is open, and on which tab) ===== */

var PANEL_PORT_NAME = "panel";
var PANEL_HEARTBEAT_MS = 20000;
var PANEL_RECONNECT_MS = 500;

var panelPort = null;
var panelWindowId = null;
// Settles once the window of this panel is known (or known to be unknown). Requests are read after that.
var panelWindowResolve = null;
var panelWindowReady = new Promise(function (resolve) { panelWindowResolve = resolve; });

function panelPostState() {
  if (!panelPort || typeof panelWindowId !== "number" || !panelCurrentTab) return;
  try {
    panelPort.postMessage({ type: "PANEL_STATE", windowId: panelWindowId, tab: panelCurrentTab });
  } catch (e) {}
}

function panelConnect() {
  var port;
  try {
    port = chrome.runtime.connect({ name: PANEL_PORT_NAME });
  } catch (e) {
    return;
  }
  panelPort = port;
  port.onMessage.addListener(function (message) {
    // The service worker asks the panel to close itself when chrome.sidePanel.close does not exist.
    if (message && message.type === "PANEL_CLOSE") window.close();
  });
  port.onDisconnect.addListener(function () {
    void chrome.runtime.lastError;
    if (panelPort === port) panelPort = null;
    // The service worker was stopped. Connecting again wakes it and registers this panel again.
    setTimeout(panelConnect, PANEL_RECONNECT_MS);
  });
  panelPostState();
}

function panelStartOpenState() {
  document.addEventListener("paneltabchange", panelPostState);
  // A message now and then also keeps the service worker from going idle while the panel is open.
  setInterval(panelPostState, PANEL_HEARTBEAT_MS);
  var onWindow = function (win) {
    void chrome.runtime.lastError;
    if (win && typeof win.id === "number") {
      panelWindowId = win.id;
      panelPostState();
    }
    panelWindowResolve();
  };
  try {
    chrome.windows.getCurrent(onWindow);
  } catch (e) {
    panelWindowResolve();
  }
  panelConnect();
}

/* ===== Backdrop and glass ===== */

// Draws the blurred photo behind the panel and takes the page tone, the same one the new tab's bar and
// shortcut tiles use (getThemeTone: from the photo alone, the same function and bytes). entry is a
// themeCache entry, or null for the plain fallback (dark).
var panelBackdropEntry = null;
function applyPanelBackdrop(entry) {
  var backdrop = document.getElementById("panel-backdrop");
  var data = entry && typeof entry.dataUrl === "string" ? entry.dataUrl : "";
  // Only a plain data URL goes into the style: no quote, backslash or line break.
  if (data.indexOf("data:") !== 0 || /["\\\r\n]/.test(data)) data = "";
  backdrop.style.backgroundImage = data ? 'url("' + data + '")' : "";
  backdrop.classList.toggle("has-image", !!data);
  panelBackdropEntry = entry || null;
  panelApplyTone();
  if (entry) {
    ensureThemeTone(entry).then(function (changed) {
      if (changed && panelBackdropEntry === entry) panelApplyTone();
    });
  }
}

function panelApplyTone() {
  var tone = getThemeTone(panelBackdropEntry);
  if (document.body.dataset.glass !== tone) document.body.dataset.glass = tone;
}

function panelOnThemeChanged(changes) {
  if (changes.themeCache) {
    cachedTheme = sanitizeThemeCacheEntry(changes.themeCache.newValue) || null;
    applyPanelBackdrop(cachedTheme);
  }
  if (changes.customBg) {
    var url = changes.customBg.newValue;
    // The background was changed somewhere else (the new tab, or sync from another
    // computer). Make sure its photo is in themeCache so the backdrop can follow.
    if (typeof url === "string" && getThemeByUrl(url) && !(cachedTheme && cachedTheme.url === url && cachedTheme.dataUrl)) {
      resolveThemeImage(url).then(function (result) {
        applyPanelBackdrop({ url: url, dataUrl: result.dataUrl, brightness: result.brightness, glass: result.glass, tone: result.tone });
      }).catch(function () {});
    }
  }
  if ((changes.themeCache || changes.customBg) && typeof refreshPanelBackgrounds === "function") {
    refreshPanelBackgrounds();
  }
}

/* ===== Start ===== */

chrome.storage.onChanged.addListener(function (changes, areaName) {
  if (areaName === "session") {
    var tabKey = panelWindowKey(PANEL_REQUESTED_TAB_KEY);
    var editKey = panelWindowKey(PANEL_REQUESTED_EDIT_KEY);
    if (tabKey && changes[tabKey]) panelHandleRequest(changes[tabKey].newValue, tabKey);
    else if (changes[PANEL_REQUESTED_TAB_KEY]) panelHandleRequest(changes[PANEL_REQUESTED_TAB_KEY].newValue, PANEL_REQUESTED_TAB_KEY);
    // After the tab: the edit form needs the bookmarks tab to be the shown one.
    if (editKey && changes[editKey]) panelHandleEditRequest(changes[editKey].newValue, editKey);
  } else if (areaName === "local") {
    panelOnThemeChanged(changes);
  }
});

panelThemeReady = preloadCache().then(function () {
  applyPanelBackdrop(cachedTheme);
}).catch(function () {
  applyPanelBackdrop(null);
});

panelWireTabs();
panelStartOpenState();

panelWindowReady.then(function () {
  var tabKey = panelWindowKey(PANEL_REQUESTED_TAB_KEY);
  var editKey = panelWindowKey(PANEL_REQUESTED_EDIT_KEY);
  return Promise.all([
    panelReadLastTab(),
    tabKey ? panelReadSession(tabKey) : undefined,
    editKey ? panelReadSession(editKey) : undefined,
    panelReadSession(PANEL_REQUESTED_TAB_KEY)
  ]).then(function (values) {
    var last = values[0];
    var ownTab = values[1] !== undefined && values[1] !== null;
    var legacyTab = values[3] !== undefined && values[3] !== null;
    var requested = ownTab ? values[1] : (legacyTab ? values[3] : panelPendingRequest);
    var requestedEdit = values[2] !== undefined && values[2] !== null ? values[2] : panelPendingEdit;
    panelReady = true;
    panelPendingRequest = null;
    panelPendingEdit = null;

    if (panelIsTab(requested)) panelSelectTab(requested);
    else panelSelectTab(panelIsTab(last) ? last : PANEL_DEFAULT_TAB, { persist: false });
    if (requestedEdit) panelHandleEditRequest(requestedEdit, editKey);
    var consumed = [];
    if (ownTab) consumed.push(tabKey);
    if (legacyTab) consumed.push(PANEL_REQUESTED_TAB_KEY);
    if (requestedEdit) consumed.push(editKey);
    panelClearRequest(consumed);
  });
});
