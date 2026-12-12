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

function setBodyBackground(url) {
  document.body.style.backgroundImage = "url('" + url + "')";
  document.body.style.backgroundRepeat = 'no-repeat';
  document.body.style.backgroundPosition = 'center center';
  document.body.style.backgroundAttachment = 'fixed';
  document.body.style.backgroundSize = 'cover';
  removeThemeBootStyle();
}

function clearBodyBackground() {
  removeThemeBootStyle();
  document.body.style.backgroundImage = '';
  document.body.style.backgroundRepeat = '';
  document.body.style.backgroundPosition = '';
  document.body.style.backgroundAttachment = '';
  document.body.style.backgroundSize = '';
}

// Sets the text class and the glass. `glass` is the stored value for the photo;
// without it the glass follows the brightness.
function applyBrightnessClass(brightness, glass) {
  if (brightness < 128) {
    document.body.classList.add("light-text");
    document.body.classList.remove("dark-text");
  } else {
    document.body.classList.add("dark-text");
    document.body.classList.remove("light-text");
  }
  document.body.dataset.glass = (glass === "light" || glass === "dark") ? glass : glassFromBrightness(brightness);
}

// No photo, or the photo failed: dark text class and dark glass.
function applyThemeFallback() {
  document.body.classList.add("dark-text");
  document.body.classList.remove("light-text");
  document.body.dataset.glass = "dark";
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
  applyBrightnessClass(entry.brightness, getThemeGlass(entry));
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
    applyBrightnessClass(result.brightness, result.glass);
    await showThemePhoto(result.dataUrl, token);
    if (token !== themeApplyToken) return;
    activeThemeUrl = url;
    rememberThemeForNextTab(url);
  } catch (e) {
    if (token !== themeApplyToken) return;
    var boot = window.themeBootApplied;
    if (boot && boot.url === url) {
      // Offline and nothing saved except the first-paint copy: keep that photo.
      applyBrightnessClass(boot.brightness, boot.glass);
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
      });
    } catch (e) {}
  }

  btn.addEventListener("click", function () {
    // The side panel can only be opened inside this click. Nothing here awaits
    // before sidePanel.open.
    var canOpen = typeof chrome !== "undefined" && chrome.sidePanel && typeof chrome.sidePanel.open === "function" &&
      typeof backgroundsWindowId === "number";
    if (!canOpen) {
      showSidePanelFailure();
      return;
    }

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
  });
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
