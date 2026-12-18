/*
 * The Glass bookmarks bar on web pages (content script, top frame of http and https pages).
 * Loaded after tab/glass/icons.js, tab/bar-fit.js, content/page-bar-core.js, content/page-bar-css.js,
 * content/page-bar-menu.js and content/page-bar-save.js. See docs/design/PAGE-BAR-PLAN.md and
 * docs/design/PAGE-BAR-V2-PLAN.md.
 *
 * The bar lives in a closed shadow root on a popover host (a plain <div>, not a custom element: a page
 * can define a custom element name first and read its shadow root through attachInternals()). It is docked:
 * while it shows, the page is pushed down by the bar's height (a top margin on <html>, and the fixed or sticky
 * elements pinned to the top moved down), so it never covers a site's own menu. See "The page moves down while
 * the bar shows" below. On a site set to float, and on a page where the push clearly fails (see "How the push went"), the
 * bar floats over the page instead and nothing of the page is touched. It never reads chrome.storage and never sees a bookmark url or
 * host: the service worker sends ids, names and icons, and opens a bookmark from its id.
 * The Google accounts popup is the one place account names and emails arrive (only when it opens, never
 * in Incognito). They are drawn as generated content like bookmark names, and a service is opened by
 * sending its key and the account's position, never a url.
 * The bookmark button saves the page the tab is on. The service worker takes the address and title from the
 * tab itself: this script only sends a bookmark id with a new name or folder, and never a url or a title.
 * The name input of the save bubble holds the one piece of text that is not generated content. The name field
 * is a real input in the page's frame. The page it names can read or change what is typed there (selection APIs,
 * execCommand). Event guards only reduce noise (INPUT_GUARD_EVENTS stops the input events at the window before
 * a page script can listen). Bookmark URLs, other bookmarks, folder names and account data are never exposed.
 * Clicks on the bar are ignored for CLICK_SETTLE_MS after it appears, so a page cannot slide it under a click.
 *
 * The closed shadow root is not a confidentiality boundary on its own. The page owns the host element,
 * so the bar also resets the host style (:host rules and inline), draws names as generated content
 * (no text nodes to find), stops events at the shadow root, and ignores clicks when the host was hidden
 * or moved (guard). See docs/design/PAGE-BAR-PLAN.md.
 *
 * The bar is permanent: it shows on every page it may show on (mode "always"), and the page is pushed down once,
 * as early as the answer of the service worker allows, with no animation. At document_start the key and input
 * guards are registered and the model is asked for at once. The bar is built and the page pushed in the same
 * task as the answer arrives (or when <body> exists), so the push is there before the first paint when the
 * service worker is quick. After that the page stays pushed: only fullscreen, print, a turned off bar or a site
 * that was hidden remove it. A page change, a focus change, a tab switch, a resize or a new model never do.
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

  var INSET = 0;              // the bar is flush with the top, like the new tab bar
  var BAR_H = 48;
  var ITEMS_PAD = 12;         // horizontal padding of .pb-items (4 + 8)
  var SEP_OUTER = 9;          // .pb-sep: 1px wide with 4px margins
  var CHIP_GAP = 2;
  var MIN_CHIP_W = 38;        // an icon-only chip with its gap, the narrowest a chip gets
  var ICON_WAIT_MS = 1000;    // how long a site icon shimmers before the letter shows
  var ICON_BATCH = 4;
  var TOAST_MS = 3000;
  var ALIVE_MS = 2000;
  var ACC_CACHE_MS = 60000;   // the accounts list is asked for again after this long
  var ACC_MAX = 20;
  var ACC_MAX_SERVICES = 12;
  var ACC_IMAGE_MAX = 200000;
  var CLICK_SETTLE_MS = 300;  // clicks on the bar are ignored this long after it appeared
  var SAVE_KEEP_MS = 4000;    // a page change this soon after a created bookmark does not close its bubble
  var DOCK_MS = 180;          // when the bar is turned on in an open page, it moves down in this time: the bar's own slide in page-bar-css.js
  var DOCK_EASE = "ease-out";
  var SCAN_CAP = 300;         // elements whose position is looked at when the page is pushed
  var SCAN_QUEUE = 3000;      // the walk never queues more than this many elements
  var SCAN_TICK_MS = 120;     // pinned elements are looked at again at most this often while the page scrolls
  var SCAN_FULL_MS = 1500;    // ... and the walk over the page is repeated at most this often
  var LOAD_SCAN_MS = 100;     // while the page loads, new elements are looked at in the same task they arrive in, at most this often
  var LOAD_TAIL_MS = 3000;    // ... and for this long after the load event
  var TRANSITION_PROPS = ["transition", "transition-property", "transition-duration", "transition-timing-function", "transition-delay", "transition-behavior"];
  // What is saved of <html> while the page is pushed (then its transitions): the first three are ours to set, the next two are the fit.
  var ROOT_PROPS = ["margin-top", "overflow-anchor", "scroll-padding-top", "max-height", "min-height"];
  var R_MT = 0;
  var R_OA = 1;
  var R_SP = 2;
  var HIT_CAP = 150;          // elements looked at from the hit tests of the top strip
  var SCROLL_TRAIL_MS = 250;  // when the page has not scrolled for this long, one full look at the page follows
  var ATTR_MS = 60;           // class and style changes are looked at in a batch this often
  var ATTR_CAP = 300;         // at most this many changed elements are queued for the next batch
  var FIGHT_MAX = 100;        // a page that puts back an element of ours more often than this in a second is left alone
  var FIGHT_BURST = 6;        // ... and one that does it this often within FIGHT_BURST_MS (an endless loop of two observers)
  var FIGHT_BURST_MS = 20;
  var FIGHT_SKIP_MS = 10000;  // an element given up is not touched for this long, unless its position changes
  var REDOCK_WAIT_MS = 600;   // a page back from the back/forward cache waits this long for the model answer before it is pushed
  var ANCHOR_MS = 250;        // scroll anchoring is off this long around a move of the page
  var FIT_FLOOR = 0.85;       // an element this share of the window height (or more) is looked at when the page is fitted
  var FIT_MAX = 60;           // at most this many elements get a shorter height
  var FIT_LOOK = 4000;        // at most this many elements are looked at, however wide the page
  var FIT_CHAIN = 400;        // the walk keeps at most this many elements (the chain the fit measures again and again)
  var VERDICT_MS = 1600;      // the push is judged this long after it was made, and again this long after if it looked bad
  var HEADER_BAND = 64;       // a fixed element this far under the bar (a menu under a header that moved with the page) moves too
  var SCAN_SKIP = { SCRIPT: 1, STYLE: 1, LINK: 1, META: 1, NOSCRIPT: 1, TEMPLATE: 1, SVG: 1, IFRAME: 1, CANVAS: 1, IMG: 1, VIDEO: 1 };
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
  var armed = false;          // a model is loaded and the bar may show
  var mode = "always";
  var siteName = "";
  var siteHidden = false;
  var siteMode = "auto";      // "float" (the bar floats over this site), "push" (docked, kept) or "auto" (docked, floats by itself when the push fails)
  var autoFloat = false;      // the push clearly failed on this page: it floats for the rest of the page's life. Not saved.
  var zoom = 1;
  var ez = 1;                 // 1 / page zoom: the bar's own zoom, so it keeps its size
  var model = null;
  var modelSig = "";          // the model as text: a new answer with the same text changes nothing on screen
  var accountSig = "";
  var dirty = false;          // something changed while the tab was in the background
  var visible = false;
  var shownAt = -CLICK_SETTLE_MS;   // when the bar appeared without the keyboard (performance.now), for CLICK_SETTLE_MS
  var createdAt = 0;          // when the last save created a bookmark (performance.now), for SAVE_KEEP_MS
  var built = false;
  var rebuildPending = false;
  var theme = "dark";
  var prevFocus = null;
  var lastTool = null;
  var loadStarted = false;
  var accountInfo = null;     // { initials, color, image } for the round button, from the model answer. No name, no email.
  var accCache = null;        // { at, data }: the last accounts answer, for ACC_CACHE_MS
  var accToken = 0;           // changes when the accounts popup opens or closes, so late answers are dropped
  var accView = null;         // the open accounts popup: { el, sub, body, add, token, data }
  var pageState = { known: false, savable: false, saved: null };   // saved: { id, name, folderId } of this page's bookmark
  var pageSeq = 0;            // changes with every question about the page, so late answers are dropped
  var saveBusy = false;       // a save request is running
  var printing = false;       // between beforeprint and afterprint: the page is not pushed
  // The page push while the bar shows. on: the page is pushed (or moving there). root: the saved inline values of <html>
  // while anything of ours is on the page (also while it moves back). items: the elements moved, with what to put back.
  // cand: elements the class and style watch found pinned (merged into pinned at every look). skip: element -> { pos, hard, until },
  // the ones the page moves itself or fights us over. fitChain: the elements the fit looks at, kept until the page changes shape.
  // float: the bar floats over the page and nothing of the page is touched (the bar's own host watch is the only thing that runs).
  // enterAt, strikes, unmovable, verdictTimer: the look at how the push went (dockVerdict).
  var dock = {
    on: false, root: null, base: 0, push: 0, sp: "", mtSet: "", items: [], byEl: new Map(), pinned: [], cand: new Set(), scanTimer: 0, trailTimer: 0, transTimer: 0,
    anchorTimer: 0, anchorOn: false, settleAt: 0, lastScan: 0, lastRun: 0, fitAt: 0, fitFails: 0, fitChain: null, fitSet: null, rootFit: [],
    skip: new Map(), rootFight: {}, rootBackoff: 0,
    float: false, enterAt: 0, strikes: 0, unmovable: 0, verdictTimer: 0
  };
  var dockObs = null;         // sees a page write the style of a moved element (or of <html>) and puts ours back on top
  var attrObs = null;         // sees class and style change on any element of <body>: one that became fixed or sticky is moved too
  var attrPending = new Map();   // changed element -> whether its class changed
  var attrTimer = 0;
  var posSeen = new WeakMap();   // element -> the pinned kind it had when it was looked at last ("" for none)
  var selfSet = new Set();       // elements we wrote to in this task (their change records are ours)
  var selfTimer = 0;
  var hostObs = null;         // sees <html> lose a child: the page took the bar away
  var hostFight = {};
  var pendingRedock = false;  // a page came back from the back/forward cache: it is pushed once the model answer is in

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

  var toastTimer = 0;
  var aliveTimer = 0;
  var resizeQueued = false;
  var syncQueued = false;
  var loadSeq = 0;
  var answered = false;       // the first answer of the service worker has been used
  var bodyWatch = null;       // waits for <body>
  var animTimer = 0;
  var loadStop = 0;
  var sizeObs = null;         // sees <html> or <body> change size (an app draws itself) and checks that the page does not scroll by the push
  var loadObs = null;         // sees elements arrive while the page loads, so a header that comes late is moved before it is drawn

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
    toastTimer = aliveTimer = 0;
  }

  // Removes the bar and every listener. Used when the extension was reloaded or removed under a live page.
  function teardown() {
    if (dead) return;
    dead = true;
    clearTimers();
    dockFinish();
    for (var i = 0; i < listeners.length; i++) {
      try { listeners[i][0].removeEventListener(listeners[i][1], listeners[i][2], listeners[i][3]); } catch (e) {}
    }
    listeners = [];
    if (bodyWatch) { try { bodyWatch.disconnect(); } catch (e) {} bodyWatch = null; }
    if (animTimer) { clearTimeout(animTimer); animTimer = 0; }
    try { chrome.runtime.onMessage.removeListener(onRuntimeMessage); } catch (e) {}
    if (host) { try { host.remove(); } catch (e) {} }
    host = shadow = wrap = bar = itemsEl = saveBtn = accBtn = optsBtn = menus = toastBox = null;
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

  function canShow() {
    return pbShouldShow({
      mode: mode,
      siteHidden: siteHidden,
      fullscreen: !!document.fullscreenElement,
      shown: visible,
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
      // The bar changed size: the page is pushed by the new height (in the same task, so nothing is drawn in between).
      if (dock.on) { dockFinish(); dockEnter(false); }
      fit(false);
      if (menus) menus.place();
    }
  }

  // ===== Theme =====
  function opaqueColorOf(el) {
    var c = pbParseCssColor(getComputedStyle(el).backgroundColor);
    return c && c.a >= 0.9 ? c : null;
  }

  // Dark glass on dark pages, light glass on light ones. Looks at what is under the bar's position.
  function pickTheme() {
    var dark = null;
    try {
      var x = Math.round(viewportWidth() / 2);
      var y = Math.round((INSET + BAR_H / 2) * ez);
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
    return where;
  }

  function openFolder(id) {
    send({ type: PAGE_BAR_OPEN_FOLDER, id: id });
  }

  function openPanel() {
    send({ type: PAGE_BAR_OPEN_PANEL }).then(function (res) {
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
      var sheet = new CSSStyleSheet();
      sheet.replaceSync(PAGE_BAR_CSS);
      shadow.adoptedStyleSheets = [sheet];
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
      var placing = siteModeItems(incognito);
      for (var pi = 0; pi < placing.length; pi++) items.push(placing[pi]);
      items.push({ label: "Turn off on all sites", onSelect: turnOff });
      menus.openOptions(optsBtn, items, byKeyboard);
    };
    openers.set(optsBtn, openOptions);
    optsBtn.addEventListener("click", function (e) {
      if (!e.isTrusted || !guard()) return;
      openOptions(e.detail === 0);
    });

    bar.appendChild(itemsEl);
    bar.appendChild(saveBtn);
    if (accBtn) bar.appendChild(accBtn);
    bar.appendChild(optsBtn);
    wrap.appendChild(bar);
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
    dockFinish();
    if (host) { try { host.remove(); } catch (e) {} }
    host = shadow = wrap = bar = itemsEl = saveBtn = accBtn = optsBtn = menus = toastBox = null;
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
  }

  function maybeUnmount() {
    if (!toastTimer && !visible && !armed && host) unmountDom();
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

  // ===== The page moves down while the bar shows =====
  // The bar is docked, not floating: while it shows, <html> gets a top margin of the bar's height, and the
  // fixed or sticky elements pinned to the top (a site's own header) move down by the same amount, so the
  // bar never hides a site's menu. It happens once, without animation (with the bar's own time and easing only when
  // the bar is turned on in a page that is already open). Everything we set is inline and is put back exactly (value
  // and priority) when the bar is turned off, goes away, in fullscreen or when the page is printed.
  // Sites that place their header with script on every scroll may put it back under the bar.
  function reducedMotion() {
    try { return !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches); } catch (e) { return false; }
  }

  // [[property, inline value, priority], ...] for the given properties of el.
  function saveInline(el, props) {
    var saved = [];
    for (var i = 0; i < props.length; i++) {
      saved.push([props[i], el.style.getPropertyValue(props[i]), el.style.getPropertyPriority(props[i])]);
    }
    saved.hadAttr = el.hasAttribute("style");
    return saved;
  }

  function restoreInline(el, saved) {
    var i;
    for (i = 0; i < saved.length; i++) el.style.removeProperty(saved[i][0]);
    for (i = 0; i < saved.length; i++) {
      if (saved[i][1]) el.style.setProperty(saved[i][0], saved[i][1], saved[i][2]);
    }
    // An element that had no style attribute gets none back (not an empty one).
    if (saved.hadAttr === false && el.getAttribute("style") === "") el.removeAttribute("style");
  }

  // The element's own transitions with one for prop added at the end (the later entry wins for prop).
  function transitionValue(el, props) {
    var list = typeof props === "string" ? [props] : props;
    var mine = list.map(function (p) { return p + " " + DOCK_MS + "ms " + DOCK_EASE; }).join(", ");
    try {
      var cs = getComputedStyle(el);
      var durations = String(cs.transitionDuration || "").split(",");
      for (var i = 0; i < durations.length; i++) {
        if (parseFloat(durations[i]) > 0 && cs.transition) return cs.transition + ", " + mine;
      }
    } catch (e) {}
    return mine;
  }

  // A sticky element sticks to the nearest ancestor that scrolls. Only the page itself is under the bar.
  function inViewportScroller(el) {
    var n = 0;
    for (var p = el.parentElement; p && p !== document.body && p !== document.documentElement && n < 25; p = p.parentElement, n++) {
      var cs = getComputedStyle(p);
      if (/auto|scroll|hidden/.test(cs.overflowX) || /auto|scroll|hidden/.test(cs.overflowY)) return false;
    }
    return true;
  }

  // How an element is pinned, from its computed position: "fixed", "sticky", "abs" (an absolute one placed from the page's top
  // corner) or "" (not pinned). bodyStatic: neither <body> nor <html> is positioned.
  function pinKind(el, bodyStatic) {
    var pos = "";
    try { pos = getComputedStyle(el).position; } catch (e) { return ""; }
    if (pos === "fixed") return "fixed";
    if (pos === "sticky") return "sticky";
    if (pos === "absolute" && bodyStatic && el.offsetParent === document.body) return "abs";
    return "";
  }

  function bodyIsStatic() {
    try { return getComputedStyle(document.body).position === "static" && getComputedStyle(document.documentElement).position === "static"; } catch (e) { return true; }
  }

  // Elements whose position is fixed, sticky or absolute in the page's top corner (a containing block that does
  // not move with the margin of <html>). From what is under a grid of points down through the header band (a header that moved
  // sits under the bar, and what hangs below it starts there), and the elements around those; then, unless light, a walk over the
  // page, shallow first, that looks at no more than SCAN_CAP elements. Never our own host.
  function findPinned(light) {
    var out = [];
    var seen = new Set();
    var body = document.body;
    var html = document.documentElement;
    var bodyStatic = bodyIsStatic();
    var checked = 0;
    function consider(el, cap) {
      if (!el || el.nodeType !== 1 || seen.has(el)) return;
      seen.add(el);
      checked++;
      if (el === host || el === body || el === html) return;
      var kind = pinKind(el, bodyStatic);
      if (kind) out.push({ el: el, kind: kind });
    }
    var vw = viewportWidth();
    var strip = dockStrip();
    var xs = [0.1, 0.3, 0.5, 0.7, 0.9];
    var ys = [2, strip / 2, strip - 2, strip + 8, strip + HEADER_BAND / 2, strip + HEADER_BAND - 4];
    for (var yi = 0; yi < ys.length; yi++) {
      for (var xi = 0; xi < xs.length; xi++) {
        var stack = [];
        try { stack = document.elementsFromPoint(Math.round(vw * xs[xi]), Math.round(ys[yi])); } catch (e) {}
        for (var si = 0; si < stack.length && checked < HIT_CAP; si++) {
          // The element and the ones around it: a fixed box can hold content that sticks out of it.
          for (var p = stack[si], d = 0; p && p !== body && p !== html && d < 12 && checked < HIT_CAP; p = p.parentElement, d++) consider(p);
        }
      }
    }
    if (light) return out;
    checked = 0;
    var queue = [];
    var i;
    for (i = 0; i < body.children.length && queue.length < SCAN_QUEUE; i++) queue.push(body.children[i]);
    for (i = 0; i < html.children.length && queue.length < SCAN_QUEUE; i++) {
      if (html.children[i] !== body && html.children[i] !== host && html.children[i].tagName !== "HEAD") queue.push(html.children[i]);
    }
    for (var q = 0; q < queue.length && checked < SCAN_CAP; q++) {
      var el = queue[q];
      consider(el);
      if (SCAN_SKIP[el.tagName.toUpperCase()] || queue.length >= SCAN_QUEUE) continue;
      var kids = el.children;
      for (i = 0; i < kids.length && queue.length < SCAN_QUEUE; i++) queue.push(kids[i]);
      if (el.shadowRoot) {
        for (i = 0; i < el.shadowRoot.children.length && queue.length < SCAN_QUEUE; i++) queue.push(el.shadowRoot.children[i]);
      }
    }
    return out;
  }

  // The entries of base, plus the ones of add that it does not hold yet. Gone elements are left out.
  function mergePinned(base, add) {
    var has = new Set();
    var out = [];
    var i;
    for (i = 0; i < base.length; i++) {
      if (!base[i].el.isConnected || has.has(base[i].el)) continue;
      has.add(base[i].el);
      out.push(base[i]);
    }
    for (i = 0; i < add.length; i++) {
      if (has.has(add[i].el)) continue;
      has.add(add[i].el);
      out.push(add[i]);
    }
    return out.length > SCAN_CAP * 2 ? out.slice(out.length - SCAN_CAP * 2) : out;
  }


  function dockStrip() {
    return BAR_H * ez;
  }

  // Where an element sits without our own move: { entry, item, cs, top, bottom, h } in viewport pixels, or null when it
  // is not on screen. A sticky element is measured by where it sticks (its top offset), not by where it is now.
  function dockMeasure(entry, item) {
    var el = entry.el;
    var cs;
    try { cs = getComputedStyle(el); } catch (e) { return null; }
    if (cs.visibility === "hidden" || cs.display === "none") return null;
    var r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1 || r.right <= 0 || r.left >= viewportWidth()) return null;
    if (entry.kind === "sticky") {
      var raw = item ? item.from : cs.top;
      var top = parseFloat(raw);
      if (!/px$/.test(raw) || !isFinite(top) || (!item && !inViewportScroller(el))) return null;
      return { entry: entry, item: item, cs: cs, top: top, bottom: top + r.height, h: r.height };
    }
    var shifted = item ? item.push : 0;
    var t = r.top - shifted;
    var b = r.bottom - shifted;
    var h = r.height;
    // A raised top edge of an element held by top and bottom (a side drawer, an app shell) shrinks it: its bottom edge stays.
    if (item && item.prop === "top" && item.shrinks) { h = item.h0 !== null ? item.h0 : r.height + shifted; b = t + h; }
    // An absolute element is placed from the page's top corner, so its place does not change with the scroll.
    if (entry.kind === "abs") { t += window.scrollY; b += window.scrollY; }
    return { entry: entry, item: item, cs: cs, top: t, bottom: b, h: h, w: r.width };
  }

  // The computed value of a property is the keyword auto (getComputedStyle would give the used pixels).
  // Without computedStyleMap the answer is "auto", which sends the element down the safe path (translate).
  function styleIsAuto(el, prop) {
    try { return String(el.computedStyleMap().get(prop)) === "auto"; } catch (e) { return true; }
  }

  // The same, but false when it cannot be told.
  function styleIsAutoStrict(el, prop) {
    try { return String(el.computedStyleMap().get(prop)) === "auto"; } catch (e) { return false; }
  }

  // The element, or one around it (through shadow roots too), matches the selector.
  function insideMatch(el, sel) {
    for (var p = el, n = 0; p && n < 80; n++) {
      try { if (p.nodeType === 1 && p.matches(sel)) return true; } catch (e) { return false; }
      p = p.parentElement || (p.getRootNode && p.getRootNode().host) || null;
    }
    return false;
  }

  // An overlay layer of the page (Angular CDK, an open dialog or popover): what sits in it is placed by the page
  // against what it opened from, and is never moved.
  function inOverlayLayer(el) {
    return insideMatch(el, ".cdk-overlay-container, .cdk-overlay-pane, dialog[open]") || insideMatch(el, "[popover]:popover-open");
  }

  // A dialog or a modal (itself or around it), or not shown at all (itself or around it: opacity 0).
  function modalOrHidden(el) {
    if (insideMatch(el, "[role='dialog'], [role='alertdialog'], [aria-modal='true']")) return true;
    for (var p = el, n = 0; p && p.nodeType === 1 && n < 40; n++) {
      try { if (getComputedStyle(p).opacity === "0") return true; } catch (e) {}
      p = p.parentElement || (p.getRootNode && p.getRootNode().host) || null;
    }
    return false;
  }

  // What to set on a measured element so it clears the bar: { prop, from, to }, or null.
  function dockDescribe(m, push) {
    if (m.entry.kind === "sticky") {
      // Where it sticks moves down, so it sticks under the bar and moves with the page when it does not stick.
      // One as high as the window (a sidebar of height 100vh) gets shorter by the push, or its bottom would be cut off.
      return { prop: "top", from: m.cs.top, to: (m.top + push) + "px", extra: dockClamps(m.entry.el, m.cs, m.h, push, 0, m.top) };
    }
    // Held from its top edge (a header, a drawer, an app shell): the top edge goes down. A transform would make it the
    // containing block of the fixed elements inside it (a masthead, a menu), which then scroll away with the page.
    var el = m.entry.el;
    var topPx = parseFloat(m.cs.top);
    if (!m.item && /px$/.test(String(m.cs.top)) && isFinite(topPx) && !styleIsAuto(el, "top")) {
      // Held by its top and bottom edges with no height of its own: the bottom edge stays on screen, the element gets shorter.
      var shrinks = !styleIsAuto(el, "bottom") && styleIsAuto(el, "height");
      // As high as the window (an app shell with a height of 100%): its height is held back by the push as well, or its bottom would be cut off.
      var extra = dockClamps(el, m.cs, m.h, push, 0, m.top);
      return { prop: "top", from: m.cs.top, to: (topPx + push) + "px", shrinks: shrinks || extra.length > 0, extra: extra };
    }
    return dockTranslate(String(m.cs.translate || "none").trim(), push);
  }

  function wantProps(want) {
    return [want.prop].concat((want.extra || []).map(function (x) { return x.prop; }));
  }

  function setWant(el, want) {
    el.style.setProperty(want.prop, want.to, "important");
    var extra = want.extra || [];
    for (var i = 0; i < extra.length; i++) el.style.setProperty(extra[i].prop, extra[i].to, "important");
  }

  // An element as high as the window (height of 100% or 100vh, or a minimum height of that) must be shorter by the push, or the
  // page is 48 px too high: [{ prop, from, to }], from being its present size as a number so that it can move. It is as high as
  // the window from floor (a share of the window height, 0.9 when not given) up to the window height. A size that is a little
  // under the window (a 100vh parent with padding around it) loses the push as well, and keeps the part it was short by.
  // top: where its top edge is before the push (a drawer under a header). One that is taller than what is left of the window
  // under its top edge (a drawer with a height of 100vh at top 56) ends at the window's bottom edge, not under it.
  // The sizes are border-box heights: a content-box element gets its padding and border taken off the value.
  function dockClamps(el, cs, h, push, floor, top) {
    var vh = window.innerHeight;
    var out = [];
    var low = (floor || 0.9) * vh;
    var t0 = Math.max(0, top || 0);
    if (h < low || h > vh + t0 + 3) return out;
    var box = dockBoxExtra(cs);
    if (!styleIsAutoStrict(el, "height")) out.push({ prop: "max-height", from: Math.max(0, h - box) + "px", to: dockLess(Math.max(vh - h, t0) + push + box) });
    var raw = String(cs.minHeight);
    var min = parseFloat(raw);
    if (!isFinite(min)) return out;
    // (a percentage stays a percentage in the computed style)
    if (/%$/.test(raw)) {
      if (min >= 90) out.push({ prop: "min-height", from: Math.max(0, h - box) + "px", to: dockLess(Math.max(vh - h, t0) + push + box) });
    } else if (min >= low && min <= vh + t0 + 3) {
      out.push({ prop: "min-height", from: min + "px", to: dockLess(Math.max(vh - min, t0) + push + box) });
    }
    return out;
  }

  // Padding and border of a content-box element: what its height (as a CSS value) is short of its border-box height by.
  function dockBoxExtra(cs) {
    if (cs.boxSizing !== "content-box") return 0;
    var n = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0) + (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0);
    return n > 0 ? n : 0;
  }

  // The window height less n px, as a value that follows the window when it is resized.
  function dockLess(n) {
    return "calc(100vh - " + (Math.round(n * 100) / 100) + "px)";
  }

  // Moving by the translate property (the site's own transform stays as it is). From is what it is now.
  function dockTranslate(v, push) {
    if (v === "" || v === "none") return { prop: "translate", from: "none", to: "0px " + push + "px" };
    if (v.indexOf("(") !== -1) return null;
    var parts = v.split(/\s+/);
    if (parts.length === 1) parts.push(push + "px");
    else parts[1] = "calc(" + parts[1] + " + " + push + "px)";
    return { prop: "translate", from: v, to: parts.join(" ") };
  }

  // Which pinned elements move. First the ones the bar would cover. A fixed element of full height and wide (a
  // modal, a backdrop, a splash), a dialog, a hidden one and whatever sits in an overlay layer stay: the bar covers
  // their top. A full-height narrow one (a navigation drawer) moves. Then the ones that start right under a header
  // (a side menu that hangs below it, a fixed menu under a header that is in the flow), so they keep their place; the same
  // exclusions hold for these (a new one that is wide and full height, a dialog or a hidden one is not moved from under a
  // header). Returns { adds, drops }: what to move now, and the fixed elements moved earlier that no longer need it.
  function dockPlan(found, strip, push) {
    var vh = window.innerHeight;
    var bodyStatic = bodyIsStatic();
    var list = [];
    var i;
    for (i = 0; i < found.length; i++) {
      var ent = found[i];
      if (!ent.el.isConnected) continue;
      // How it is pinned now: the page may have changed it since it was found.
      var kind = pinKind(ent.el, bodyStatic);
      if (!kind) continue;
      ent.kind = kind;
      var m = dockMeasure(ent, dock.byEl.get(ent.el) || null);
      // One that the page moved itself, or that fights us, is left alone.
      if (dock.skip.has(ent.el) && dockSkipped(ent.el, m, strip)) continue;
      // A fixed or absolute element with neither a top nor a bottom offset sits where it would in the flow: it moved
      // with <html> already, and a move of ours would be a second one.
      if (m && !m.item && m.entry.kind !== "sticky" && styleIsAutoStrict(m.entry.el, "top") && styleIsAutoStrict(m.entry.el, "bottom")) m = null;
      // A fixed element that is one push lower than its own top offset says: it is held by a containing block that moved with
      // <html> (a page that gave <html> or <body> a layout containment, a transform), so it has moved already.
      if (m && !m.item && m.entry.kind === "fixed") {
        var ownTop = parseFloat(m.cs.top);
        if (/px$/.test(String(m.cs.top)) && isFinite(ownTop) && Math.abs(m.top - ownTop - push) <= 6) m = null;
      }
      if (m) list.push(m);
    }
    var vw = viewportWidth();
    var lowest = -1;
    for (i = 0; i < list.length; i++) {
      var c = list[i];
      var tall = c.entry.kind === "fixed" && c.h >= 0.9 * vh;
      c.tall = tall;
      // Full height but narrow (a navigation drawer or rail) is moved. Full height and wide (a modal, a backdrop,
      // a splash), a dialog or a hidden one stays: the bar covers its top.
      c.drawer = (tall || (c.entry.kind === "abs" && c.h >= 0.9 * vh)) && c.w < 0.6 * vw;
      c.pick = c.top < strip - 1 && c.bottom > 0 && (!tall || (c.drawer && !modalOrHidden(c.entry.el)));
      if (c.pick && inOverlayLayer(c.entry.el)) c.pick = false;
      if (c.pick && !c.drawer && c.entry.kind !== "abs") lowest = Math.max(lowest, c.bottom);
    }
    // What starts right under a header: under what moved (its bottom edge, up to 200 px under the bar), and for a
    // fixed element under the header band of a page whose header is in the flow (it moved with <html>).
    var below = lowest > 0 ? Math.min(lowest, strip + 200) + 16 : -1;
    for (i = 0; i < list.length; i++) {
      var d = list[i];
      if (d.pick || d.entry.kind === "abs" || d.top < strip - 1) continue;
      // One that is moved already stays moved while it is where it was; a new one must not be a modal, a backdrop or hidden.
      if (!d.item && ((d.tall && !d.drawer) || modalOrHidden(d.entry.el))) continue;
      var limit = d.entry.kind === "fixed" ? Math.max(below, strip + HEADER_BAND) : below;
      if (d.top <= limit && !inOverlayLayer(d.entry.el)) d.pick = true;
    }
    var adds = [];
    var drops = [];
    var unmovable = 0;
    for (i = 0; i < list.length; i++) {
      var held = list[i].item;
      if (held) {
        if (!list[i].pick && list[i].entry.kind === "fixed") drops.push(held);
        // The page moved it too (a docked widget of the page that reacts to the margin of <html>, an ancestor that became
        // the containing block): it sits one push lower than where it started. Ours is let go, the page's move stays.
        else if (held.top0 !== null && held.kind !== "sticky" && Math.abs(list[i].top - held.top0 - held.push) <= 6) {
          drops.push(held);
          dock.skip.set(held.el, { pos: list[i].cs.position, hard: false, until: 0 });
        }
      } else if (list[i].pick) {
        var want = dockDescribe(list[i], push);
        if (want) { want.top0 = list[i].top; want.h0 = list[i].h; adds.push({ entry: list[i].entry, want: want }); }
        // Under the bar and there is no way to move it.
        else if (list[i].entry.kind !== "abs") unmovable++;
      }
    }
    adds = dockNested(adds);
    // What moves by translate holds the fixed elements inside it: the ones moved earlier go along with it now.
    for (i = 0; i < adds.length; i++) {
      if (adds[i].want.prop !== "translate") continue;
      for (var k = 0; k < dock.items.length; k++) {
        var it = dock.items[k];
        if (it.kind !== "fit" && it.el !== adds[i].entry.el && adds[i].entry.el.contains(it.el) && drops.indexOf(it) === -1) drops.push(it);
      }
    }
    return { adds: adds, drops: drops, unmovable: unmovable };
  }

  // The element is on the skip list (the page moved it, or it fought us): true while it stays there. A soft entry ends when the
  // element is under the bar again, any entry when its position mode changes, a hard one (a fight) also after FIGHT_SKIP_MS.
  function dockSkipped(el, m, strip) {
    var sk = dock.skip.get(el);
    if (!sk) return false;
    if (m && m.cs.position !== sk.pos) { dock.skip.delete(el); return false; }
    if (sk.hard) {
      if (performance.now() > sk.until) { dock.skip.delete(el); return false; }
      return true;
    }
    if (m && m.top < strip - 1) { dock.skip.delete(el); return false; }
    return true;
  }

  // Drops a fixed or absolute element that sits inside another one moved by translate (it goes along with it).
  // Moving a fixed element makes it the containing block of the fixed elements inside it.
  function dockNested(adds) {
    var out = [];
    for (var i = 0; i < adds.length; i++) {
      var inside = false;
      // A sticky element in a fixed element that moves (a drawer's header) goes along with it: it must not move twice.
      if (adds[i].entry.kind === "sticky") {
        for (var s = 0; s < adds.length && !inside; s++) {
          inside = adds[s].entry.kind === "fixed" && adds[s].entry.el.contains(adds[i].entry.el);
        }
        for (var u = 0; u < dock.items.length && !inside; u++) {
          inside = dock.items[u].kind === "fixed" && dock.items[u].el.contains(adds[i].entry.el);
        }
      }
      if (adds[i].entry.kind !== "sticky") {
        for (var j = 0; j < adds.length && !inside; j++) {
          inside = j !== i && adds[j].want.prop === "translate" && adds[j].entry.el !== adds[i].entry.el && adds[j].entry.el.contains(adds[i].entry.el);
        }
        for (var k = 0; k < dock.items.length && !inside; k++) {
          inside = dock.items[k].prop === "translate" && dock.items[k].el !== adds[i].entry.el && dock.items[k].el.contains(adds[i].entry.el);
        }
      }
      if (!inside) out.push(adds[i]);
    }
    return out;
  }

  // A page that was as high as the window grows by the push and would scroll. Walks down from <html> through every in-flow
  // element that is nearly as high as the window (html, body, an app root and the wrappers of a deep app, at any depth; the
  // shorter ones are not looked into, which keeps the walk small) and returns a shorter height for each one that has a height
  // of its own (100%, 100vh) or a minimum height of that (100vh, calc(100dvh - x), inherit of such). They are meant to be set
  // together: one alone leaves the others holding the page up. Elements held by their offsets (an absolute app root) shrink with their parent.
  // The walk is done once and kept (dock.fitChain) until the page changes shape (a resize, a new page, new elements, a class or
  // a style that changed on one of them); after that only the sizes of the elements on the chain are read.
  function dockFitWalk() {
    var vh = window.innerHeight;
    var sy = window.scrollY || 0;
    var chain = [];
    var queue = [document.documentElement];
    var looked = 0;
    for (var q = 0; q < queue.length && chain.length < FIT_CHAIN; q++) {
      var el = queue[q];
      if (el === host) continue;
      var cs;
      try { cs = getComputedStyle(el); } catch (e) { continue; }
      if (cs.position === "fixed" || cs.position === "absolute" || cs.display === "none" || cs.display === "contents") continue;
      chain.push(el);
      for (var i = 0; i < el.children.length && looked < FIT_LOOK; i++, looked++) {
        var c = el.children[i];
        if (SCAN_SKIP[c.tagName]) continue;
        var r = c.getBoundingClientRect();
        if (r.height >= FIT_FLOOR * vh && r.height <= vh + 3 && r.bottom + sy > vh + 1) queue.push(c);
      }
    }
    return chain;
  }

  function dockFitPlan(push) {
    if (!dock.fitChain) {
      dock.fitChain = dockFitWalk();
      dock.fitSet = new Set(dock.fitChain);
    }
    var out = [];
    for (var q = 0; q < dock.fitChain.length && out.length < FIT_MAX; q++) {
      var el = dock.fitChain[q];
      if (!el.isConnected || dock.byEl.has(el)) continue;
      var cs;
      try { cs = getComputedStyle(el); } catch (e) { continue; }
      if (cs.position === "fixed" || cs.position === "absolute" || cs.display === "none" || cs.display === "contents") continue;
      var extra = dockClamps(el, cs, el.getBoundingClientRect().height, push, FIT_FLOOR);
      if (extra.length) out.push({ entry: { el: el, kind: "fit" }, want: { prop: extra[0].prop, from: extra[0].from, to: extra[0].to, extra: extra.slice(1) } });
    }
    return out;
  }

  // The page changed shape: the elements the fit looks at are found again, and the tries start from none.
  function fitInvalidate() {
    dock.fitChain = null;
    dock.fitSet = null;
    dock.fitFails = 0;
  }

  // We are about to write to el: the records this makes in the watches are ours (they end with this task).
  function selfMark(el) {
    selfSet.add(el);
    if (!selfTimer) selfTimer = setTimeout(function () { selfTimer = 0; selfSet.clear(); }, 0);
  }

  function dockAdd(entry, want, animate) {
    var el = entry.el;
    var extra = want.extra || [];
    var item = {
      el: el, kind: entry.kind, prop: want.prop, from: want.from, to: want.to, push: dock.push, shrinks: !!want.shrinks, set: "", extra: extra, top0: typeof want.top0 === "number" ? want.top0 : null,
      h0: typeof want.h0 === "number" ? want.h0 : null, fight: null, transSet: "",
      saved: saveInline(el, [want.prop].concat(TRANSITION_PROPS, extra.map(function (x) { return x.prop; })))
    };
    var trans = transitionValue(el, [want.prop].concat(extra.map(function (x) { return x.prop; })));
    dock.items.push(item);
    if (entry.kind !== "fit") dock.byEl.set(el, item);
    selfMark(el);
    // A size has no number to start from (max-height: none) until it gets one, so that it can move.
    var i;
    if (extra.length) {
      el.style.setProperty("transition", "none", "important");
      for (i = 0; i < extra.length; i++) el.style.setProperty(extra[i].prop, extra[i].from, "important");
      void el.offsetWidth;
    }
    el.style.setProperty("transition", animate ? trans : "none", "important");
    el.style.setProperty(want.prop, want.to, "important");
    for (i = 0; i < extra.length; i++) el.style.setProperty(extra[i].prop, extra[i].to, "important");
    item.set = el.style.getPropertyValue(want.prop);
    if (!animate) {
      void el.offsetWidth;
      restoreInline(el, item.saved.slice(1, 1 + TRANSITION_PROPS.length));
    } else {
      // The transition is ours for the move only: the page's own comes back when it is over.
      item.transSet = el.style.getPropertyValue("transition");
      setTimeout(function () { dockTransitionsBack(item); }, DOCK_MS + 80);
    }
    if (entry.kind !== "fit") dockWatch(el);
  }

  function dockTransitionsBack(item) {
    if (dead || dock.items.indexOf(item) === -1) return;
    // The page wrote its own transition meanwhile (or the guard put it back): that one stays.
    if (item.el.style.getPropertyValue("transition") !== item.transSet) return;
    selfMark(item.el);
    try { restoreInline(item.el, item.saved.slice(1, 1 + TRANSITION_PROPS.length)); } catch (e) {}
  }

  function dockWatch(el, filter) {
    if (typeof MutationObserver !== "function") return;
    try {
      if (!dockObs) dockObs = new MutationObserver(dockGuard);
      dockObs.observe(el, { attributes: true, attributeFilter: filter || ["style", "class"] });
    } catch (e) {}
  }

  // Counts how often something is put back against us: true when it is too often (more than FIGHT_MAX in a second, or
  // FIGHT_BURST within FIGHT_BURST_MS: two observers feeding each other in one task). f: { } kept by the caller.
  function fightOver(f) {
    var now = performance.now();
    if (!f.t0 || now - f.t0 > 1000) { f.t0 = now; f.n = 0; }
    f.n++;
    if (!f.b0 || now - f.b0 > FIGHT_BURST_MS) { f.b0 = now; f.bn = 0; }
    f.bn++;
    return f.n > FIGHT_MAX || f.bn > FIGHT_BURST;
  }

  // A page that writes the style of an element we moved (a header placed by script on every scroll, a whole new style
  // attribute) must not undo the move: this runs before the next paint. What the page wrote is what goes back later.
  // A page that keeps putting its own value back is given up on (see dockGuardItem).
  function dockGuard(records) {
    if (!dock.on || dead || !dock.root) return;
    var seen = new Set();
    var classChanged = false;
    for (var i = 0; i < records.length; i++) {
      var t = records[i].target;
      if (records[i].attributeName === "class" && dock.byEl.has(t) && t !== document.documentElement) classChanged = true;
      if (seen.has(t)) continue;
      seen.add(t);
      try {
        if (t === document.documentElement) { dockGuardRoot(); scheduleDockRefresh(SCAN_TICK_MS); }
        else if (t === document.body && !dock.byEl.has(t)) scheduleDockRefresh(SCAN_TICK_MS);
        else if (dock.byEl.has(t)) dockGuardItem(dock.byEl.get(t));
      } catch (e) {}
    }
    // The class of a moved element changed: it may not be pinned any more.
    if (classChanged) scheduleDockRefresh(SCAN_TICK_MS);
  }

  // The value of a scroll-padding-top for the page's own one (raw, a computed or an inline value) plus the push.
  function scrollPaddingFor(raw, push) {
    raw = String(raw || "").trim();
    if (!raw || raw === "auto" || raw === "0") return push + "px";
    if (/^-?[\d.]+px$/.test(raw)) return (parseFloat(raw) + push) + "px";
    return "calc(" + raw + " + " + push + "px)";
  }

  function dockGuardRoot() {
    var rs = document.documentElement.style;
    var now = performance.now();
    if (now < dock.rootBackoff) return;
    var mt = rs.getPropertyValue("margin-top");
    var want = dock.mtSet;
    var mtBad = mt !== want || rs.getPropertyPriority("margin-top") !== "important";
    var sp = rs.getPropertyValue("scroll-padding-top");
    var spBad = sp !== dock.sp || rs.getPropertyPriority("scroll-padding-top") !== "important";
    var oaBad = dock.anchorOn && (rs.getPropertyValue("overflow-anchor") !== "none" || rs.getPropertyPriority("overflow-anchor") !== "important");
    if (!mtBad && !spBad && !oaBad) return;
    // The page keeps writing them back: leave <html> to it for a second.
    if (fightOver(dock.rootFight)) { dock.rootBackoff = now + 1000; scheduleDockRefresh(1000); autoFloatNow(); return; }
    selfMark(document.documentElement);
    if (mtBad) {
      dock.root[R_MT] = ["margin-top", mt, rs.getPropertyPriority("margin-top")];
      // The page wrote a margin of its own (not ours echoed back): that is the room it keeps now, ours comes on top.
      var v = parseFloat(mt);
      if (/px$/.test(mt) && isFinite(v) && v >= 0 && v <= 400 && Math.abs(v - (dock.base + dock.push)) > 0.5) {
        dock.base = v;
        want = (dock.base + dock.push) + "px";
      }
      rs.setProperty("margin-top", want, "important");
      dock.mtSet = rs.getPropertyValue("margin-top");
    }
    if (spBad) {
      dock.root[R_SP] = ["scroll-padding-top", sp, rs.getPropertyPriority("scroll-padding-top")];
      if (sp && /px$/.test(sp) && sp !== dock.sp) dock.sp = scrollPaddingFor(sp, dock.push);
      rs.setProperty("scroll-padding-top", dock.sp, "important");
      dock.sp = rs.getPropertyValue("scroll-padding-top") || dock.sp;
    }
    if (oaBad) {
      dock.root[R_OA] = ["overflow-anchor", rs.getPropertyValue("overflow-anchor"), rs.getPropertyPriority("overflow-anchor")];
      rs.setProperty("overflow-anchor", "none", "important");
    }
  }

  // Scroll anchoring would undo a move of the page (it keeps the content where it was), so it is off while the page moves
  // and for ANCHOR_MS after; then the page's own value is back (it matters for a feed that grows above the viewport).
  function anchorLock(ms) {
    var root = document.documentElement;
    if (!root || !dock.root) return;
    var rs = root.style;
    if (!dock.anchorOn) dock.root[R_OA] = ["overflow-anchor", rs.getPropertyValue("overflow-anchor"), rs.getPropertyPriority("overflow-anchor")];
    selfMark(root);
    rs.setProperty("overflow-anchor", "none", "important");
    dock.anchorOn = true;
    if (dock.anchorTimer) clearTimeout(dock.anchorTimer);
    dock.anchorTimer = setTimeout(anchorRelease, ms);
  }

  function anchorRelease() {
    dock.anchorTimer = 0;
    if (!dock.anchorOn) return;
    dock.anchorOn = false;
    if (!dock.root || dead) return;
    selfMark(document.documentElement);
    try { restoreInline(document.documentElement, [dock.root[R_OA]]); } catch (e) {}
  }

  // Some transition is on for the element: a write to it would run (from a half way value).
  function dockHasTransition(el) {
    try {
      var d = String(getComputedStyle(el).transitionDuration || "").split(",");
      for (var i = 0; i < d.length; i++) if (parseFloat(d[i]) > 0) return true;
    } catch (e) {}
    return false;
  }

  function dockPosition(el) {
    try { return getComputedStyle(el).position; } catch (e) { return ""; }
  }

  function dockGuardItem(item) {
    var el = item.el;
    var st = el.style;
    var cur = st.getPropertyValue(item.prop);
    var prio = st.getPropertyPriority(item.prop);
    if (cur === item.set && prio === "important") return;
    // Its value (the page's) is what the element has now, ours is gone: the move starts from there.
    item.saved[0] = [item.prop, cur, prio];
    if (!item.fight) item.fight = {};
    // The page puts its value back every time (two observers feeding each other, or a script on every frame): this one is left to
    // the page, with its value, instead of an endless fight.
    if (fightOver(item.fight)) {
      dock.skip.set(el, { pos: dockPosition(el), hard: true, until: performance.now() + FIGHT_SKIP_MS });
      // A header that was under the bar is given back to the page: it is under the bar now, so the bar floats instead.
      if (item.top0 !== null && item.top0 >= -1 && item.top0 < dockStrip() - 1) autoFloatNow();
      dockRemove(item);
      return;
    }
    selfMark(el);
    // No transition for this: nothing was drawn with the page's value, and a computed value read now would be mid-way.
    // The page's own transition is back as soon as the move is committed.
    var tsave = null;
    if (dockHasTransition(el)) {
      tsave = saveInline(el, TRANSITION_PROPS);
      st.setProperty("transition", "none", "important");
    }
    if (cur !== item.set) {
      var from = String(getComputedStyle(el).getPropertyValue(item.prop) || "").trim();
      if (item.prop === "top") {
        if (/px$/.test(from) && isFinite(parseFloat(from))) { item.from = from; item.to = (parseFloat(from) + item.push) + "px"; }
      } else {
        var want = dockTranslate(from, item.push);
        if (want) { item.from = want.from; item.to = want.to; }
      }
    }
    st.setProperty(item.prop, item.to, "important");
    item.set = st.getPropertyValue(item.prop);
    if (tsave) {
      void el.offsetWidth;
      restoreInline(el, tsave);
    }
  }

  function dockRemove(item) {
    selfMark(item.el);
    try { restoreInline(item.el, item.saved); } catch (e) {}
    dock.byEl.delete(item.el);
    var at = dock.items.indexOf(item);
    if (at !== -1) dock.items.splice(at, 1);
  }

  // Tries the maximum heights of dockFitPlan on a page that is too high by the push, and returns them when the page
  // fits again. Nothing stays set: they are set, measured and set back. skip: elements that are in the plan already.
  function dockFitTrial(push, skip) {
    var root = document.documentElement;
    var fits = dockFitPlan(push).filter(function (x) { return skip.indexOf(x.entry.el) === -1; });
    if (!fits.length) return [];
    var trial = [];
    for (var f = 0; f < fits.length; f++) {
      var fel = fits[f].entry.el;
      trial.push([fel, saveInline(fel, wantProps(fits[f].want).concat(TRANSITION_PROPS))]);
      selfMark(fel);
      fel.style.setProperty("transition", "none", "important");
      setWant(fel, fits[f].want);
    }
    void root.offsetHeight;
    // It did not help (the page is higher for another reason): leave it as it was.
    var helped = root.scrollHeight <= window.innerHeight + 1;
    for (var u = trial.length - 1; u >= 0; u--) restoreInline(trial[u][0], trial[u][1]);
    return helped ? fits : [];
  }

  // The page scrolls now and would not without the push: true.
  function scrollsOnlyByPush(root, push) {
    var sh = root.scrollHeight;
    return sh > window.innerHeight + 1 && sh - push <= window.innerHeight + 1;
  }

  // Sets the fits that dockFitTrial gave. <html> itself is held by dock.root: its maximum height moves with its margin.
  function dockApplyFits(fits, animate) {
    var rs = document.documentElement.style;
    // The page changes height by this: scroll anchoring stays out of it, and is back a moment after.
    if (fits.length && dock.root) { selfMark(document.documentElement); anchorLock(ANCHOR_MS); }
    for (var g = 0; g < fits.length; g++) {
      var want = fits[g].want;
      if (fits[g].entry.el === document.documentElement) {
        var list = [{ prop: want.prop, from: want.from, to: want.to }].concat(want.extra || []);
        for (var r = 0; r < list.length; r++) {
          dock.rootFit.push(list[r]);
          rs.setProperty(list[r].prop, list[r].to, "important");
        }
      } else {
        dockAdd(fits[g].entry, want, animate);
      }
    }
  }

  function dockEnter(animate) {
    if (dock.on || !host || printing) return;
    var root = document.documentElement;
    if (!root || !document.body) return;
    if (dock.root) dockFinish();
    animate = !!animate && !reducedMotion();
    var strip = dockStrip();
    var push = strip / htmlZoom();
    var base = parseFloat(getComputedStyle(root).marginTop) || 0;
    var spRaw = "";
    try { spRaw = getComputedStyle(root).scrollPaddingTop; } catch (e) {}
    dock.on = true;
    dock.base = base;
    dock.push = push;
    dock.sp = scrollPaddingFor(spRaw, push);
    dock.cand = new Set();
    dock.rootFight = {};
    dock.rootBackoff = 0;
    fitInvalidate();
    dock.root = saveInline(root, ROOT_PROPS.concat(TRANSITION_PROPS));
    dock.rootFit = [];
    var rs = root.style;
    selfMark(root);
    // A margin that moves the page would be undone by scroll anchoring, which keeps the content where it was: it is off while
    // the page moves, and the page's own value is back a moment after.
    anchorLock(animate ? DOCK_MS + ANCHOR_MS : ANCHOR_MS);
    rs.setProperty("transition", "none", "important");
    // First the end state, to see what sits under the bar and what the page looks like beneath it.
    rs.setProperty("margin-top", (base + push) + "px", "important");
    // Anchors and scrollIntoView put an element under the bar otherwise: the scroll port starts under it.
    rs.setProperty("scroll-padding-top", dock.sp, "important");
    dock.sp = rs.getPropertyValue("scroll-padding-top") || dock.sp;
    void root.offsetHeight;
    var found = findPinned(false);
    dock.pinned = found;
    var planned = dockPlan(found, strip, push);
    var adds = planned.adds;
    dock.unmovable = planned.unmovable;
    dock.strikes = 0;
    // The bar's colours follow what ends up under it, which is the page without its pinned headers.
    var trial = [];
    for (var m = 0; m < adds.length; m++) {
      var tel = adds[m].entry.el;
      trial.push([tel, saveInline(tel, wantProps(adds[m].want).concat(TRANSITION_PROPS))]);
      tel.style.setProperty("transition", "none", "important");
      setWant(tel, adds[m].want);
    }
    void root.offsetHeight;
    pickTheme();
    // A page that was as high as the window has grown by the push: its elements of window height get shorter by it.
    var fits = [];
    if (scrollsOnlyByPush(root, push)) {
      var moved = adds.map(function (x) { return x.entry.el; });
      fits = dockFitTrial(push, moved);
    }
    for (var n = 0; n < trial.length; n++) restoreInline(trial[n][0], trial[n][1]);
    // <html> itself is held by dock.root: its maximum height moves with its margin.
    var rootFit = [];
    for (var h = fits.length - 1; h >= 0; h--) {
      if (fits[h].entry.el === root) { rootFit = [{ prop: fits[h].want.prop, from: fits[h].want.from, to: fits[h].want.to }].concat(fits[h].want.extra || []); fits.splice(h, 1); }
    }
    dock.rootFit = rootFit;
    if (animate) {
      // Back to the start, and on to the end with the transition.
      rs.setProperty("margin-top", base + "px", "important");
      for (var rf = 0; rf < rootFit.length; rf++) rs.setProperty(rootFit[rf].prop, rootFit[rf].from, "important");
      void root.offsetHeight;
      rs.setProperty("transition", transitionValue(root, ["margin-top"].concat(rootFit.map(function (x) { return x.prop; }))), "important");
    }
    rs.setProperty("margin-top", (base + push) + "px", "important");
    // The value as the page's style has it (27.4286px for 27.428571px): the guard compares with this one.
    dock.mtSet = rs.getPropertyValue("margin-top");
    for (var rt = 0; rt < rootFit.length; rt++) rs.setProperty(rootFit[rt].prop, rootFit[rt].to, "important");
    for (var a = 0; a < adds.length; a++) dockAdd(adds[a].entry, adds[a].want, animate);
    for (var g = 0; g < fits.length; g++) dockAdd(fits[g].entry, fits[g].want, animate);
    if (!animate) {
      // No transition was asked for: the page's own transitions on <html> come back, after the end state is in place.
      void root.offsetHeight;
      restoreInline(root, dock.root.slice(ROOT_PROPS.length));
    } else {
      // ... and when the move is over, for the animated one.
      dock.transTimer = setTimeout(function () {
        dock.transTimer = 0;
        if (dead || !dock.root) return;
        selfMark(root);
        try { restoreInline(root, dock.root.slice(ROOT_PROPS.length)); } catch (e) {}
      }, DOCK_MS + 80);
    }
    // The page may react to the push by changing <html> or <body> (a docked widget, a class): look again then.
    dockWatch(root, ["style", "class"]);
    dockWatch(document.body, ["style", "class"]);
    watchLoad();
    watchSize();
    watchAttrs();
    watchHost();
    dock.lastScan = performance.now();
    dock.settleAt = dock.lastScan + (animate ? DOCK_MS + 40 : 0);
    dock.enterAt = dock.lastScan;
    // Once it has settled, look again: a page may react to the push (a header that appears or is moved by the page itself).
    scheduleDockRefresh(animate ? DOCK_MS + 120 : SCAN_TICK_MS);
    dockVerdictLater();
  }

  // Puts every inline value back as the page had it.
  function dockFinish() {
    if (dock.scanTimer) { clearTimeout(dock.scanTimer); dock.scanTimer = 0; }
    if (dock.trailTimer) { clearTimeout(dock.trailTimer); dock.trailTimer = 0; }
    if (dock.transTimer) { clearTimeout(dock.transTimer); dock.transTimer = 0; }
    if (dock.anchorTimer) { clearTimeout(dock.anchorTimer); dock.anchorTimer = 0; }
    if (dock.verdictTimer) { clearTimeout(dock.verdictTimer); dock.verdictTimer = 0; }
    if (attrTimer) { clearTimeout(attrTimer); attrTimer = 0; }
    attrPending.clear();
    var root = document.documentElement;
    if (dockObs) { try { dockObs.disconnect(); } catch (e) {} }
    if (attrObs) { try { attrObs.disconnect(); } catch (e) {} attrObs = null; }
    if (hostObs) { try { hostObs.disconnect(); } catch (e) {} hostObs = null; }
    stopLoadWatch();
    if (sizeObs) { try { sizeObs.disconnect(); } catch (e) {} sizeObs = null; }
    if (root && dock.root) { try { restoreInline(root, dock.root); } catch (e) {} }
    for (var i = dock.items.length - 1; i >= 0; i--) {
      try { restoreInline(dock.items[i].el, dock.items[i].saved); } catch (e) {}
    }
    dock.items = [];
    dock.byEl = new Map();
    dock.pinned = [];
    dock.cand = new Set();
    dock.root = null;
    dock.rootFit = [];
    dock.skip = new Map();
    dock.anchorOn = false;
    dock.fitChain = null;
    dock.fitSet = null;
    dock.strikes = 0;
    dock.unmovable = 0;
    dock.on = false;
    dock.float = false;
    if (wrap) wrap.removeAttribute("data-float");
  }

  // Milliseconds since the load event of the page, or -1 when it has not happened yet.
  function loadAge() {
    try {
      var nav = performance.getEntriesByType("navigation")[0];
      if (nav && nav.loadEventEnd > 0) return Math.max(0, performance.now() - nav.loadEventEnd);
    } catch (e) {}
    return document.readyState === "complete" ? LOAD_TAIL_MS : -1;
  }

  // While the page loads (and LOAD_TAIL_MS after the load event, or after a page change in a single page app), elements
  // arrive that the plan has not seen: a header or an app root that a script adds is looked at in the same task it arrives
  // in, before the page is drawn again. ms: how long to watch, or 0 until the load event ends it.
  function watchNew(ms) {
    if (typeof MutationObserver !== "function" || !document.body) return;
    if (loadStop) { clearTimeout(loadStop); loadStop = 0; }
    if (!loadObs) {
      try {
        loadObs = new MutationObserver(onLoadMutations);
        loadObs.observe(document.body, { childList: true, subtree: true });
      } catch (e) { loadObs = null; return; }
    }
    if (ms > 0) loadStop = setTimeout(stopLoadWatch, ms);
  }

  function watchLoad() {
    var age = loadAge();
    if (age < 0) watchNew(0);
    else if (age < LOAD_TAIL_MS) watchNew(LOAD_TAIL_MS - age);
  }

  // A change of the size of <html> or <body> is delivered after layout and before the page is drawn: a page that
  // starts to scroll by the push because of it gets its fit in time. A new size is a new shape: the fit starts over.
  function watchSize() {
    if (sizeObs || typeof ResizeObserver !== "function") return;
    try {
      sizeObs = new ResizeObserver(function () { if (dock.on && !dead && dock.root) { fitInvalidate(); dockRefit(); } });
      sizeObs.observe(document.documentElement);
      sizeObs.observe(document.body);
    } catch (e) { sizeObs = null; }
  }

  function stopLoadWatch() {
    if (loadStop) { clearTimeout(loadStop); loadStop = 0; }
    if (loadObs) { try { loadObs.disconnect(); } catch (e) {} loadObs = null; }
  }

  // The class or the style of an element of the page changed: a header that turns fixed (or sticky) on scroll, a menu that gets
  // its place from a class. No scroll, no new element: nothing else would show it. Cheap: the changed elements are only queued here,
  // and looked at in a batch (ATTR_MS) by their position, once, and only the ones that are pinned lead to a new look.
  function watchAttrs() {
    if (attrObs || typeof MutationObserver !== "function" || !document.body) return;
    try {
      attrObs = new MutationObserver(onAttrMutations);
      attrObs.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["class", "style"] });
    } catch (e) { attrObs = null; }
  }

  function onAttrMutations(records) {
    if (!dock.on || dead || !dock.root) return;
    for (var i = 0; i < records.length; i++) {
      var t = records[i].target;
      if (!t || t.nodeType !== 1 || selfSet.has(t)) continue;
      var isClass = records[i].attributeName === "class";
      // A change in the shape of what the fit looks at.
      if (dock.fitSet && dock.fitSet.has(t)) fitInvalidate();
      // One of ours: the guard sees its style. A class that changed may have taken it out of the position it was moved for.
      if (dock.byEl.has(t)) { if (isClass) attrPending.set(t, true); continue; }
      if (attrPending.size >= ATTR_CAP && !attrPending.has(t)) continue;
      attrPending.set(t, isClass || attrPending.get(t) === true);
    }
    if (attrPending.size && !attrTimer) attrTimer = setTimeout(onAttrBatch, ATTR_MS);
  }

  function onAttrBatch() {
    attrTimer = 0;
    if (!dock.on || dead || !dock.root) { attrPending.clear(); return; }
    var bodyStatic = bodyIsStatic();
    var look = false;
    attrPending.forEach(function (isClass, el) {
      if (!el.isConnected) return;
      var held = dock.byEl.get(el);
      var kind = pinKind(el, bodyStatic);
      var before = posSeen.get(el);
      posSeen.set(el, kind);
      if (held) {
        // Not pinned the way it was moved for: it is let go at the next look.
        if (kind !== held.kind) look = true;
        return;
      }
      if (!kind) return;
      // Newly pinned, or its class changed (a fixed element that is placed by a class): the next look decides.
      if (dock.cand.size >= ATTR_CAP) dock.cand.clear();
      dock.cand.add(el);
      if (before !== kind || isClass) look = true;
    });
    attrPending.clear();
    if (look) scheduleDockRefresh(0);
  }

  // The page took the bar out of <html>: it is put back (a page that does it again and again gets its page back instead).
  function watchHost() {
    if (hostObs || typeof MutationObserver !== "function") return;
    try {
      hostObs = new MutationObserver(function () { if (!dead) checkHost(); });
      hostObs.observe(document.documentElement, { childList: true });
    } catch (e) { hostObs = null; }
  }

  function checkHost() {
    if (dead || !visible || !host || hostIntact()) return;
    if (fightOver(hostFight)) { hide(false); return; }
    mountHost();
  }

  function onLoadMutations() {
    if (!dock.on || dead || !dock.root) return;
    fitInvalidate();
    if (performance.now() - dock.lastRun < LOAD_SCAN_MS) { scheduleDockRefresh(LOAD_SCAN_MS); return; }
    dock.lastScan = 0;
    dockRefresh();
  }

  function onWindowLoad(e) {
    if (!e.isTrusted || !dock.on) return;
    if (loadObs) watchNew(LOAD_TAIL_MS);
    // An app that draws itself after the load event is looked at once more.
    dock.lastScan = 0;
    scheduleDockRefresh(SCAN_TICK_MS);
  }

  // The page scrolled or changed while it is pushed: a fixed header that appears now is moved too, one that went is let go.
  function scheduleDockRefresh(ms) {
    if (!dock.on || dock.scanTimer || dead) return;
    var wait = Math.max(ms || SCAN_TICK_MS, dock.settleAt - performance.now() + 10);
    dock.scanTimer = setTimeout(function () {
      dock.scanTimer = 0;
      dockRefresh();
    }, wait);
  }

  var POSITION_OF = { fixed: "fixed", sticky: "sticky", abs: "absolute" };

  function dockRefresh() {
    if (!dock.on || dead || !dock.root) return;
    var now = performance.now();
    if (now < dock.settleAt) { scheduleDockRefresh(0); return; }
    dock.lastRun = now;
    // The bar itself: the page may have taken it out, and that must not leave a gap.
    checkHost();
    if (!dock.on || !dock.root) return;
    dockGuardRoot();
    var strip = dockStrip();
    var bodyStatic = bodyIsStatic();
    var i;
    // What we moved, and is gone from the page or is not pinned the way it was (a header that turned static or relative with
    // a class): its own style goes back to it.
    for (i = dock.items.length - 1; i >= 0; i--) {
      var it = dock.items[i];
      if (!it.el.isConnected) { dockRemove(it); continue; }
      if (it.kind !== "fit" && dockPosition(it.el) !== POSITION_OF[it.kind]) { dockRemove(it); dock.skip.delete(it.el); }
    }
    // Every look finds what is under the top strip (and down through the header band), however recently the page was walked;
    // the walk over the whole page is repeated at most every SCAN_FULL_MS.
    var full = dock.lastScan === 0 || now - dock.lastScan > SCAN_FULL_MS;
    var fresh = findPinned(!full);
    var pinned = full ? fresh : mergePinned(dock.pinned, fresh);
    if (full) dock.lastScan = now;
    var more = [];
    dock.cand.forEach(function (el) {
      var kind = el.isConnected ? pinKind(el, bodyStatic) : "";
      if (!kind) { dock.cand.delete(el); return; }
      more.push({ el: el, kind: kind });
    });
    dock.pinned = more.length ? mergePinned(pinned, more) : pinned;
    var plan = dockPlan(dock.pinned, strip, dock.push);
    for (i = 0; i < plan.drops.length; i++) dockRemove(plan.drops[i]);
    for (i = 0; i < plan.adds.length; i++) dockAdd(plan.adds[i].entry, plan.adds[i].want, false);
    dock.unmovable = plan.unmovable;
    dockRefit();
    if (full) dockVerdict();
  }

  // An app that draws itself after the push (most do) is as high as the window and now scrolls by the push: its elements
  // of window height get shorter by it, the same as for a page that was ready. At most three tries, a second apart; a page that
  // changes shape (a resize, a new page, new elements) gets three more.
  function dockRefit() {
    var root = document.documentElement;
    if (dock.fitFails >= 3) {
      // The tries are used up and the page still scrolls only by the push (the page has loaded, so it is not one that is still growing).
      if (document.readyState === "complete" && scrollsOnlyByPush(root, dock.push)) autoFloatNow();
      return;
    }
    var left = dock.fitAt ? dock.fitAt + 1000 - performance.now() : 0;
    if (left > 0) {
      // Too soon: it is tried again when the second is over, if the page still scrolls by the push.
      if (scrollsOnlyByPush(root, dock.push)) scheduleDockRefresh(left + 20);
      return;
    }
    if (!scrollsOnlyByPush(root, dock.push)) return;
    var fits = dockFitTrial(dock.push, dock.items.map(function (x) { return x.el; }));
    if (!fits.length) {
      dock.fitFails++;
      dock.fitAt = performance.now();
      // The next try is a second from now, whatever the page does meanwhile; after the last one a look decides (above).
      scheduleDockRefresh(dock.fitFails >= 3 ? SCAN_TICK_MS * 3 : 1020);
      return;
    }
    dockApplyFits(fits, false);
  }

  function onScroll() {
    if (!dock.on) return;
    scheduleDockRefresh(SCAN_TICK_MS);
    // While the page scrolls only the strip under the bar is looked at (cheap); when it has stopped, the page is walked once.
    if (dock.trailTimer) clearTimeout(dock.trailTimer);
    dock.trailTimer = setTimeout(function () {
      dock.trailTimer = 0;
      if (!dock.on || dead) return;
      dock.lastScan = 0;
      scheduleDockRefresh(0);
    }, SCROLL_TRAIL_MS);
  }

  // ===== How the push went =====
  // A look at the pushed page, VERDICT_MS after the push and again VERDICT_MS later when the first one looked bad. When both
  // looks find the page failing, the bar floats on this page for the rest of its life (autoFloatNow). Failing means: something
  // that was under the bar is still under it (a fixed or sticky element we moved that sits there anyway, or one we have no way
  // to move), after the page has loaded. The other two ways a push fails are decided where they are seen: the fit that has used
  // up its tries on a page that scrolls only by the push (dockRefit), and a header or <html> that the page takes back again and
  // again (dockGuardItem, dockGuardRoot). Only a full look counts (dockRefresh).
  function dockVerdict() {
    if (!dock.on || dead || siteMode !== "auto" || autoFloat || !document.body) return;
    if (performance.now() - dock.enterAt < VERDICT_MS - 50 || document.readyState !== "complete") return;
    var strip = dockStrip();
    var bad = dock.unmovable;
    for (var i = 0; i < dock.items.length && !bad; i++) {
      var it = dock.items[i];
      if ((it.kind !== "fixed" && it.kind !== "sticky") || !it.el.isConnected || it.top0 === null || it.top0 < -1) continue;
      try {
        var cs = getComputedStyle(it.el);
        if (cs.visibility === "hidden" || cs.display === "none") continue;
        var r = it.el.getBoundingClientRect();
        if (r.width < 1 || r.height < 1 || r.right <= 0 || r.left >= viewportWidth()) continue;
        if (r.top < strip - 3 && r.bottom > 3 && !modalOrHidden(it.el)) bad++;
      } catch (e) {}
    }
    if (!bad) { dock.strikes = 0; return; }
    dock.strikes++;
    if (dock.strikes >= 2) autoFloatNow();
    else dockVerdictLater();
  }

  // One full look at the page, VERDICT_MS from now.
  function dockVerdictLater() {
    if (dock.verdictTimer) clearTimeout(dock.verdictTimer);
    dock.verdictTimer = setTimeout(function () {
      dock.verdictTimer = 0;
      if (!dock.on || dead) return;
      dock.lastScan = 0;
      scheduleDockRefresh(0);
    }, VERDICT_MS);
  }

  // The push does not fit this page: the bar floats on it until the page is left or reloaded. Nothing is saved. A site that
  // is set to "push" (kept) or "float" is never decided here.
  function autoFloatNow() {
    if (dead || autoFloat || siteMode !== "auto") return;
    autoFloat = true;
    // Not from inside an observer or a timer of the dock: that one is still working on the page.
    setTimeout(function () { if (!dead) syncPlacement(); }, 0);
  }

  // ===== Where the bar sits: pushed or floating =====
  function floating() {
    return siteMode === "float" || (siteMode === "auto" && autoFloat);
  }

  // Floating: the bar is over the page and nothing of the page is touched (no margin, no moved elements, no clamps, no scroll
  // padding). Only the watch that puts the bar back when a page takes it out of <html> runs, like when docked.
  function floatEnter() {
    if (dock.float || dock.on || !host || printing) return;
    dock.float = true;
    if (wrap) wrap.setAttribute("data-float", "");
    pickTheme();
    watchHost();
  }

  // The page is pushed (animate: it moves down smoothly) or the bar floats, whichever is chosen for this page.
  function placeBar(animate) {
    if (floating()) floatEnter();
    else dockEnter(animate);
  }

  // The choice changed (the menu, another tab, a page that did not fit): the bar that is up is placed the new way, at once.
  // Undocking puts every inline value back as the page had it. Docking again is not animated.
  function syncPlacement() {
    if (dead || !visible || printing || !host) return;
    if (floating()) {
      if (dock.float) return;
      dockFinish();
      floatEnter();
    } else {
      if (dock.on) return;
      dockFinish();
      dockEnter(false);
    }
  }

  // The options of the "..." menu about this site: float or push, and the note when the page floats by itself.
  function siteModeItems(incognito) {
    var out = [];
    var offer = !!siteName && !incognito;
    var byItself = siteMode === "auto" && autoFloat;
    if (byItself) {
      out.push({ note: "Floating here: this page doesn't fit when pushed down" });
      if (offer) {
        out.push({ label: "Float on this site", active: true, onSelect: function () { setSiteMode("float"); } });
        out.push({ label: "Push page down on this site", onSelect: function () { setSiteMode("push"); } });
      }
    } else if (offer) {
      if (floating()) out.push({ label: "Push page down on this site", onSelect: function () { setSiteMode("push"); } });
      else out.push({ label: "Float on this site", onSelect: function () { setSiteMode("float"); } });
    }
    return out;
  }

  function setSiteMode(want) {
    send({ type: PAGE_BAR_SET_SITE_MODE, mode: want }).then(function (res) {
      if (dead) return;
      if (res && res.ok === true && res.siteMode === want) {
        siteMode = want;
        // "push" is a choice to dock: what the page decided for itself is dropped.
        if (want === "push") autoFloat = false;
        syncPlacement();
        showToast(want === "float" ? "The bar floats on " + siteName + "." : "The page is pushed down on " + siteName + ".");
      } else if (res && res.reason === "incognito") {
        showToast("Not saved in Incognito windows.");
      } else {
        showToast("Could not change this. Try again.");
      }
    });
  }

  // ===== Showing and hiding =====
  // <body> is needed to push the page. At document_start it may not exist yet: this waits for it, once.
  function whenBody(fn) {
    if (document.body) { fn(); return; }
    if (bodyWatch || typeof MutationObserver !== "function") return;
    bodyWatch = new MutationObserver(function () {
      if (!document.body) return;
      bodyWatch.disconnect();
      bodyWatch = null;
      if (!dead) fn();
    });
    bodyWatch.observe(document, { childList: true, subtree: true });
  }

  // Shows the bar and pushes the page down by its height. animate is for a bar that is turned on in a page that is
  // already open (from the side panel): the page moves down smoothly. While a page loads it is pushed at once.
  function show(focus, animate) {
    if (dead || !armed || printing) return false;
    if (!alive()) { teardown(); return false; }
    if (!canShow() || !model) return false;
    if (!document.body) { whenBody(function () { show(focus, animate); }); return false; }
    if (!ensureBuilt()) return false;
    animate = !!animate && !reducedMotion();
    pickTheme();
    applyZoom();
    fit(false);
    // The bar's own slide only runs when asked for: a bar that shows while the page loads is simply there.
    if (animate) {
      wrap.setAttribute("data-anim", "");
      if (animTimer) clearTimeout(animTimer);
      animTimer = setTimeout(function () { animTimer = 0; if (wrap) wrap.removeAttribute("data-anim"); }, DOCK_MS + 60);
    } else {
      wrap.removeAttribute("data-anim");
    }
    placeBar(animate);
    wrap.setAttribute("data-open", "");
    if (!visible && !focus) shownAt = performance.now();
    visible = true;
    if (!pageState.known) refreshPage();
    if (!aliveTimer) aliveTimer = setInterval(checkAlive, ALIVE_MS);
    if (focus) focusBar();
    return true;
  }

  // The page and the bar go back to how they were, at once (fullscreen, a window too small for it, or the bar was removed).
  function hide(restore) {
    visible = false;
    if (menus) menus.close(false, "hide");
    var inside = focusIsInside();
    if (wrap) { wrap.removeAttribute("data-anim"); wrap.removeAttribute("data-open"); }
    dockFinish();
    if (aliveTimer) { clearInterval(aliveTimer); aliveTimer = 0; }
    if (inside) {
      if (restore) restoreFocus();
      else {
        prevFocus = null;
        try { if (shadow.activeElement) shadow.activeElement.blur(); } catch (e) {}
      }
    } else {
      prevFocus = null;
    }
    maybeUnmount();
  }

  function checkAlive() {
    if (!alive()) teardown();
  }

  // Fullscreen started or ended, or the page changed what is allowed. Nothing else takes the bar away or brings it back.
  function syncVisibility() {
    syncQueued = false;
    if (dead || !armed) return;
    var ok = canShow();
    if (visible && !ok) hide(false);
    else if (!visible && ok) show(false, false);
  }

  function queueSync() {
    if (syncQueued || !armed) return;
    syncQueued = true;
    requestAnimationFrame(syncVisibility);
  }

  // Turned off, or hidden on this site: the bar goes at once.
  function disarm() {
    armed = false;
    modelSig = "";
    accountInfo = null;
    accountSig = "";
    accCache = null;
    pageState = { known: false, savable: false, saved: null };
    if (visible || host) hide(false);
    dockFinish();
    maybeUnmount();
  }

  // ===== Pointer =====
  function onWindowPointerDown(e) {
    if (!e.isTrusted || !menus || !menus.isOpen()) return;
    if (e.target !== host) menus.close(false, "outside");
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

  // First Escape closes a menu, the next one gives the page its focus back.
  function escapeBar() {
    if (menuOpen()) { menus.close(true, "escape"); return; }
    restoreFocus();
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
    // A single page app may have a new header now: look again once it has drawn. The page stays where it is.
    // What the page decided about its elements before does not hold for the new one: skipped elements and fit tries start over.
    if (dock.on) { dock.lastScan = 0; dock.skip = new Map(); fitInvalidate(); watchNew(LOAD_TAIL_MS); scheduleDockRefresh(400); }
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
    var firstAnswer = !answered;
    answered = true;
    mode = res && PAGE_BAR_MODES.indexOf(res.mode) !== -1 ? res.mode : "always";
    siteName = typeof res.site === "string" ? res.site.slice(0, 253) : "";
    siteHidden = res.siteHidden === true;
    siteMode = res.siteMode === "float" || res.siteMode === "push" ? res.siteMode : "auto";
    // A saved "push" keeps the page docked: what the page decided for itself before does not hold.
    if (siteMode !== "auto") autoFloat = false;
    var z = Number(res.zoom);
    zoom = isFinite(z) && z >= 0.25 && z <= 5 ? z : 1;
    ez = 1 / zoom;
    if (mode === "off" || siteHidden || !res.model) {
      model = null;
      disarm();
      return;
    }
    var wasArmed = armed;
    // A new answer with the same bookmarks changes nothing on screen: the chips and their icons are not drawn again.
    var next = cleanModel(res.model);
    var sig = JSON.stringify(next);
    var changed = sig !== modelSig;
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
    armed = true;
    applyZoom();
    // A new model can mean this page was saved or removed somewhere else: ask again when the bar is up.
    if (visible) refreshPage();
    else markPageUnknown();
    if (visible) {
      if (!canShow()) {
        hide(false);
      } else {
        if (changed) ensureBuilt();
        // Float or push may have been chosen somewhere else (another tab of this site): the bar sits the new way at once.
        syncPlacement();
      }
      redockNow();
      return;
    }
    // Shown at once while the page loads. Turned on later (from the side panel, or a site shown again): it moves in.
    show(false, !firstAnswer && !wasArmed);
  }

  // Asks for the model, once at document_start. After that every answer brings the model.
  function load(retry) {
    var seq = ++loadSeq;
    dirty = false;
    return send({ type: PAGE_BAR_GET_MODEL }).then(function (res) {
      if (dead || seq !== loadSeq) return;
      if (!res || res.ok !== true) {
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
      if (document.hidden) dirty = true;
      else load(false);
    } else if (msg.type === PAGE_BAR_ZOOM) {
      setZoom(msg.zoom);
    } else if (msg.type === PAGE_BAR_TOGGLE) {
      onToggle();
    } else if (msg.type === PAGE_BAR_PAGE_CHANGED) {
      onPageChanged();
    }
    return false;
  }

  // The shortcut moves the focus into the bar, and back to the page when it is pressed again.
  function onToggle() {
    if (!armed) return;
    if (visible) {
      if (focusIsInside()) {
        // An open menu or the save bubble closes first (the name of the bubble is kept), then the page has its focus back.
        if (menuOpen()) menus.close(false, "done");
        restoreFocus();
      } else {
        focusBar();
      }
      return;
    }
    show(true, false);
  }

  // ===== Page events =====
  function onResize(e) {
    if (!e.isTrusted || !armed || resizeQueued) return;
    resizeQueued = true;
    requestAnimationFrame(function () {
      resizeQueued = false;
      if (dead || !armed) return;
      applyZoom();
      if (!canShow()) {
        if (visible) hide(false);
        return;
      }
      if (!visible) { show(false, false); return; }
      // The page stays where it is: the bar is refitted and the page is looked at again.
      fit(false);
      if (menus) menus.place();
      if (dock.on) { fitInvalidate(); scheduleDockRefresh(SCAN_TICK_MS); }
    });
  }

  function onVisibility(e) {
    if (dead || !e.isTrusted) return;
    if (document.hidden) return;
    if (!alive()) { teardown(); return; }
    if (dirty) load(false);
  }

  function onPageShow(e) {
    if (dead || !e.isTrusted) return;
    if (e.persisted) {
      // Back from the back/forward cache: what the model says now (off, hidden here, another zoom) comes first, and the page is
      // pushed when it has answered (or after REDOCK_WAIT_MS, from what is known).
      pendingRedock = true;
      load(false);
      setTimeout(redockNow, REDOCK_WAIT_MS);
    }
  }

  function redockNow() {
    if (!pendingRedock) return;
    pendingRedock = false;
    if (dead || !armed || !visible || dock.on || dock.float || printing) return;
    if (!canShow()) { hide(false); return; }
    if (ensureBuilt()) placeBar(false);
  }

  // The page goes into the back/forward cache: it keeps none of our styles. A page that is just left is not touched.
  function onPageHide(e) {
    if (dead || !e.isTrusted || !e.persisted) return;
    dockFinish();
  }

  // A printed page has no bar, so it is not pushed either.
  function onBeforePrint(e) {
    if (dead || !e.isTrusted) return;
    printing = true;
    dockFinish();
  }

  function onAfterPrint(e) {
    if (dead || !e.isTrusted) return;
    printing = false;
    // The model may have arrived during the print (show() refuses then), or what is allowed may have changed: all of it again.
    if (visible) {
      if (!canShow()) hide(false);
      else if (ensureBuilt()) placeBar(false);
    } else {
      syncVisibility();
    }
  }

  // ===== Start =====
  on(window, "keydown", onGuardKey, true);
  on(window, "keyup", onGuardKey, true);
  on(window, "keypress", onGuardKey, true);
  for (var g = 0; g < INPUT_GUARD_EVENTS.length; g++) on(window, INPUT_GUARD_EVENTS[g], onGuardInput, true);
  on(window, "pointerdown", onWindowPointerDown, { capture: true, passive: true });
  on(window, "resize", onResize, { passive: true });
  on(window, "pageshow", onPageShow);
  on(window, "pagehide", onPageHide);
  on(window, "beforeprint", onBeforePrint);
  on(window, "afterprint", onAfterPrint);
  on(window, "load", onWindowLoad);
  on(window, "scroll", onScroll, { passive: true });
  on(document, "fullscreenchange", function (e) { if (e.isTrusted) queueSync(); });
  on(document, "visibilitychange", onVisibility);
  if (chrome.runtime.onMessage) chrome.runtime.onMessage.addListener(onRuntimeMessage);

  // The model is asked for at once, so the bar and the push are there as early as the answer allows.
  if (document.prerendering) {
    on(document, "prerenderingchange", start, { once: true });
  } else {
    start();
  }
})();
