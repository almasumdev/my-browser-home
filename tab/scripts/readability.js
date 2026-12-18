// Readable text and logos on any background. Measures the photo under the clock and date, the search
// box and the shortcut row, then sets on <body>:
//   data-clock-ink, data-search-ink, data-grid-ink   "light" (white text) or "dark" (#0e1420 text)
//   --clock-veil, --grid-veil                          a soft blurred veil behind that text, 0 to .55
//   data-tile, --tile-a                                the one glass every shortcut tile uses (layer one)
//   data-glass, --bar-a-dark / --bar-a-light           the bar glass, always the same tone as the tiles
//   --rail-a                                           the glass of the AI circles on the sides (ai-rails.css):
//                                                      tileCandidate per side column, the higher of the two
// The page has one tone, from the photo alone (photoPageTone in theme-core.js, set as data-glass by
// theme.js and theme-boot.js). Here the tiles and the bar get the alpha that keeps that tone clear.
// Per icon, on the shortcut tiles, the AI circles and the bar chips, it adds a plate or a thin ring only when the logo
// would fade into its tile (layer two, data-layer on the icon's box). A logo that is a square with sharp
// corners is clipped to a soft corner (data-corner="soft" on its box, clip-path on the img).
// The rules are pure functions in theme-core.js and favicon-core.js. theme.js calls readabilitySetPhoto
// whenever the shown photo changes.

var READ_CANVAS_MAX_W = 640;               // the photo is measured on a canvas this wide (or the window width)
var READ_TILE_BLUR = 16;                   // the tiles blur the photo by 16px, so their colour is measured blurred
var READ_RESIZE_MS = 150;
var READ_ICON_WAIT_MS = 1500;              // with a cached tile, wait this long for icons before picking again
var READ_ICON_SIZE = 32;

var readState = {
  photo: null,          // the data or blob URL on the body, or null for the navy page
  image: null,          // the decoded photo
  failed: false,        // the photo could not be read
  loadToken: 0,
  measure: null,        // the last measurement (under, rowLum, bar colour, ...)
  tile: null,           // the tile half of the last pickPageTone result
  bar: null,            // the bar half of it
  rail: null,           // the AI circles: { alpha, cols }, or null when there are none
  tone: (window.themeBootApplied && window.themeBootApplied.tone) || null,   // the page tone on screen
  tileKey: "",          // icon set the tone was picked for
  startedAt: Date.now(),
  timer: null,
  layerTimer: null
};
var readIconCache = new Map();             // icon src -> analyzeFaviconPixels result, or null when unreadable
var readIconCanvas = null;

/* ===== Body state ===== */

function readSetAttr(name, value) {
  if (document.body.getAttribute(name) !== value) document.body.setAttribute(name, value);
}

function readSetVar(name, value) {
  var v = String(value);
  if (document.body.style.getPropertyValue(name) !== v) document.body.style.setProperty(name, v);
}

function readApplyTones(t) {
  readSetAttr("data-clock-ink", t.clock);
  readSetAttr("data-search-ink", t.search);
  readSetAttr("data-grid-ink", t.grid);
  readSetVar("--clock-veil", t.clockVeil);
  readSetVar("--grid-veil", t.gridVeil);
}

function readApplyTile(tone, alpha) {
  readSetAttr("data-tile", tone);
  readSetVar("--tile-a", alpha);
}

// The bar, menus and dialogs take the page tone. The bar alpha is only set when it had to be stronger
// than its token (tokens.css reads --bar-a-dark or --bar-a-light).
function readApplyGlass(tone, bar) {
  readSetAttr("data-glass", tone);
  ["dark", "light"].forEach(function (t) {
    var name = "--bar-a-" + t;
    if (t === tone && bar && bar.alpha > BAR_GLASS[t].a + 1e-9) readSetVar(name, bar.alpha);
    else if (document.body.style.getPropertyValue(name)) document.body.style.removeProperty(name);
  });
}

// The page tone readability.js has applied (or the one the first paint used), or null before either.
function readabilityTone() {
  return readState.tone;
}

// The tone to draw: dark without a photo or when it failed, else the photo's tone on <body>.
function readPageTone() {
  var m = readState.measure;
  if (m && m.forceTone) return m.forceTone;
  return document.body.dataset.glass === "light" ? "light" : "dark";
}

// The theme url of the shown photo, when it is the saved one (not a preview), for the first-paint cache.
function readPhotoThemeUrl() {
  if (!readState.photo) return "";
  if (typeof cachedTheme !== "undefined" && cachedTheme && cachedTheme.dataUrl === readState.photo) return cachedTheme.url;
  var boot = window.themeBootApplied;
  if (boot && boot.dataUrl === readState.photo) return boot.url;
  return "";
}

/* ===== The photo ===== */

function readabilitySetPhoto(url) {
  url = url || null;
  if (url === readState.photo && (readState.measure || url)) {
    // Same photo: measure again once it is ready (a load in progress measures when it ends).
    if (readState.image || readState.failed || !url) readSchedule(0);
    return;
  }
  var token = ++readState.loadToken;
  readState.photo = url;
  readState.image = null;
  readState.failed = false;
  if (!url) {
    readSchedule(0);
    return;
  }
  var img = new Image();
  img.onload = function () {
    var done = function () {
      if (token !== readState.loadToken) return;
      readState.image = img;
      readSchedule(0);
    };
    if (typeof img.decode === "function") img.decode().then(done, done);
    else done();
  };
  img.onerror = function () {
    if (token !== readState.loadToken) return;
    readState.failed = true;
    readSchedule(0);
  };
  img.src = url;
}

// The page tone changed (theme.js): the tiles and the bar take it, with their alpha worked out again.
// Before the first measurement (theme.js fell back without a photo) it measures the page as it is.
function readabilityGlassChanged() {
  if (readState.measure) {
    if (readState.tone !== readPageTone()) {
      readState.tileKey = null;
      readPickTone();
    } else {
      readApplyLayers();
    }
  }
  else if (!readState.timer && !(readState.photo && !readState.image && !readState.failed)) readSchedule(0);
}

// Draws what the body shows into a canvas the size of the window (scaled down), cropped like
// background-size: cover with a centred, fixed photo. blur is in window pixels.
function readDrawBackground(w, h, scale, blur) {
  var canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  var ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (blur) ctx.filter = "blur(" + (blur * scale) + "px)";
  var img = readState.image;
  if (img) {
    var iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
    var k = Math.max(w / iw, h / ih);
    var dw = iw * k, dh = ih * k;
    ctx.drawImage(img, (w - dw) / 2 * scale, (h - dh) / 2 * scale, dw * scale, dh * scale);
  } else {
    // No photo: the navy page, linear-gradient(135deg, #0f172a, #1e293b) from base.css.
    var cx = canvas.width / 2, cy = canvas.height / 2;
    var half = (canvas.width + canvas.height) * Math.SQRT1_2 / 2;
    var d = half * Math.SQRT1_2;
    var grad = ctx.createLinearGradient(cx - d, cy - d, cx + d, cy + d);
    grad.addColorStop(0, "#0f172a");
    grad.addColorStop(1, "#1e293b");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  return { data: ctx.getImageData(0, 0, canvas.width, canvas.height).data, w: canvas.width, h: canvas.height, scale: scale };
}

// The pixels of the canvas inside a window rect, at most `cap` of them (evenly thinned).
function readPixels(pic, rect, cap) {
  var x0 = Math.max(0, Math.floor(rect.left * pic.scale)), y0 = Math.max(0, Math.floor(rect.top * pic.scale));
  var x1 = Math.min(pic.w, Math.ceil(rect.right * pic.scale)), y1 = Math.min(pic.h, Math.ceil(rect.bottom * pic.scale));
  var out = [];
  if (x1 <= x0 || y1 <= y0) return out;
  var stride = Math.max(1, Math.ceil(Math.sqrt((x1 - x0) * (y1 - y0) / (cap || 4000))));
  for (var y = y0; y < y1; y += stride) {
    for (var x = x0; x < x1; x += stride) {
      var i = (y * pic.w + x) * 4;
      out.push([pic.data[i], pic.data[i + 1], pic.data[i + 2]]);
    }
  }
  return out;
}

// Mean colour inside the circle a 48px tile covers.
function readCircleMean(pic, rect) {
  var cx = (rect.left + rect.right) / 2 * pic.scale, cy = (rect.top + rect.bottom) / 2 * pic.scale;
  var r = Math.max(1, Math.min(rect.width, rect.height) / 2 * pic.scale);
  var s = [0, 0, 0], n = 0;
  for (var y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++) {
    for (var x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) {
      if (x < 0 || y < 0 || x >= pic.w || y >= pic.h) continue;
      if ((x - cx) * (x - cx) + (y - cy) * (y - cy) > r * r) continue;
      var i = (y * pic.w + x) * 4;
      s[0] += pic.data[i]; s[1] += pic.data[i + 1]; s[2] += pic.data[i + 2]; n++;
    }
  }
  return n ? [s[0] / n, s[1] / n, s[2] / n] : [0, 0, 0];
}

function readUnion(els) {
  var r = null;
  for (var i = 0; i < els.length; i++) {
    if (!els[i]) continue;
    var b = els[i].getBoundingClientRect();
    if (!b.width || !b.height) continue;
    r = r ? { left: Math.min(r.left, b.left), top: Math.min(r.top, b.top), right: Math.max(r.right, b.right), bottom: Math.max(r.bottom, b.bottom) }
      : { left: b.left, top: b.top, right: b.right, bottom: b.bottom };
  }
  if (r) { r.width = r.right - r.left; r.height = r.bottom - r.top; }
  return r;
}

// The AI circles on screen, per group: the left column, the right column, the narrow row.
var READ_RAIL_IDS = ["ai-rail-left", "ai-rail-right", "ai-row"];
function readRailDiscs(id) {
  var host = document.getElementById(id);
  if (!host) return [];
  return Array.prototype.filter.call(host.querySelectorAll(".ai-disc"), function (el) {
    return el.getClientRects().length > 0;
  });
}

function readTileEls() {
  return Array.prototype.slice.call(document.querySelectorAll("#shortcut-grid .shortcut-icon-wrapper, #shortcut-grid .add-icon"));
}

// The tight box of an element's text (the line boxes, not the whole block), or null.
function readTextRect(el) {
  var r = null;
  try {
    var range = document.createRange();
    range.selectNodeContents(el);
    var rects = range.getClientRects();
    for (var i = 0; i < rects.length; i++) {
      var b = rects[i];
      if (!b.width || !b.height) continue;
      r = r ? { left: Math.min(r.left, b.left), top: Math.min(r.top, b.top), right: Math.max(r.right, b.right), bottom: Math.max(r.bottom, b.bottom) }
        : { left: b.left, top: b.top, right: b.right, bottom: b.bottom };
    }
  } catch (e) {}
  if (!r) {
    var e2 = el.getBoundingClientRect();
    if (!e2.width || !e2.height) return null;
    r = { left: e2.left, top: e2.top, right: e2.right, bottom: e2.bottom };
  }
  r.width = r.right - r.left;
  r.height = r.bottom - r.top;
  return r;
}

function readNormalCdf(z) {
  // Abramowitz and Stegun 7.1.26, plenty for a veil share.
  var t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
  var erf = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z / 2);
  return z >= 0 ? (1 + erf) / 2 : (1 - erf) / 2;
}

// How much of the area veil (the ::before of host, a pill blurred by its filter) lands on a rect: the
// blurred pill's strength at the rect's centre, 0 to 1. Read from the computed style, so it follows the CSS.
function readVeilCover(host, rect) {
  if (!host || !rect) return 1;
  try {
    var cs = getComputedStyle(host, "::before"), hb = host.getBoundingClientRect();
    var top = parseFloat(cs.top), right = parseFloat(cs.right), bottom = parseFloat(cs.bottom), left = parseFloat(cs.left);
    if (![top, right, bottom, left].every(isFinite)) return 1;
    var x0 = hb.left + left, x1 = hb.right - right, y0 = hb.top + top, y1 = hb.bottom - bottom;
    var blur = /blur\(([\d.]+)px\)/.exec(cs.filter || "");
    var sd = blur ? Math.max(0.5, parseFloat(blur[1])) : 0.5;
    var cx = (rect.left + rect.right) / 2, cy = (rect.top + rect.bottom) / 2;
    return (readNormalCdf((x1 - cx) / sd) - readNormalCdf((x0 - cx) / sd)) * (readNormalCdf((y1 - cy) / sd) - readNormalCdf((y0 - cy) / sd));
  } catch (e) {
    return 1;
  }
}

// Ink, veil and per-piece halos for text pieces that share one ink (pickLabelsInk). veilHost carries the
// area veil. Returns { ink, veil, worst, halos: [{ el, h }] }.
function readTextPieces(pic, els, veilHost, cap) {
  var groups = [], cover = [], kept = [];
  els.forEach(function (el) {
    var r = readTextRect(el);
    if (!r) return;
    var px = readPixels(pic, r, cap);
    if (!px.length) return;
    groups.push(px);
    cover.push(readVeilCover(veilHost, r));
    kept.push(el);
  });
  var pick = pickLabelsInk(groups, cover);
  return { ink: pick.ink, veil: pick.veil, worst: pick.worst,
    halos: kept.map(function (el, i) { return { el: el, h: pick.halos[i] || 0 }; }) };
}

// A soft pill behind one piece of text, in the veil tone of its area (theme.css, [data-halo]).
function readApplyHalos(list) {
  var on = new Set();
  list.forEach(function (item) {
    if (!item.h) return;
    on.add(item.el);
    item.el.setAttribute("data-halo", "");
    item.el.style.setProperty("--halo-a", String(item.h));
  });
  document.querySelectorAll(".time-container [data-halo], .shortcuts-wrapper [data-halo]").forEach(function (el) {
    if (on.has(el)) return;
    el.removeAttribute("data-halo");
    el.style.removeProperty("--halo-a");
  });
}

/* ===== Measuring ===== */

function readSchedule(delay) {
  clearTimeout(readState.timer);
  readState.timer = setTimeout(readMeasure, delay);
}

function readMeasure() {
  readState.timer = null;
  if (readState.photo && !readState.image && !readState.failed) return;   // still loading: keep the cached tones
  var w = document.documentElement.clientWidth || window.innerWidth;
  var h = document.documentElement.clientHeight || window.innerHeight;
  if (!w || !h) return;

  var tones, m = { under: [], rowLum: 0, bar: [0, 0, 0], barPx: [] };
  try {
    if (readState.failed) throw new Error("photo unreadable");
    var scale = Math.min(1, READ_CANVAS_MAX_W / w);
    var sharp = readDrawBackground(w, h, scale, 0);
    var soft = readDrawBackground(w, h, scale, READ_TILE_BLUR);

    var tiles = readTileEls();
    m.under = tiles.map(function (el) { return readCircleMean(soft, el.getBoundingClientRect()); });
    m.rails = READ_RAIL_IDS.map(function (id) {
      return readRailDiscs(id).map(function (el) { return readCircleMean(soft, el.getBoundingClientRect()); });
    });
    var row = readUnion(tiles);
    if (row) {
      var band = readPixels(soft, { left: 40, right: w - 40, top: row.top - 16, bottom: row.bottom + 16 }, 6000);
      m.rowLum = band.length ? lowPercentile(band.map(rgbLuminance), 0.5) : 0;
    }
    var bar = document.getElementById("bookmark-bar");
    var barRect = bar ? bar.getBoundingClientRect() : { left: 0, top: 0, right: w, bottom: 48 };
    m.barPx = readPixels(soft, { left: 0, top: 0, right: w, bottom: Math.max(1, barRect.bottom) }, 3000);
    m.bar = meanRgb(m.barPx);

    if (!readState.image) {
      tones = Object.assign({}, READ_TONES_NO_PHOTO);
      m.forceTone = READ_TONE_NO_PHOTO;
    } else {
      // Each piece of text on its own: the worst one decides (pickLabelsInk).
      var clockEls = [document.getElementById("time"), document.getElementById("date")].filter(Boolean);
      var clock = readTextPieces(sharp, clockEls, document.querySelector(".digital-display"), 6000);
      var labelEls = Array.prototype.slice.call(document.querySelectorAll("#shortcut-grid .shortcut-label, #shortcut-grid .add-text"));
      var grid = readTextPieces(sharp, labelEls, document.getElementById("shortcut-grid"), 600);
      m.halos = clock.halos.concat(grid.halos);
      m.worst = { clock: clock.worst, grid: grid.worst };
      var sw = document.querySelector(".search-wrapper");
      var sr = sw ? sw.getBoundingClientRect() : null;
      var search = sr && sr.width > 100
        ? pickGlassInk(meanRgb(readPixels(soft, { left: sr.left + 20, right: sr.right - 60, top: sr.top, bottom: sr.bottom }, 3000)))
        : "light";
      tones = { clock: clock.ink, clockVeil: clock.veil, grid: grid.ink, gridVeil: grid.veil, search: search };
    }
  } catch (e) {
    tones = Object.assign({}, READ_TONES_FAILED);
    var fail = TILE_GLASS.dark;
    m = { under: [], rowLum: 0, bar: [64, 64, 64], barPx: [[64, 64, 64]], failed: true, forceTone: "dark",
      fixed: { tone: "dark",
        tile: { tone: "dark", alpha: READ_TONES_FAILED.tileA, cols: [roundRgb(tileGlassColor([96, 96, 96], "dark", READ_TONES_FAILED.tileA))], tint: fail.tint, br: fail.br },
        bar: barCandidate([[64, 64, 64]], "dark") } };
  }

  readApplyTones(tones);
  readApplyHalos(m.halos || []);
  readState.measure = m;
  readState.tones = tones;
  readState.tileKey = null;
  readPickTone();
}

/* ===== Layer one: the page tone (the tiles and the bar glass) ===== */

function readShortcutImgs() {
  return Array.prototype.slice.call(document.querySelectorAll("#shortcut-grid img.shortcut-icon"));
}

// The chip icons on screen (none at 600px and below, where the chips are hidden).
function readBarImgs() {
  return Array.prototype.slice.call(document.querySelectorAll("#bookmark-bar img.bar-chip-fav")).filter(function (img) {
    var box = readIconBox(img) || img;
    return box.getClientRects().length > 0;
  });
}

function readIconsPending(imgs) {
  for (var i = 0; i < imgs.length; i++) {
    if (imgs[i].classList.contains("fav-loading") || !imgs[i].complete) return true;
  }
  return false;
}

// The bar has not drawn its chips (or its empty line) yet.
function readBarPending() {
  var items = document.getElementById("bookmark-bar-items");
  return !!items && !items.firstElementChild;
}

function readAnalyses(imgs, keys, prefix) {
  var out = [];
  imgs.forEach(function (img) {
    var an = readAnalyze(img);
    if (an) { out.push(an); keys.push(prefix + (img.currentSrc || img.src)); }
  });
  return out;
}

// Picks the page tone once per photo, size or icon set (row icons and bar chip icons). With a tone from
// the cache on screen it first gives the icons and the bar a moment to load, so the tone does not change twice.
function readPickTone() {
  var m = readState.measure;
  if (!m) return;
  var tileImgs = readShortcutImgs(), barImgs = readBarImgs(), keys = [];
  var tileIcons = readAnalyses(tileImgs, keys, "t:");
  var barIcons = readAnalyses(barImgs, keys, "b:");
  var key = keys.sort().join("\n");
  if (readState.tileKey === key && readState.tile) {
    readApplyLayers();
    return;
  }
  var hasCachedTile = document.body.hasAttribute("data-tile") && !readState.tile;
  if (hasCachedTile && (readIconsPending(tileImgs) || readIconsPending(barImgs) || readBarPending()) &&
      Date.now() - readState.startedAt < READ_ICON_WAIT_MS) {
    clearTimeout(readState.layerTimer);
    readState.layerTimer = setTimeout(readPickTone, 200);
    return;
  }
  var pick = m.fixed || pickPageTone({ under: m.under, tileIcons: tileIcons,
    barPixels: m.barPx, barIcons: barIcons, tone: readPageTone() });
  readState.tile = pick.tile;
  readState.bar = pick.bar;
  readState.tone = pick.tone;
  readState.tileKey = key;
  readApplyTile(pick.tone, pick.tile.alpha);
  readApplyGlass(pick.tone, pick.bar);
  readApplyRails();
  readApplyLayers();

  var url = readPhotoThemeUrl();
  if (url && typeof rememberThemeTones === "function") {
    var saved = Object.assign({}, readState.tones, { tile: pick.tone, tileA: pick.tile.alpha });
    if (pick.bar && pick.bar.alpha > BAR_GLASS[pick.tone].a + 1e-9) saved.barA = pick.bar.alpha;
    rememberThemeTones(url, saved);
  }
}

function readSchedulePick(delay) {
  clearTimeout(readState.layerTimer);
  readState.layerTimer = setTimeout(readPickTone, delay);
}

// The AI circles get the same glass rule as the shortcut row (tileCandidate in the page tone), worked
// out for each side column on its own. The higher alpha of the two is used for both, so the sides match.
function readApplyRails() {
  var m = readState.measure;
  var groups = m && m.rails ? m.rails.filter(function (g) { return g && g.length; }) : [];
  if (!groups.length || !readState.tile) {
    readState.rail = null;
    if (document.body.style.getPropertyValue("--rail-a")) document.body.style.removeProperty("--rail-a");
    return;
  }
  var tone = readState.tile.tone;
  var alpha = 0;
  groups.forEach(function (g) { alpha = Math.max(alpha, tileCandidate(g, tone, null).alpha); });
  alpha = Math.min(TILE_GLASS_ALPHA_MAX, alpha);
  var cols = [];
  groups.forEach(function (g) {
    g.forEach(function (u) { cols.push(roundRgb(tileGlassColor(u, tone, alpha))); });
  });
  readState.rail = { alpha: alpha, cols: cols };
  readSetVar("--rail-a", alpha);
}

/* ===== Layer two: per icon ===== */

function readIconSrc(img) {
  var src = img.currentSrc || img.src || "";
  if (!src || (typeof FAVICON_BLANK !== "undefined" && src === FAVICON_BLANK)) return "";
  return src;
}

// Cached by src. Draws the icon on a 32x32 canvas and looks at its pixels. Null while it cannot be read.
function readAnalyze(img) {
  var src = readIconSrc(img);
  if (!src || img.classList.contains("fav-loading") || !img.complete || !img.naturalWidth) return null;
  if (readIconCache.has(src)) return readIconCache.get(src);
  var an = null;
  try {
    if (!readIconCanvas) {
      readIconCanvas = document.createElement("canvas");
      readIconCanvas.width = READ_ICON_SIZE;
      readIconCanvas.height = READ_ICON_SIZE;
    }
    var ctx = readIconCanvas.getContext("2d", { willReadFrequently: true });
    ctx.clearRect(0, 0, READ_ICON_SIZE, READ_ICON_SIZE);
    ctx.drawImage(img, 0, 0, READ_ICON_SIZE, READ_ICON_SIZE);
    an = analyzeFaviconPixels(ctx.getImageData(0, 0, READ_ICON_SIZE, READ_ICON_SIZE).data, READ_ICON_SIZE);
  } catch (e) {
    an = null;
  }
  readIconCache.set(src, an);
  try { window.dispatchEvent(new CustomEvent("iconanalyzed", { detail: { src: src } })); } catch (e) {}
  return an;
}

// The bar glass colour behind the chips: the picked bar when it is the glass on screen, otherwise the
// top of the photo through the glass on screen at its token alpha (tokens.css), the way the glass draws it.
function readBarColor() {
  var glass = document.body.dataset.glass === "light" ? "light" : "dark";
  if (readState.bar && readState.bar.tone === glass) return readState.bar.col;
  var top = readState.measure ? readState.measure.bar : [0, 0, 0];
  return roundRgb(barGlassColor(top, glass));
}

function readSetLayer(box, dec) {
  var layer = dec ? dec.layer : "none";
  if (box.dataset.layer !== layer) box.dataset.layer = layer;
  if (layer === "plate") {
    box.style.setProperty("--plate", "rgb(" + dec.plate.join(",") + ")");
    box.style.setProperty("--plate-edge", dec.plateEdge);
  } else {
    box.style.removeProperty("--plate");
    box.style.removeProperty("--plate-edge");
  }
  if (layer === "ring") box.style.setProperty("--ring-c", dec.ringColor);
  else box.style.removeProperty("--ring-c");
}

function readIconBox(img) {
  if (img.classList.contains("shortcut-icon")) return img.closest(".shortcut-icon-wrapper");
  if (img.classList.contains("bar-chip-fav")) return img.closest(".bar-chip-favbox");
  if (img.classList.contains("ai-icon")) return img.closest(".ai-disc");
  return null;
}

// Sharp squares get a soft corner on their own box (softCornerClip). The ring of such an icon is drawn
// by the box (::after, the same rounded box), since a clip-path would cut off a drop-shadow ring.
// --sq-l, --sq-t, --sq-w, --sq-h, --sq-r are shares of the icon size.
function readApplyCorner(img, box, an) {
  var clip = an ? softCornerClip(an, READ_ICON_SIZE) : "";
  if ((img.dataset.softClip || "") === clip) return;
  var names = ["--sq-l", "--sq-t", "--sq-w", "--sq-h", "--sq-r"];
  if (clip) {
    var b = an.box, S = READ_ICON_SIZE;
    img.dataset.softClip = clip;
    img.style.clipPath = clip;
    box.dataset.corner = "soft";
    [b.x / S, b.y / S, b.w / S, b.h / S, Math.min(b.w, b.h) * ICON_SOFT_CORNER / S].forEach(function (v, i) {
      box.style.setProperty(names[i], String(Math.round(v * 10000) / 10000));
    });
  } else {
    delete img.dataset.softClip;
    img.style.removeProperty("clip-path");
    delete box.dataset.corner;
    names.forEach(function (n) { box.style.removeProperty(n); });
  }
}

function readApplyIcon(img, tileCols, barCols) {
  var box = readIconBox(img);
  if (!box) return;
  var an = readAnalyze(img);
  readApplyCorner(img, box, an);
  var cols = img.classList.contains("shortcut-icon") ? tileCols
    : img.classList.contains("ai-icon") ? (readState.rail ? readState.rail.cols : tileCols) : barCols;
  readSetLayer(box, an && cols ? decideIconLayer(an, cols) : null);
}

function readApplyLayers() {
  if (!readState.measure) return;
  var tileCols = readState.tile ? readState.tile.cols : null;
  var barCols = [readBarColor()];
  var imgs = document.querySelectorAll("#shortcut-grid img.shortcut-icon, #bookmark-bar img.bar-chip-fav, .ai-rail img.ai-icon, .ai-row img.ai-icon");
  for (var i = 0; i < imgs.length; i++) readApplyIcon(imgs[i], tileCols, barCols);
}

// An icon finished loading (a new tile or chip, or its real logo after the letter or the shimmer).
function readOnImageLoad(e) {
  var img = e.target;
  if (!img || img.tagName !== "IMG") return;
  if (!img.classList.contains("shortcut-icon") && !img.classList.contains("bar-chip-fav") && !img.classList.contains("ai-icon")) return;
  if (!readState.measure) return;
  // Either kind of icon can change the page tone: pick again (it only re-applies layers when the set is the same).
  readSchedulePick(60);
}

/* ===== Start ===== */

(function startReadability() {
  document.addEventListener("load", readOnImageLoad, true);

  window.addEventListener("resize", function () { readSchedule(READ_RESIZE_MS); });
  var container = document.querySelector(".container");
  if (container && typeof ResizeObserver === "function") {
    var first = true;
    new ResizeObserver(function () {
      if (first) { first = false; return; }
      readSchedule(READ_RESIZE_MS);
    }).observe(container);
  }
  // The shortcut row was drawn again: labels and tiles may sit somewhere else now.
  var grid = document.getElementById("shortcut-grid");
  if (grid && typeof MutationObserver === "function") {
    new MutationObserver(function () { readSchedule(READ_RESIZE_MS); }).observe(grid, { childList: true });
  }

  // The AI circles were drawn again (the panel or sync changed them): measure the photo under them.
  if (typeof MutationObserver === "function") {
    READ_RAIL_IDS.forEach(function (id) {
      var host = document.getElementById(id);
      if (host) new MutationObserver(function () { readSchedule(READ_RESIZE_MS); }).observe(host, { childList: true });
    });
  }

  // Bar chips can finish loading before they are in the page: look at them once they are. Their icons
  // count toward the page tone, so this picks again.
  var barItems = document.getElementById("bookmark-bar-items");
  if (barItems && typeof MutationObserver === "function") {
    new MutationObserver(function () {
      if (readState.measure) readSchedulePick(60);
    }).observe(barItems, { childList: true, subtree: true });
  }

  // Start with the first-paint photo, so the tones are right before theme.js has read storage.
  // Without one, theme.js tells us what it shows (readabilitySetPhoto or readabilityGlassChanged).
  var boot = window.themeBootApplied;
  if (boot && boot.dataUrl) readabilitySetPhoto(boot.dataUrl);
})();
