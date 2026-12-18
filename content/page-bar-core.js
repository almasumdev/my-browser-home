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
var PAGE_BAR_GET_PAGE = "PAGE_BAR_GET_PAGE";
var PAGE_BAR_SAVE_PAGE = "PAGE_BAR_SAVE_PAGE";
var PAGE_BAR_UPDATE_SAVED = "PAGE_BAR_UPDATE_SAVED";
var PAGE_BAR_REMOVE_SAVED = "PAGE_BAR_REMOVE_SAVED";
var PAGE_BAR_GET_ACCOUNTS = "PAGE_BAR_GET_ACCOUNTS";
var PAGE_BAR_OPEN_ACCOUNT = "PAGE_BAR_OPEN_ACCOUNT";
// Service worker to tab.
var PAGE_BAR_CHANGED = "PAGE_BAR_CHANGED";
var PAGE_BAR_TOGGLE = "PAGE_BAR_TOGGLE";
var PAGE_BAR_ZOOM = "PAGE_BAR_ZOOM";
var PAGE_BAR_PAGE_CHANGED = "PAGE_BAR_PAGE_CHANGED";

// Messages a content script may send. The service worker routes these to its page bar handler.
var PAGE_BAR_REQUEST_TYPES = [
  PAGE_BAR_GET_MODEL, PAGE_BAR_GET_ICONS, PAGE_BAR_OPEN, PAGE_BAR_OPEN_FOLDER,
  PAGE_BAR_OPEN_PANEL, PAGE_BAR_HIDE_SITE, PAGE_BAR_TURN_OFF,
  PAGE_BAR_GET_PAGE, PAGE_BAR_SAVE_PAGE, PAGE_BAR_UPDATE_SAVED, PAGE_BAR_REMOVE_SAVED,
  PAGE_BAR_GET_ACCOUNTS, PAGE_BAR_OPEN_ACCOUNT
];

// Longest page address the bar saves, and where the last used folder is kept (storage.local).
var PAGE_BAR_MAX_SAVE_URL = 4096;
var PAGE_BAR_LAST_FOLDER_KEY = "pageBarLastFolderV1";

// Values PAGE_BAR_OPEN accepts for "where".
var PAGE_BAR_OPEN_WHERE = ["current", "new-bg", "new-fg", "window"];

function isPageBarMessageType(type) {
  return typeof type === "string" && PAGE_BAR_REQUEST_TYPES.indexOf(type) !== -1;
}

// ===== Settings =====
// Stored per device in chrome.storage.local (not synced).
var PAGE_BAR_SETTINGS_KEY = "pageBarSettingsV1";
// "always": the bar is on (a corner icon opens it on every page). "off": it is off on all sites. Older versions also had
// "auto" (shown when the pointer reached the top edge): it is read as "always".
var PAGE_BAR_MODES = ["always", "off"];
var PAGE_BAR_MAX_HIDDEN_SITES = 500;
var PAGE_BAR_MAX_SITE_LENGTH = 253;

// A host the way getFullDomain writes it: trimmed, lower case, no leading "www.". "" when unusable.
function pbNormalizeSite(site) {
  if (typeof site !== "string") return "";
  return site.trim().toLowerCase().replace(/^www\./, "");
}

// A list of hosts, cleaned: normalised, no duplicates, none too long, at most PAGE_BAR_MAX_HIDDEN_SITES.
function pbCleanSiteList(list) {
  var out = [];
  if (!Array.isArray(list)) return out;
  var seen = {};
  for (var i = 0; i < list.length && out.length < PAGE_BAR_MAX_HIDDEN_SITES; i++) {
    var site = pbNormalizeSite(list[i]);
    if (!site || site.length > PAGE_BAR_MAX_SITE_LENGTH || Object.prototype.hasOwnProperty.call(seen, site)) continue;
    seen[site] = true;
    out.push(site);
  }
  return out;
}

// Always returns a clean { mode, hiddenSites }, whatever v is. Settings stored by an older version may carry floatSites and
// pushSites (the removed docked mode): they are read and dropped, and the next write leaves them out.
function pbSanitizeSettings(v) {
  var mode = "always";
  var hiddenSites = [];
  if (v && typeof v === "object") {
    if (PAGE_BAR_MODES.indexOf(v.mode) !== -1) mode = v.mode;
    hiddenSites = pbCleanSiteList(v.hiddenSites);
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
// Only html pages that are big enough, not in fullscreen and with no native modal dialog open (modal: the page is inert
// then, so a bar above it could not be used and would only cover the dialog). The size is only asked for before the bar
// shows (shown: false): a bar that is up stays when the window gets smaller (DevTools, a resize).
function pbShouldShow(s) {
  if (!s) return false;
  if (s.mode !== "always") return false;
  if (s.siteHidden || s.fullscreen || s.modal) return false;
  if (!s.shown && (!(s.width >= 480) || !(s.height >= 320))) return false;
  var type = typeof s.contentType === "string" ? s.contentType.split(";")[0].trim().toLowerCase() : "";
  return type === "text/html" || type === "application/xhtml+xml";
}

// ===== Names =====
// A page title or a typed name made safe to store and show: line breaks become spaces, control
// characters and bidi override characters are dropped, spaces are collapsed, at most 300 characters.
var PAGE_BAR_MAX_CLEAN_NAME = 300;

function pbCleanName(v) {
  if (typeof v !== "string") return "";
  return v
    .replace(/[\t\n\r\f\v\u2028\u2029]+/g, " ")
    .replace(/[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, PAGE_BAR_MAX_CLEAN_NAME)
    .trim();
}

// ===== Folder list for the save bubble =====
var PAGE_BAR_MAX_PICK_DEPTH = 8;

// folders is the model's folder list ({id, name, parentId}), in bar order. Returns
// [{id: null, name: "Bookmarks", depth: 0}, {id, name, depth}, ...]: every folder once, depth first, each
// level in the order it was given. Folders under the top level count as depth 1 and deeper levels as 2, 3,
// and so on, shown at most at PAGE_BAR_MAX_PICK_DEPTH. A loop in the tree is left out.
function pbFolderPickList(folders) {
  var list = Array.isArray(folders) ? folders : [];
  var known = Object.create(null);
  var i;
  for (i = 0; i < list.length; i++) {
    if (list[i] && typeof list[i].id === "string" && list[i].id) known[list[i].id] = true;
  }
  var children = Object.create(null);
  children[""] = [];
  for (i = 0; i < list.length; i++) {
    var folder = list[i];
    if (!folder || typeof folder.id !== "string" || !folder.id) continue;
    var parent = typeof folder.parentId === "string" && folder.parentId && known[folder.parentId] && folder.parentId !== folder.id ? folder.parentId : "";
    if (!children[parent]) children[parent] = [];
    children[parent].push(folder);
  }
  var out = [{ id: null, name: "Bookmarks", depth: 0 }];
  var seen = Object.create(null);
  function walk(parentId, depth) {
    var kids = children[parentId] || [];
    for (var k = 0; k < kids.length; k++) {
      var id = kids[k].id;
      if (seen[id]) continue;
      seen[id] = true;
      out.push({ id: id, name: typeof kids[k].name === "string" ? kids[k].name : "", depth: Math.min(depth, PAGE_BAR_MAX_PICK_DEPTH) });
      walk(id, depth + 1);
    }
  }
  walk("", 1);
  return out;
}

// ===== Model requests and the open that waits for them =====
// A page asks the service worker for the model more than once, and an answer can arrive late. Only the newest
// request counts: an older answer is dropped. An open that waits for the first full model is a token: a close, the
// shortcut again or a hidden tab cancels it, and a later open makes a new token.
function pbCreateRequestGate() {
  var seq = 0;
  var busy = false;
  var tokenCount = 0;
  var pending = null;
  return {
    // A request goes out. Every earlier one is out of date from now on.
    next: function () { busy = true; return ++seq; },
    // An answer came back. true: it is the newest request and may be used.
    finish: function (n) {
      if (n !== seq) return false;
      busy = false;
      return true;
    },
    // Whatever is in flight is out of date. Returns true when something was in flight.
    invalidate: function () {
      var was = busy;
      busy = false;
      seq++;
      return was;
    },
    // An open waits for the model. Null when one already waits.
    wait: function (focus) {
      if (pending) return null;
      pending = { focus: !!focus, token: ++tokenCount };
      return pending;
    },
    waiting: function () { return pending; },
    // The open that waited is taken (the model is here) or dropped.
    take: function () {
      var p = pending;
      pending = null;
      return p;
    },
    cancelOpen: function () {
      var had = !!pending;
      pending = null;
      return had;
    }
  };
}
