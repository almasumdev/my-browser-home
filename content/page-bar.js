/*
 * The Glass bookmarks bar on web pages (content script, top frame of http and https pages).
 * Loaded after tab/glass/icons.js, tab/bar-fit.js, content/page-bar-core.js, content/page-bar-css.js,
 * content/page-bar-menu.js and content/page-bar-save.js. See docs/design/PAGE-BAR-PLAN.md and
 * docs/design/PAGE-BAR-V2-PLAN.md.
 *
 * The bar lives in a closed shadow root on a popover host (a plain <div>, not a custom element: a page
 * can define a custom element name first and read its shadow root through attachInternals()). It is an overlay in the
 * top layer: nothing of the page is ever moved or restyled (no margin, no scroll padding, no inline style on a page
 * element, no observer on the page's elements). It is hidden by default. A small round glass icon floats in near the top
 * right corner when the pointer rests there; a click on it opens the full bar, a glass card that floats a little away from
 * the window edges and grows out of the icon. Alt+Shift+M opens and closes it from the keyboard. It never reads
 * chrome.storage and never sees a bookmark url or host: the service worker sends ids, names and icons, and opens a bookmark
 * from its id.
 * The Google accounts popup is the one place account names and emails arrive (only when it opens, never
 * in Incognito). They are drawn as generated content like bookmark names, and a service is opened by
 * sending its key and the account's position, never a url.
 * The bookmark button saves the page the tab is on. The service worker takes the address and title from the
 * tab itself: this script only sends a bookmark id with a new folder (or opens the side panel to rename it), and
 * never a url or a title. The save bubble has no text input: the name is drawn as generated content like every other
 * name, and its Rename link opens the side panel straight into editing that bookmark. The window still stops the
 * input events (INPUT_GUARD_EVENTS) as before. Bookmark URLs, other bookmarks, folder names and account data are
 * never exposed.
 * Clicks on the bar are ignored for CLICK_SETTLE_MS after it opens, so a fast double click on the icon cannot hit a chip
 * and a page cannot slide the bar under a click.
 *
 * The closed shadow root is not a confidentiality boundary on its own. The page owns the host element,
 * so the bar also resets the host style (:host rules and inline), draws names as generated content
 * (no text nodes to find), stops events at the shadow root, and ignores clicks when the host was hidden
 * or moved (guard). See docs/design/PAGE-BAR-PLAN.md.
 *
 * Only the pointer position near the top right corner is looked at, on the device, to show the icon. It is never stored or
 * sent. The pointer listener exists only while the bar is on for the page, and the host element is only added to the page
 * once the icon (or the bar, or a message) is shown, and taken away again when they are gone.
 */
(function () {
  "use strict";

  if (typeof chrome === "undefined" || !chrome.runtime || !chrome.runtime.id) return;
  if (window.__mctPageBarLoaded) return;
  window.__mctPageBarLoaded = true;

  var HOST_TAG = "div";
  var HOST_STYLE = [
    ["all", "initial"], ["position", "fixed"], ["top", "0"], ["left", "0"], ["width", "0"], ["height", "0"],
    ["margin", "0"], ["padding", "0"], ["border", "0"], ["overflow", "visible"], ["background", "transparent"],
    ["pointer-events", "none"], ["display", "block"], ["z-index", "2147483647"],
    ["-webkit-user-modify", "read-only"]
  ];

  var BAR_GAP = 10;           // the open bar floats this far from the top, left and right edges (.pb-bar in page-bar-css.js)
  var BAR_H = 48;
  var BAR_RADIUS = 14;
  var ITEMS_PAD = 12;         // horizontal padding of .pb-items (4 + 8)
  var SEP_OUTER = 9;          // .pb-sep: 1px wide with 4px margins
  var CHIP_GAP = 2;
  var MIN_CHIP_W = 38;        // an icon-only chip with its gap, the narrowest a chip gets
  var ICON_WAIT_MS = 1000;    // how long a site icon shimmers before the letter shows
  var ICON_BATCH = 4;
  var TOAST_MS = 3000;
  var ALIVE_MS = 500;         // while something shows: is the extension still there, and did the page open a modal dialog
  var ACC_CACHE_MS = 60000;   // the accounts list is asked for again after this long
  var ACC_MAX = 20;
  var ACC_MAX_SERVICES = 12;
  var ACC_IMAGE_MAX = 200000;
  var CLICK_SETTLE_MS = 300;  // clicks on the bar are ignored this long after it appeared
  var SAVE_KEEP_MS = 4000;    // a page change this soon after a created bookmark does not close its bubble
  var ZONE_X = 64;            // the corner zone: this close to the right edge (the icon and some room around it) ...
  var ZONE_Y = 120;           // ... and in the top this much of the window
  var ICON_W = 36;            // the corner icon: a round glass button (.pb-trig in page-bar-css.js)
  var ICON_H = 36;
  var ICON_TOP = 12;          // it floats this far from the top ...
  var ICON_RIGHT = 12;        // ... and from the right edge
  var ICON_STEP = 4;          // when a site control is under it, it moves down by this much at a time ...
  var ICON_TOP_MAX = 100;     // ... down to this far from the top (its bottom edge stays in reach of the zone); no free place: no icon
  var NO_SPOT_MS = 2000;      // "no free place" is not searched for again this soon
  var DWELL_MS = 120;         // the pointer rests in the zone this long before the icon shows
  var FAST_PX_MS = 1.2;       // a pointer faster than this (px per ms) is passing through, not resting
  var ICON_HIDE_MS = 800;     // the icon goes this long after the pointer left the zone
  var ICON_FADE_MS = 160;     // its slide and fade (the same in page-bar-css.js)
  var OPEN_MS = 220;          // the bar grows out of the icon
  var CLOSE_MS = 170;         // and shrinks back into the corner
  var OPEN_EASE = "cubic-bezier(.2, 1.05, .3, 1)";
  var CLOSE_EASE = "cubic-bezier(.45, 0, .9, .45)";
  var FIGHT_MAX = 100;        // a page that takes the bar out of <html> more often than this in a second is left alone
  var FIGHT_BURST = 6;        // ... and one that does it this often within FIGHT_BURST_MS
  var FIGHT_BURST_MS = 20;
  // Elements the pointer may rest on in the corner without the icon showing: a site's own avatar or menu is not covered.
  var INTERACTIVE = "a[href],button,input,select,textarea,summary,label,[role=button],[role=link],[role=menuitem],[role=tab],[role=option],[role=switch],[role=checkbox],[onclick],[contenteditable=true]";
  // Events that carry what is typed (InputEvent.data, the clipboard, a drag's text). A page's capture listeners
  // must not get them from the name input, so each is stopped at the window when its target is the host.
  var INPUT_GUARD_EVENTS = [
    "beforeinput", "input", "textInput", "compositionstart", "compositionupdate", "compositionend",
    "paste", "copy", "cut", "select", "dragstart", "selectionchange"
  ];
  var STOPPED_EVENTS = [
    "click", "dblclick", "auxclick", "mousedown", "mouseup", "pointerdown", "pointerup",
    "contextmenu", "wheel", "focusin", "focusout", "touchstart", "touchend",
    "animationstart", "animationend", "animationcancel",
    "transitionrun", "transitionstart", "transitionend", "transitioncancel"
  ];

  // ===== State =====
  var dead = false;
  var armed = false;          // a model is loaded and the bar may show (the pointer is watched)
  var mode = "always";
  var siteName = "";
  var siteHidden = false;
  var zoom = 1;
  var ez = 1;                 // 1 / page zoom: the bar's own zoom, so it keeps its size
  var model = null;
  var modelSig = "";          // the model as text: a new answer with the same text changes nothing on screen
  var accountSig = "";
  var dirty = false;          // something changed while the tab was in the background
  var visible = false;        // the bar is open (it is shrinking back while closing)
  var closing = false;        // the bar is shrinking back into the corner
  var iconShown = false;      // the corner icon is up
  var iconTop = ICON_TOP;     // where the icon is (or last was) from the top: lower than ICON_TOP when a site control sits at the corner
  var shownAt = -CLICK_SETTLE_MS;   // when the bar opened without the keyboard (performance.now), for CLICK_SETTLE_MS
  var createdAt = 0;          // when the last save created a bookmark (performance.now), for SAVE_KEEP_MS
  var built = false;
  var rebuildPending = false;
  var theme = "dark";
  var prevFocus = null;
  var lastTool = null;
  var loadStarted = false;
  var wantFull = false;       // the bar was asked to open once: from then on the answers carry the whole model (the first ones do not)
  var gate = pbCreateRequestGate(); // the newest model request, and the open that waits for the first full model
  var accountInfo = null;     // { initials, color, image } for the round button, from the model answer. No name, no email.
  var accCache = null;        // { at, data }: the last accounts answer, for ACC_CACHE_MS
  var accToken = 0;           // changes when the accounts popup opens or closes, so late answers are dropped
  var accView = null;         // the open accounts popup: { el, sub, body, add, token, data }
  var pageState = { known: false, savable: false, saved: null };   // saved: { id, name, folderId } of this page's bookmark
  var pageSeq = 0;            // changes with every question about the page, so late answers are dropped
  var saveBusy = false;       // a save request is running
  var hostObs = null;         // sees <html> lose a child: the page took the bar away (only while the icon or the bar shows)
  var hostFight = {};
  var ptr = { x: 0, y: 0, t: 0, speed: 0, buttons: 0 };   // the last pointer position in the page, and how fast it moved
  var zoneIn = false;         // the pointer is in the corner zone
  var zoneTimer = 0;          // the pointer must rest in the zone for DWELL_MS
  var iconHideTimer = 0;      // the icon goes ICON_HIDE_MS after the pointer left
  var iconGoneTimer = 0;      // the host is taken away once the icon has faded out
  var pointerWatched = false;
  var openBound = false;      // Esc and a click outside close the open bar
  var pendingBound = false;   // Esc and a click outside cancel an open that still waits for the first model
  var barAnim = null;         // the running open or close animation of the bar
  var barDir = "";            // "open" or "close"
  var fitPending = false;     // a fit was asked for while the bar was moving
  var sharedSheet = null;

  var host = null;
  var shadow = null;
  var wrap = null;
  var bar = null;
  var itemsEl = null;
  var saveBtn = null;
  var accBtn = null;
  var optsBtn = null;
  var menus = null;
  var toastBox = null;
  var trig = null;
  var closeBtn = null;

  var toastTimer = 0;
  var aliveTimer = 0;
  var resizeQueued = false;
  var syncQueued = false;

  var listeners = [];
  var colorQuery = null;

  // Model, indexed by indexModel().
  var foldersById = new Map();
  var kidFolders = new Map();
  var kidBookmarks = new Map();
  var rootFolders = [];
  var rootBookmarks = [];
  var rootItems = [];
  var overflowList = { folders: [], bookmarks: [] };

  // Bar parts.
  var chipCache = [];
  var emptyEl = null;
  var sepEl = null;
  var moreEl = null;
  var lastFitKey = "";
  var openers = new WeakMap();   // toolbar button -> function (byKeyboard) that opens its menu

  // Icons.
  var iconCache = new Map();     // bookmark id -> data url, or "" when the service worker has none
  var asked = new Set();
  var favsById = new Map();
  var pendingFavs = [];

  // ===== Plumbing =====
  function on(target, type, fn, opts) {
    target.addEventListener(type, fn, opts);
    listeners.push([target, type, fn, opts]);
  }

  function alive() {
    try { return !!(chrome.runtime && chrome.runtime.id); } catch (e) { return false; }
  }

  function send(message) {
    return new Promise(function (resolve) {
      if (dead) { resolve(null); return; }
      if (!alive()) { teardown(); resolve(null); return; }
      try {
        chrome.runtime.sendMessage(message, function (res) {
          try {
            var err = chrome.runtime.lastError;
            if (err) {
              if (/context invalidated/i.test(String(err.message))) teardown();
              resolve(null);
              return;
            }
            resolve(res || null);
          } catch (e) {
            if (!alive()) teardown();
            resolve(null);
          }
        });
      } catch (e) {
        if (!alive()) teardown();
        resolve(null);
      }
    });
  }

  function clearTimers() {
    if (toastTimer) clearTimeout(toastTimer);
    if (aliveTimer) clearInterval(aliveTimer);
    if (zoneTimer) clearTimeout(zoneTimer);
    if (iconHideTimer) clearTimeout(iconHideTimer);
    if (iconGoneTimer) clearTimeout(iconGoneTimer);
    toastTimer = aliveTimer = zoneTimer = iconHideTimer = iconGoneTimer = 0;
  }

  // Removes a listener added with on().
  function off(target, type, fn, opts) {
    try { target.removeEventListener(type, fn, opts); } catch (e) {}
    for (var i = listeners.length - 1; i >= 0; i--) {
      if (listeners[i][0] === target && listeners[i][1] === type && listeners[i][2] === fn) listeners.splice(i, 1);
    }
  }

  // Removes the bar and every listener. Used when the extension was reloaded or removed under a live page.
  function teardown() {
    if (dead) return;
    dead = true;
    clearTimers();
    stopBarAnim();
    unwatchHost();
    for (var i = 0; i < listeners.length; i++) {
      try { listeners[i][0].removeEventListener(listeners[i][1], listeners[i][2], listeners[i][3]); } catch (e) {}
    }
    listeners = [];
    try { chrome.runtime.onMessage.removeListener(onRuntimeMessage); } catch (e) {}
    if (host) { try { host.remove(); } catch (e) {} }
    host = shadow = wrap = bar = itemsEl = saveBtn = accBtn = optsBtn = menus = toastBox = trig = closeBtn = null;
    visible = closing = iconShown = false;
    prevFocus = null;
    model = null;
    accountInfo = null;
    accCache = null;
    accView = null;
    pageState = { known: false, savable: false, saved: null };
    favsById.clear();
    pendingFavs = [];
    chipCache = [];
  }

  function isHtmlDocument() {
    var type = typeof document.contentType === "string" ? document.contentType.split(";")[0].trim().toLowerCase() : "";
    return type === "text/html" || type === "application/xhtml+xml";
  }

  // A native modal dialog (showModal) is open: the rest of the page is inert, the bar with it, so it stays away.
  function hasModal() {
    try { return !!document.querySelector(":modal"); } catch (e) { return false; }
  }

  function canShow() {
    return pbShouldShow({
      mode: mode,
      siteHidden: siteHidden,
      fullscreen: !!document.fullscreenElement,
      modal: hasModal(),
      shown: visible || closing || iconShown,
      width: window.innerWidth,
      height: window.innerHeight,
      contentType: document.contentType
    });
  }

  function focusIsInside() {
    return !!host && document.activeElement === host;
  }

  function menuOpen() {
    return !!menus && menus.isOpen();
  }

  // ===== Model =====
  function cleanText(value, max) {
    return typeof value === "string" ? value.slice(0, max) : "";
  }

  function cleanModel(raw) {
    var out = { folders: [], bookmarks: [] };
    if (!raw || typeof raw !== "object") return out;
    var i;
    var list = Array.isArray(raw.folders) ? raw.folders : [];
    for (i = 0; i < list.length; i++) {
      var f = list[i];
      if (!f || typeof f.id !== "string" || !f.id || typeof f.name !== "string") continue;
      out.folders.push({
        id: f.id, name: cleanText(f.name, 200),
        parentId: typeof f.parentId === "string" && f.parentId ? f.parentId : null,
        count: Number(f.count) > 0 ? Math.floor(Number(f.count)) : 0
      });
    }
    list = Array.isArray(raw.bookmarks) ? raw.bookmarks : [];
    for (i = 0; i < list.length; i++) {
      var b = list[i];
      if (!b || typeof b.id !== "string" || !b.id || typeof b.name !== "string") continue;
      out.bookmarks.push({
        id: b.id, name: cleanText(b.name, 200),
        folderId: typeof b.folderId === "string" && b.folderId ? b.folderId : null,
        fallback: cleanText(b.fallback, 4000)
      });
    }
    return out;
  }

  function indexModel() {
    foldersById = new Map();
    kidFolders = new Map();
    kidBookmarks = new Map();
    var i;
    for (i = 0; i < model.folders.length; i++) foldersById.set(model.folders[i].id, model.folders[i]);
    for (i = 0; i < model.folders.length; i++) {
      var f = model.folders[i];
      var fk = f.parentId || "";
      if (!kidFolders.has(fk)) kidFolders.set(fk, []);
      kidFolders.get(fk).push(f);
    }
    for (i = 0; i < model.bookmarks.length; i++) {
      var b = model.bookmarks[i];
      var bk = b.folderId || "";
      if (!kidBookmarks.has(bk)) kidBookmarks.set(bk, []);
      kidBookmarks.get(bk).push(b);
    }
    rootFolders = kidFolders.get("") || [];
    rootBookmarks = kidBookmarks.get("") || [];
    rootItems = [];
    for (i = 0; i < rootFolders.length; i++) rootItems.push({ folder: rootFolders[i] });
    for (i = 0; i < rootBookmarks.length; i++) rootItems.push({ bookmark: rootBookmarks[i] });
  }

  function findFolder(id) {
    return id ? foldersById.get(id) || null : null;
  }

  function childrenOf(folderId) {
    var key = folderId || "";
    return { folders: kidFolders.get(key) || [], bookmarks: kidBookmarks.get(key) || [] };
  }

  // ===== Zoom and viewport =====
  function viewportWidth() {
    return document.documentElement.clientWidth || window.innerWidth;
  }

  // A site that sets css zoom on <html> would scale the bar too, so that is divided out.
  function htmlZoom() {
    try {
      var z = parseFloat(getComputedStyle(document.documentElement).zoom);
      return isFinite(z) && z > 0.1 && z < 10 ? z : 1;
    } catch (e) {
      return 1;
    }
  }

  // ez is the zoom the bar ends up with (1 / page zoom), and everything below is in the bar's own
  // units: real pixels divided by ez.
  function applyZoom() {
    if (!wrap) return;
    var own = ez / htmlZoom();
    wrap.style.zoom = Math.abs(own - 1) < 0.0001 ? "" : String(own);
    wrap.style.setProperty("--pb-vw", viewportWidth() / ez + "px");
    wrap.style.setProperty("--pb-vh", window.innerHeight / ez + "px");
  }

  function setZoom(value) {
    var z = Number(value);
    zoom = isFinite(z) && z >= 0.25 && z <= 5 ? z : 1;
    ez = 1 / zoom;
    applyZoom();
    lastFitKey = "";
    if (visible) {
      fit(false);
      if (menus) menus.place();
    }
  }

  // ===== Theme =====
  function opaqueColorOf(el) {
    var c = pbParseCssColor(getComputedStyle(el).backgroundColor);
    return c && c.a >= 0.9 ? c : null;
  }

  // Dark glass on dark pages, light glass on light ones. Looks at what is under the bar's position (the icon's, with
  // atIcon: the corner).
  function pickTheme(atIcon) {
    var dark = null;
    try {
      var x = atIcon ? Math.round(viewportWidth() - (ICON_RIGHT + ICON_W / 2) * ez) : Math.round(viewportWidth() / 2);
      var y = Math.round((atIcon ? iconTop + ICON_H / 2 : BAR_GAP + BAR_H / 2) * ez);
      var stack = document.elementsFromPoint(x, y);
      var start = null;
      for (var i = 0; i < stack.length; i++) {
        if (stack[i] !== host) { start = stack[i]; break; }
      }
      for (var el = start; el && el.nodeType === 1 && dark === null; el = el.parentElement) {
        var c = opaqueColorOf(el);
        if (c) dark = !pbIsLight(c);
      }
      if (dark === null) {
        var roots = [document.documentElement, document.body];
        for (var r = 0; r < roots.length && dark === null; r++) {
          var rc = roots[r] ? opaqueColorOf(roots[r]) : null;
          if (rc) dark = !pbIsLight(rc);
        }
      }
    } catch (e) {}
    if (dark === null) {
      // No colour anywhere: the canvas is white unless the page asks for a dark colour scheme.
      var scheme = "";
      try { scheme = String(getComputedStyle(document.documentElement).colorScheme || "").toLowerCase(); } catch (e) {}
      var wantsDark = /\bdark\b/.test(scheme);
      var wantsLight = /\blight\b/.test(scheme);
      if (wantsDark && !wantsLight) dark = true;
      else if (!wantsDark) dark = false;
      else {
        try { dark = !!window.matchMedia("(prefers-color-scheme: dark)").matches; } catch (e) { dark = false; }
      }
    }
    theme = dark ? "dark" : "light";
    if (wrap) wrap.setAttribute("data-theme", theme);
  }

  // ===== Site icons =====
  function makeFav(bm, cls, keep) {
    var img = document.createElement("img");
    img.className = cls + " pb-loading";
    img.alt = "";
    img.draggable = false;
    var fav = { img: img, bm: bm, keep: !!keep, started: false, timer: 0, state: "" };
    pendingFavs.push(fav);
    var list = favsById.get(bm.id);
    if (!list) { list = []; favsById.set(bm.id, list); }
    list.push(fav);
    return img;
  }

  function validImage(src) {
    return typeof src === "string" && /^data:image\/(png|jpeg|gif|webp|x-icon|svg\+xml)[;,]/.test(src);
  }

  function letterOf(bm) {
    var m = bm.name.match(/[\p{L}\p{N}]/u);
    return m ? m[0].toUpperCase() : "?";
  }

  function showLetter(fav) {
    if (fav.timer) clearTimeout(fav.timer);
    fav.timer = 0;
    fav.state = "letter";
    var span = pbEl("span", "pb-letter", letterOf(fav.bm));
    span.setAttribute("aria-hidden", "true");
    if (fav.img.parentNode) fav.img.parentNode.replaceChild(span, fav.img);
  }

  function showFav(fav, src, real) {
    if (fav.timer) clearTimeout(fav.timer);
    fav.timer = 0;
    if (fav.state === "letter") return;
    if (!validImage(src)) {
      if (real && validImage(fav.bm.fallback)) showFav(fav, fav.bm.fallback, false);
      else showLetter(fav);
      return;
    }
    var img = fav.img;
    var swapped = fav.state !== "";
    fav.state = real ? "real" : "fallback";
    img.onerror = function () {
      if (fav.state === "real") showFav(fav, fav.bm.fallback, false);
      else showLetter(fav);
    };
    img.src = src;
    img.classList.remove("pb-loading");
    if (swapped) {
      img.classList.remove("pb-in");
      void img.offsetWidth;
    }
    img.classList.add("pb-in");
  }

  function startFav(fav) {
    fav.started = true;
    var id = fav.bm.id;
    if (iconCache.has(id)) {
      var cached = iconCache.get(id);
      showFav(fav, cached || fav.bm.fallback, !!cached);
      return;
    }
    fav.timer = setTimeout(function () {
      fav.timer = 0;
      if (fav.state === "") showFav(fav, fav.bm.fallback, false);
    }, ICON_WAIT_MS);
  }

  // Starts the icons of every chip that is on screen and asks the service worker for the ones it has not been asked about.
  function flushFavs() {
    var ids = [];
    var rest = [];
    for (var i = 0; i < pendingFavs.length; i++) {
      var fav = pendingFavs[i];
      if (fav.started) continue;
      if (!fav.img.isConnected) {
        if (fav.keep) rest.push(fav);
        continue;
      }
      startFav(fav);
      var id = fav.bm.id;
      if (!asked.has(id)) {
        asked.add(id);
        ids.push(id);
      }
    }
    pendingFavs = rest;
    // Menu icons that were never shown do not stay in the lookup.
    favsById.forEach(function (list, key) {
      var kept = list.filter(function (f) { return f.keep || f.img.isConnected || !f.started; });
      if (kept.length) favsById.set(key, kept);
      else favsById.delete(key);
    });
    requestIcons(ids);
  }

  function requestIcons(ids) {
    for (var start = 0; start < ids.length; start += ICON_BATCH) {
      askIcons(ids.slice(start, start + ICON_BATCH));
    }
  }

  function askIcons(batch) {
    send({ type: PAGE_BAR_GET_ICONS, ids: batch }).then(function (res) {
      if (dead) return;
      if (!res || res.ok !== true || !res.icons || typeof res.icons !== "object") {
        for (var k = 0; k < batch.length; k++) asked.delete(batch[k]);
        return;
      }
      for (var i = 0; i < batch.length; i++) {
        var id = batch[i];
        var icon = Object.prototype.hasOwnProperty.call(res.icons, id) ? res.icons[id] : "";
        if (!validImage(icon) || icon.length > 200000) icon = "";
        iconCache.set(id, icon);
        var list = favsById.get(id) || [];
        for (var j = 0; j < list.length; j++) {
          var fav = list[j];
          if (!fav.started) continue;
          if (icon) showFav(fav, icon, true);
          else if (fav.state === "") showFav(fav, fav.bm.fallback, false);
        }
      }
    });
  }

  // ===== Opening =====
  // Returns where it opens, so a menu can close itself when the page is leaving.
  function openBookmark(id, e) {
    var where = pbDisposition(e);
    send({ type: PAGE_BAR_OPEN, id: id, where: where });
    // The page is going to another address: the bar goes back into the corner. A bookmark opened in another tab keeps it up.
    if (where === "current") closeBar(false);
    return where;
  }

  function openFolder(id) {
    send({ type: PAGE_BAR_OPEN_FOLDER, id: id });
  }

  // opts.editId (a bookmark id from the save bubble) opens the side panel straight into editing that bookmark.
  // Anything that is not a string is ignored (a menu may pass its own arguments).
  function openPanel(opts) {
    var message = { type: PAGE_BAR_OPEN_PANEL };
    var editId = opts && typeof opts === "object" ? opts.editId : undefined;
    if (typeof editId === "string" && editId) message.editId = editId;
    send(message).then(function (res) {
      if (!dead && !(res && res.ok === true)) showToast("Press Alt+B to open the side panel.");
    });
  }

  // ===== Building the bar =====
  function createHost() {
    host = document.createElement(HOST_TAG);
    for (var i = 0; i < HOST_STYLE.length; i++) host.style.setProperty(HOST_STYLE[i][0], HOST_STYLE[i][1], "important");
    host.setAttribute("popover", "manual");
    shadow = host.attachShadow({ mode: "closed" });
    try {
      if (!sharedSheet) {
        sharedSheet = new CSSStyleSheet();
        sharedSheet.replaceSync(PAGE_BAR_CSS);
      }
      shadow.adoptedStyleSheets = [sharedSheet];
    } catch (e) {
      var style = document.createElement("style");
      style.textContent = PAGE_BAR_CSS;
      shadow.appendChild(style);
    }

    wrap = pbEl("div", "pb-wrap");
    wrap.setAttribute("data-theme", theme);
    bar = pbEl("div", "pb-bar pb-glass");
    bar.setAttribute("role", "toolbar");
    bar.setAttribute("aria-label", "Bookmarks");
    bar.setAttribute("aria-orientation", "horizontal");
    itemsEl = pbEl("div", "pb-items");

    saveBtn = pbEl("button", "pb-ibtn");
    saveBtn.type = "button";
    saveBtn.tabIndex = -1;
    saveBtn.setAttribute("aria-haspopup", "dialog");
    saveBtn.setAttribute("aria-expanded", "false");
    // A name from the start, before the service worker has said whether this page is saved (paintSaveBtn keeps a known one).
    saveBtn.title = "Bookmark this page";
    saveBtn.setAttribute("aria-label", "Bookmark this page");
    saveBtn.appendChild(pbIcon("bookmark", 18));
    saveBtn.addEventListener("mousedown", pbPreventDown);
    saveBtn.addEventListener("click", function (e) {
      if (!e.isTrusted || !guard()) return;
      onSaveClick(e.detail === 0);
    });
    paintSaveBtn();

    // The accounts button is never built in Incognito: the popup shows account emails.
    accBtn = null;
    if (!isIncognito()) {
      accBtn = pbEl("button", "pb-ibtn pb-acc-btn");
      accBtn.type = "button";
      accBtn.tabIndex = -1;
      accBtn.title = "Google accounts";
      accBtn.setAttribute("aria-label", "Google accounts");
      accBtn.setAttribute("aria-haspopup", "dialog");
      accBtn.setAttribute("aria-expanded", "false");
      accBtn.addEventListener("mousedown", pbPreventDown);
      var openAccounts = function (byKeyboard) {
        if (menus.isOpen() && menus.trigger() === accBtn) { menus.close(false); return; }
        openAccountsPopup(byKeyboard);
      };
      openers.set(accBtn, openAccounts);
      accBtn.addEventListener("click", function (e) {
        if (!e.isTrusted || !guard()) return;
        openAccounts(e.detail === 0);
      });
      paintAccountBtn();
    }

    optsBtn = pbEl("button", "pb-ibtn");
    optsBtn.type = "button";
    optsBtn.tabIndex = -1;
    optsBtn.title = "Bar options";
    optsBtn.setAttribute("aria-label", "Bar options");
    optsBtn.setAttribute("aria-haspopup", "menu");
    optsBtn.setAttribute("aria-expanded", "false");
    optsBtn.appendChild(pbIcon("more-horizontal", 18));
    optsBtn.addEventListener("mousedown", pbPreventDown);
    var openOptions = function (byKeyboard) {
      if (menus.isOpen() && menus.trigger() === optsBtn) { menus.close(false); return; }
      var items = [{ label: "Open side panel", onSelect: openPanel }];
      // Nothing is stored about a site visited in Incognito, so there is no "Hide on" there.
      var incognito = isIncognito();
      if (siteName && !incognito) items.push({ label: "Hide on " + siteName, onSelect: hideSite });
      items.push({ label: "Turn off on all sites", onSelect: turnOff });
      menus.openOptions(optsBtn, items, byKeyboard);
    };
    openers.set(optsBtn, openOptions);
    optsBtn.addEventListener("click", function (e) {
      if (!e.isTrusted || !guard()) return;
      openOptions(e.detail === 0);
    });

    closeBtn = pbEl("button", "pb-ibtn");
    closeBtn.type = "button";
    closeBtn.tabIndex = -1;
    closeBtn.title = "Close the bar";
    closeBtn.setAttribute("aria-label", "Close the bar");
    closeBtn.appendChild(pbIcon("x", 18));
    closeBtn.addEventListener("mousedown", pbPreventDown);
    closeBtn.addEventListener("click", function (e) {
      if (!e.isTrusted || !guard()) return;
      closeBar(e.detail === 0);
    });

    bar.appendChild(itemsEl);
    bar.appendChild(saveBtn);
    if (accBtn) bar.appendChild(accBtn);
    bar.appendChild(optsBtn);
    bar.appendChild(closeBtn);
    wrap.appendChild(bar);

    // The corner icon: a small round glass button that floats near the top right corner. It is the only thing that takes the
    // pointer while the bar is closed.
    trig = pbEl("button", "pb-trig pb-glass");
    trig.type = "button";
    trig.tabIndex = -1;
    trig.title = "Open the bookmarks bar";
    trig.setAttribute("aria-label", "Open the bookmarks bar");
    trig.appendChild(pbIcon("bookmark", 18));
    trig.addEventListener("mousedown", pbPreventDown);
    trig.addEventListener("click", function (e) {
      if (!e.isTrusted || !guard()) return;
      openBar(e.detail === 0);
    });
    wrap.appendChild(trig);
    shadow.appendChild(wrap);

    // Stops bubbling at the shadow root, so the page's listeners on the host and above it, in the bubble
    // phase, do not see what happens inside the bar. Capture listeners on window or document still see
    // these events (retargeted to the host), and the page can fake them, so every handler checks
    // isTrusted and guard(), and nothing secret is ever put in an event.
    for (var s = 0; s < STOPPED_EVENTS.length; s++) {
      shadow.addEventListener(STOPPED_EVENTS[s], stopEvent);
    }
    wrap.addEventListener("pointerdown", onInnerPointerDown);
    wrap.addEventListener("focusin", onInnerFocusIn);

    menus = pbCreateMenus({
      wrap: function () { return wrap; },
      activeEl: function () { return shadow ? shadow.activeElement : null; },
      scale: function () { return ez; },
      viewport: function () { return { w: viewportWidth() / ez, h: window.innerHeight / ez }; },
      findFolder: findFolder,
      children: childrenOf,
      overflow: function () { return overflowList; },
      moreChip: function () { return moreEl && moreEl.isConnected ? moreEl : null; },
      folderChip: folderChipFor,
      makeFav: makeFav,
      flushFavs: flushFavs,
      guard: guard,
      openBookmark: openBookmark,
      openFolder: openFolder
    });
    applyZoom();
  }

  function stopEvent(e) {
    e.stopPropagation();
  }

  // The host sits directly under <html> and is open as a popover. A page that moved it or called
  // hidePopover() gets it put back here.
  function mountHost() {
    var root = document.documentElement;
    if (!root || !host) return false;
    if (host.parentNode !== root) root.appendChild(host);
    try { if (!host.matches(":popover-open")) host.showPopover(); } catch (e) {}
    return host.isConnected;
  }

  function hostIntact() {
    try {
      return !!host && host.parentNode === document.documentElement && host.matches(":popover-open");
    } catch (e) {
      return false;
    }
  }

  // Called first in every click handler. When the page hid or moved the host, the click is ignored
  // (a click on a bar that is not really the top layer could be a trick) and the host is put back.
  function guard() {
    if (dead) return false;
    // The bar is shrinking back: a bookmark or a button that moves under the pointer must not take a second click.
    if (closing) return false;
    // A page can slide the bar in under the pointer just before a click: a click this soon is not trusted.
    if (performance.now() - shownAt < CLICK_SETTLE_MS) return false;
    if (hostIntact()) return true;
    mountHost();
    return false;
  }

  function ensureBuilt() {
    if (!host) createHost();
    if (!mountHost()) return false;
    if (!built) {
      renderBar();
      built = true;
    } else if (rebuildPending) {
      renderBar();
    }
    rebuildPending = false;
    return true;
  }

  function unmountDom() {
    if (menus) menus.close(false, "hide");
    stopBarAnim();
    unwatchHost();
    if (host) { try { host.remove(); } catch (e) {} }
    host = shadow = wrap = bar = itemsEl = saveBtn = accBtn = optsBtn = menus = toastBox = trig = closeBtn = null;
    accCache = null;
    accView = null;
    built = false;
    chipCache = [];
    emptyEl = sepEl = moreEl = null;
    lastFitKey = "";
    lastTool = null;
    favsById.clear();
    pendingFavs = [];
    visible = false;
    closing = false;
    iconShown = false;
    fitPending = false;
    if (aliveTimer) { clearInterval(aliveTimer); aliveTimer = 0; }
  }

  // Nothing of the bar is on the page when no icon, no bar and no toast shows: the host element is taken away again.
  function maybeUnmount() {
    if (!toastTimer && !visible && !closing && !iconShown && host) unmountDom();
  }

  // ===== Chips =====
  function folderChipFor(id) {
    for (var i = 0; i < rootFolders.length; i++) {
      if (rootFolders[i].id === id) {
        var chip = chipCache[i];
        return chip && chip.isConnected ? chip : null;
      }
    }
    return null;
  }

  function buildFolderChip(folder) {
    var chip = pbEl("button", "pb-chip pb-folder");
    chip.type = "button";
    chip.tabIndex = -1;
    chip.title = folder.name;
    chip.setAttribute("aria-label", folder.name);
    chip.setAttribute("aria-haspopup", "menu");
    chip.setAttribute("aria-expanded", "false");
    chip.dataset.folderId = folder.id;
    chip.appendChild(pbIcon("folder", 18, "pb-glyph"));
    chip.appendChild(pbLabel("pb-label", folder.name));
    chip.appendChild(pbIcon("chevron-down", 14, "pb-chev"));
    chip.addEventListener("mousedown", pbPreventDown);
    var openMenu = function (byKeyboard) {
      if (menus.isOpen() && menus.trigger() === chip) { menus.close(false); return; }
      menus.open({ type: "folder", id: folder.id }, chip, byKeyboard);
    };
    openers.set(chip, openMenu);
    chip.addEventListener("click", function (e) {
      if (!e.isTrusted || !guard()) return;
      e.preventDefault();
      openMenu(e.detail === 0);
    });
    chip.addEventListener("auxclick", function (e) {
      if (!e.isTrusted || e.button !== 1 || !guard()) return;
      e.preventDefault();
      menus.close(false);
      openFolder(folder.id);
    });
    return chip;
  }

  function buildBookmarkChip(bm) {
    var chip = pbEl("button", "pb-chip pb-bm");
    chip.type = "button";
    chip.tabIndex = -1;
    chip.title = bm.name;
    chip.setAttribute("aria-label", bm.name);
    chip.dataset.bmId = bm.id;
    chip.appendChild(makeFav(bm, "pb-fav", true));
    chip.appendChild(pbLabel("pb-label", bm.name));
    chip.addEventListener("mousedown", pbPreventDown);
    chip.addEventListener("click", function (e) {
      if (!e.isTrusted || !guard()) return;
      openBookmark(bm.id, e);
    });
    chip.addEventListener("auxclick", function (e) {
      if (!e.isTrusted || e.button !== 1 || !guard()) return;
      e.preventDefault();
      openBookmark(bm.id, e);
    });
    return chip;
  }

  function buildMoreChip() {
    var chip = pbEl("button", "pb-chip pb-more");
    chip.type = "button";
    chip.tabIndex = -1;
    chip.setAttribute("aria-haspopup", "menu");
    chip.setAttribute("aria-expanded", "false");
    chip.appendChild(pbEl("span", "pb-label", "0 more"));
    chip.appendChild(pbIcon("chevron-down", 14, "pb-chev"));
    chip.addEventListener("mousedown", pbPreventDown);
    var openMenu = function (byKeyboard) {
      if (menus.isOpen() && menus.trigger() === chip) { menus.close(false); return; }
      menus.open({ type: "more" }, chip, byKeyboard);
    };
    openers.set(chip, openMenu);
    chip.addEventListener("click", function (e) {
      if (!e.isTrusted || !guard()) return;
      e.preventDefault();
      openMenu(e.detail === 0);
    });
    return chip;
  }

  function buildEmpty() {
    var box = pbEl("div", "pb-empty");
    box.appendChild(pbEl("span", "pb-empty-text", "No bookmarks yet."));
    var add = pbEl("button", "pb-btn", "Add this page");
    add.type = "button";
    add.tabIndex = -1;
    add.addEventListener("mousedown", pbPreventDown);
    add.addEventListener("click", function (e) {
      if (!e.isTrusted || !guard()) return;
      onSaveClick(e.detail === 0);
    });
    box.appendChild(add);
    return box;
  }

  function chipAt(i) {
    if (!chipCache[i]) {
      chipCache[i] = rootItems[i].folder ? buildFolderChip(rootItems[i].folder) : buildBookmarkChip(rootItems[i].bookmark);
    }
    return chipCache[i];
  }

  // Which chip has the keyboard focus, as something that survives a new model: "b:<id>", "f:<id>", "more" or "add", or "".
  function focusedChipKey() {
    var active = shadow && shadow.activeElement;
    if (!active || !itemsEl || !itemsEl.contains(active)) return "";
    if (active.dataset && active.dataset.bmId) return "b:" + active.dataset.bmId;
    if (active.dataset && active.dataset.folderId) return "f:" + active.dataset.folderId;
    if (active === moreEl) return "more";
    return "add";
  }

  // The same chip after the bar was drawn again, or the nearest one that is there ("N more", the first chip): the focus stays in the bar.
  function restoreChipFocus(key) {
    if (!key || !itemsEl) return;
    var target = null;
    var chips = itemsEl.querySelectorAll("button");
    for (var i = 0; i < chips.length && !target; i++) {
      var d = chips[i].dataset;
      if ((key.charAt(0) === "b" && d.bmId === key.slice(2)) || (key.charAt(0) === "f" && d.folderId === key.slice(2))) target = chips[i];
    }
    if (!target && moreEl && moreEl.isConnected) target = moreEl;
    if (!target && chips.length) target = chips[0];
    if (target) focusTool(target);
  }

  // Throws away every chip and draws the bar again from the current model.
  function renderBar() {
    var focusKey = focusedChipKey();
    chipCache = [];
    emptyEl = null;
    sepEl = null;
    moreEl = null;
    favsById.clear();
    pendingFavs = [];
    itemsEl.replaceChildren();
    if (rootItems.length === 0) {
      emptyEl = buildEmpty();
    } else {
      sepEl = pbEl("span", "pb-sep");
      sepEl.setAttribute("aria-hidden", "true");
      moreEl = buildMoreChip();
    }
    lastFitKey = "";
    fit(true);
    if (focusKey) restoreChipFocus(focusKey);
  }

  // ===== Fit =====
  // Folders first, then as many bookmarks as fit, then "N more". The visible chips are always a
  // prefix of [folders..., bookmarks...]. Only chips that could possibly fit are built and measured.
  function fit(force) {
    if (!itemsEl) return;
    // While the bar grows or shrinks its boxes are scaled: the chips are measured when it has stopped.
    if (barAnim) { fitPending = true; return; }
    if (emptyEl) {
      if (itemsEl.firstChild !== emptyEl || itemsEl.childNodes.length !== 1) itemsEl.replaceChildren(emptyEl);
      overflowList = { folders: [], bookmarks: [] };
      ensureRoving();
      if (menus) menus.reconcile();
      return;
    }
    var avail = itemsEl.getBoundingClientRect().width / ez - ITEMS_PAD;
    if (!(avail > 0)) return;
    var key = Math.round(avail) + "|" + window.innerWidth;
    if (!force && key === lastFitKey) return;
    lastFitKey = key;

    var active = shadow && shadow.activeElement;
    var activeChip = active && itemsEl.contains(active) ? active : null;

    var n = rootItems.length;
    var folderCount = rootFolders.length;
    var count = Math.min(n, Math.max(1, Math.floor(avail / MIN_CHIP_W) + 1));
    var hasSep = folderCount > 0 && n > folderCount;

    itemsEl.replaceChildren();
    var i;
    var shown = [];
    for (i = 0; i < count; i++) {
      var chip = chipAt(i);
      shown.push(chip);
      if (i === folderCount && hasSep) itemsEl.appendChild(sepEl);
      itemsEl.appendChild(chip);
    }
    moreEl.querySelector(".pb-label").textContent = n + " more";
    itemsEl.appendChild(moreEl);

    var widths = [];
    for (i = 0; i < count; i++) widths.push(shown[i].getBoundingClientRect().width / ez);
    // A stand-in for all the chips that were not built: it never fits, so "N more" stays.
    if (n > count) widths.push(1e9);
    var best = computeBarFit({
      widths: widths,
      folderCount: folderCount,
      hasSep: hasSep,
      sepOuter: SEP_OUTER,
      moreW: moreEl.getBoundingClientRect().width / ez,
      gap: CHIP_GAP,
      avail: avail
    });

    for (i = best; i < count; i++) shown[i].remove();
    if (!(folderCount > 0 && best > folderCount)) sepEl.remove();
    if (best >= n) moreEl.remove();
    else moreEl.querySelector(".pb-label").textContent = (n - best) + " more";

    overflowList = {
      folders: rootFolders.slice(Math.min(best, folderCount)),
      bookmarks: rootBookmarks.slice(best > folderCount ? best - folderCount : 0)
    };

    if (activeChip && activeChip.isConnected) {
      try { activeChip.focus({ preventScroll: true }); } catch (e) {}
    }
    ensureRoving();
    flushFavs();
    if (menus) menus.reconcile();
  }

  // ===== Keyboard focus in the toolbar =====
  function toolItems() {
    return bar ? Array.prototype.slice.call(bar.querySelectorAll("button")) : [];
  }

  function setRoving(target) {
    var items = toolItems();
    for (var i = 0; i < items.length; i++) items[i].tabIndex = items[i] === target ? 0 : -1;
    lastTool = target;
  }

  function ensureRoving() {
    var items = toolItems();
    if (items.length === 0) return;
    setRoving(lastTool && items.indexOf(lastTool) !== -1 ? lastTool : items[0]);
  }

  function focusTool(target) {
    if (!target) return;
    setRoving(target);
    try { target.focus({ preventScroll: true }); } catch (e) {}
  }

  function focusBar() {
    if (!host || !bar) return;
    if (document.activeElement !== host) prevFocus = document.activeElement;
    ensureRoving();
    focusTool(lastTool);
  }

  function restoreFocus() {
    var target = prevFocus;
    prevFocus = null;
    if (target && target.isConnected && typeof target.focus === "function") {
      try { target.focus({ preventScroll: true }); } catch (e) {}
    }
    if (focusIsInside()) {
      try { if (shadow.activeElement) shadow.activeElement.blur(); } catch (e) {}
    }
  }

  function onInnerFocusIn(e) {
    if (!e.isTrusted) return;
    var t = e.target;
    if (t && bar && bar.contains(t) && t.tagName === "BUTTON") setRoving(t);
  }

  function onInnerPointerDown(e) {
    if (!e.isTrusted || !menus || !menus.isOpen()) return;
    var t = e.target;
    if (menus.contains(t)) return;
    var trigger = menus.trigger();
    if (trigger && trigger.contains(t)) return;
    menus.close(false, "outside");
  }

  // ===== Nothing of the page is touched =====
  // The bar is an overlay in the top layer. There is no margin, no scroll padding, no inline style and no observer on any
  // element of the page: the host <div> under <html> is the only thing added, and only while the icon, the bar or a toast shows.
  function reducedMotion() {
    try { return !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches); } catch (e) { return false; }
  }

  // Counts how often something is put back against us: true when it is too often (more than FIGHT_MAX in a second, or
  // FIGHT_BURST within FIGHT_BURST_MS). f: { } kept by the caller.
  function fightOver(f) {
    var now = performance.now();
    if (!f.t0 || now - f.t0 > 1000) { f.t0 = now; f.n = 0; }
    f.n++;
    if (!f.b0 || now - f.b0 > FIGHT_BURST_MS) { f.b0 = now; f.bn = 0; }
    f.bn++;
    return f.n > FIGHT_MAX || f.bn > FIGHT_BURST;
  }

  // The page took the bar out of <html>: it is put back (a page that does it again and again gets its page back instead).
  // Only watched while the icon or the bar shows.
  function watchHost() {
    if (hostObs || typeof MutationObserver !== "function") return;
    try {
      hostObs = new MutationObserver(function () { if (!dead) checkHost(); });
      hostObs.observe(document.documentElement, { childList: true });
    } catch (e) { hostObs = null; }
  }

  function unwatchHost() {
    if (hostObs) { try { hostObs.disconnect(); } catch (e) {} hostObs = null; }
    hostFight = {};
  }

  function checkHost() {
    if (dead || !host || (!visible && !closing && !iconShown) || hostIntact()) return;
    if (fightOver(hostFight)) { hideAll(false); return; }
    mountHost();
  }

  // The service worker may be asked whether the extension is still there while something shows.
  function startAlive() {
    if (!aliveTimer) aliveTimer = setInterval(checkAlive, ALIVE_MS);
  }

  function checkAlive() {
    if (!alive()) { teardown(); return; }
    // A page can open a modal dialog while the icon or the bar is up (there is no event for it): they go.
    if (armed && (visible || iconShown) && hasModal()) hideAll(false);
  }

  function stopAliveIfIdle() {
    if (aliveTimer && !visible && !closing && !iconShown) { clearInterval(aliveTimer); aliveTimer = 0; }
  }

  // ===== The corner icon =====
  // The pointer position is looked at only here, only on this device, and only to decide whether the icon shows. Nothing is
  // stored or sent. The listener exists while the bar is on for this page.
  function watchPointer() {
    if (pointerWatched || dead) return;
    pointerWatched = true;
    on(window, "pointermove", onPointerMove, { capture: true, passive: true });
    on(document.documentElement, "mouseleave", onRootLeave, { passive: true });
  }

  function unwatchPointer() {
    if (!pointerWatched) return;
    pointerWatched = false;
    off(window, "pointermove", onPointerMove, { capture: true, passive: true });
    off(document.documentElement, "mouseleave", onRootLeave, { passive: true });
    zoneIn = false;
    if (zoneTimer) { clearTimeout(zoneTimer); zoneTimer = 0; }
  }

  // The zone is about 64px from the right edge and the top 120px of the window, in the bar's own pixels (page zoom compensated).
  // The common case (the pointer is elsewhere) costs two comparisons and no layout read.
  function inCorner(x, y) {
    var bottom = iconShown ? Math.max(ZONE_Y, iconTop + ICON_H + 12) : ZONE_Y;   // a lowered icon keeps its own place inside the zone
    if (y < 0 || y > bottom * ez) return false;
    if (x < window.innerWidth - ZONE_X * ez - 40) return false;
    return x >= viewportWidth() - ZONE_X * ez;
  }

  function onPointerMove(e) {
    if (dead || !armed || !e.isTrusted) return;
    if (e.pointerType && e.pointerType !== "mouse" && e.pointerType !== "pen") return;
    if (visible || closing) return;
    var now = performance.now();
    var dt = now - ptr.t;
    if (ptr.t && dt > 0 && dt < 200) {
      var dx = e.clientX - ptr.x;
      var dy = e.clientY - ptr.y;
      ptr.speed = Math.sqrt(dx * dx + dy * dy) / dt;
    } else {
      ptr.speed = 0;
    }
    ptr.x = e.clientX;
    ptr.y = e.clientY;
    ptr.t = now;
    ptr.buttons = e.buttons;
    if (!inCorner(e.clientX, e.clientY)) {
      if (zoneIn) leaveZone();
      return;
    }
    zoneIn = true;
    // On the icon, or near it: it stays.
    if (iconHideTimer) { clearTimeout(iconHideTimer); iconHideTimer = 0; }
    if (iconShown) return;
    // A button is down (a click, a text selection, a drag): no icon.
    if (e.buttons) {
      if (zoneTimer) { clearTimeout(zoneTimer); zoneTimer = 0; }
      return;
    }
    if (!zoneTimer) zoneTimer = setTimeout(onDwell, DWELL_MS);
  }

  function onRootLeave(e) {
    if (e.isTrusted && zoneIn) leaveZone();
  }

  function leaveZone() {
    zoneIn = false;
    if (zoneTimer) { clearTimeout(zoneTimer); zoneTimer = 0; }
    if (iconShown && !iconHideTimer) iconHideTimer = setTimeout(function () { iconHideTimer = 0; hideIcon(false); }, ICON_HIDE_MS);
  }

  // The pointer is over something clickable (a site's own avatar, menu or link): the icon does not come up under it.
  function overInteractive(x, y) {
    try {
      var el = document.elementFromPoint(x, y);
      if (!el || el === host) return false;
      if (el.closest && el.closest(INTERACTIVE)) return true;
      return getComputedStyle(el).cursor === "pointer";
    } catch (e) {
      return false;
    }
  }

  // The icon's own place is looked at too. A site can have its own controls in the top right corner (Google Docs and Sheets
  // put the account button and Share there), and the icon must not sit on them. So it goes down the right edge in small steps
  // to the first place where nothing clickable is under it. When there is none within ICON_TOP_MAX the icon does not show at
  // all: it never covers a site's own control (Alt+Shift+M still opens the bar).
  var ICON_PROBE = [1, 6, 18, 30, 35];   // where inside the icon's box a site control is looked for (its corners are not part of the circle)
  function coversControl(top) {
    var w = viewportWidth();
    var left = w / ez - ICON_RIGHT - ICON_W;
    for (var i = 0; i < ICON_PROBE.length; i++) {
      for (var j = 0; j < ICON_PROBE.length; j++) {
        var dx = ICON_PROBE[i] - ICON_W / 2;
        var dy = ICON_PROBE[j] - ICON_H / 2;
        if (dx * dx + dy * dy > ICON_W * ICON_W / 4 + 2) continue;
        if (overInteractive((left + ICON_PROBE[i]) * ez, (top + ICON_PROBE[j]) * ez)) return true;
      }
    }
    return false;
  }

  // The spot is decided once and kept. What is under the icon can change from one moment to the next (a hover card, a tooltip,
  // a menu that is moving), and a second look must not move the icon back to the corner or somewhere else. So the spot found
  // is remembered for this window size and used again for as long as nothing clickable is under it.
  // Returns -1 when there is no free place. That answer is kept for NO_SPOT_MS (the search reads the layout many times).
  var spotKey = "";
  var spotTop = -1;
  var noSpotAt = 0;
  function freeIconTop() {
    var key = Math.round(viewportWidth()) + "x" + window.innerHeight + "@" + ez;
    if (spotTop >= 0 && key === spotKey && !coversControl(spotTop)) return spotTop;
    if (noSpotAt && key === spotKey && performance.now() - noSpotAt < NO_SPOT_MS) return -1;
    var found = -1;
    for (var top = ICON_TOP; top <= ICON_TOP_MAX; top += ICON_STEP) {
      if (!coversControl(top)) { found = top; break; }
    }
    spotKey = key;
    spotTop = found;
    noSpotAt = found < 0 ? performance.now() : 0;
    return found;
  }

  // The pointer has been in the zone for DWELL_MS: the icon shows when it is resting there, not passing through.
  function onDwell() {
    zoneTimer = 0;
    if (dead || !armed || !zoneIn || iconShown || visible || closing) return;
    var now = performance.now();
    var speed = now - ptr.t > 60 ? 0 : ptr.speed;
    if (ptr.buttons || speed > FAST_PX_MS) {
      zoneTimer = setTimeout(onDwell, 60);
      return;
    }
    if (document.hidden || !canShow() || overInteractive(ptr.x, ptr.y)) return;
    showIcon();
  }

  function ensureHost() {
    if (!host) createHost();
    return mountHost();
  }

  function showIcon() {
    if (dead || !armed || iconShown || visible || closing) return;
    if (!alive()) { teardown(); return; }
    var fading = !!iconGoneTimer && !!wrap && wrap.style.getPropertyValue("--pb-icon-top") !== "";
    // The icon is still fading out from a moment ago: it comes back at the same spot with the same tone. Otherwise the spot and
    // the tone are picked here, once, before it is visible, and stay until it is gone. No free spot: nothing is added to the page.
    var top = -1;
    if (!fading) {
      top = freeIconTop();
      if (top < 0) return;
    }
    if (!ensureHost()) return;
    if (iconGoneTimer) { clearTimeout(iconGoneTimer); iconGoneTimer = 0; }
    if (!fading) {
      iconTop = top;
      wrap.style.setProperty("--pb-icon-top", iconTop + "px");
      pickTheme(true);
    }
    applyZoom();
    // The icon starts from its hidden place, so the slide runs.
    void wrap.offsetWidth;
    wrap.setAttribute("data-icon", "");
    iconShown = true;
    watchHost();
    startAlive();
  }

  // The icon slides back out. instant: it is gone now (the bar opens over it, or the bar is turned off).
  function hideIcon(instant) {
    if (iconHideTimer) { clearTimeout(iconHideTimer); iconHideTimer = 0; }
    if (!iconShown) return;
    iconShown = false;
    if (wrap) wrap.removeAttribute("data-icon");
    if (iconGoneTimer) clearTimeout(iconGoneTimer);
    iconGoneTimer = 0;
    if (instant) { settleIdle(); return; }
    iconGoneTimer = setTimeout(function () { iconGoneTimer = 0; settleIdle(); }, ICON_FADE_MS + 60);
  }

  // Nothing shows any more: the host, the watchers and the timers go.
  function settleIdle() {
    maybeUnmount();
    if (!visible && !closing && !iconShown) {
      unwatchHost();
      stopAliveIfIdle();
    }
  }

  // ===== Opening and closing the bar =====
  function stopBarAnim() {
    var anim = barAnim;
    barAnim = null;
    barDir = "";
    if (anim) { try { anim.cancel(); } catch (e) {} }
  }

  // The bar grows out of the icon: it starts as the round icon in its place, scaled up from the bar's top right corner, with
  // opacity and a blur that clears. The corner radius is worked out per step against the scale, so the shape goes from the
  // round icon to the rounded card without stretched corners. With reduced motion it is a plain fade.
  var BAR_STEPS = 6;
  function barFrames() {
    if (reducedMotion()) return [{ opacity: 0 }, { opacity: 1 }];
    var w = Math.max(1, viewportWidth() / ez - 2 * BAR_GAP);   // the bar's width, in its own units
    var sx0 = Math.max(0.02, Math.min(0.5, ICON_W / w));
    var sy0 = ICON_H / BAR_H;
    var tx0 = BAR_GAP - ICON_RIGHT;   // from the bar's top right corner to the icon's
    var ty0 = iconTop - BAR_GAP;
    var frames = [];
    for (var i = 0; i <= BAR_STEPS; i++) {
      var k = i / BAR_STEPS;
      var sx = sx0 + (1 - sx0) * k;
      var sy = sy0 + (1 - sy0) * k;
      var r = ICON_H / 2 + (BAR_RADIUS - ICON_H / 2) * k;   // the corner radius as it is seen
      frames.push({
        transform: i === BAR_STEPS ? "none" : "translate(" + tx0 * (1 - k) + "px, " + ty0 * (1 - k) + "px) scale(" + sx + ", " + sy + ")",
        borderRadius: i === BAR_STEPS ? BAR_RADIUS + "px" : Math.round((r / sx) * 100) / 100 + "px / " + Math.round((r / sy) * 100) / 100 + "px",
        opacity: Math.min(1, k * 2),
        filter: i === BAR_STEPS ? "none" : "blur(" + Math.round(8 * (1 - k) * 100) / 100 + "px)",
        offset: k
      });
    }
    return frames;
  }

  // The chips come in one after the other, the ones near the corner first.
  function staggerChips() {
    if (reducedMotion() || !itemsEl) return;
    var w = Math.max(1, viewportWidth());
    var kids = itemsEl.children;
    for (var i = 0; i < kids.length && i < 24; i++) {
      if (typeof kids[i].animate !== "function") return;
      var far = Math.max(0, Math.min(1, (w - kids[i].getBoundingClientRect().right) / w));
      try {
        kids[i].animate(
          [{ opacity: 0, transform: "translateY(-6px) scale(.9)" }, { opacity: 1, transform: "none" }],
          { duration: 200, delay: 40 + far * 110, easing: "cubic-bezier(.3, 1.35, .5, 1)", fill: "backwards" }
        );
      } catch (e) { return; }
    }
  }

  // Runs the open or the close animation. One that is still running is turned around from where it is.
  function playBar(opening) {
    if (barAnim && barDir && (barDir === "open") !== opening) {
      try {
        barAnim.reverse();
        barDir = opening ? "open" : "close";
        return;
      } catch (e) { stopBarAnim(); }
    }
    stopBarAnim();
    var anim;
    try {
      anim = bar.animate(barFrames(), {
        duration: opening ? OPEN_MS : CLOSE_MS,
        easing: opening ? OPEN_EASE : CLOSE_EASE,
        fill: "both",
        direction: opening ? "normal" : "reverse"
      });
    } catch (e) {
      if (!opening) finishClose();
      return;
    }
    barAnim = anim;
    barDir = opening ? "open" : "close";
    anim.onfinish = function () {
      if (anim !== barAnim) return;
      var wasClose = barDir === "close";
      barAnim = null;
      barDir = "";
      try { anim.cancel(); } catch (e) {}
      if (wasClose) finishClose();
      else if (fitPending) { fitPending = false; fit(true); if (menus) menus.place(); }
    };
    anim.oncancel = function () { if (anim === barAnim) { barAnim = null; barDir = ""; } };
    if (opening) staggerChips();
  }

  // The bar has shrunk into the corner (or goes at once): it is hidden, and the host goes when nothing else shows.
  function finishClose() {
    stopBarAnim();
    closing = false;
    if (wrap) wrap.removeAttribute("data-open");
    fitPending = false;
    settleIdle();
  }

  // Esc and a click outside the open bar close it.
  function bindOpen(on_) {
    if (on_ === openBound) return;
    openBound = on_;
    if (on_) {
      on(window, "pointerdown", onOutsidePointer, { capture: true, passive: true });
      on(window, "keydown", onEscapeKey, true);
    } else {
      off(window, "pointerdown", onOutsidePointer, { capture: true, passive: true });
      off(window, "keydown", onEscapeKey, true);
    }
  }

  // While the first open waits for the model (the bar is not visible yet), Esc and a click outside cancel it too.
  // Bound when the wait starts; gone when it is cancelled, answered, failed, or the content script is torn down.
  function bindPending(on_) {
    if (on_ === pendingBound) return;
    pendingBound = on_;
    if (on_) {
      on(window, "pointerdown", onPendingPointer, { capture: true, passive: true });
      on(window, "keydown", onPendingKey, true);
    } else {
      off(window, "pointerdown", onPendingPointer, { capture: true, passive: true });
      off(window, "keydown", onPendingKey, true);
    }
  }

  function onPendingPointer(e) {
    if (!e.isTrusted) return;
    if (!gate.waiting()) { bindPending(false); return; }
    if (e.target === host) return;
    cancelPendingOpen();
  }

  function onPendingKey(e) {
    if (!e.isTrusted || e.key !== "Escape" || e.isComposing) return;
    if (!gate.waiting()) { bindPending(false); return; }
    if (e.target === host) return;
    cancelPendingOpen();
  }

  // Every way the waiting open ends goes through one of these two, so the temporary listeners never stay.
  function cancelPendingOpen() {
    bindPending(false);
    return gate.cancelOpen();
  }

  function takePendingOpen() {
    bindPending(false);
    return gate.take();
  }

  // Opens the full bar. focus: it comes from the keyboard, so the focus goes into it.
  function openBar(focus) {
    if (dead || !armed) return false;
    if (visible) { if (focus) focusBar(); return true; }
    if (!alive()) { teardown(); return false; }
    if (!canShow()) return false;
    if (!model) {
      // The first open: the page only knows the mode so far. The whole model is asked for now, and the bar opens when it is here.
      if (gate.wait(focus)) {
        bindPending(true);
        wantFull = true;
        load(false);
      }
      return true;
    }
    if (zoneTimer) { clearTimeout(zoneTimer); zoneTimer = 0; }
    zoneIn = false;
    if (!ensureBuilt()) return false;
    if (iconGoneTimer) { clearTimeout(iconGoneTimer); iconGoneTimer = 0; }
    var wasClosing = closing;
    closing = false;
    bar.style.removeProperty("pointer-events");
    if (!wasClosing) {
      // The bar is laid out at its real size first (it is not visible yet), so the chips are measured true.
      pickTheme(false);
      applyZoom();
      fit(false);
    }
    wrap.setAttribute("data-open", "");
    if (!focus) shownAt = performance.now();
    visible = true;
    hideIcon(true);
    bindOpen(true);
    watchHost();
    startAlive();
    playBar(true);
    if (!pageState.known) refreshPage();
    if (focus) focusBar();
    return true;
  }

  // Closes the bar: it shrinks back into the corner. restore: the focus goes back to the page. instant: no animation.
  function closeBar(restore, instant) {
    // Any close (the x, Esc, a click outside, hiding) also cancels an open that still waits for the model.
    cancelPendingOpen();
    if (!visible) {
      if (instant && closing) finishClose();
      return;
    }
    visible = false;
    bindOpen(false);
    var inside = focusIsInside();
    if (menus) menus.close(false, "hide");
    if (inside) {
      if (restore) restoreFocus();
      else {
        prevFocus = null;
        try { if (shadow.activeElement) shadow.activeElement.blur(); } catch (e) {}
      }
    } else {
      prevFocus = null;
    }
    closing = true;
    if (bar) bar.style.setProperty("pointer-events", "none");
    if (instant || !bar || typeof bar.animate !== "function") finishClose();
    else playBar(false);
  }

  // Everything of the bar goes at once (fullscreen, a bar that was turned off, a page that fights the host).
  function hideAll(restore) {
    if (zoneTimer) { clearTimeout(zoneTimer); zoneTimer = 0; }
    closeBar(restore, true);
    hideIcon(true);
    if (host) settleIdle();
  }

  // Fullscreen started or ended, or the page changed what is allowed. Nothing opens by itself: the icon comes with the pointer.
  function syncVisibility() {
    syncQueued = false;
    if (dead || !armed) return;
    if (!canShow()) hideAll(false);
  }

  function queueSync() {
    if (syncQueued || !armed) return;
    syncQueued = true;
    requestAnimationFrame(syncVisibility);
  }

  // Turned off, or hidden on this site: the bar goes at once.
  function disarm() {
    armed = false;
    cancelPendingOpen();
    modelSig = "";
    accountInfo = null;
    accountSig = "";
    accCache = null;
    pageState = { known: false, savable: false, saved: null };
    unwatchPointer();
    hideAll(false);
    maybeUnmount();
  }

  // ===== Pointer and keys while the bar is open =====
  // A click outside the bar closes it (the click itself still reaches the page).
  function onOutsidePointer(e) {
    if (!e.isTrusted || !visible) return;
    if (e.target === host) return;
    if (menus && menus.isOpen()) menus.close(false, "outside");
    closeBar(false);
  }

  // Esc anywhere closes the open bar (a menu first). Keys inside the bar are handled by onGuardKey, which stops them.
  function onEscapeKey(e) {
    if (!e.isTrusted || !visible || e.key !== "Escape" || e.isComposing) return;
    if (e.target === host) return;
    if (menuOpen()) { menus.close(false, "escape"); return; }
    closeBar(false);
  }

  // ===== Keyboard =====
  // Registered first, in the capture phase of the window. While focus is in the bar, nothing the
  // site listens for sees the key: it is handled here and stopped.
  function onGuardKey(e) {
    if (dead || !host || e.target !== host) return;
    e.stopImmediatePropagation();
    if (!e.isTrusted || e.type !== "keydown") return;
    var active = shadow.activeElement;
    if (!active) return;
    if (menus && menus.isOpen() && menus.contains(active)) {
      if (menus.handleKey(e, active)) e.preventDefault();
      return;
    }
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    if (toolbarKey(e, active)) e.preventDefault();
  }

  // Registered with the key guard, before any page script. An event that comes from inside the bar (its target is
  // the host) never reaches a page's capture listeners, so InputEvent.data and the like cannot show what is typed.
  // selectionchange fires at the document, not at the host: while the focus is in the bar it is stopped too, so a
  // page listening for it cannot read a selection made in the name input with getSelection().
  function onGuardInput(e) {
    if (dead || !host) return;
    if (e.type === "selectionchange") {
      if (e.target === document && document.activeElement === host) e.stopImmediatePropagation();
      return;
    }
    if (e.target !== host) return;
    e.stopImmediatePropagation();
  }

  function toolbarKey(e, active) {
    var items = toolItems();
    var idx = items.indexOf(active);
    if (idx === -1) return false;
    switch (e.key) {
      case "ArrowRight":
        focusTool(items[Math.min(idx + 1, items.length - 1)]);
        return true;
      case "ArrowLeft":
        focusTool(items[Math.max(idx - 1, 0)]);
        return true;
      case "Home":
        focusTool(items[0]);
        return true;
      case "End":
        focusTool(items[items.length - 1]);
        return true;
      case "ArrowDown":
        if (openers.has(active)) {
          if (guard()) openers.get(active)(true);
          return true;
        }
        return false;
      case "Escape":
        escapeBar();
        return true;
      default:
        return false;
    }
  }

  // First Escape closes a menu, the next one closes the bar and gives the page its focus back.
  function escapeBar() {
    if (menuOpen()) { menus.close(true, "escape"); return; }
    closeBar(true);
  }

  // ===== Google accounts =====
  function isIncognito() {
    try { return !!(chrome.extension && chrome.extension.inIncognitoContext); } catch (e) { return false; }
  }

  // A picture as a base64 data url of a raster type (never svg) and not too big. "" for anything else.
  function rasterImage(src) {
    if (typeof src !== "string" || src.length > ACC_IMAGE_MAX) return "";
    return /^data:image\/(png|jpeg|gif|webp|x-icon);base64,[A-Za-z0-9+\/]+={0,2}$/.test(src) ? src : "";
  }

  function accountColor(value) {
    return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value : "#1d4ed8";
  }

  // What the model answer says about the first account: initials, a colour and maybe a picture.
  function cleanAccountLook(raw) {
    if (!raw || typeof raw !== "object" || typeof raw.initials !== "string" || !raw.initials) return null;
    return { initials: raw.initials.slice(0, 3), color: accountColor(raw.color), image: rasterImage(raw.image) };
  }

  // The round avatar. The initials are generated content (data-t), like every name in the bar.
  function buildAvatar(initials, color, image) {
    var av = pbLabel("pb-av", initials);
    av.setAttribute("aria-hidden", "true");
    av.style.setProperty("--pb-av-bg", color);
    if (image) {
      var img = document.createElement("img");
      img.alt = "";
      img.draggable = false;
      img.addEventListener("error", function () {
        img.remove();
        av.setAttribute("data-t", initials);
      });
      av.removeAttribute("data-t");
      img.src = image;
      av.appendChild(img);
    }
    return av;
  }

  // The account button shows the first account's avatar, or a user icon until there is one.
  function paintAccountBtn() {
    if (!accBtn) return;
    var look = accountInfo;
    accBtn.replaceChildren(look ? buildAvatar(look.initials, look.color, look.image) : pbIcon("user", 18));
  }

  // The reply of GET_ACCOUNTS cleaned, or null when it is not one.
  function cleanAccountsReply(res) {
    if (!res || res.ok !== true || typeof res.rev !== "string" || res.rev.length > 16) return null;
    if (!Array.isArray(res.accounts) || !Array.isArray(res.services)) return null;
    var services = [];
    var i;
    for (i = 0; i < res.services.length && services.length < ACC_MAX_SERVICES; i++) {
      var s = res.services[i];
      if (!s || typeof s.key !== "string" || !/^[a-z0-9]{1,20}$/.test(s.key) || typeof s.title !== "string" || !s.title) continue;
      services.push({ key: s.key, title: cleanText(s.title, 30), icon: rasterImage(s.icon) });
    }
    if (services.length === 0) return null;
    var accounts = [];
    for (i = 0; i < res.accounts.length && accounts.length < ACC_MAX; i++) {
      var a = res.accounts[i];
      if (!a || !Number.isInteger(a.index) || a.index < 0 || a.index >= ACC_MAX) continue;
      if (typeof a.email !== "string" || a.email.length < 3 || a.email.length > 320) continue;
      accounts.push({
        index: a.index,
        name: cleanText(a.name, 300),
        email: a.email,
        initials: typeof a.initials === "string" && a.initials ? a.initials.slice(0, 3) : "?",
        color: accountColor(a.color),
        image: rasterImage(a.image)
      });
    }
    return { rev: res.rev, accounts: accounts, services: services };
  }

  function accountsOpen(token) {
    return !dead && token === accToken && !!menus && menus.type() === "accounts" && !!accView && accView.el.isConnected;
  }

  function openAccountsPopup(byKeyboard) {
    if (!menus || !accBtn) return;
    var token = ++accToken;
    menus.openSurface(accBtn, {
      type: "accounts",
      label: "Google accounts",
      role: "dialog",
      width: 360,
      build: function (el) {
        accView = buildAccountsShell(el, token);
        showAccounts(accView, false);
      },
      onKey: accountsKey,
      onClose: function () {
        if (token !== accToken) return;
        accToken++;
        accView = null;
      }
    }, byKeyboard);
  }

  function buildAccountsShell(el, token) {
    var root = pbEl("div", "pb-acc");
    var head = pbEl("div", "pb-acc-head");
    var titles = pbEl("div", "pb-acc-titles");
    titles.appendChild(pbEl("h2", "pb-acc-title", "Google accounts"));
    var sub = pbEl("p", "pb-acc-sub");
    titles.appendChild(sub);
    var add = pbEl("button", "pb-btn pb-acc-add");
    add.type = "button";
    add.tabIndex = -1;
    add.title = "Add account";
    add.setAttribute("aria-label", "Add account");
    add.appendChild(pbIcon("plus", 18));
    add.addEventListener("mousedown", pbPreventDown);
    add.addEventListener("click", function (e) {
      if (!e.isTrusted || !guard()) return;
      openAddAccount(token);
    });
    head.appendChild(titles);
    head.appendChild(add);
    var body = pbEl("div", "pb-scroll pb-acc-body");
    root.appendChild(head);
    root.appendChild(body);
    el.appendChild(root);
    return { el: el, sub: sub, body: body, add: add, token: token, data: null };
  }

  // Shows the cached list, or a skeleton while the service worker answers.
  function showAccounts(view, force) {
    if (!force && accCache && Date.now() - accCache.at < ACC_CACHE_MS) {
      paintAccounts(view, accCache.data);
      return;
    }
    paintSkeleton(view);
    send({ type: PAGE_BAR_GET_ACCOUNTS }).then(function (res) {
      if (!accountsOpen(view.token) || accView !== view) return;
      var data = cleanAccountsReply(res);
      if (!data) {
        paintAccountsError(view);
        return;
      }
      // An empty list is not kept: the person may sign in and look again right away.
      accCache = data.accounts.length ? { at: Date.now(), data: data } : null;
      paintAccounts(view, data);
    });
  }

  // Replaces what the popup body shows. Focus that was inside it goes to the Add account button.
  function setAccountsBody(view, nodes, busy) {
    var had = !!(shadow && shadow.activeElement && view.el.contains(shadow.activeElement) && view.body.contains(shadow.activeElement));
    view.body.replaceChildren.apply(view.body, nodes);
    view.body.setAttribute("aria-busy", busy ? "true" : "false");
    if (had) {
      try { view.add.focus({ preventScroll: true }); } catch (e) {}
    }
  }

  function paintSkeleton(view) {
    view.sub.textContent = "";
    var wrap = pbEl("div", "pb-acc-skel");
    wrap.setAttribute("aria-hidden", "true");
    for (var i = 0; i < 2; i++) {
      var row = pbEl("div", "pb-acc-skel-row");
      var top = pbEl("div", "pb-acc-top");
      var info = pbEl("div", "pb-acc-info");
      info.appendChild(pbEl("span", "pb-skel pb-acc-skel-bar pb-acc-skel-bar--a"));
      info.appendChild(pbEl("span", "pb-skel pb-acc-skel-bar pb-acc-skel-bar--b"));
      top.appendChild(pbEl("span", "pb-skel pb-acc-skel-av"));
      top.appendChild(info);
      row.appendChild(top);
      var grid = pbEl("div", "pb-acc-svcs");
      for (var j = 0; j < 7; j++) {
        var cell = pbEl("span", "pb-acc-svc");
        cell.appendChild(pbEl("span", "pb-skel pb-acc-skel-tile"));
        cell.appendChild(pbEl("span", "pb-skel pb-acc-skel-label"));
        grid.appendChild(cell);
      }
      row.appendChild(grid);
      wrap.appendChild(row);
    }
    setAccountsBody(view, [wrap], true);
  }

  // buttons: [{ label, primary, onClick }]
  function buildAccountsPanel(o) {
    var box = pbEl("div", "pb-acc-panel");
    box.setAttribute("role", "status");
    var ico = pbEl("span", "pb-acc-panel-ico" + (o.error ? " pb-acc-panel-ico--err" : ""));
    ico.appendChild(pbIcon(o.icon, 20));
    box.appendChild(ico);
    box.appendChild(pbEl("p", "pb-acc-panel-title", o.title));
    box.appendChild(pbEl("p", "pb-acc-panel-text", o.text));
    var row = pbEl("div", "pb-acc-panel-btns");
    for (var i = 0; i < o.buttons.length; i++) {
      (function (b) {
        var btn = pbEl("button", "pb-btn" + (b.primary ? " pb-btn--primary" : ""), b.label);
        btn.type = "button";
        btn.tabIndex = -1;
        btn.addEventListener("mousedown", pbPreventDown);
        btn.addEventListener("click", function (e) {
          if (!e.isTrusted || !guard()) return;
          b.onClick();
        });
        row.appendChild(btn);
      })(o.buttons[i]);
    }
    box.appendChild(row);
    return box;
  }

  function paintAccountsError(view) {
    view.sub.textContent = "";
    view.data = null;
    setAccountsBody(view, [buildAccountsPanel({
      icon: "circle-alert",
      error: true,
      title: "Couldn't load your accounts.",
      text: "Check your connection, then try again.",
      buttons: [{ label: "Try again", primary: true, onClick: function () { if (accountsOpen(view.token)) showAccounts(view, true); } }]
    })], false);
  }

  function paintAccounts(view, data) {
    view.data = data;
    var count = data.accounts.length;
    if (count === 0) {
      view.sub.textContent = "";
      setAccountsBody(view, [buildAccountsPanel({
        icon: "user",
        title: "No Google accounts found.",
        text: "Sign in to Google, then open a new tab to update this list.",
        buttons: [{ label: "Sign in to Google", primary: true, onClick: function () { openAddAccount(view.token); } }]
      })], false);
      return;
    }
    view.sub.textContent = count + (count === 1 ? " account" : " accounts") + " in this browser";
    var list = pbEl("ul", "pb-acc-list");
    for (var i = 0; i < count; i++) list.appendChild(buildAccountRow(view, data, data.accounts[i]));
    setAccountsBody(view, [list], false);
  }

  function buildAccountRow(view, data, acct) {
    var li = pbEl("li", "pb-acc-row");
    var top = pbEl("div", "pb-acc-top");
    var info = pbEl("div", "pb-acc-info");
    info.appendChild(pbLabel("pb-acc-name", acct.name || acct.email));
    info.appendChild(pbLabel("pb-acc-email", acct.email));
    top.appendChild(buildAvatar(acct.initials, acct.color, acct.image));
    top.appendChild(info);
    li.appendChild(top);
    var grid = pbEl("div", "pb-acc-svcs");
    for (var i = 0; i < data.services.length; i++) grid.appendChild(buildServiceButton(view, data, acct, data.services[i]));
    li.appendChild(grid);
    return li;
  }

  function buildServiceButton(view, data, acct, svc) {
    var btn = pbEl("button", "pb-acc-svc");
    btn.type = "button";
    btn.tabIndex = -1;
    btn.title = svc.title;
    btn.setAttribute("aria-label", svc.title + ", " + acct.email);
    var tile = pbEl("span", "pb-acc-tile");
    if (svc.icon) {
      var img = document.createElement("img");
      img.className = "pb-acc-ico";
      img.alt = "";
      img.draggable = false;
      img.addEventListener("error", function () {
        tile.replaceChildren(pbEl("span", "pb-acc-letter", svc.title.charAt(0)));
      });
      img.src = svc.icon;
      tile.appendChild(img);
    } else {
      tile.appendChild(pbEl("span", "pb-acc-letter", svc.title.charAt(0)));
    }
    btn.appendChild(tile);
    btn.appendChild(pbEl("span", "pb-acc-label", svc.title));
    btn.addEventListener("mousedown", pbPreventDown);
    btn.addEventListener("click", function (e) {
      if (!e.isTrusted || !guard()) return;
      openAccountService(view, data, acct, svc, pbDisposition(e), e.detail === 0);
    });
    btn.addEventListener("auxclick", function (e) {
      if (!e.isTrusted || e.button !== 1 || !guard()) return;
      e.preventDefault();
      openAccountService(view, data, acct, svc, "new-bg", false);
    });
    return btn;
  }

  // The service worker builds the link from the stored email. Only the service key, the account's
  // position, the list's revision and where to open it go over.
  function openAccountService(view, data, acct, svc, where, byKeyboard) {
    send({ type: PAGE_BAR_OPEN_ACCOUNT, service: svc.key, index: acct.index, rev: data.rev, where: where }).then(function (res) {
      if (dead) return;
      if (res && res.ok === true) {
        if (where === "current" && accountsOpen(view.token)) menus.close(byKeyboard, "done");
        return;
      }
      if (res && res.reason === "changed") {
        accCache = null;
        showToast("Your accounts changed. Try again.");
        if (accountsOpen(view.token) && accView === view) showAccounts(view, true);
        return;
      }
      showToast("Couldn't open that. Try again.");
    });
  }

  function openAddAccount(token) {
    send({ type: PAGE_BAR_OPEN_ACCOUNT, service: "add", index: 0, rev: "", where: "new-fg" }).then(function (res) {
      if (dead) return;
      if (res && res.ok === true) {
        if (accountsOpen(token)) menus.close(false, "done");
        return;
      }
      showToast("Couldn't open that. Try again.");
    });
  }

  // Up and down move between the head and the account rows, keeping the column. Anything else (and a
  // popup with no rows) falls through to the menu's own keys.
  function accountsKey(e, active) {
    if ((e.key !== "ArrowDown" && e.key !== "ArrowUp") || e.ctrlKey || e.altKey || e.metaKey || !accView) return undefined;
    var rowEls = accView.el.querySelectorAll(".pb-acc-row");
    if (rowEls.length === 0) return undefined;
    var rows = [[accView.add]];
    for (var i = 0; i < rowEls.length; i++) rows.push(Array.prototype.slice.call(rowEls[i].querySelectorAll("button")));
    var r = -1;
    var c = -1;
    for (var k = 0; k < rows.length && r === -1; k++) {
      c = rows[k].indexOf(active);
      if (c !== -1) r = k;
    }
    if (r === -1) return undefined;
    var next = (r + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
    var target = rows[next][Math.min(c, rows[next].length - 1)];
    if (!target) return undefined;
    try { target.focus({ preventScroll: true }); } catch (err) {}
    if (target.scrollIntoView) target.scrollIntoView({ block: "nearest" });
    return true;
  }

  // ===== Saving this page =====
  // The service worker's answer about a bookmark cleaned: { id, name, folderId }, or null. No address.
  function cleanSaved(raw) {
    if (!raw || typeof raw !== "object" || typeof raw.id !== "string" || !raw.id || raw.id.length > 100) return null;
    return {
      id: raw.id,
      name: pbCleanName(raw.name),
      folderId: typeof raw.folderId === "string" && raw.folderId && raw.folderId.length <= 100 ? raw.folderId : null
    };
  }

  // While it is not known (a page change, a new model) the button keeps its look until the answer is here: no flicker.
  function paintSaveBtn() {
    if (!saveBtn || !pageState.known) return;
    var saved = !!pageState.saved;
    var label = saved ? "Edit bookmark" : "Bookmark this page";
    saveBtn.title = label;
    saveBtn.setAttribute("aria-label", label);
    if (saved) saveBtn.setAttribute("data-saved", "");
    else saveBtn.removeAttribute("data-saved");
  }

  function markPageUnknown() {
    pageSeq++;
    pageState = { known: false, savable: false, saved: null };
    paintSaveBtn();
  }

  // Asks the service worker whether this page is saved. An answer that comes after a newer question is dropped.
  function refreshPage() {
    if (dead) return;
    var seq = ++pageSeq;
    send({ type: PAGE_BAR_GET_PAGE }).then(function (res) {
      if (dead || seq !== pageSeq || !res || res.ok !== true) return;
      pageState = { known: true, savable: res.savable === true, saved: res.saved ? cleanSaved(res.saved) : null };
      paintSaveBtn();
    });
  }

  // The tab went to another address (also inside a single page app). An open bubble closes and sends its name first,
  // except right after a save created a bookmark: a page can change its address to hide the bubble, so for
  // SAVE_KEEP_MS the bubble stays and keeps showing (and editing, by its id) the bookmark that was just added.
  function onPageChanged() {
    var justCreated = createdAt > 0 && performance.now() - createdAt < SAVE_KEEP_MS;
    if (menus && menus.type() === "save" && !justCreated) menus.close(false, "replace");
    markPageUnknown();
    if (visible) refreshPage();
  }

  function onSavedUpdate(raw) {
    var saved = cleanSaved(raw);
    if (saved && pageState.saved && pageState.saved.id === saved.id) {
      pageState.saved = saved;
      paintSaveBtn();
    }
  }

  function onSavedRemoved(id) {
    if (pageState.saved && pageState.saved.id === id) {
      pageSeq++;
      pageState = { known: true, savable: pageState.savable, saved: null };
      paintSaveBtn();
    }
  }

  function openSaveBubble(saved, created, byKeyboard) {
    if (!menus || !saveBtn || !visible) {
      if (created) showToast("Bookmark added.");
      return;
    }
    pbOpenSaveBubble({
      menus: menus,
      trigger: saveBtn,
      saved: saved,
      created: created,
      folders: model ? model.folders : [],
      byKeyboard: byKeyboard,
      guard: guard,
      send: send,
      isDead: function () { return dead; },
      rememberFocus: function () { if (host && document.activeElement !== host) prevFocus = document.activeElement; },
      restoreFocus: restoreFocus,
      toast: showToast,
      openPanel: openPanel,
      onSaved: onSavedUpdate,
      onRemoved: onSavedRemoved
    });
  }

  // The bookmark button: a saved page opens the bubble to edit it, any other page is saved first.
  function onSaveClick(byKeyboard) {
    if (saveBusy || !menus) return;
    if (menus.isOpen() && menus.trigger() === saveBtn) { menus.close(byKeyboard, "done"); return; }
    if (pageState.known && pageState.saved) {
      createdAt = 0;
      openSaveBubble(pageState.saved, false, byKeyboard);
      return;
    }
    saveBusy = true;
    pageSeq++;
    send({ type: PAGE_BAR_SAVE_PAGE }).then(function (res) {
      saveBusy = false;
      if (dead) return;
      var saved = res && res.ok === true ? cleanSaved(res.saved) : null;
      if (saved) {
        pageState = { known: true, savable: true, saved: saved };
        createdAt = res.created === true ? performance.now() : 0;
        paintSaveBtn();
        openSaveBubble(saved, res.created === true, byKeyboard);
      } else if (res && res.reason === "unsupported") {
        showToast("This page can't be bookmarked.");
      } else {
        showToast("Couldn't save this page. Try again.");
      }
    });
  }

  // ===== Toast and options =====
  function showToast(text) {
    if (dead) return;
    if (!host) createHost();
    if (!mountHost()) return;
    if (!visible) pickTheme();
    if (toastBox) toastBox.remove();
    if (toastTimer) clearTimeout(toastTimer);
    toastBox = pbEl("div", "pb-toast-box");
    var toast = pbEl("div", "pb-toast pb-glass", text);
    toast.setAttribute("role", "status");
    toastBox.appendChild(toast);
    wrap.appendChild(toastBox);
    toastTimer = setTimeout(function () {
      toastTimer = 0;
      if (toastBox) { toastBox.remove(); toastBox = null; }
      maybeUnmount();
    }, TOAST_MS);
  }

  function hideSite() {
    send({ type: PAGE_BAR_HIDE_SITE }).then(function (res) {
      if (dead) return;
      if (res && res.ok === true) {
        var name = typeof res.site === "string" && res.site ? res.site : siteName;
        siteHidden = true;
        showToast("Hidden on " + name + ". Turn it back on in the side panel.");
        disarm();
      } else if (res && res.reason === "incognito") {
        showToast("Not saved in Incognito windows.");
      } else {
        showToast("Could not hide the bar. Try again.");
      }
    });
  }

  function turnOff() {
    send({ type: PAGE_BAR_TURN_OFF }).then(function (res) {
      if (dead) return;
      if (res && res.ok === true) {
        mode = "off";
        showToast("Bar turned off. Turn it back on in the side panel.");
        disarm();
      } else {
        showToast("Could not turn the bar off. Try again.");
      }
    });
  }

  // ===== Loading =====
  function applyAnswer(res) {
    mode = res && PAGE_BAR_MODES.indexOf(res.mode) !== -1 ? res.mode : "always";
    siteName = typeof res.site === "string" ? res.site.slice(0, 253) : "";
    siteHidden = res.siteHidden === true;
    var z = Number(res.zoom);
    zoom = isFinite(z) && z >= 0.25 && z <= 5 ? z : 1;
    ez = 1 / zoom;
    if (mode === "off" || siteHidden || res.enabled !== true) {
      model = null;
      disarm();
      return;
    }
    // A lite answer (no model yet) only arms the corner icon. A full one brings the bookmarks and the avatar.
    var changed = false;
    if (res.model) {
      // A new answer with the same bookmarks changes nothing on screen: the chips and their icons are not drawn again.
      var next = cleanModel(res.model);
      var sig = JSON.stringify(next);
      changed = sig !== modelSig;
      if (changed) {
        model = next;
        modelSig = sig;
        indexModel();
        // Icons already known stay; they are asked for again so a changed bookmark gets its new icon.
        asked.clear();
        iconCache.forEach(function (value, key) { if (!value) iconCache.delete(key); });
        if (built) rebuildPending = true;
      }
      var look = isIncognito() ? null : cleanAccountLook(res.account);
      var lookSig = JSON.stringify(look);
      if (lookSig !== accountSig) {
        accountSig = lookSig;
        accountInfo = look;
        paintAccountBtn();
      }
    }
    armed = true;
    watchPointer();
    applyZoom();
    // A new model can mean this page was saved or removed somewhere else: ask again when the bar is up.
    if (visible) refreshPage();
    else markPageUnknown();
    // Nothing shows by itself: the icon comes with the pointer, the bar with a click or the shortcut.
    if (visible || closing) {
      if (!canShow()) hideAll(false);
      else if (changed) ensureBuilt();
    } else if (iconShown && !canShow()) {
      hideAll(false);
    }
    // An open was waiting for the model.
    if (gate.waiting() && model) {
      var wanted = takePendingOpen();
      if (!visible && !closing) openBar(wanted.focus);
    }
  }

  // Asks what the page needs, once at document_start: only whether the bar is on here and the zoom (lite), not the bookmarks.
  // The whole model is asked for when the bar is first opened, and with every later answer.
  function load(retry) {
    var seq = gate.next();
    dirty = false;
    return send({ type: PAGE_BAR_GET_MODEL, lite: !wantFull }).then(function (res) {
      // An older answer never overwrites a newer request, and a request made out of date (hidden tab, new change) is dropped.
      if (dead || !gate.finish(seq)) return;
      if (!res || res.ok !== true) {
        if (takePendingOpen()) {
          // The model did not come: the open is given up, and the next one asks again.
          showToast("Couldn't load your bookmarks. Try again.");
        }
        if (retry) setTimeout(function () { if (!dead) load(false); }, 1000);
        return;
      }
      applyAnswer(res);
    });
  }

  function start() {
    if (dead || loadStarted) return;
    loadStarted = true;
    if (!isHtmlDocument()) { teardown(); return; }
    if (window.matchMedia) {
      try {
        colorQuery = window.matchMedia("(prefers-color-scheme: dark)");
        on(colorQuery, "change", function (e) { if (e.isTrusted && visible) pickTheme(); });
      } catch (e) {}
    }
    load(true);
  }

  // ===== Messages from the service worker =====
  function onRuntimeMessage(msg, sender) {
    if (dead || !sender || sender.id !== chrome.runtime.id || sender.tab) return false;
    if (!msg || typeof msg.type !== "string") return false;
    if (msg.type === PAGE_BAR_CHANGED) {
      accCache = null;
      if (document.hidden) {
        // Nobody sees the tab: what is in flight is old now, and the tab asks again when it is shown.
        gate.invalidate();
        dirty = true;
      } else {
        load(false);
      }
    } else if (msg.type === PAGE_BAR_ZOOM) {
      setZoom(msg.zoom);
    } else if (msg.type === PAGE_BAR_TOGGLE) {
      onToggle();
    } else if (msg.type === PAGE_BAR_PAGE_CHANGED) {
      onPageChanged();
    }
    return false;
  }

  // The shortcut opens the bar and moves the focus into it. Pressed again, it closes the bar and gives the page its focus back.
  function onToggle() {
    if (!armed) return;
    if (visible) {
      if (menuOpen()) menus.close(false, "done");
      closeBar(true);
      return;
    }
    // Pressed again while the first open still waits for the bookmarks: that open is cancelled, nothing shows.
    if (cancelPendingOpen()) return;
    openBar(true);
  }

  // ===== Page events =====
  function onResize(e) {
    if (!e.isTrusted || !armed || resizeQueued || !(visible || closing || iconShown)) return;
    resizeQueued = true;
    requestAnimationFrame(function () {
      resizeQueued = false;
      if (dead || !armed) return;
      applyZoom();
      if (!canShow()) { hideAll(false); return; }
      if (visible) {
        fit(false);
        if (menus) menus.place();
      }
    });
  }

  function onVisibility(e) {
    if (dead || !e.isTrusted) return;
    if (document.hidden) {
      // A tab that goes to the background opens nothing when the answer comes, and an answer in flight is out of date.
      cancelPendingOpen();
      if (gate.invalidate()) dirty = true;
      return;
    }
    if (!alive()) { teardown(); return; }
    if (dirty) load(false);
  }

  // Back from the back/forward cache: what the model says now (off, hidden here, another zoom) is asked for again.
  function onPageShow(e) {
    if (dead || !e.isTrusted) return;
    if (e.persisted) load(false);
  }

  // ===== Start =====
  on(window, "keydown", onGuardKey, true);
  on(window, "keyup", onGuardKey, true);
  on(window, "keypress", onGuardKey, true);
  for (var g = 0; g < INPUT_GUARD_EVENTS.length; g++) on(window, INPUT_GUARD_EVENTS[g], onGuardInput, true);
  on(window, "resize", onResize, { passive: true });
  on(window, "pageshow", onPageShow);
  on(document, "fullscreenchange", function (e) { if (e.isTrusted) queueSync(); });
  on(document, "visibilitychange", onVisibility);
  if (chrome.runtime.onMessage) chrome.runtime.onMessage.addListener(onRuntimeMessage);

  // The light question is asked for at once: the corner icon is ready as early as the answer allows. The bookmarks come when the bar first opens.
  if (document.prerendering) {
    on(document, "prerenderingchange", start, { once: true });
  } else {
    start();
  }
})();
