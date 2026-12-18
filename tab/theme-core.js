// Background themes data layer: the theme list, caches, download, preview and
// image analysis. No top-level DOM access, so the new tab page and the side
// panel can both load it.
var themes = [
  { name: "Valley at dawn",     group: "land", url: "https://images.unsplash.com/photo-1506744038136-46273834b3fb?auto=format&fit=crop&w=1920&q=80" },
  { name: "Armchair by the sea", group: "city", url: "https://images.unsplash.com/photo-1519125323398-675f0ddb6308?auto=format&fit=crop&w=1920&q=80" },
  { name: "Makeup brushes",     group: "city", url: "https://images.unsplash.com/photo-1526045478516-99145907023c?auto=format&fit=crop&w=1920&q=80" },
  { name: "Tropical beach",     group: "water", url: "https://images.unsplash.com/photo-1507525428034-b723cf961d3e?auto=format&fit=crop&w=1920&q=80" },
  { name: "Above the clouds",   group: "sky", url: "https://images.unsplash.com/photo-1506765515384-028b60a970df?auto=format&fit=crop&w=1920&q=80" },
  { name: "Laptop glow",        group: "city", url: "https://images.unsplash.com/photo-1531297484001-80022131f5a1?auto=format&fit=crop&w=1920&q=80" },
  { name: "Milky Way peaks",    group: "sky", url: "https://images.unsplash.com/photo-1519681393784-d120267933ba?auto=format&fit=crop&w=1920&q=80" },
  { name: "Earth from orbit",   group: "sky", url: "https://images.unsplash.com/photo-1446776811953-b23d57bd21aa?auto=format&fit=crop&w=1920&q=80" },
  { name: "Desert road",        group: "land", url: "https://images.unsplash.com/photo-1500530855697-b586d89ba3ee?auto=format&fit=crop&w=1920&q=80" },
  { name: "City skyline",       group: "city", url: "https://images.unsplash.com/photo-1512453979798-5ea266f8880c?auto=format&fit=crop&w=1920&q=80" },
  { name: "Circuit board",      group: "city", url: "https://images.unsplash.com/photo-1518770660439-4636190af475?auto=format&fit=crop&w=1920&q=80" },
  { name: "Ocean wave",         group: "water", url: "https://images.unsplash.com/photo-1518837695005-2083093ee35b?auto=format&fit=crop&w=1920&q=80" },
  { name: "Hazy ridges",        group: "land", url: "https://images.unsplash.com/photo-1500534314209-a25ddb2bd429?auto=format&fit=crop&w=1920&q=80" },
  { name: "Lone tree",          group: "land", url: "https://images.unsplash.com/photo-1502082553048-f009c37129b9?auto=format&fit=crop&w=1920&q=80" },
  { name: "Turquoise lake",     group: "water", url: "https://images.unsplash.com/photo-1501785888041-af3ef285b470?auto=format&fit=crop&w=1920&q=80" },
  { name: "Lakeside cabin",     group: "land", url: "https://images.unsplash.com/photo-1470770841072-f978cf4d019e?auto=format&fit=crop&w=1920&q=80" },
  { name: "Misty forest",       group: "land", url: "https://images.unsplash.com/photo-1482192596544-9eb780fc7f66?auto=format&fit=crop&w=1920&q=80" },
  { name: "Mountain boathouse", group: "water", url: "https://images.unsplash.com/photo-1482192505345-5655af888cc4?auto=format&fit=crop&w=1920&q=80" },
  { name: "Neon street",        group: "city", url: "https://images.unsplash.com/photo-1519608487953-e999c86e7455?auto=format&fit=crop&w=1920&q=80" },
  { name: "Red sunset",         group: "sky", url: "https://images.unsplash.com/photo-1495567720989-cebdbdd97913?auto=format&fit=crop&w=1920&q=80" },
];

// Groups shown in the side panel, in order. A theme with no group goes in the last one.
var THEME_GROUPS = [
  { id: "land",  name: "Landscapes" },
  { id: "water", name: "Water" },
  { id: "sky",   name: "Sky and space" },
  { id: "city",  name: "City and objects" }
];

var THEME_CACHE_KEY = "themeCache";
var THEME_PREVIEW_CACHE_KEY = "themePreviewCache";
var THEME_ANALYSIS_WIDTH = 64;
var THEME_ANALYSIS_HEIGHT = 40;
var THEME_BAR_BAND = 0.15;
// First-paint copy of the current photo in localStorage (read by theme-boot.js).
// Keep the key name in sync with theme-boot.js.
var THEME_BOOT_KEY = "themeBoot";
var THEME_BOOT_MAX_CHARS = 1500000;
var THEME_BOOT_MAX_WIDTH = 2560;
var THEME_BOOT_STEPS = [[2560, 0.82], [2560, 0.7], [1920, 0.7], [1600, 0.6], [1280, 0.5]];
var themeBootWriteToken = 0;
// The last measured text and tile tones, { url, tones }, so a boot entry written later carries them.
var themeBootTones = null;
var themeToneEstimates = {};               // url -> photo tone for cache entries saved without one, this page only
var cachedTheme = null;
var cachedThemePreviews = {};
var pendingThemePreviewRequests = {};

function getThemeStorageValue(key) {
  return new Promise(function (resolve) {
    if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.local) {
      resolve({});
      return;
    }
    chrome.storage.local.get(key, function (result) {
      resolve(result || {});
    });
  });
}

function setThemeStorageValue(value) {
  return new Promise(function (resolve) {
    if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.local) {
      resolve();
      return;
    }
    chrome.storage.local.set(value, function () {
      if (chrome.runtime.lastError) console.warn("storage.local.set failed:", chrome.runtime.lastError.message);
      resolve();
    });
  });
}

function sanitizeThemeCacheEntry(entry) {
  if (!entry || typeof entry !== "object") return null;
  var next = Object.assign({}, entry);
  if (!next.url || typeof next.url !== "string") return null;
  if (!next.dataUrl || typeof next.dataUrl !== "string" || next.dataUrl.indexOf("data:") !== 0) {
    next.dataUrl = "";
  }
  if (next.glass !== "light" && next.glass !== "dark") delete next.glass;
  // A tone from an older rule is dropped, so every page works it out again the same way.
  if ((next.tone !== "light" && next.tone !== "dark") || next.toneV !== PHOTO_TONE_VERSION) { delete next.tone; delete next.toneV; }
  return next;
}

function sanitizeThemePreviewCache(value) {
  var next = {};
  if (!value || typeof value !== "object") return next;

  for (var key in value) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
    if (!getThemeByUrl(key)) continue;
    if (typeof value[key] !== "string" || value[key].indexOf("data:") !== 0) continue;
    next[key] = value[key];
  }

  return next;
}

function getThemeByUrl(url) {
  for (var i = 0; i < themes.length; i++) {
    if (themes[i] && themes[i].url === url) return themes[i];
  }
  return null;
}

function createThemePlaceholder(theme) {
  var label = theme && theme.name ? theme.name : "Theme";
  var seed = 0;
  for (var i = 0; i < label.length; i++) {
    seed = (seed * 31 + label.charCodeAt(i)) % 360;
  }
  var hueA = seed;
  var hueB = (seed + 64) % 360;
  var svg = '' +
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360">' +
    '<defs><linearGradient id="g" x1="0" x2="1" y1="0" y2="1">' +
    '<stop offset="0%" stop-color="hsl(' + hueA + ', 65%, 44%)"/>' +
    '<stop offset="100%" stop-color="hsl(' + hueB + ', 70%, 22%)"/>' +
    '</linearGradient></defs>' +
    '<rect width="640" height="360" fill="url(#g)"/>' +
    '<circle cx="510" cy="88" r="88" fill="rgba(255,255,255,0.14)"/>' +
    '<circle cx="122" cy="298" r="108" fill="rgba(255,255,255,0.08)"/>' +
    '<text x="32" y="316" fill="rgba(255,255,255,0.92)" font-size="34" font-family="system-ui, sans-serif" font-weight="700">' + label + '</text>' +
    '</svg>';
  return "data:image/svg+xml," + encodeURIComponent(svg);
}

function getThemePreviewUrl(url) {
  if (cachedThemePreviews[url]) {
    return cachedThemePreviews[url];
  }
  if (cachedTheme && cachedTheme.url === url && cachedTheme.dataUrl) {
    return cachedTheme.dataUrl;
  }
  return createThemePlaceholder(getThemeByUrl(url));
}

function getThemePreviewSourceUrl(url) {
  try {
    var parsed = new URL(url);
    if (/images\.unsplash\.com$/i.test(parsed.hostname)) {
      parsed.searchParams.set("auto", "format");
      parsed.searchParams.set("fit", "crop");
      parsed.searchParams.set("w", "640");
      parsed.searchParams.set("q", "60");
    }
    return parsed.href;
  } catch (e) {
    return url;
  }
}

function reportThemeIssue(url, message) {
  if (typeof reportHandledIssue === "function") {
    reportHandledIssue("theme-image", message, { url: url });
  }
}

function blobToDataUrl(blob) {
  return new Promise(function (resolve, reject) {
    var reader = new FileReader();
    reader.onload = function () { resolve(reader.result); };
    reader.onerror = function () { reject(new Error("Failed to read theme blob")); };
    reader.readAsDataURL(blob);
  });
}

function loadImageFromUrl(url) {
  return new Promise(function (resolve, reject) {
    var img = new Image();
    img.onload = function () { resolve(img); };
    img.onerror = function () { reject(new Error("Failed to load theme image")); };
    img.src = url;
  });
}

async function preloadCache() {
  var result = await getThemeStorageValue([THEME_CACHE_KEY, THEME_PREVIEW_CACHE_KEY]);
  cachedTheme = sanitizeThemeCacheEntry(result[THEME_CACHE_KEY]) || null;
  cachedThemePreviews = sanitizeThemePreviewCache(result[THEME_PREVIEW_CACHE_KEY]);
  if (cachedTheme && cachedTheme.url && cachedTheme.dataUrl && !cachedThemePreviews[cachedTheme.url]) {
    cachedThemePreviews[cachedTheme.url] = cachedTheme.dataUrl;
    await setThemeStorageValue({ [THEME_PREVIEW_CACHE_KEY]: cachedThemePreviews });
  }
}

// Which glass to use for a brightness value on its own.
function glassFromBrightness(brightness) {
  return brightness < 128 ? "dark" : "light";
}

// The glass of a themeCache entry. Entries saved before glass existed fall back
// to their brightness.
function getThemeGlass(entry) {
  if (entry && (entry.glass === "light" || entry.glass === "dark")) return entry.glass;
  if (entry && typeof entry.brightness === "number") return glassFromBrightness(entry.brightness);
  return "dark";
}

// ----- The one page tone (new tab bar, shortcut tiles, search, menus, dialogs and the side panel) -----
// It comes from the photo alone (photoPageTone), worked out once from the saved photo bytes, so the new
// tab, its first paint and the side panel always agree. Icons never change it.

// The page tone for a themeCache entry: the tone saved with it, else the one this page worked out from
// the same photo (ensureThemeTone), else the old top-band glass for the moment that takes. No photo: dark.
function getThemeTone(entry) {
  if (!entry) return "dark";
  if ((entry.tone === "light" || entry.tone === "dark") && entry.toneV === PHOTO_TONE_VERSION) return entry.tone;
  if (entry.url && themeToneEstimates[entry.url]) return themeToneEstimates[entry.url];
  return getThemeGlass(entry);
}

// For an entry saved without the current tone: works it out from its photo and saves it with the entry
// (once), so every page reads the same value from then on. Resolves to true when getThemeTone(entry)
// may have changed.
async function ensureThemeTone(entry) {
  if (!entry || !entry.url || !entry.dataUrl) return false;
  if ((entry.tone === "light" || entry.tone === "dark") && entry.toneV === PHOTO_TONE_VERSION) return false;
  if (themeToneEstimates[entry.url]) return false;
  try {
    var result = analyzeImage(await loadImageFromUrl(entry.dataUrl));
    if (result.tone !== "light" && result.tone !== "dark") return false;
    themeToneEstimates[entry.url] = result.tone;
    if (cachedTheme && cachedTheme.url === entry.url && cachedTheme.dataUrl === entry.dataUrl && cachedTheme.tone !== result.tone) {
      cachedTheme = Object.assign({}, cachedTheme, { tone: result.tone, toneV: PHOTO_TONE_VERSION });
      await setThemeStorageValue({ [THEME_CACHE_KEY]: cachedTheme });
    }
    return true;
  } catch (e) {
    return false;
  }
}

// Picks light or dark glass. The bar sits over the top 15 percent of the photo:
// if that band is 128 or brighter, use light glass even when the whole photo is
// darker. Otherwise follow the whole-photo brightness.
function pickGlass(canvas, brightness) {
  var ctx = canvas && canvas.getContext ? canvas.getContext("2d") : null;
  if (ctx) {
    var bandHeight = Math.max(1, Math.round(canvas.height * THEME_BAR_BAND));
    var data = ctx.getImageData(0, 0, canvas.width, bandHeight).data;
    var total = 0;
    var count = data.length / 4;
    for (var i = 0; i < data.length; i += 4) {
      total += (data[i] * 299 + data[i + 1] * 587 + data[i + 2] * 114) / 1000;
    }
    if (count > 0 && total / count >= 128) return "light";
  }
  return glassFromBrightness(brightness);
}

// The page tone from the photo alone. data: RGBA bytes of the photo drawn (stretched) on the w x h
// analysis canvas, which is itself a blur. The glass sits over two fixed bands of the photo: the top bar
// over the top 10%, the shortcut row over 55% to 80% of the height and 15% to 85% of the width. Their mean
// WCAG luminance, weighted toward the row (PHOTO_TONE_ROW_WEIGHT), decides: light glass from
// PHOTO_TONE_LIGHT_FROM up. Within PHOTO_TONE_DEAD of that line, the glass that stands out more from
// the photo wins (its colour at its lowest alpha against the photo, by contrast ratio).
// Returns { tone, lum, barLum, rowLum, dead }.
function photoPageTone(data, w, h) {
  function lumAt(x, y) { var i = (y * w + x) * 4; return rgbLuminance([data[i], data[i + 1], data[i + 2]]); }
  function rgbAt(x, y) { var i = (y * w + x) * 4; return [data[i], data[i + 1], data[i + 2]]; }
  var barSum = 0, barN = 0, rowSum = 0, rowN = 0, mix = [];
  var barRows = Math.max(1, Math.round(h * PHOTO_TONE_BAR_BAND));
  for (var y = 0; y < barRows; y++) for (var x = 0; x < w; x++) { barSum += lumAt(x, y); barN++; mix.push(rgbAt(x, y)); }
  var y0 = Math.floor(h * PHOTO_TONE_ROW_BAND[0]), y1 = Math.max(y0 + 1, Math.ceil(h * PHOTO_TONE_ROW_BAND[1]));
  var x0 = Math.floor(w * PHOTO_TONE_ROW_SIDE), x1 = Math.max(x0 + 1, Math.ceil(w * (1 - PHOTO_TONE_ROW_SIDE)));
  var rowPx = [];
  for (var ry = y0; ry < y1 && ry < h; ry++) for (var rx = x0; rx < x1 && rx < w; rx++) { rowSum += lumAt(rx, ry); rowN++; rowPx.push(rgbAt(rx, ry)); }
  var barLum = barN ? barSum / barN : 0, rowLum = rowN ? rowSum / rowN : 0;
  var lum = barLum * (1 - PHOTO_TONE_ROW_WEIGHT) + rowLum * PHOTO_TONE_ROW_WEIGHT;
  var tone = lum >= PHOTO_TONE_LIGHT_FROM ? "light" : "dark";
  var dead = Math.abs(lum - PHOTO_TONE_LIGHT_FROM) < PHOTO_TONE_DEAD;
  if (dead) {
    var under = meanRgb(rowPx.length ? rowPx : mix);
    var ul = rgbLuminance(under);
    var standOut = function (t) {
      var p = PHOTO_TONE_PROBE[t];
      var col = mixRgb([Math.min(under[0] * p.br, 255), Math.min(under[1] * p.br, 255), Math.min(under[2] * p.br, 255)], p.tint, p.a);
      return luminanceContrast(rgbLuminance(col), ul);
    };
    tone = standOut("light") > standOut("dark") ? "light" : "dark";
  }
  return { tone: tone, lum: lum, barLum: barLum, rowLum: rowLum, dead: dead };
}

// Measures a photo on a small canvas (64 x 40). Returns the whole-photo
// brightness, the glass to use (top band only, kept for old readers), the estimated page tone, and the canvas.
function analyzeImage(img) {
  var canvas = document.createElement("canvas");
  canvas.width = THEME_ANALYSIS_WIDTH;
  canvas.height = THEME_ANALYSIS_HEIGHT;
  var ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

  var data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  var total = 0;
  for (var i = 0; i < data.length; i += 4) {
    total += (data[i] * 299 + data[i + 1] * 587 + data[i + 2] * 114) / 1000;
  }
  var brightness = total / (data.length / 4);

  var tone = "";
  try { tone = photoPageTone(data, canvas.width, canvas.height).tone; } catch (e) {}
  return { brightness: brightness, glass: pickGlass(canvas, brightness), tone: tone, canvas: canvas };
}

async function downloadAndCache(url) {
  var response = await fetch(url, { cache: "force-cache", credentials: "omit" });
  if (!response.ok) throw new Error("Failed to download theme image");

  var blob = await response.blob();
  var objectUrl = URL.createObjectURL(blob);
  try {
    var img = await loadImageFromUrl(objectUrl);
    var result = analyzeImage(img);
    var dataUrl = await blobToDataUrl(blob);
    cachedTheme = sanitizeThemeCacheEntry({ url: url, dataUrl: dataUrl, brightness: result.brightness, glass: result.glass,
      tone: result.tone, toneV: PHOTO_TONE_VERSION });
    cachedThemePreviews[url] = dataUrl;
    // Two writes: if the preview map ever outgrows the storage quota, the photo
    // itself must still be saved so it shows offline.
    await setThemeStorageValue({ [THEME_CACHE_KEY]: cachedTheme });
    await setThemeStorageValue({ [THEME_PREVIEW_CACHE_KEY]: cachedThemePreviews });
    return { dataUrl: dataUrl, brightness: result.brightness, glass: result.glass, tone: result.tone };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

// Gets a theme photo ready to show: from themeCache when it is already there,
// otherwise it downloads, measures and writes themeCache. Resolves to
// { dataUrl, brightness, glass }. Rejects for a url that is not a known theme or
// when the download fails.
async function resolveThemeImage(url) {
  if (!url || !getThemeByUrl(url)) throw new Error("Unknown theme");
  if (cachedTheme && cachedTheme.url === url && cachedTheme.dataUrl) {
    return {
      dataUrl: cachedTheme.dataUrl,
      brightness: cachedTheme.brightness,
      glass: getThemeGlass(cachedTheme),
      tone: getThemeTone(cachedTheme)
    };
  }
  return downloadAndCache(url);
}

// Saves the chosen background and queues a sync. Call it after resolveThemeImage
// so themeCache is written first. Resolves to true when something was saved.
async function persistThemeChoice(url) {
  // Compared and written under the local data lock, then marked dirty (customBg is a synced key).
  var changed = await mutateSyncData(["customBg"], function (got) {
    if (got.customBg === url) return null;
    return { set: { customBg: url }, dirty: ["customBg"], result: true };
  });
  await writeThemeBootCache(url);
  return !!changed;
}

// ----- First-paint cache (localStorage, this device only, never synced) -----

function readThemeBootEntry() {
  try {
    var raw = localStorage.getItem(THEME_BOOT_KEY);
    var entry = raw ? JSON.parse(raw) : null;
    return entry && typeof entry === "object" && entry.v === 1 ? entry : null;
  } catch (e) {
    return null;
  }
}

function clearThemeBootCache() {
  themeBootWriteToken++;
  try { localStorage.removeItem(THEME_BOOT_KEY); } catch (e) {}
}

// A copy of the photo that fits comfortably in localStorage: the photo itself
// when it is small enough, otherwise a JPEG re-drawn smaller until it fits.
// Resolves to "" when nothing fits.
async function buildThemeBootImage(dataUrl) {
  if (typeof dataUrl !== "string" || !/^data:image\/(jpeg|png|webp);base64,/.test(dataUrl.slice(0, 40))) return "";
  var img = await loadImageFromUrl(dataUrl);
  var width = img.naturalWidth || img.width;
  var height = img.naturalHeight || img.height;
  if (!width || !height) return "";
  if (dataUrl.length <= THEME_BOOT_MAX_CHARS && width <= THEME_BOOT_MAX_WIDTH) return dataUrl;

  for (var i = 0; i < THEME_BOOT_STEPS.length; i++) {
    var scale = Math.min(1, THEME_BOOT_STEPS[i][0] / width);
    var canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
    var out = canvas.toDataURL("image/jpeg", THEME_BOOT_STEPS[i][1]);
    if (out.length <= THEME_BOOT_MAX_CHARS) return out;
  }
  return "";
}

// Saves the photo for `url` (from themeCache) so the next new tab paints it
// straight away. Quiet on any failure (quota, no localStorage): the page then
// just loads the photo the normal way. Resolves to true when the entry is there.
async function writeThemeBootCache(url) {
  var token = ++themeBootWriteToken;
  try {
    if (!url || !cachedTheme || cachedTheme.url !== url || !cachedTheme.dataUrl) return false;
    await ensureThemeTone(cachedTheme);
    if (token !== themeBootWriteToken || !cachedTheme || cachedTheme.url !== url) return false;
    var glass = getThemeTone(cachedTheme);
    var existing = readThemeBootEntry();
    if (existing && existing.url === url && existing.dataUrl) {
      if (existing.glass === glass) return true;
      existing.glass = glass;
      try { localStorage.setItem(THEME_BOOT_KEY, JSON.stringify(existing)); return true; } catch (e) { return false; }
    }

    var image = await buildThemeBootImage(cachedTheme.dataUrl);
    if (token !== themeBootWriteToken) return false;
    if (!image) {
      clearThemeBootCache();
      return false;
    }
    var entry = { v: 1, url: url, glass: glass, dataUrl: image };
    if (typeof cachedTheme.brightness === "number") entry.brightness = cachedTheme.brightness;
    var tones = themeBootTones && themeBootTones.url === url ? themeBootTones.tones
      : (existing && existing.url === url ? sanitizeReadableTones(existing.tones) : null);
    if (tones) entry.tones = tones;
    try {
      localStorage.setItem(THEME_BOOT_KEY, JSON.stringify(entry));
    } catch (e) {
      // Quota: drop the old entry so a different photo is never shown.
      try { localStorage.removeItem(THEME_BOOT_KEY); } catch (e2) {}
      return false;
    }
    return true;
  } catch (e) {
    return false;
  }
}

async function downloadThemePreview(url) {
  if (!url) return "";
  if (cachedThemePreviews[url]) return cachedThemePreviews[url];
  if (pendingThemePreviewRequests[url]) return pendingThemePreviewRequests[url];

  pendingThemePreviewRequests[url] = fetch(getThemePreviewSourceUrl(url), { cache: "force-cache", credentials: "omit" })
    .then(function (response) {
      if (!response.ok) throw new Error("Failed to download theme preview");
      return response.blob();
    })
    .then(blobToDataUrl)
    .then(async function (dataUrl) {
      if (!dataUrl) return "";
      cachedThemePreviews[url] = dataUrl;
      await setThemeStorageValue({ [THEME_PREVIEW_CACHE_KEY]: cachedThemePreviews });
      return dataUrl;
    })
    .catch(function () {
      return "";
    })
    .then(function (result) {
      delete pendingThemePreviewRequests[url];
      return result;
    }, function (error) {
      delete pendingThemePreviewRequests[url];
      throw error;
    });

  return pendingThemePreviewRequests[url];
}

function ensureThemePreview(url, img) {
  if (!url || cachedThemePreviews[url] || (cachedTheme && cachedTheme.url === url && cachedTheme.dataUrl)) {
    return;
  }

  downloadThemePreview(url).then(function (dataUrl) {
    if (!dataUrl || !img || img.dataset.themeUrl !== url) return;
    img.src = dataUrl;
  });
}

/* ===== Readable text and tiles on any photo (pure, no DOM) =====
 * Needs favicon-core.js (rgbLuminance, luminanceContrast, mixRgb, decideIconLayer).
 * The page side (tab/scripts/readability.js) measures the photo under each area and feeds the pixels in.
 * A pixel list is an array of [r, g, b].
 */

var READ_INK_TARGET = 4.5;                 // text contrast every area must reach
var READ_VEIL_MAX = 0.55;
var READ_VEIL_KEEP_WHITE = 0.30;           // white stays when a veil this light or lighter is enough
var READ_VEIL_RGB = { light: [6, 10, 18], dark: [248, 250, 252] };   // dark veil behind white, light behind dark
var READ_INK_RGB = { light: [255, 255, 255], dark: [14, 20, 32] };
var READ_FAILED_VEIL = 0.35;
var READ_HALO_MAX = 0.85;                  // a soft pill right behind one label's text, when the row veil cannot do it

// Layer one: the frosted glass every shortcut tile uses (shortcuts.css: the tint at --tile-a over the
// photo blurred, saturated and brightened by br). The photo shows through; the icons read because of
// their plates and rings (layer two), not because the tile is opaque. The alpha starts at amin and only
// rises (steps of .05, up to TILE_GLASS_ALPHA_MAX) until every tile stands apart from the photo right
// behind it by TILE_SEPARATION. Where even that is not enough (white tile on white snow), the edge
// highlight and the shadow still draw it.
var TILE_GLASS = {
  dark: { tint: [17, 23, 35], br: 0.85, amin: 0.32 },
  light: { tint: [247, 249, 252], br: 1.08, amin: 0.40 }
};
var TILE_GLASS_ALPHA_MAX = 0.55;
var TILE_SEPARATION = 1.25;                // tile against its own backdrop
var TILE_ALPHA_MAX = 0.90;                 // the bar glass may go this far (barCandidate)
var TILE_DARK_MAX_LUM = 0.06;              // the bar glass must be clearly dark
var TILE_LIGHT_MIN_LUM = 0.65;             // or clearly light

// The page tone from the photo (photoPageTone). PHOTO_TONE_VERSION changes whenever the rule does, so
// tones saved by an older rule are worked out again.
var PHOTO_TONE_VERSION = 2;
var PHOTO_TONE_BAR_BAND = 0.10;            // the top bar sits over the top 10% of the photo
var PHOTO_TONE_ROW_BAND = [0.55, 0.80];    // the shortcut row, as a share of the photo's height
var PHOTO_TONE_ROW_SIDE = 0.15;            // and 15% to 85% of its width
var PHOTO_TONE_ROW_WEIGHT = 0.75;          // the row counts three times as much as the bar band
var PHOTO_TONE_LIGHT_FROM = 0.15;          // weighted mean luminance from which the glass is light; on the
                                           // 20 built-in photos the night and black ones stay under it
// The glass used for the dead-band comparison, frozen here so a change to the tile glass never moves a tone.
var PHOTO_TONE_PROBE = {
  dark: { tint: [17, 23, 35], br: 0.75, a: 0.50 },
  light: { tint: [247, 249, 252], br: 1.15, a: 0.55 }
};
var PHOTO_TONE_DEAD = 0.015;               // within this of the line, the glass that stands out more wins

// The bar glass (tokens.css, --g-filter and --g-tint): the photo under the bar brightened or darkened,
// then the tint at alpha a. ink2 is the bar's weaker ink (--t2), so when it reads, all of the bar does.
// The alpha only rises (steps of .05, up to TILE_ALPHA_MAX) when ink2 would drop under 4.5:1 or the bar
// would not be clearly dark or light, the same bounds as the tiles, so both look like one tone.
var BAR_GLASS = {
  dark: { tint: [17, 23, 35], br: 0.72, a: 0.58, ink2: [214, 221, 232] },
  light: { tint: [247, 249, 252], br: 1.2, a: 0.72, ink2: [54, 65, 82] }
};
var BAR_INK_TARGET = 4.5;

// Tones when there is no photo (the navy page) and when the photo could not be measured.
var READ_TONES_NO_PHOTO = { clock: "light", search: "light", grid: "light", clockVeil: 0, gridVeil: 0 };
var READ_TONES_FAILED = { clock: "light", search: "light", grid: "light", clockVeil: READ_FAILED_VEIL, gridVeil: READ_FAILED_VEIL, tile: "dark", tileA: 0.45 };
var READ_TONE_NO_PHOTO = "dark";           // the navy page: one dark tone for the bar and the tiles

// 10th percentile: the darkest (or brightest) tenth of the area still has to read.
function lowPercentile(values, p) {
  if (!values.length) return 21;
  // A selection on a typed copy gives the same value as a full sort, without the sort.
  return kthSmallest(Float64Array.from(values), Math.min(values.length - 1, Math.floor(p * values.length)));
}

// The value at index k once arr is sorted ascending. Reorders arr (quickselect).
function kthSmallest(arr, k) {
  var lo = 0, hi = arr.length - 1;
  while (lo < hi) {
    var pivot = arr[(lo + hi) >> 1], i = lo, j = hi;
    while (i <= j) {
      while (arr[i] < pivot) i++;
      while (arr[j] > pivot) j--;
      if (i <= j) { var t = arr[i]; arr[i] = arr[j]; arr[j] = t; i++; j--; }
    }
    if (k <= j) hi = j;
    else if (k >= i) lo = i;
    else return arr[k];
  }
  return arr[k];
}

// Luminance of each pixel of a sample set, worked out once per set (the same pixels are measured many
// times, with every ink and veil step).
var pixelLumCache = typeof WeakMap === "function" ? new WeakMap() : null;
function pixelLuminances(pixels) {
  var hit = pixelLumCache && pixelLumCache.get(pixels);
  if (hit && hit.length === pixels.length) return hit;
  var lum = new Float64Array(pixels.length);
  for (var i = 0; i < pixels.length; i++) lum[i] = rgbLuminance(pixels[i]);
  if (pixelLumCache) pixelLumCache.set(pixels, lum);
  return lum;
}

// Contrast of the ink on the area at its 10th percentile, with a veil of strength a over it.
function inkContrastWithVeil(pixels, ink, a) {
  var il = rgbLuminance(READ_INK_RGB[ink]), veil = READ_VEIL_RGB[ink], out = new Float64Array(pixels.length);
  var i;
  if (!out.length) return 21;
  if (a) {
    // The same arithmetic as mixRgb, without a colour array per pixel.
    var k = 1 - a, v0 = veil[0] * a, v1 = veil[1] * a, v2 = veil[2] * a, p;
    for (i = 0; i < pixels.length; i++) {
      p = pixels[i];
      out[i] = luminanceContrast(il, 0.2126 * srgbToLinear(p[0] * k + v0) + 0.7152 * srgbToLinear(p[1] * k + v1) + 0.0722 * srgbToLinear(p[2] * k + v2));
    }
  } else {
    var lum = pixelLuminances(pixels);
    for (i = 0; i < pixels.length; i++) out[i] = luminanceContrast(il, lum[i]);
  }
  return kthSmallest(out, Math.min(out.length - 1, Math.floor(0.1 * out.length)));
}

// The lightest veil (0 to max, steps of .05) that lets ink reach the target. max when nothing does.
function veilFor(pixels, ink, target, max) {
  target = target || READ_INK_TARGET;
  max = typeof max === "number" ? max : READ_VEIL_MAX;
  if (!pixels || !pixels.length) return 0;
  for (var step = 0; step * 0.05 <= max + 1e-9; step++) {
    var a = Math.round(step * 5) / 100;
    if (inkContrastWithVeil(pixels, ink, a) >= target) return a;
  }
  return max;
}

// Ink and veil for one text area. White or dark ink (#0e1420), whichever reads with no veil (white on a
// tie). Otherwise the lighter veil wins, but white stays while a veil of .30 or less is enough.
// Returns { ink: "light" | "dark", veil }.
function pickRegionInk(pixels) {
  var vw = veilFor(pixels, "light"), vd = veilFor(pixels, "dark");
  if (vw === 0) return { ink: "light", veil: 0 };
  if (vd === 0) return { ink: "dark", veil: 0 };
  if (vw <= READ_VEIL_KEEP_WHITE) return { ink: "light", veil: vw };
  if (vd < vw) return { ink: "dark", veil: vd };
  return { ink: "light", veil: vw };
}

// Ink, veil and halos for a group of text pieces that share one ink: the shortcut labels, or the clock
// and the date. groups: one pixel list per piece (the photo under that piece's own text). cover: per
// piece, the share of the area veil that really lands on it (the veil is a blurred pill, weaker near its
// edges; 1 when left out). The worst piece decides, so a small label on a dark patch is not outvoted.
//   1. One area veil (.55 or less) that gets every piece to 4.5:1: the same choice as pickRegionInk
//      (no veil first, white on a tie, white while .30 or less is enough, else the lighter veil).
//   2. Otherwise no area veil, and each piece that needs it gets its own soft pill (halo, up to .85) in
//      the opposite tone, as light as it can be. The ink with fewer pieces left under 4.5:1 wins, then
//      the lighter halos, then white.
// Returns { ink, veil, halos (one per piece, 0 for none), worst (the worst piece's contrast) }.
function pickLabelsInk(groups, cover) {
  var list = [], cov = [];
  (groups || []).forEach(function (g, i) {
    if (!g || !g.length) return;
    list.push(g);
    cov.push(cover && typeof cover[i] === "number" ? Math.max(0, Math.min(1, cover[i])) : 1);
  });
  var none = (groups || []).map(function () { return 0; });
  if (!list.length) return { ink: "light", veil: 0, halos: none, worst: 21 };
  function worstAt(ink, a) {
    var w = 21;
    for (var i = 0; i < list.length; i++) w = Math.min(w, inkContrastWithVeil(list[i], ink, Math.round(a * cov[i] * 1000) / 1000));
    return w;
  }
  function rowVeil(ink) {
    for (var step = 0; step * 0.05 <= READ_VEIL_MAX + 1e-9; step++) {
      var a = Math.round(step * 5) / 100;
      if (worstAt(ink, a) >= READ_INK_TARGET) return a;
    }
    return -1;
  }
  function row(ink, veil) { return { ink: ink, veil: veil, halos: none, worst: worstAt(ink, veil) }; }
  var vw = rowVeil("light"), vd = rowVeil("dark");
  if (vw === 0) return row("light", 0);
  if (vd === 0) return row("dark", 0);
  if (vw > 0 && vw <= READ_VEIL_KEEP_WHITE) return row("light", vw);
  if (vw > 0 && vd > 0) return vd < vw ? row("dark", vd) : row("light", vw);
  if (vw > 0) return row("light", vw);
  if (vd > 0) return row("dark", vd);

  function haloPlan(ink) {
    var halos = [], fails = 0, sum = 0, worst = 21;
    list.forEach(function (g) {
      var h = READ_HALO_MAX, c = inkContrastWithVeil(g, ink, h);
      for (var step = 0; step * 0.05 <= READ_HALO_MAX + 1e-9; step++) {
        var a = Math.round(step * 5) / 100, ca = inkContrastWithVeil(g, ink, a);
        if (ca >= READ_INK_TARGET) { h = a; c = ca; break; }
      }
      if (c < READ_INK_TARGET) fails++;
      halos.push(h); sum += h; worst = Math.min(worst, c);
    });
    return { ink: ink, fails: fails, sum: sum, halos: halos, worst: worst };
  }
  var pw = haloPlan("light"), pd = haloPlan("dark");
  var p = (pd.fails < pw.fails || (pd.fails === pw.fails && pd.sum < pw.sum - 1e-9)) ? pd : pw;
  // Back to one halo per given group (empty groups get none).
  var halos = [], k = 0;
  (groups || []).forEach(function (g) { halos.push(g && g.length ? p.halos[k++] : 0); });
  return { ink: p.ink, veil: 0, halos: halos, worst: p.worst };
}

// The search box is real glass that follows its ink: white text on dark glass, or dark text on light
// glass. rgb is the mean colour of the blurred photo behind the box.
function pickGlassInk(rgb) {
  var l = rgbLuminance(rgb);
  return luminanceContrast(1, l) >= luminanceContrast(rgbLuminance(READ_INK_RGB.dark), l) ? "light" : "dark";
}

// The colour a glass tile shows over a photo colour: the backdrop brightened or darkened, then tinted.
function tileGlassColor(under, tone, alpha) {
  var g = TILE_GLASS[tone];
  return mixRgb([Math.min(under[0] * g.br, 255), Math.min(under[1] * g.br, 255), Math.min(under[2] * g.br, 255)], g.tint, alpha);
}

// The weakest separation in the row: each tile against the photo right behind it.
function tileSeparation(cols, under) {
  var worst = 21;
  for (var i = 0; i < cols.length; i++) worst = Math.min(worst, luminanceContrast(rgbLuminance(cols[i]), rgbLuminance(under[i])));
  return worst;
}

// Plates and rings the icons would get on tiles of these colours.
function countIconLayers(icons, cols) {
  var plates = 0, rings = 0;
  (icons || []).forEach(function (a) {
    if (!a || a.empty) return;
    var layer = decideIconLayer(a, cols).layer;
    if (layer === "plate") plates++;
    else if (layer === "ring") rings++;
  });
  return { plates: plates, rings: rings };
}

// One frosted glass for the shortcut row: the lowest alpha (from amin, at most TILE_GLASS_ALPHA_MAX)
// where every tile stands apart from its own backdrop by TILE_SEPARATION. cols are the composited tile
// colours, so the icons are checked against what really shows. Returns { tone, alpha, tint, br, cols,
// separation, plates, rings, valid (the separation was reached) }.
function tileCandidate(underColors, tone, iconAnalyses) {
  var under = underColors && underColors.length ? underColors : [[0, 0, 0]];
  var g = TILE_GLASS[tone];
  function colsAt(a) { return under.map(function (u) { return tileGlassColor(u, tone, a); }); }
  var alpha = g.amin, cols = colsAt(alpha), sep = tileSeparation(cols, under);
  while (sep < TILE_SEPARATION && alpha < TILE_GLASS_ALPHA_MAX - 1e-9) {
    alpha = Math.min(TILE_GLASS_ALPHA_MAX, Math.round((alpha + 0.05) * 100) / 100);
    cols = colsAt(alpha);
    sep = tileSeparation(cols, under);
  }
  var layers = countIconLayers(iconAnalyses, cols);
  return { tone: tone, alpha: alpha, tint: g.tint, br: g.br, cols: cols.map(roundRgb), separation: sep,
    plates: layers.plates, rings: layers.rings, valid: sep >= TILE_SEPARATION };
}

// The colour the bar glass shows over a photo colour.
function barGlassColor(under, tone, alpha) {
  var g = BAR_GLASS[tone];
  if (typeof alpha !== "number") alpha = g.a;
  return mixRgb([Math.min(under[0] * g.br, 255), Math.min(under[1] * g.br, 255), Math.min(under[2] * g.br, 255)], g.tint, alpha);
}

// The bar glass in one tone over the photo pixels under the bar (blurred). Over the worst tenth of the
// band the bar's weaker ink must still reach 4.5:1 and the glass must stay clearly dark (luminance .06 or
// less) or clearly light (.65 or more); the alpha rises from the token alpha until both hold.
// Returns { tone, alpha, col (the bar colour over the mean of the band), contrast, lum (worst tenth), valid }.
function barCandidate(barPixels, tone) {
  var g = BAR_GLASS[tone];
  var pixels = barPixels && barPixels.length ? barPixels : [[0, 0, 0]];
  var inkL = rgbLuminance(g.ink2);
  function measure(a) {
    var con = new Array(pixels.length), lum = new Array(pixels.length);
    for (var i = 0; i < pixels.length; i++) {
      lum[i] = rgbLuminance(barGlassColor(pixels[i], tone, a));
      con[i] = luminanceContrast(inkL, lum[i]);
    }
    // The worst tenth: the brightest for dark glass, the darkest for light glass.
    var worstLum = tone === "dark" ? -lowPercentile(lum.map(function (l) { return -l; }), 0.1) : lowPercentile(lum, 0.1);
    var contrast = lowPercentile(con, 0.1);
    var clear = tone === "dark" ? worstLum <= TILE_DARK_MAX_LUM : worstLum >= TILE_LIGHT_MIN_LUM;
    return { contrast: contrast, lum: worstLum, ok: contrast >= BAR_INK_TARGET && clear };
  }
  var step = Math.round(g.a * 20), maxStep = Math.round(TILE_ALPHA_MAX * 20);
  var alpha = g.a, r = measure(alpha);
  while (!r.ok && step < maxStep) {
    step++;
    alpha = step / 20;
    r = measure(alpha);
  }
  return { tone: tone, alpha: alpha, col: roundRgb(barGlassColor(meanRgb(pixels), tone, alpha)),
    contrast: r.contrast, lum: r.lum, valid: r.ok };
}

// Layer one for a given tone (the tone itself comes from the photo, photoPageTone): the tile glass over
// the row and the bar glass over the top band, each at the lowest alpha that keeps it clearly light or
// dark and even. Icons do not change the tone; plates and rings are only counted for the record.
// p: { tone, under, tileIcons, barPixels, barIcons }. No tone given: dark.
// Returns { tone, tile (a tileCandidate), bar (a barCandidate), plates, rings, valid }.
function pickPageTone(p) {
  p = p || {};
  var tone = p.tone === "light" ? "light" : "dark";
  var tile = tileCandidate(p.under, tone, p.tileIcons);
  var bar = barCandidate(p.barPixels, tone);
  var barLayers = countIconLayers(p.barIcons, [bar.col]);
  return { tone: tone, tile: tile, bar: bar, plates: tile.plates + barLayers.plates, rings: tile.rings + barLayers.rings,
    valid: tile.valid && bar.valid };
}

// ----- Measured tones in the first-paint cache -----
// { clock, search, grid: "light" | "dark", clockVeil, gridVeil: 0 to .55, tile: "light" | "dark", tileA: .3 to .9,
//   barA: .58 to .9 (only when the bar glass had to be stronger than its token) }.
// tile is the one tone of the page (from the photo): the bar glass (body data-glass) and the tiles follow it.
// theme-boot.js checks the same shape before it uses them.
function sanitizeReadableTones(t) {
  if (!t || typeof t !== "object") return null;
  function ink(v) { return v === "light" || v === "dark"; }
  function num(v, lo, hi) { return typeof v === "number" && isFinite(v) && v >= lo && v <= hi; }
  if (!ink(t.clock) || !ink(t.search) || !ink(t.grid)) return null;
  if (!num(t.clockVeil, 0, READ_VEIL_MAX) || !num(t.gridVeil, 0, READ_VEIL_MAX)) return null;
  var out = { clock: t.clock, search: t.search, grid: t.grid, clockVeil: t.clockVeil, gridVeil: t.gridVeil };
  if (ink(t.tile) && num(t.tileA, 0.3, TILE_ALPHA_MAX)) {
    out.tile = t.tile; out.tileA = t.tileA;
    if (num(t.barA, 0.5, TILE_ALPHA_MAX)) out.barA = t.barA;
  }
  return out;
}

// Keeps the measured tones for the photo at `url` in the first-paint entry, so the next new tab paints
// the right ink at once. Quiet on any failure. Returns true when the entry now carries them.
function rememberThemeTones(url, tones) {
  var clean = sanitizeReadableTones(tones);
  if (!url || !clean) return false;
  themeBootTones = { url: url, tones: clean };
  var existing = readThemeBootEntry();
  if (!existing || existing.url !== url) return false;
  if (JSON.stringify(existing.tones || null) === JSON.stringify(clean)) return true;
  existing.tones = clean;
  try {
    localStorage.setItem(THEME_BOOT_KEY, JSON.stringify(existing));
    return true;
  } catch (e) {
    return false;
  }
}
