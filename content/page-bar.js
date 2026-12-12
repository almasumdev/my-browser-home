/*
 * The Glass bookmarks bar on web pages (content script, top frame of http and https pages).
 * Loaded after tab/glass/icons.js, tab/bar-fit.js, content/page-bar-core.js, content/page-bar-css.js
 * and content/page-bar-menu.js. See docs/design/PAGE-BAR-PLAN.md.
 *
 * The bar lives in a closed shadow root on a popover host (a plain <div>, not a custom element: a page
 * can define a custom element name first and read its shadow root through attachInternals()). It is an
 * overlay that never pushes the page. It never reads chrome.storage and never sees a bookmark url or
 * host: the service worker sends ids, names and icons, and opens a bookmark from its id.
 *
 * The closed shadow root is not a confidentiality boundary on its own. The page owns the host element,
 * so the bar also resets the host style (:host rules and inline), draws names as generated content
 * (no text nodes to find), stops events at the shadow root, and ignores clicks when the host was hidden
 * or moved (guard). See docs/design/PAGE-BAR-PLAN.md.
 *
 * At document_start only the key guard and the pointer listeners are registered. The bar itself is
 * built after the page is idle, and in "Top edge" mode only when it is first shown. In "Top edge" mode
 * the page first gets only the mode and zoom (a lite answer) and the bookmarks come when the bar is
 * about to show.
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

  var REVEAL_PX = 24;         // pointer inside this top band (and not rushing) reveals the bar
  var DWELL_MS = 200;         // ... after it has been in the band this long
  var SPEED_MS = 100;         // the pointer's speed is measured over this window
  var SLOW_SPEED = 0.6;       // px per ms: faster than this is a pass through the band, not a visit
  var EXIT_PX = 24;           // a pointer that leaves the page through the top from this close also reveals it
  var EXIT_MS = 150;          // ... after this long, unless it comes back down first
  var HIDE_MS = 600;          // the bar hides this long after the pointer leaves it
  var ABOVE_HIDE_MS = 4000;   // ... or this long when the pointer went up into the browser's tabs and stays there
  var ZONE_PX = 16;           // extra room around the bar that still counts as "on the bar"
  var INSET = 8;
  var BAR_H = 44;
  var ITEMS_PAD = 8;          // horizontal padding of .pb-items (4 + 4)
  var SEP_OUTER = 9;          // .pb-sep: 1px wide with 4px margins
  var CHIP_GAP = 2;
  var MIN_CHIP_W = 34;        // an icon-only chip with its gap, the narrowest a chip gets
  var ICON_WAIT_MS = 1000;    // how long a site icon shimmers before the letter shows
  var ICON_BATCH = 4;
  var TOAST_MS = 3000;
  var ALIVE_MS = 2000;
  var STOPPED_EVENTS = [
    "click", "dblclick", "auxclick", "mousedown", "mouseup", "pointerdown", "pointerup",
    "contextmenu", "wheel", "focusin", "focusout", "touchstart", "touchend",
    "animationstart", "animationend", "animationcancel",
    "transitionrun", "transitionstart", "transitionend", "transitioncancel"
  ];

  // ===== State =====
  var dead = false;
  var armed = false;          // a model is loaded and the bar may show
  var mode = "auto";
  var siteName = "";
  var siteHidden = false;
  var zoom = 1;
  var ez = 1;                 // 1 / page zoom: the bar's own zoom, so it keeps its size
  var model = null;
  var needModel = false;      // the full model is wanted (always mode, or the bar is about to show)
  var fullPending = 0;        // full model requests that have not been answered
  var revealWanted = null;    // { focus }: a reveal that waits for the model
  var dirty = false;          // something changed while the tab was in the background
  var visible = false;
  var built = false;
  var rebuildPending = false;
  var theme = "dark";
  var prevFocus = null;
  var lastX = null;
  var lastY = null;
  var zoneSince = 0;          // when the pointer entered the reveal band (0: it is not in it)
  var samples = [];           // recent pointer positions, for its speed
  var above = false;          // the pointer left the page through the top and has not come back
  var lastTool = null;
  var loadStarted = false;

  var host = null;
  var shadow = null;
  var wrap = null;
  var bar = null;
  var itemsEl = null;
  var panelBtn = null;
  var optsBtn = null;
  var menus = null;
  var toastBox = null;
  var peekEl = null;

  var dwellTimer = 0;
  var exitTimer = 0;
  var hideTimer = 0;
  var toastTimer = 0;
  var aliveTimer = 0;
  var resizeQueued = false;
  var syncQueued = false;
  var loadSeq = 0;

  var listeners = [];
  var observer = null;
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
    if (dwellTimer) clearTimeout(dwellTimer);
    if (exitTimer) clearTimeout(exitTimer);
    if (hideTimer) clearTimeout(hideTimer);
    if (toastTimer) clearTimeout(toastTimer);
    if (aliveTimer) clearInterval(aliveTimer);
    dwellTimer = exitTimer = hideTimer = toastTimer = aliveTimer = 0;
  }

  // Removes the bar and every listener. Used when the extension was reloaded or removed under a live page.
  function teardown() {
    if (dead) return;
    dead = true;
    clearTimers();
    for (var i = 0; i < listeners.length; i++) {
      try { listeners[i][0].removeEventListener(listeners[i][1], listeners[i][2], listeners[i][3]); } catch (e) {}
    }
    listeners = [];
    if (observer) { try { observer.disconnect(); } catch (e) {} observer = null; }
    try { chrome.runtime.onMessage.removeListener(onRuntimeMessage); } catch (e) {}
    if (host) { try { host.remove(); } catch (e) {} }
    host = shadow = wrap = bar = itemsEl = panelBtn = optsBtn = menus = toastBox = peekEl = null;
    prevFocus = null;
    model = null;
    revealWanted = null;
    favsById.clear();
    pendingFavs = [];
    chipCache = [];
  }

  function isHtmlDocument() {
    var type = typeof document.contentType === "string" ? document.contentType.split(";")[0].trim().toLowerCase() : "";
    return type === "text/html" || type === "application/xhtml+xml";
  }

  function hasModal() {
    try { return !!document.querySelector(":modal"); } catch (e) { return false; }
  }

  function canShow() {
    return pbShouldShow({
      mode: mode,
      siteHidden: siteHidden,
      fullscreen: !!document.fullscreenElement,
      modal: hasModal(),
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
    if (visible) { fit(false); if (menus) menus.place(); }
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
    peekEl = pbEl("div", "pb-peek");
    peekEl.setAttribute("aria-hidden", "true");
    wrap.appendChild(peekEl);
    bar = pbEl("div", "pb-bar pb-glass");
    bar.setAttribute("role", "toolbar");
    bar.setAttribute("aria-label", "Bookmarks");
    bar.setAttribute("aria-orientation", "horizontal");
    itemsEl = pbEl("div", "pb-items");
    var divider = pbEl("span", "pb-div");
    divider.setAttribute("aria-hidden", "true");

    panelBtn = pbEl("button", "pb-ibtn");
    panelBtn.type = "button";
    panelBtn.tabIndex = -1;
    panelBtn.title = "Open the bookmarks panel";
    panelBtn.setAttribute("aria-label", "Open the bookmarks panel");
    panelBtn.appendChild(pbIcon("bookmark", 18));
    panelBtn.addEventListener("mousedown", pbPreventDown);
    panelBtn.addEventListener("click", function (e) {
      if (!e.isTrusted || !guard()) return;
      if (menus) menus.close(false);
      openPanel();
    });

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
      var items = [];
      // Nothing is stored about a site visited in Incognito, so there is no "Hide on" there.
      var incognito = !!(chrome.extension && chrome.extension.inIncognitoContext);
      if (siteName && !incognito) items.push({ label: "Hide on " + siteName, onSelect: hideSite });
      items.push({ label: "Turn off on all sites", onSelect: turnOff });
      menus.openOptions(optsBtn, items, byKeyboard);
    };
    openers.set(optsBtn, openOptions);
    optsBtn.addEventListener("click", function (e) {
      if (!e.isTrusted || !guard()) return;
      openOptions(e.detail === 0);
    });

    bar.appendChild(itemsEl);
    bar.appendChild(divider);
    bar.appendChild(panelBtn);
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
    wrap.addEventListener("focusout", onInnerFocusOut);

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
      openFolder: openFolder,
      onState: onMenuState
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
    if (hostIntact()) return true;
    mountHost();
    return false;
  }

  // The top layer shows the most recently opened element last, so open it again before each reveal.
  function promote() {
    try {
      if (host.matches(":popover-open")) host.hidePopover();
      host.showPopover();
    } catch (e) {}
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
    if (menus) menus.close(false);
    if (host) { try { host.remove(); } catch (e) {} }
    host = shadow = wrap = bar = itemsEl = panelBtn = optsBtn = menus = toastBox = peekEl = null;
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
      openPanel();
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

  // Throws away every chip and draws the bar again from the current model.
  function renderBar() {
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

  function onInnerFocusOut(e) {
    if (!e.isTrusted) return;
    // After the move: focus that left the bar altogether lets the bar hide again.
    setTimeout(function () { if (!dead) scheduleHide(); }, 0);
  }

  function onInnerPointerDown(e) {
    if (!e.isTrusted || !menus || !menus.isOpen()) return;
    var t = e.target;
    if (menus.contains(t)) return;
    var trigger = menus.trigger();
    if (trigger && trigger.contains(t)) return;
    menus.close(false);
  }

  // ===== Showing and hiding =====
  function reveal(focus) {
    if (dead || !armed) return false;
    if (!alive()) { teardown(); return false; }
    if (!canShow()) return false;
    if (!model) {
      // A lite answer came first: the bookmarks are fetched now, and the reveal goes on when they are here.
      wantModel(focus);
      return false;
    }
    if (!ensureBuilt()) return false;
    promote();
    pickTheme();
    applyZoom();
    fit(false);
    wrap.setAttribute("data-open", "");
    visible = true;
    cancelDwell();
    if (!aliveTimer) aliveTimer = setInterval(checkAlive, ALIVE_MS);
    if (focus) focusBar();
    // Revealed from above the page (the browser's tabs): it goes away again if the pointer never comes back.
    else if (above) { cancelHide(); scheduleHide(); }
    return true;
  }

  function hide(restore) {
    cancelDwell();
    cancelExit();
    cancelHide();
    visible = false;
    if (menus) menus.close(false);
    var inside = focusIsInside();
    if (wrap) wrap.removeAttribute("data-open");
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

  // The tab may be left with the bar hidden, or the page may have changed what is allowed.
  function syncVisibility() {
    syncQueued = false;
    if (dead || !armed) return;
    var ok = canShow();
    if (visible && !ok) hide(false);
    else if (!visible && ok && mode === "always") reveal(false);
  }

  function queueSync() {
    if (syncQueued || !armed) return;
    syncQueued = true;
    requestAnimationFrame(syncVisibility);
  }

  function disarm() {
    armed = false;
    revealWanted = null;
    cancelDwell();
    cancelExit();
    cancelHide();
    if (visible || host) hide(false);
    maybeUnmount();
  }

  function onMenuState() {
    if (!menuOpen()) scheduleHide();
  }

  // ===== Pointer =====
  function cancelDwell() {
    if (dwellTimer) { clearTimeout(dwellTimer); dwellTimer = 0; }
    zoneSince = 0;
    setPeek(false);
  }

  function cancelHide() {
    if (hideTimer) { clearTimeout(hideTimer); hideTimer = 0; }
  }

  function cancelExit() {
    if (exitTimer) { clearTimeout(exitTimer); exitTimer = 0; }
  }

  // The bar and ZONE_PX below it keep it open.
  function inZone(y) {
    return y <= (INSET + BAR_H + ZONE_PX) * ez;
  }

  function inRevealBand(y) {
    return y <= REVEAL_PX * ez;
  }

  // Pointer speed in px per ms (in page units) over the last SPEED_MS: the path it covered in that
  // window, counting the step that led into it. A pointer that stopped reads 0.
  function pointerSpeed(now) {
    var path = 0;
    for (var i = 1; i < samples.length; i++) {
      var a = samples[i - 1];
      var b = samples[i];
      if (b.t < now - SPEED_MS || b.t - a.t > SPEED_MS) continue;
      path += Math.sqrt((b.x - a.x) * (b.x - a.x) + (b.y - a.y) * (b.y - a.y));
    }
    return path / SPEED_MS;
  }

  function trackPointer(x, y, now) {
    samples.push({ t: now, x: x, y: y });
    while (samples.length > 1 && (now - samples[0].t > 2 * SPEED_MS || samples.length > 200)) samples.shift();
  }

  function setPeek(on) {
    if (!wrap || !peekEl) return;
    if (on) wrap.setAttribute("data-peek", "");
    else wrap.removeAttribute("data-peek");
  }

  // The pointer is in the reveal band: a slim pill hints that the bar is up here.
  function showPeek() {
    if (visible || dead || !canShow()) return;
    if (!host) createHost();
    if (!mountHost() || !wrap) return;
    pickTheme();
    applyZoom();
    setPeek(true);
  }

  // Reveals once the pointer has been in the band for DWELL_MS and is slow or still. While it is
  // still rushing, a timer looks again (a pointer that stops sends no more events).
  function checkReveal() {
    if (dead || !armed || visible || mode !== "auto" || zoneSince === 0) return;
    var now = performance.now();
    var wait = DWELL_MS - (now - zoneSince);
    if (wait <= 0 && pointerSpeed(now) < SLOW_SPEED * ez) {
      reveal(false);
      return;
    }
    if (dwellTimer) return;
    dwellTimer = setTimeout(function () {
      dwellTimer = 0;
      checkReveal();
    }, wait > 0 ? wait : SPEED_MS / 2);
  }

  function scheduleHide() {
    if (!visible || mode !== "auto" || hideTimer) return;
    if (menuOpen() || focusIsInside()) return;
    if (!above && lastY !== null && inZone(lastY)) return;
    hideTimer = setTimeout(function () {
      hideTimer = 0;
      if (!visible || mode !== "auto" || menuOpen() || focusIsInside()) return;
      if (!above && lastY !== null && inZone(lastY)) return;
      hide(false);
    }, above ? ABOVE_HIDE_MS : HIDE_MS);
  }

  function onPointerMove(e) {
    if (!e.isTrusted || !armed || mode !== "auto") return;
    var wasAbove = above;
    above = false;
    lastX = e.clientX;
    lastY = e.clientY;
    var now = performance.now();
    trackPointer(e.clientX, e.clientY, now);
    // Back in the page: the longer wait for a pointer up in the browser's tabs ends, the normal one starts below the bar.
    if (wasAbove) cancelHide();
    if (exitTimer && !inZone(e.clientY)) cancelExit();
    if (!visible) {
      if (inRevealBand(e.clientY) && e.buttons === 0) {
        if (!zoneSince) {
          zoneSince = now;
          showPeek();
        }
        checkReveal();
      } else if (zoneSince || dwellTimer) {
        cancelDwell();
      }
      return;
    }
    if (inZone(e.clientY)) cancelHide();
    else scheduleHide();
  }

  // True when the pointer left the page through its top edge (on its way to the browser's tabs or
  // toolbar) and not into a frame, or out of a side.
  function leftThroughTop(e) {
    var limit = EXIT_PX * ez;
    if (lastY === null || lastY > limit) return false;
    var y = isFinite(e.clientY) ? e.clientY : lastY;
    if (y > limit) return false;
    var x = isFinite(e.clientX) ? e.clientX : lastX;
    if (y >= 0 && x !== null && (x < 0 || x >= viewportWidth())) return false;
    try {
      // A pointer that moved into a frame also leaves this document, with no target to name.
      if (lastX !== null) {
        var hit = document.elementFromPoint(lastX, lastY);
        var tag = hit && hit.tagName ? hit.tagName.toLowerCase() : "";
        if (tag === "iframe" || tag === "frame" || tag === "object" || tag === "embed") return false;
      }
    } catch (err) {}
    return true;
  }

  // The pointer left the page. Up into the browser's own tabs: the bar comes down to meet it.
  function onMouseOut(e) {
    if (!e.isTrusted || !armed || e.relatedTarget) return;
    cancelDwell();
    cancelExit();
    var top = leftThroughTop(e);
    above = top;
    lastY = top ? -1 : 1e9;
    cancelHide();
    if (top && !visible && mode === "auto") {
      exitTimer = setTimeout(function () {
        exitTimer = 0;
        if (!visible && above && armed) reveal(false);
      }, EXIT_MS);
      return;
    }
    scheduleHide();
  }

  function onWindowPointerDown(e) {
    if (!e.isTrusted || !menus || !menus.isOpen()) return;
    if (e.target !== host) menus.close(false);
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

  // First Escape closes a menu, the next one hides the bar and gives the page its focus back.
  function escapeBar() {
    if (menuOpen()) { menus.close(true); return; }
    if (mode === "auto") hide(true);
    else restoreFocus();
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
  // lite: the answer was asked for without the model.
  function applyAnswer(res, lite) {
    var nextMode = res && PAGE_BAR_MODES.indexOf(res.mode) !== -1 ? res.mode : "auto";
    mode = nextMode;
    siteName = typeof res.site === "string" ? res.site.slice(0, 253) : "";
    siteHidden = res.siteHidden === true;
    var z = Number(res.zoom);
    zoom = isFinite(z) && z >= 0.25 && z <= 5 ? z : 1;
    ez = 1 / zoom;
    if (mode === "off" || siteHidden) {
      model = null;
      needModel = false;
      disarm();
      return;
    }
    if (!res.model) {
      if (!lite) {
        model = null;
        needModel = false;
        disarm();
        return;
      }
      // Lite answer: the bar may show, the bookmarks are not here yet. "Always" wants them now, the
      // top edge mode when the bar is first shown.
      armed = true;
      applyZoom();
      if (mode === "always") {
        needModel = true;
        load(true);
      }
      return;
    }
    // Icons already known stay; they are asked for again so a changed bookmark gets its new icon.
    asked.clear();
    iconCache.forEach(function (value, key) { if (!value) iconCache.delete(key); });
    model = cleanModel(res.model);
    indexModel();
    armed = true;
    applyZoom();
    if (built) rebuildPending = true;
    if (visible || (built && mode === "always")) {
      if (!canShow()) { revealWanted = null; hide(false); return; }
      ensureBuilt();
    }
    if (mode === "always") queueSync();
    if (revealWanted) {
      var wanted = revealWanted;
      revealWanted = null;
      if (wanted.focus || (lastY !== null && inZone(lastY))) reveal(wanted.focus);
    }
  }

  // Asks for the full model because a reveal needs it. One request at a time.
  function wantModel(focus) {
    revealWanted = { focus: !!focus };
    needModel = true;
    if (!fullPending) load(true);
  }

  // Until the bar is about to show, only the mode, the site state and the zoom are asked for (lite).
  // After that every load brings the model.
  function load(retry) {
    var seq = ++loadSeq;
    var lite = !needModel;
    if (!lite) fullPending++;
    dirty = false;
    return send({ type: PAGE_BAR_GET_MODEL, lite: lite }).then(function (res) {
      if (!lite) fullPending--;
      if (dead || seq !== loadSeq) return;
      if (!res || res.ok !== true) {
        if (retry) setTimeout(function () { if (!dead) load(false); }, 1000);
        else revealWanted = null;
        return;
      }
      applyAnswer(res, lite);
    });
  }

  function start() {
    if (dead || loadStarted) return;
    loadStarted = true;
    if (!isHtmlDocument() || !document.documentElement) { teardown(); return; }
    if (window.matchMedia) {
      try {
        colorQuery = window.matchMedia("(prefers-color-scheme: dark)");
        on(colorQuery, "change", function (e) { if (e.isTrusted && visible) pickTheme(); });
      } catch (e) {}
    }
    if (typeof MutationObserver === "function") {
      // A dialog opening or closing changes its "open" attribute.
      observer = new MutationObserver(queueSync);
      observer.observe(document.documentElement, { attributes: true, attributeFilter: ["open"], subtree: true });
    }
    load(true);
  }

  function whenIdle(fn) {
    var run = function () {
      if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(fn, { timeout: 1500 });
      else setTimeout(fn, 200);
    };
    if (document.readyState === "loading") on(document, "DOMContentLoaded", run, { once: true });
    else run();
  }

  // ===== Messages from the service worker =====
  function onRuntimeMessage(msg, sender) {
    if (dead || !sender || sender.id !== chrome.runtime.id || sender.tab) return false;
    if (!msg || typeof msg.type !== "string") return false;
    if (msg.type === PAGE_BAR_CHANGED) {
      if (document.hidden) dirty = true;
      else load(false);
    } else if (msg.type === PAGE_BAR_ZOOM) {
      setZoom(msg.zoom);
    } else if (msg.type === PAGE_BAR_TOGGLE) {
      onToggle();
    }
    return false;
  }

  function onToggle() {
    if (!armed) return;
    if (visible) {
      if (focusIsInside()) {
        if (mode === "auto") hide(true);
        else restoreFocus();
      } else {
        focusBar();
      }
      return;
    }
    reveal(true);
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
      if (!visible && mode === "always") { reveal(false); return; }
      if (visible) {
        fit(false);
        if (menus) menus.place();
      }
    });
  }

  function onVisibility(e) {
    if (dead || !e.isTrusted) return;
    if (document.hidden) {
      // Switched to another tab (often from the tab strip, right after the bar came down).
      cancelExit();
      if (visible && mode === "auto" && !menuOpen() && !focusIsInside()) hide(false);
      return;
    }
    if (!alive()) { teardown(); return; }
    if (dirty) load(false);
  }

  function onPageShow(e) {
    if (dead || !e.isTrusted) return;
    if (e.persisted) load(false);
  }

  // ===== Start =====
  on(window, "keydown", onGuardKey, true);
  on(window, "keyup", onGuardKey, true);
  on(window, "keypress", onGuardKey, true);
  on(window, "pointermove", onPointerMove, { capture: true, passive: true });
  on(window, "pointerdown", onWindowPointerDown, { capture: true, passive: true });
  on(window, "mouseout", onMouseOut, { capture: true, passive: true });
  on(window, "resize", onResize, { passive: true });
  on(window, "pageshow", onPageShow);
  on(document, "fullscreenchange", function (e) { if (e.isTrusted) queueSync(); });
  on(document, "visibilitychange", onVisibility);
  if (chrome.runtime.onMessage) chrome.runtime.onMessage.addListener(onRuntimeMessage);

  if (document.prerendering) {
    on(document, "prerenderingchange", function () { whenIdle(start); }, { once: true });
  } else {
    whenIdle(start);
  }
})();
