/*
 * Pure favicon helpers: byte sniffing, the letter avatar, the _favicon probe URL and the checks for
 * stored site icons. No DOM, no work at load time.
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
    '<text x="16" y="16.5" text-anchor="middle" dominant-baseline="central" font-family="Segoe UI, system-ui, sans-serif" font-weight="600" font-size="17" fill="#fff">' +
    escapeFaviconSvgText(letter) + '</text></svg>';
  return "data:image/svg+xml," + encodeURIComponent(svg);
}
