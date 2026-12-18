// Background on the new tab. The picker lives in the side panel; this file only
// shows the chosen photo, picks the glass for it, and opens the panel.
var activeThemeUrl = null;
var themeApplyToken = 0;
var themeChangeTimer = null;
var THEME_CHANGE_DELAY_MS = 300;
var backgroundsWindowId = null;

// theme-boot.js paints the photo with a <style> rule before the first frame.
// Once the page sets its own inline background, that rule is not needed.
function removeThemeBootStyle() {
  var style = document.getElementById("themeBootStyle");
  if (style && style.parentNode) style.parentNode.removeChild(style);
  window.themeBootApplied = null;
}

// readability.js measures what is shown and picks the text and tile tones for it.
function tellReadabilityPhoto(url) {
  if (typeof readabilitySetPhoto === "function") readabilitySetPhoto(url);
}

function setBodyBackground(url) {
  document.body.style.backgroundImage = "url('" + url + "')";
  document.body.style.backgroundRepeat = 'no-repeat';
  document.body.style.backgroundPosition = 'center center';
  document.body.style.backgroundAttachment = 'fixed';
  document.body.style.backgroundSize = 'cover';
  removeThemeBootStyle();
  tellReadabilityPhoto(url);
}

function clearBodyBackground() {
  removeThemeBootStyle();
  document.body.style.backgroundImage = '';
  document.body.style.backgroundRepeat = '';
  document.body.style.backgroundPosition = '';
  document.body.style.backgroundAttachment = '';
  document.body.style.backgroundSize = '';
  tellReadabilityPhoto(null);
}

// Sets the one page tone: the bar, the shortcut tiles, search, menus and dialogs (readability.js gives
// the tiles and the bar their alpha for it). `glass` is the photo's tone (getThemeTone); without it the
// glass follows the brightness.
function applyThemeGlass(brightness, glass) {
  document.body.dataset.glass = (glass === "light" || glass === "dark") ? glass : glassFromBrightness(brightness);
  if (typeof readabilityGlassChanged === "function") readabilityGlassChanged();
}

// No photo, or the photo failed: dark glass.
function applyThemeFallback() {
  document.body.dataset.glass = "dark";
  if (typeof readabilityGlassChanged === "function") readabilityGlassChanged();
}

// Waits until the browser has decoded a photo, so swapping to it cannot flash.
function decodeThemeImage(url) {
  return new Promise(function (resolve) {
    var img = new Image();
    img.onload = function () {
      if (typeof img.decode === "function") img.decode().then(resolve, resolve);
      else resolve();
    };
    img.onerror = function () { resolve(); };
    img.src = url;
  });
}

// Shows a photo as the body background. While the first-paint copy from
// theme-boot.js is on screen and this is a different image (the full quality
// one, or another theme), it is decoded first and swapped in without a blank.
async function showThemePhoto(dataUrl, token) {
  var boot = window.themeBootApplied;
  if (boot && boot.dataUrl !== dataUrl) {
    await decodeThemeImage(dataUrl);
    if (token !== themeApplyToken) return;
  }
  setBodyBackground(dataUrl);
}

async function applyCachedTheme(entry, token) {
  applyThemeGlass(entry.brightness, getThemeTone(entry));
  // Saved before the photo tone existed: work it out once (it is saved, and every page then agrees).
  ensureThemeTone(entry).then(function (changed) {
    if (changed && token === themeApplyToken) applyThemeGlass(entry.brightness, getThemeTone(entry));
  });
  await showThemePhoto(entry.dataUrl, token);
}

// Keeps the first-paint copy for the next new tab in step with what is shown.
function rememberThemeForNextTab(url) {
  if (typeof writeThemeBootCache === "function") writeThemeBootCache(url).catch(function () {});
}

// options.force re-applies even when the same url is already showing (the photo
// may have been measured again).
async function applyTheme(url, options) {
  if (!url || !getThemeByUrl(url)) {
    activeThemeUrl = null;
    clearBodyBackground();
    applyThemeFallback();
    if (typeof clearThemeBootCache === "function") clearThemeBootCache();
    return;
  }
  var force = !!(options && options.force);
  if (activeThemeUrl === url && !force) return;

  var token = ++themeApplyToken;

  if (cachedTheme && cachedTheme.url === url && cachedTheme.dataUrl) {
    activeThemeUrl = url;
    await applyCachedTheme(cachedTheme, token);
    if (token === themeApplyToken) rememberThemeForNextTab(url);
    return;
  }

  // The photo is not saved yet. Show the small preview if there is one, but never
  // blank out the first-paint photo with the generic placeholder.
  var bootNow = window.themeBootApplied;
  if (!bootNow || (cachedThemePreviews[url] && bootNow.url !== url)) {
    await showThemePhoto(getThemePreviewUrl(url), token);
    if (token !== themeApplyToken) return;
  }
  try {
    var result = await downloadAndCache(url);
    if (token !== themeApplyToken) return;
    applyThemeGlass(result.brightness, result.tone || result.glass);
    await showThemePhoto(result.dataUrl, token);
    if (token !== themeApplyToken) return;
    activeThemeUrl = url;
    rememberThemeForNextTab(url);
  } catch (e) {
    if (token !== themeApplyToken) return;
    var boot = window.themeBootApplied;
    if (boot && boot.url === url) {
      // Offline and nothing saved except the first-paint copy: keep that photo.
      applyThemeGlass(boot.brightness, boot.glass);
      activeThemeUrl = url;
      return;
    }
    reportThemeIssue(url, "Theme image unavailable");
    applyThemeFallback();
  }
}

async function refreshThemeFromStorage(force) {
  await preloadCache();
  var saved = await syncGet("customBg");
  await applyTheme(saved, { force: force });
}

function scheduleThemeRefresh() {
  if (themeChangeTimer) clearTimeout(themeChangeTimer);
  themeChangeTimer = setTimeout(function () {
    themeChangeTimer = null;
    refreshThemeFromStorage(true).catch(function () {});
  }, THEME_CHANGE_DELAY_MS);
}

function showSidePanelFailure() {
  if (typeof gToast === "function") gToast({ text: "Couldn't open the side panel. Try again." });
}

function setupBackgroundsButton() {
  var btn = document.getElementById("open-backgrounds");
  if (!btn) return;
  if (!btn.firstChild && typeof gIcon === "function") btn.appendChild(gIcon("image", 18));

  if (typeof chrome !== "undefined" && chrome.windows && chrome.windows.getCurrent) {
    try {
      chrome.windows.getCurrent(function (win) {
        if (chrome.runtime.lastError) return;
        if (win && typeof win.id === "number") backgroundsWindowId = win.id;
        setSidePanelOpenMap(sidePanelOpenMap);
      });
    } catch (e) {}
  }

  watchSidePanelState();
  applyBackgroundsButtonState();

  btn.addEventListener("click", function () {
    // The side panel can only be opened inside this click. Nothing here awaits
    // before sidePanel.open. Whether it is open already comes from sidePanelTab,
    // which the service worker keeps up to date.
    var canOpen = typeof chrome !== "undefined" && chrome.sidePanel && typeof chrome.sidePanel.open === "function" &&
      typeof backgroundsWindowId === "number";
    if (!canOpen) {
      showSidePanelFailure();
      return;
    }

    // Already showing Backgrounds: this click closes it. On another tab it falls
    // through and switches to Backgrounds.
    if (sidePanelTab === "backgrounds") {
      closeSidePanel(openBackgroundsPanel);
      return;
    }
    openBackgroundsPanel();
  });
}

// Closes the side panel in this window. onStale runs when there was nothing to close
// (the state was out of date), so the click still does something.
function closeSidePanel(onStale) {
  var windowId = backgroundsWindowId;
  function closed() {
    sidePanelTab = null;
    applyBackgroundsButtonState();
  }
  function stale() {
    sidePanelTab = null;
    applyBackgroundsButtonState();
    onStale();
  }
  try {
    if (chrome.sidePanel && typeof chrome.sidePanel.close === "function") {
      var result = chrome.sidePanel.close({ windowId: windowId });
      if (result && typeof result.then === "function") result.then(closed, stale);
      else closed();
      return;
    }
    // Older Chrome: ask the service worker to tell the panel to close itself.
    chrome.runtime.sendMessage({ type: "PANEL_CLOSE", windowId: windowId }, function (res) {
      void chrome.runtime.lastError;
      if (res && res.ok) closed();
      else stale();
    });
  } catch (e) {
    stale();
  }
}

// Opens the side panel on Backgrounds. If it is already open on another tab, the
// requested tab makes it switch.
function openBackgroundsPanel() {
  var failed = false;
  function fail() {
    if (failed) return;
    failed = true;
    try {
      var removed = chrome.storage.session.remove("panelRequestedTab");
      if (removed && typeof removed.catch === "function") removed.catch(function () {});
    } catch (e) {}
    showSidePanelFailure();
  }

  try {
    if (chrome.storage && chrome.storage.session) {
      var stored = chrome.storage.session.set({ panelRequestedTab: "backgrounds" });
      if (stored && typeof stored.catch === "function") stored.catch(function () {});
    }
    var opened = chrome.sidePanel.open({ windowId: backgroundsWindowId });
    if (opened && typeof opened.catch === "function") opened.catch(fail);
  } catch (e) {
    fail();
  }
}

/* ===== Whether the side panel is open in this window ===== */

// The service worker keeps storage.session "panelOpenWindows" (windowId -> shown tab)
// from the side panel's port. sidePanelTab is this window's entry, or null when closed.
var SIDE_PANEL_OPEN_KEY = "panelOpenWindows";
var sidePanelTab = null;
var sidePanelOpenMap = null;

function applyBackgroundsButtonState() {
  var btn = document.getElementById("open-backgrounds");
  if (!btn) return;
  var on = sidePanelTab === "backgrounds";
  btn.setAttribute("aria-pressed", on ? "true" : "false");
  btn.setAttribute("aria-label", on ? "Close backgrounds" : "Open backgrounds");
  btn.title = on ? "Close backgrounds" : "Backgrounds (opens the side panel)";
}

function setSidePanelOpenMap(map) {
  sidePanelOpenMap = map && typeof map === "object" ? map : null;
  var tab = sidePanelOpenMap && typeof backgroundsWindowId === "number" ? sidePanelOpenMap[backgroundsWindowId] : null;
  sidePanelTab = typeof tab === "string" ? tab : null;
  applyBackgroundsButtonState();
}

function watchSidePanelState() {
  if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.session) return;
  try {
    chrome.storage.session.get(SIDE_PANEL_OPEN_KEY, function (result) {
      void chrome.runtime.lastError;
      setSidePanelOpenMap(result ? result[SIDE_PANEL_OPEN_KEY] : null);
    });
  } catch (e) {}
  if (chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener(function (changes, area) {
      if (area === "session" && changes && changes[SIDE_PANEL_OPEN_KEY]) {
        setSidePanelOpenMap(changes[SIDE_PANEL_OPEN_KEY].newValue);
      }
    });
  }
}

document.addEventListener("DOMContentLoaded", async function () {
  setupBackgroundsButton();
  try {
    await refreshThemeFromStorage(false);
  } catch (e) {
    applyThemeFallback();
  }
});

window.addEventListener("syncdataloaded", async function (event) {
  var detail = event && event.detail ? event.detail : null;
  if (detail && Array.isArray(detail.structuralKeys) && detail.structuralKeys.indexOf("customBg") === -1) {
    return;
  }

  try {
    await preloadCache();
    var saved = await syncGet("customBg");
    if (saved) await applyTheme(saved);
  } catch (e) {}
});

// A pick made in the side panel writes themeCache and customBg. Wait a moment
// so both land, then show the new photo.
if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.onChanged) {
  chrome.storage.onChanged.addListener(function (changes, area) {
    if (area !== "local" || !changes) return;
    if (changes.customBg || changes[THEME_CACHE_KEY]) scheduleThemeRefresh();
  });
}
