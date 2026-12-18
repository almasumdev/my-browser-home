// Runs first in <head>, before any stylesheet, so the chosen photo is already
// there on the very first paint. It reads one localStorage entry (written by
// theme-core.js whenever a background is applied or picked), puts the photo on
// <body> with a <style> rule, and sets the glass and the measured text tones on <body> as soon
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

  // The text and tile tones measured for this photo last time (same shape as sanitizeReadableTones in
  // theme-core.js), or null. Without them the page starts with white text and dark tiles.
  // tile is the tone the tiles were drawn in and tileA their alpha; barA is the bar glass alpha when it
  // had to be stronger than its token. The page tone itself is entry.glass (from the photo alone).
  function parseBootTones(t) {
    if (!t || typeof t !== "object") return null;
    function ink(v) { return v === "light" || v === "dark"; }
    function num(v, lo, hi) { return typeof v === "number" && isFinite(v) && v >= lo && v <= hi; }
    if (!ink(t.clock) || !ink(t.search) || !ink(t.grid)) return null;
    if (!num(t.clockVeil, 0, 0.55) || !num(t.gridVeil, 0, 0.55)) return null;
    var out = { clock: t.clock, search: t.search, grid: t.grid, clockVeil: t.clockVeil, gridVeil: t.gridVeil };
    if (ink(t.tile) && num(t.tileA, 0.5, 0.9)) {
      out.tile = t.tile; out.tileA = t.tileA;
      if (num(t.barA, 0.5, 0.9)) out.barA = t.barA;
    }
    return out;
  }

  // The one page tone (bar, tiles, search, menus, dialogs): entry.glass, written by theme-core.js from
  // the photo alone (getThemeTone), so it matches the side panel. tones is kept for the shape of the API.
  function bootGlass(entry, tones) {
    return entry.glass;
  }

  function applyToBody(body, entry) {
    var tones = parseBootTones(entry.tones);
    var glass = bootGlass(entry, tones);
    body.setAttribute("data-glass", glass);
    // The tiles always take the page tone; their alpha only when it was measured for that same tone.
    body.setAttribute("data-tile", glass);
    if (tones && tones.tile !== glass) { delete tones.tile; delete tones.tileA; delete tones.barA; }
    if (!tones) return;
    body.setAttribute("data-clock-ink", tones.clock);
    body.setAttribute("data-search-ink", tones.search);
    body.setAttribute("data-grid-ink", tones.grid);
    if (body.style && body.style.setProperty) {
      body.style.setProperty("--clock-veil", String(tones.clockVeil));
      body.style.setProperty("--grid-veil", String(tones.gridVeil));
      if (tones.tile) body.style.setProperty("--tile-a", String(tones.tileA));
      if (tones.barA) body.style.setProperty("--bar-a-" + tones.tile, String(tones.barA));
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
    var tones = parseBootTones(entry.tones);
    window.themeBootApplied = { url: entry.url, dataUrl: entry.dataUrl, glass: bootGlass(entry, tones), brightness: bootBrightness(entry),
      tone: entry.glass };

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
    module.exports = { parseThemeBootEntry: parseThemeBootEntry, themeBootMatches: themeBootMatches, bootBrightness: bootBrightness, parseBootTones: parseBootTones, bootGlass: bootGlass, boot: boot };
  }
})();
