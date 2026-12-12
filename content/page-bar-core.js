/*
 * Shared logic of the bar on web pages. Pure: no DOM, no chrome.* calls, no work at load time.
 * Loaded by the content script, the service worker (importScripts) and the side panel.
 */

// ===== Messages (content script <-> service worker) =====
var PAGE_BAR_GET_MODEL = "PAGE_BAR_GET_MODEL";
var PAGE_BAR_GET_ICONS = "PAGE_BAR_GET_ICONS";
var PAGE_BAR_OPEN = "PAGE_BAR_OPEN";
var PAGE_BAR_OPEN_FOLDER = "PAGE_BAR_OPEN_FOLDER";
var PAGE_BAR_OPEN_PANEL = "PAGE_BAR_OPEN_PANEL";
var PAGE_BAR_HIDE_SITE = "PAGE_BAR_HIDE_SITE";
var PAGE_BAR_TURN_OFF = "PAGE_BAR_TURN_OFF";
// Service worker to tab.
var PAGE_BAR_CHANGED = "PAGE_BAR_CHANGED";
var PAGE_BAR_TOGGLE = "PAGE_BAR_TOGGLE";
var PAGE_BAR_ZOOM = "PAGE_BAR_ZOOM";

// Messages a content script may send. The service worker routes these to its page bar handler.
var PAGE_BAR_REQUEST_TYPES = [
  PAGE_BAR_GET_MODEL, PAGE_BAR_GET_ICONS, PAGE_BAR_OPEN, PAGE_BAR_OPEN_FOLDER,
  PAGE_BAR_OPEN_PANEL, PAGE_BAR_HIDE_SITE, PAGE_BAR_TURN_OFF
];

// Values PAGE_BAR_OPEN accepts for "where".
var PAGE_BAR_OPEN_WHERE = ["current", "new-bg", "new-fg", "window"];

function isPageBarMessageType(type) {
  return typeof type === "string" && PAGE_BAR_REQUEST_TYPES.indexOf(type) !== -1;
}

// ===== Settings =====
// Stored per device in chrome.storage.local (not synced).
var PAGE_BAR_SETTINGS_KEY = "pageBarSettingsV1";
var PAGE_BAR_MODES = ["auto", "always", "off"];
var PAGE_BAR_MAX_HIDDEN_SITES = 500;
var PAGE_BAR_MAX_SITE_LENGTH = 253;

// A host the way getFullDomain writes it: trimmed, lower case, no leading "www.". "" when unusable.
function pbNormalizeSite(site) {
  if (typeof site !== "string") return "";
  return site.trim().toLowerCase().replace(/^www\./, "");
}

// Always returns a clean { mode, hiddenSites }, whatever v is.
function pbSanitizeSettings(v) {
  var mode = "auto";
  var hiddenSites = [];
  if (v && typeof v === "object") {
    if (PAGE_BAR_MODES.indexOf(v.mode) !== -1) mode = v.mode;
    if (Array.isArray(v.hiddenSites)) {
      var seen = {};
      for (var i = 0; i < v.hiddenSites.length && hiddenSites.length < PAGE_BAR_MAX_HIDDEN_SITES; i++) {
        var site = pbNormalizeSite(v.hiddenSites[i]);
        if (!site || site.length > PAGE_BAR_MAX_SITE_LENGTH || Object.prototype.hasOwnProperty.call(seen, site)) continue;
        seen[site] = true;
        hiddenSites.push(site);
      }
    }
  }
  return { mode: mode, hiddenSites: hiddenSites };
}

// site is a host as getFullDomain returns it.
function pbIsSiteHidden(settings, site) {
  var wanted = pbNormalizeSite(site);
  if (!wanted || !settings || !Array.isArray(settings.hiddenSites)) return false;
  return settings.hiddenSites.indexOf(wanted) !== -1;
}

// ===== Clicks =====
// Where a click opens a bookmark: "current", "new-bg", "new-fg" or "window".
// Ctrl/Cmd with Shift is a foreground tab, Ctrl/Cmd or the middle button a background tab, Shift a new window.
function pbDisposition(e) {
  e = e || {};
  var mod = !!(e.ctrlKey || e.metaKey);
  if (mod && e.shiftKey) return "new-fg";
  if (mod || e.button === 1) return "new-bg";
  if (e.shiftKey) return "window";
  return "current";
}

// ===== Colour =====
// Parses what getComputedStyle gives for a colour: rgb(r, g, b), rgba(r, g, b, a), rgb(r g b / a).
// Returns { r, g, b, a } (r, g, b 0..255, a 0..1) or null for anything else.
function pbParseCssColor(str) {
  if (typeof str !== "string") return null;
  var m = /^\s*rgba?\(\s*([^)]*?)\s*\)\s*$/i.exec(str);
  if (!m) return null;
  var parts = m[1].split(/\s*,\s*|\s*\/\s*|\s+/);
  if (parts.length !== 3 && parts.length !== 4) return null;
  var out = [];
  for (var i = 0; i < parts.length; i++) {
    var p = parts[i];
    if (!/^[+-]?(\d+\.?\d*|\.\d+)%?$/.test(p)) return null;
    var pct = p.charAt(p.length - 1) === "%";
    var n = parseFloat(p);
    if (i < 3) out.push(Math.max(0, Math.min(255, pct ? n * 2.55 : n)));
    else out.push(Math.max(0, Math.min(1, pct ? n / 100 : n)));
  }
  return { r: out[0], g: out[1], b: out[2], a: out.length === 4 ? out[3] : 1 };
}

// True when the colour is light: WCAG relative luminance above 0.5.
function pbIsLight(c) {
  if (!c) return false;
  function channel(v) {
    var s = Math.max(0, Math.min(255, Number(v) || 0)) / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  }
  return 0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b) > 0.5;
}

// ===== Whether the bar may show =====
// Only html pages that are big enough, not in fullscreen, with no modal dialog open.
function pbShouldShow(s) {
  if (!s) return false;
  if (s.mode !== "auto" && s.mode !== "always") return false;
  if (s.siteHidden || s.fullscreen || s.modal) return false;
  if (!(s.width >= 480) || !(s.height >= 320)) return false;
  var type = typeof s.contentType === "string" ? s.contentType.split(";")[0].trim().toLowerCase() : "";
  return type === "text/html" || type === "application/xhtml+xml";
}
