// Runs first in <head>, before any stylesheet, so the chosen photo is already
// there on the very first paint. It reads one localStorage entry (written by
// theme-core.js whenever a background is applied or picked), puts the photo on
// <body> with a <style> rule, and sets the glass and text class on <body> as soon
// as the parser creates it. Nothing here waits for chrome.storage or the network.
// theme.js takes over after load and removes the rule (see removeThemeBootStyle).
// Keep the key names in sync with theme-core.js.
(function () {
  var BOOT_KEY = "themeBoot";
  var BG_KEY = "customBg";
  var STYLE_ID = "themeBootStyle";
  var DATA_URL_RE = /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+\/=]+$/;

  // The stored entry as an object, or null when it is missing or malformed.
  function parseThemeBootEntry(raw) {
    if (!raw || typeof raw !== "string") return null;
    var entry;
    try { entry = JSON.parse(raw); } catch (e) { return null; }
    if (!entry || typeof entry !== "object" || entry.v !== 1) return null;
    if (typeof entry.url !== "string" || !entry.url) return null;
    if (entry.glass !== "light" && entry.glass !== "dark") return null;
    if (typeof entry.dataUrl !== "string" || !DATA_URL_RE.test(entry.dataUrl)) return null;
    return entry;
  }

  // savedRaw is the raw localStorage "customBg" value (storage.js mirrors every
  // background choice there). With a mirror, the entry must be for that theme;
  // an empty or different value means the entry is stale. Without a mirror there
  // is nothing to compare, so the entry is used.
  function themeBootMatches(entry, savedRaw) {
    if (!entry) return false;
    if (savedRaw === null || savedRaw === undefined) return true;
    var saved = savedRaw;
    try { saved = JSON.parse(savedRaw); } catch (e) {}
    return saved === entry.url;
  }

  function bootBrightness(entry) {
    if (typeof entry.brightness === "number") return entry.brightness;
    return entry.glass === "light" ? 200 : 0;
  }

  function applyToBody(body, entry) {
    body.setAttribute("data-glass", entry.glass);
    // Same rule as applyBrightnessClass in theme.js.
    if (bootBrightness(entry) < 128) {
      body.classList.add("light-text");
      body.classList.remove("dark-text");
    } else {
      body.classList.add("dark-text");
      body.classList.remove("light-text");
    }
  }

  function boot() {
    var raw = null;
    var saved = null;
    try {
      raw = localStorage.getItem(BOOT_KEY);
      saved = localStorage.getItem(BG_KEY);
    } catch (e) { return; }

    var entry = parseThemeBootEntry(raw);
    if (!themeBootMatches(entry, saved)) return;

    var style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = "html>body{background-image:url(\"" + entry.dataUrl + "\");" +
      "background-repeat:no-repeat;background-position:center center;" +
      "background-attachment:fixed;background-size:cover}";
    (document.head || document.documentElement).appendChild(style);
    window.themeBootApplied = { url: entry.url, dataUrl: entry.dataUrl, glass: entry.glass, brightness: bootBrightness(entry) };

    if (document.body) {
      applyToBody(document.body, entry);
      return;
    }
    if (typeof MutationObserver !== "function") return;
    var observer = new MutationObserver(function () {
      if (!document.body) return;
      observer.disconnect();
      applyToBody(document.body, entry);
    });
    observer.observe(document.documentElement, { childList: true });
  }

  try { boot(); } catch (e) {}

  if (typeof module !== "undefined" && module.exports) {
    module.exports = { parseThemeBootEntry: parseThemeBootEntry, themeBootMatches: themeBootMatches, bootBrightness: bootBrightness, boot: boot };
  }
})();
