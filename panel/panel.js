/*
 * Side panel shell: the tab bar, the backdrop and the requested-tab handoff.
 * Each tab's content lives in its own file (panel-backgrounds.js, and later
 * panel-bookmarks.js and panel-accounts.js). This file loads last.
 *
 * For the tab files:
 *   - A tab's container is #panel-<name>. It stays empty until the tab is first shown.
 *   - document fires 'paneltabchange' with detail {tab} each time a tab becomes the shown one.
 *   - panelToastContainer() is the element to pass to gToast({container}) so toasts sit
 *     12px inside the panel.
 *   - applyPanelBackdrop(entry) redraws the backdrop and the glass from a themeCache entry.
 */

var PANEL_TABS = ["bookmarks", "backgrounds", "accounts"];
var PANEL_DEFAULT_TAB = "bookmarks";
var PANEL_LAST_TAB_KEY = "panelLastTab";
var PANEL_REQUESTED_TAB_KEY = "panelRequestedTab";

var panelCurrentTab = null;
var panelReady = false;
var panelPendingRequest = null;
var panelThemeReady = null;

function panelIsTab(name) {
  return typeof name === "string" && PANEL_TABS.indexOf(name) !== -1;
}

function panelToastContainer() {
  return document.getElementById("panel-root");
}

/* ===== Tabs ===== */

function panelTabButtons() {
  return Array.prototype.slice.call(document.querySelectorAll(".panel-tabs [role=tab]"));
}

// Shows one tab. opts.focus moves focus to its button, opts.persist === false skips
// remembering it as the last tab.
function panelSelectTab(name, opts) {
  opts = opts || {};
  if (!panelIsTab(name)) return;

  panelTabButtons().forEach(function (btn) {
    var on = btn.dataset.tab === name;
    btn.setAttribute("aria-selected", on ? "true" : "false");
    btn.tabIndex = on ? 0 : -1;
    if (on && opts.focus) btn.focus();
  });
  PANEL_TABS.forEach(function (tab) {
    var pane = document.getElementById("panel-" + tab);
    if (pane) pane.hidden = tab !== name;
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

function panelWireTabs() {
  var list = document.querySelector(".panel-tabs");
  list.addEventListener("click", function (e) {
    var btn = e.target.closest ? e.target.closest("[role=tab]") : null;
    if (btn) panelSelectTab(btn.dataset.tab);
  });
  list.addEventListener("keydown", function (e) {
    var buttons = panelTabButtons();
    var index = buttons.indexOf(document.activeElement);
    if (index === -1) return;
    var next = -1;
    if (e.key === "ArrowRight") next = (index + 1) % buttons.length;
    else if (e.key === "ArrowLeft") next = (index - 1 + buttons.length) % buttons.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = buttons.length - 1;
    if (next === -1) return;
    e.preventDefault();
    panelSelectTab(buttons[next].dataset.tab, { focus: true });
  });
}

/* ===== Requested tab (the new tab page asks for one before it opens the panel) ===== */

function panelClearRequest() {
  try {
    if (chrome.storage.session) chrome.storage.session.remove(PANEL_REQUESTED_TAB_KEY, function () { void chrome.runtime.lastError; });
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

function panelHandleRequest(value) {
  if (value === undefined || value === null) return;
  if (!panelReady) { panelPendingRequest = value; return; }
  if (panelIsTab(value)) panelSelectTab(value);
  panelClearRequest();
}

/* ===== Open state (tells the service worker this window's panel is open, and on which tab) ===== */

var PANEL_PORT_NAME = "panel";
var PANEL_HEARTBEAT_MS = 20000;
var PANEL_RECONNECT_MS = 500;

var panelPort = null;
var panelWindowId = null;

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
  };
  try {
    chrome.windows.getCurrent(onWindow);
  } catch (e) {}
  panelConnect();
}

/* ===== Backdrop and glass ===== */

// Draws the blurred photo behind the panel and picks the matching glass. entry is a
// themeCache entry ({dataUrl, glass or brightness}), or null for the plain fallback.
function applyPanelBackdrop(entry) {
  var backdrop = document.getElementById("panel-backdrop");
  var data = entry && typeof entry.dataUrl === "string" ? entry.dataUrl : "";
  // Only a plain data URL goes into the style: no quote, backslash or line break.
  if (data.indexOf("data:") !== 0 || /["\\\r\n]/.test(data)) data = "";
  backdrop.style.backgroundImage = data ? 'url("' + data + '")' : "";
  backdrop.classList.toggle("has-image", !!data);
  document.body.dataset.glass = entry ? getThemeGlass(entry) : "dark";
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
        applyPanelBackdrop({ dataUrl: result.dataUrl, brightness: result.brightness, glass: result.glass });
      }).catch(function () {});
    }
  }
  if ((changes.themeCache || changes.customBg) && typeof refreshPanelBackgrounds === "function") {
    refreshPanelBackgrounds();
  }
}

/* ===== Start ===== */

chrome.storage.onChanged.addListener(function (changes, areaName) {
  if (areaName === "session" && changes[PANEL_REQUESTED_TAB_KEY]) {
    panelHandleRequest(changes[PANEL_REQUESTED_TAB_KEY].newValue);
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

Promise.all([panelReadLastTab(), panelReadSession(PANEL_REQUESTED_TAB_KEY)]).then(function (values) {
  var last = values[0];
  var requested = values[1] !== undefined && values[1] !== null ? values[1] : panelPendingRequest;
  panelReady = true;
  panelPendingRequest = null;

  if (panelIsTab(requested)) panelSelectTab(requested);
  else panelSelectTab(panelIsTab(last) ? last : PANEL_DEFAULT_TAB, { persist: false });
  if (requested !== undefined && requested !== null) panelClearRequest();
});
