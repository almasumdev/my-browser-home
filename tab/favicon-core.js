/*
 * Pure favicon helpers: byte sniffing, the letter avatar, the _favicon probe URL, the checks for
 * stored site icons, and the colour maths that decides when a logo needs a plate or a ring on its tile.
 * No DOM, no work at load time.
 * Needs utils.js (getRootDomain, normalizeFaviconUrl, stableColorFor). Loaded by pages and by the service worker.
 * favicon.js (pages only) builds on these.
 */

var FAVICON_GLOBE = "data:image/svg+xml," + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none">' +
  '<circle cx="12" cy="12" r="10" fill="rgba(15,23,42,0.38)" stroke="rgba(255,255,255,0.92)" stroke-width="1.8"/>' +
  '<ellipse cx="12" cy="12" rx="4.2" ry="8.2" stroke="rgba(255,255,255,0.92)" stroke-width="1.4"/>' +
  '<path d="M4 12h16" stroke="rgba(255,255,255,0.92)" stroke-width="1.4" stroke-linecap="round"/>' +
  '<path d="M12 4v16" stroke="rgba(255,255,255,0.92)" stroke-width="1.4" stroke-linecap="round"/>' +
  '</svg>'
);

var FAVICON_REFERENCE_URL = "https://favicon-missing.invalid/";
var FAVICON_NET_KEY = "_faviconNetCacheV1";
var FAVICON_NET_FAIL_TTL_MS = 14 * 24 * 60 * 60 * 1000;
var FAVICON_NET_MAX_ICON_CHARS = 24 * 1024;
var FAVICON_NET_ICON_PREFIX = "data:image/png;base64,";

// size is optional: it defaults to FAVICON_SIZE (set by favicon.js on pages), else 32.
function buildFaviconProbeUrl(pageUrl, size) {
  var probe = new URL(chrome.runtime.getURL("/_favicon/"));
  probe.searchParams.set("pageUrl", normalizeFaviconUrl(pageUrl));
  probe.searchParams.set("size", String(size || (typeof FAVICON_SIZE !== "undefined" ? FAVICON_SIZE : 32)));
  return probe.href;
}

function faviconBytesEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (var i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

// Chrome answers _favicon requests without a content-type header, so the type comes from the bytes.
// Returns a mime type, or "" when the bytes are not a known image.
function sniffFaviconType(bytes) {
  var n = bytes.length;
  if (n >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47) return "image/png";
  if (n >= 3 && bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) return "image/jpeg";
  if (n >= 4 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return "image/gif";
  if (n >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
      bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return "image/webp";
  if (n >= 4 && bytes[0] === 0x00 && bytes[1] === 0x00 && bytes[2] === 0x01 && bytes[3] === 0x00) return "image/x-icon";
  var i = 0;
  if (n >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) i = 3;
  while (i < n && (bytes[i] === 0x20 || bytes[i] === 0x09 || bytes[i] === 0x0A || bytes[i] === 0x0D)) i++;
  var head = "";
  for (var j = i; j < n && j < i + 5; j++) head += String.fromCharCode(bytes[j]);
  head = head.toLowerCase();
  if (head.indexOf("<svg") === 0 || head.indexOf("<?xml") === 0) return "image/svg+xml";
  return "";
}

// type is the mime type of the bytes (default image/png).
function faviconBytesToDataUrl(bytes, type) {
  var binary = "";
  for (var i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return "data:" + (type || "image/png") + ";base64," + btoa(binary);
}

function isFaviconNetOrigin(origin) {
  return typeof origin === "string" && /^https?:\/\//i.test(origin);
}

function isValidFaviconNetIcon(icon) {
  return typeof icon === "string" && icon.indexOf(FAVICON_NET_ICON_PREFIX) === 0 &&
    icon.length > FAVICON_NET_ICON_PREFIX.length && icon.length <= FAVICON_NET_MAX_ICON_CHARS;
}

function faviconLetter(url, name) {
  var source = getRootDomain(url);
  var host = "";
  try { host = new URL(String(url)).hostname.toLowerCase(); } catch (e) {}
  if (!source || host === "localhost" || host.charAt(0) === "[" || /^\d+(\.\d+){3}$/.test(host) || source.indexOf("xn--") === 0) {
    source = String(name || "");
  }
  var match = source.match(/[\p{L}\p{N}]/u);
  return match ? match[0].toUpperCase() : "";
}

function escapeFaviconSvgText(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function buildLetterFavicon(url, name, shape) {
  var letter = faviconLetter(url, name);
  if (!letter) return FAVICON_GLOBE;
  var color = stableColorFor(getRootDomain(url) || name || "?");
  var back = shape === "circle"
    ? '<circle cx="16" cy="16" r="16" fill="' + color + '"/>'
    : '<rect width="32" height="32" rx="7" fill="' + color + '"/>';
  var svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">' + back +
    // The capital sits on an alphabetic baseline at 16 + 0.35em, so its cap height is centred on the tile.
    // dominant-baseline="central" centred the font's em box instead and left the letter low.
    '<text x="16" y="21.95" text-anchor="middle" font-family="Segoe UI, system-ui, sans-serif" font-weight="600" font-size="17" fill="#fff">' +
    escapeFaviconSvgText(letter) + '</text></svg>';
  return "data:image/svg+xml," + encodeURIComponent(svg);
}

/* ===== Logos on tiles: colour maths and the per-icon layer (pure) =====
 * Colours are [r, g, b] arrays (0 to 255). Luminance and contrast follow WCAG 2.
 * theme-core.js uses these too, for the text and the tile glass on the new tab.
 */

var INK_DARK_RGB = [14, 20, 32];           // #0e1420, the dark ink
var ICON_SOLID_ALPHA = 128;                // a pixel counts as part of the logo from this alpha
var ICON_OWN_BG_SHARE = 0.9;               // inner 20x20 this full: the icon brings its own background
// Own background, measured on the icon's own box (the transparent margin trimmed first), so a padded
// app icon or a round photo counts too:
var ICON_BOX_MIN_SIDE = 0.3;               // the trimmed box is at least this share of the canvas on both sides
var ICON_SHAPE_COVER = 0.72;               // solid share of the box: a circle is .785, a rounded square more
var ICON_SHAPE_CORE = 0.96;                // solid share of the ellipse inside the box: no holes, no cut-outs
var ICON_PHOTO_COVER = 0.5;                // a photo fills at least half of its box
var ICON_PHOTO_COLOURS = 24;               // and has this many colours (4 bits per channel) inside its edge
var ICON_PHOTO_LUM_SD = 0.06;              // and this much spread in luminance
var ICON_CORNER_SOLID = 230;               // a corner pixel this solid (about .9) counts as a sharp corner
var ICON_ROUND_COVER = 0.86;               // a filled shape under this share of its box is a circle
var ICON_SOFT_CORNER = 0.22;               // sharp squares are clipped to this corner radius (of the box side),
                                           // the plate's ratio (4.17 / 18.33) and about what cipher's own icon has
var ICON_RING_BELOW = 2;                   // own background edge under this against the tile: ring
var ICON_PLATE_ABOVE = 0.5;                // faded share over this on the worst tile: plate
var ICON_PLATE_TARGET = 7;                 // the plate darkens or lightens until the logo reaches this
var ICON_PLATE_FADED_MAX = 0.1;

function srgbToLinear(c) {
  c = c / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function rgbLuminance(rgb) {
  return 0.2126 * srgbToLinear(rgb[0]) + 0.7152 * srgbToLinear(rgb[1]) + 0.0722 * srgbToLinear(rgb[2]);
}

// Contrast ratio of two luminances (1 to 21).
function luminanceContrast(a, b) {
  var hi = Math.max(a, b), lo = Math.min(a, b);
  return (hi + 0.05) / (lo + 0.05);
}

function rgbSaturation(rgb) {
  var mx = Math.max(rgb[0], rgb[1], rgb[2]), mn = Math.min(rgb[0], rgb[1], rgb[2]);
  return mx === 0 ? 0 : (mx - mn) / mx;
}

// a moved toward b by k (0 to 1).
function mixRgb(a, b, k) {
  return [a[0] * (1 - k) + b[0] * k, a[1] * (1 - k) + b[1] * k, a[2] * (1 - k) + b[2] * k];
}

function meanRgb(list) {
  var s = [0, 0, 0];
  if (!list || !list.length) return s;
  for (var i = 0; i < list.length; i++) { s[0] += list[i][0]; s[1] += list[i][1]; s[2] += list[i][2]; }
  return [s[0] / list.length, s[1] / list.length, s[2] / list.length];
}

function roundRgb(rgb) {
  return [Math.round(rgb[0]), Math.round(rgb[1]), Math.round(rgb[2])];
}

// Luminance and saturation of every logo pixel, worked out once per pixel list.
var iconPixelStats = typeof WeakMap === "function" ? new WeakMap() : null;
function getIconPixelStats(px) {
  var hit = iconPixelStats && iconPixelStats.get(px);
  if (hit) return hit;
  var lum = new Array(px.length), sat = new Array(px.length);
  for (var i = 0; i < px.length; i++) { lum[i] = rgbLuminance(px[i]); sat[i] = rgbSaturation(px[i]); }
  hit = { lum: lum, sat: sat };
  if (iconPixelStats) iconPixelStats.set(px, hit);
  return hit;
}

// Looks at a favicon drawn on a size x size canvas (RGBA bytes, size is 32 in the page).
// ownBg: the icon brings its own background, so it never gets a plate (a ring at most). True when
//   - its own box (the solid pixels' bounding box, transparent margin trimmed) is a filled shape: 72% or
//     more of the box is solid and the ellipse inside the box has no holes (a square, a rounded square,
//     a circle, at any padding), or
//   - it is a photo: half or more of its box is solid, with many colours and a wide luminance spread, or
//   - 90% or more of the inner 20x20 is solid (the first rule, kept so nothing that passed before fails).
// shape, what made the call:
//   "square-sharp"  a filled square with solid corners (see sharpCorners)
//                   (the page clips it to a soft corner, ICON_SOFT_CORNER)
//   "rounded"       a filled square with rounded corners, "round" a circle
//   "photo"         a many-colour photo of another shape, "filled" only the old inner 20x20 rule held
//   "glyph"         no background of its own, "empty" nothing solid
// box: { x, y, w, h } of the solid pixels. boxCov: solid share of the box. core: solid share of its ellipse.
// edge: the median colour of the solid pixels that touch transparency (or the canvas border).
// px: every solid pixel. gL: luminance of their mean colour. empty: nothing solid at all.
function analyzeFaviconPixels(data, size) {
  var S = size || 32;
  var m = Math.round(S * 6 / 32), n = S - m;
  function alphaAt(x, y) { return (x < 0 || y < 0 || x >= S || y >= S) ? 0 : data[(y * S + x) * 4 + 3]; }
  var px = [], edge = [], inside = [], inner = 0, innerN = 0;
  var x0 = S, y0 = S, x1 = -1, y1 = -1;
  for (var y = 0; y < S; y++) {
    for (var x = 0; x < S; x++) {
      var i = (y * S + x) * 4;
      var solid = data[i + 3] >= ICON_SOLID_ALPHA;
      if (x >= m && x < n && y >= m && y < n) { innerN++; if (solid) inner++; }
      if (!solid) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      var c = [data[i], data[i + 1], data[i + 2]];
      px.push(c);
      if (alphaAt(x - 1, y) < ICON_SOLID_ALPHA || alphaAt(x + 1, y) < ICON_SOLID_ALPHA ||
          alphaAt(x, y - 1) < ICON_SOLID_ALPHA || alphaAt(x, y + 1) < ICON_SOLID_ALPHA) edge.push(c);
      else inside.push(c);
    }
  }
  function median(list, k) {
    var v = list.map(function (p) { return p[k]; }).sort(function (a, b) { return a - b; });
    return v[v.length >> 1];
  }
  var innerCov = innerN ? inner / innerN : 0;
  var box = px.length ? { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 } : { x: 0, y: 0, w: 0, h: 0 };
  var boxCov = px.length ? px.length / (box.w * box.h) : 0;

  // The ellipse inside the box, pulled in by a pixel so soft edges do not count as holes.
  var core = 0, coreN = 0;
  if (px.length) {
    var cx = x0 + box.w / 2, cy = y0 + box.h / 2;
    var rx = box.w / 2 - 1, ry = box.h / 2 - 1;
    if (rx > 0 && ry > 0) {
      for (var ey = y0; ey <= y1; ey++) {
        for (var ex = x0; ex <= x1; ex++) {
          var dx = (ex + 0.5 - cx) / rx, dy = (ey + 0.5 - cy) / ry;
          if (dx * dx + dy * dy > 1) continue;
          coreN++;
          if (alphaAt(ex, ey) >= ICON_SOLID_ALPHA) core++;
        }
      }
    }
    core = coreN ? core / coreN : 0;
  }

  // Colours and luminance spread away from the edge (where soft pixels mix in).
  var colours = 0, lumSd = 0;
  if (inside.length) {
    var seen = {}, sum = 0, sum2 = 0;
    for (var k = 0; k < inside.length; k++) {
      var q = (inside[k][0] >> 4) * 256 + (inside[k][1] >> 4) * 16 + (inside[k][2] >> 4);
      if (!seen[q]) { seen[q] = true; colours++; }
      var l = rgbLuminance(inside[k]);
      sum += l; sum2 += l * l;
    }
    var mean = sum / inside.length;
    lumSd = Math.sqrt(Math.max(0, sum2 / inside.length - mean * mean));
  }

  // Sharp corners, at all four corners of the box: the pixel one in on the diagonal is solid (about .9),
  // and the corner pixel itself is at least half solid (a soft edge from scaling still passes). A rounding
  // of 2px or more on the 32px canvas cuts the corner pixel away.
  function sharpCorners() {
    if (box.w < 4 || box.h < 4) return false;
    var corners = [[x0, y0, 1, 1], [x1, y0, -1, 1], [x0, y1, 1, -1], [x1, y1, -1, -1]];
    for (var k2 = 0; k2 < 4; k2++) {
      var cc = corners[k2];
      if (alphaAt(cc[0], cc[1]) < ICON_SOLID_ALPHA) return false;
      if (alphaAt(cc[0] + cc[2], cc[1] + cc[3]) < ICON_CORNER_SOLID) return false;
    }
    return true;
  }
  var bigEnough = box.w >= S * ICON_BOX_MIN_SIDE && box.h >= S * ICON_BOX_MIN_SIDE;
  var shape = "glyph";
  if (!px.length) shape = "empty";
  else if (bigEnough && boxCov >= ICON_SHAPE_COVER && core >= ICON_SHAPE_CORE) {
    shape = sharpCorners() ? "square-sharp" : boxCov < ICON_ROUND_COVER ? "round" : "rounded";
  }
  else if (bigEnough && boxCov >= ICON_PHOTO_COVER && colours >= ICON_PHOTO_COLOURS && lumSd >= ICON_PHOTO_LUM_SD) shape = "photo";
  else if (innerCov >= ICON_OWN_BG_SHARE) shape = "filled";
  return {
    ownBg: shape !== "glyph" && shape !== "empty",
    shape: shape,
    innerCov: innerCov,
    box: box,
    boxCov: boxCov,
    core: core,
    colours: colours,
    lumSd: lumSd,
    coverage: px.length / (S * S),
    edge: edge.length ? [median(edge, 0), median(edge, 1), median(edge, 2)] : [0, 0, 0],
    px: px,
    gL: px.length ? rgbLuminance(meanRgb(px)) : 0,
    empty: px.length === 0
  };
}

// The soft corner for a sharp square, as a CSS clip-path on the icon's own box (so a square drawn with
// padding inside the image is rounded at its own corners), or "" for every other shape.
// Percentages of the image box; S is the analysis canvas size.
function softCornerClip(analysis, size) {
  if (!analysis || analysis.shape !== "square-sharp") return "";
  var S = size || 32, b = analysis.box;
  function pct(v) { return Math.round(v / S * 10000) / 100 + "%"; }
  var r = Math.min(b.w, b.h) * ICON_SOFT_CORNER;
  return "inset(" + pct(b.y) + " " + pct(S - b.x - b.w) + " " + pct(S - b.y - b.h) + " " + pct(b.x) + " round " + pct(r) + ")";
}

// Share of logo pixels that fade on a colour: under 3:1, or under 1.5:1 for a strongly coloured pixel
// (saturation .45 or more), since colour itself still tells it apart.
function fadedShare(px, rgb) {
  if (!px || !px.length) return 0;
  var st = getIconPixelStats(px), tl = rgbLuminance(rgb), faded = 0;
  for (var i = 0; i < px.length; i++) {
    if (luminanceContrast(st.lum[i], tl) < (st.sat[i] >= 0.45 ? 1.5 : 3)) faded++;
  }
  return faded / px.length;
}

function medianLogoContrast(px, rgb) {
  if (!px || !px.length) return 21;
  var st = getIconPixelStats(px), tl = rgbLuminance(rgb);
  var v = st.lum.map(function (l) { return luminanceContrast(l, tl); }).sort(function (a, b) { return a - b; });
  return v[v.length >> 1];
}

// Layer two for one icon. tiles: the tile colour at every place it can sit (every position in the
// shortcut row, or the single bar glass colour). The worst place decides, so a logo keeps its look
// when it moves. Returns { layer: "none" | "ring" | "plate", ... }:
//   ring:  ringColor (a CSS colour, opposite to the icon's own edge)
//   plate: plate ([r, g, b], the tile colour moved toward white or the dark ink) and plateEdge ("r,g,b")
function decideIconLayer(analysis, tiles) {
  if (!analysis || analysis.empty || !tiles || !tiles.length) return { layer: "none" };
  var i;
  if (analysis.ownBg) {
    var el = rgbLuminance(analysis.edge), edgeC = 21;
    for (i = 0; i < tiles.length; i++) edgeC = Math.min(edgeC, luminanceContrast(el, rgbLuminance(tiles[i])));
    if (edgeC < ICON_RING_BELOW) {
      return { layer: "ring", edgeContrast: edgeC, ringColor: el > 0.18 ? "rgba(14,20,32,.55)" : "rgba(255,255,255,.75)" };
    }
    return { layer: "none", ownBg: true, edgeContrast: edgeC };
  }
  var px = analysis.px, worst = 0, worstT = tiles[0];
  for (i = 0; i < tiles.length; i++) {
    var share = fadedShare(px, tiles[i]);
    if (share >= worst) { worst = share; worstT = tiles[i]; }
  }
  var onTile = medianLogoContrast(px, worstT);
  if (worst <= ICON_PLATE_ABOVE) return { layer: "none", faded: worst, onTile: onTile };

  var toWhite = luminanceContrast(analysis.gL, 1) >= luminanceContrast(analysis.gL, rgbLuminance(INK_DARK_RGB));
  var pole = toWhite ? [255, 255, 255] : INK_DARK_RGB;
  var base = roundRgb(meanRgb(tiles)), plate = base;
  for (var step = 6; step <= 20; step++) {
    plate = roundRgb(mixRgb(base, pole, step * 0.05));
    if (fadedShare(px, plate) <= ICON_PLATE_FADED_MAX && medianLogoContrast(px, plate) >= ICON_PLATE_TARGET) break;
  }
  return {
    layer: "plate", faded: worst, onTile: onTile, plate: plate,
    onPlate: medianLogoContrast(px, plate), plateEdge: toWhite ? "15,23,42" : "255,255,255"
  };
}
