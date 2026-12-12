/*
 * Site icons for shortcuts, bookmarks and account services.
 *
 * Page side only. Never add this file to importScripts in the service worker.
 * Needs utils.js (getRootDomain, normalizeFaviconUrl, getFaviconUrlOrigin, stableColorFor) loaded first.
 *
 * Icons come from Chrome's own favicon database (chrome-extension://<id>/_favicon/), like Chrome's
 * bookmarks bar. Each unique URL is fetched once per page. When Chrome has no icon for it, Chrome
 * answers with its default globe, so the answer is compared with the default icon (asked for once)
 * and treated as "no icon". The site root is tried next, then a letter avatar is drawn.
 * Nothing is stored. Icons are looked at again when the page becomes visible and when a tab
 * finishes loading or changes its icon.
 *
 *   setFaviconWithFallback(img, url, { name, shape })   shape is "circle" or "square" (default)
 *   refreshRenderedFavicons(origins)                    origins is an array of origins, or none for all
 *   resolveFaviconSrc(pageUrl)                          Promise of a blob URL (or the _favicon URL itself when the
 *                                                       fetch failed), or "" when Chrome has none
 */

var FAVICON_GLOBE = "data:image/svg+xml," + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none">' +
  '<circle cx="12" cy="12" r="10" fill="rgba(15,23,42,0.38)" stroke="rgba(255,255,255,0.92)" stroke-width="1.8"/>' +
  '<ellipse cx="12" cy="12" rx="4.2" ry="8.2" stroke="rgba(255,255,255,0.92)" stroke-width="1.4"/>' +
  '<path d="M4 12h16" stroke="rgba(255,255,255,0.92)" stroke-width="1.4" stroke-linecap="round"/>' +
  '<path d="M12 4v16" stroke="rgba(255,255,255,0.92)" stroke-width="1.4" stroke-linecap="round"/>' +
  '</svg>'
);

var FAVICON_LEGACY_STORE_KEY = "_itemFaviconStoreV2";
var FAVICON_SIZE = (typeof window !== "undefined" && window.devicePixelRatio > 1.5) ? 64 : 32;
var FAVICON_MAX_IN_FLIGHT = 6;
var FAVICON_MAX_BYTES = 256 * 1024;
var FAVICON_SHOW_FALLBACK_AFTER_MS = 1000;
var FAVICON_VISIBLE_REFRESH_GAP_MS = 10000;
var FAVICON_TAB_REFRESH_DEBOUNCE_MS = 1200;
var FAVICON_REFERENCE_URL = "https://favicon-missing.invalid/";

// probe URL -> { origin, src, bytes, promise }. src is undefined while the fetch is running,
// "" when Chrome has no icon, otherwise a blob URL.
var faviconResults = new Map();
// Entries taken out for a refresh. A new answer with the same bytes reuses the old blob.
var faviconStale = new Map();
// img -> { url, name, shape, fallback, letter, shown, seq, timer }
var faviconStates = new WeakMap();
var faviconDefaultPromise = null;
var faviconRefreshChain = Promise.resolve();
var faviconInFlight = 0;
var faviconQueue = [];

// ===== Fetching =====

function buildFaviconProbeUrl(pageUrl) {
  var probe = new URL(chrome.runtime.getURL("/_favicon/"));
  probe.searchParams.set("pageUrl", normalizeFaviconUrl(pageUrl));
  probe.searchParams.set("size", String(FAVICON_SIZE));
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

// Resolves to { bytes: Uint8Array, type } or null. Never rejects.
function runFaviconFetch(probeUrl) {
  var work;
  try {
    work = fetch(probeUrl, { cache: "no-store" }).then(function (res) {
      if (!res || !res.ok) return null;
      var header = res.headers && typeof res.headers.get === "function" ? String(res.headers.get("content-type") || "") : "";
      return res.arrayBuffer().then(function (buffer) {
        var bytes = new Uint8Array(buffer);
        if (bytes.length < 1 || bytes.length > FAVICON_MAX_BYTES) return null;
        var type = header.toLowerCase().indexOf("image/") === 0 ? header.split(";")[0].trim() : sniffFaviconType(bytes);
        if (!type) return null;
        return { bytes: bytes, type: type };
      });
    });
  } catch (e) {
    return Promise.resolve(null);
  }
  return work.catch(function () { return null; });
}

function pumpFaviconQueue() {
  while (faviconInFlight < FAVICON_MAX_IN_FLIGHT && faviconQueue.length) {
    startFaviconJob(faviconQueue.shift());
  }
}

function startFaviconJob(job) {
  faviconInFlight++;
  runFaviconFetch(job.probeUrl).then(function (result) {
    faviconInFlight--;
    job.resolve(result);
    pumpFaviconQueue();
  });
}

// At most FAVICON_MAX_IN_FLIGHT requests run at once, the rest wait. Never rejects.
function fetchFaviconBytes(probeUrl) {
  return new Promise(function (resolve) {
    faviconQueue.push({ probeUrl: probeUrl, resolve: resolve });
    pumpFaviconQueue();
  });
}

// Chrome's default icon, asked for once per page (until the next refresh).
function getDefaultFaviconBytes() {
  if (!faviconDefaultPromise) {
    var pending = fetchFaviconBytes(buildFaviconProbeUrl(FAVICON_REFERENCE_URL)).then(function (result) {
      if (!result && faviconDefaultPromise === pending) faviconDefaultPromise = null;
      return result ? result.bytes : null;
    });
    faviconDefaultPromise = pending;
  }
  return faviconDefaultPromise;
}

function makeFaviconBlobUrl(result) {
  try {
    return URL.createObjectURL(new Blob([result.bytes], { type: result.type }));
  } catch (e) {
    return "";
  }
}

function revokeFaviconBlobUrl(src) {
  if (String(src).indexOf("blob:") !== 0) return;
  try { URL.revokeObjectURL(src); } catch (e) {}
}

// One probe per unique page URL. Resolves to a blob URL, or "" when Chrome has no icon. Never rejects.
function resolveProbe(pageUrl) {
  var probeUrl = buildFaviconProbeUrl(pageUrl);
  var existing = faviconResults.get(probeUrl);
  if (existing) return existing.promise;

  var stale = faviconStale.get(probeUrl) || null;
  var entry = { origin: getFaviconUrlOrigin(pageUrl), src: undefined, bytes: null, promise: null };
  faviconResults.set(probeUrl, entry);

  entry.promise = Promise.all([fetchFaviconBytes(probeUrl), getDefaultFaviconBytes()]).then(function (answers) {
    var got = answers[0];
    var reference = answers[1];
    var src = "";
    if (!got) {
      // A failed request keeps what was known before. Without that, the image loads the probe URL
      // itself (Chrome draws it; the letter only shows if that fails too).
      if (stale && stale.src) {
        src = stale.src;
        entry.bytes = stale.bytes;
      } else {
        src = probeUrl;
      }
    } else if (reference && faviconBytesEqual(got.bytes, reference)) {
      src = "";
    } else if (stale && stale.src && faviconBytesEqual(got.bytes, stale.bytes)) {
      src = stale.src;
      entry.bytes = stale.bytes;
    } else {
      src = makeFaviconBlobUrl(got);
      if (src) entry.bytes = got.bytes;
    }
    entry.src = src;
    return src;
  }).catch(function () {
    entry.src = "";
    return "";
  });
  return entry.promise;
}

// Only a real web site has a root to fall back to.
function getFaviconRootUrl(normalizedUrl) {
  if (!/^https?:\/\//i.test(normalizedUrl)) return "";
  var root = getFaviconUrlOrigin(normalizedUrl) + "/";
  return root === normalizedUrl ? "" : root;
}

// Promise of a blob URL, or "" when Chrome has no icon for the page or its site root.
function resolveFaviconSrc(pageUrl) {
  var normalized = normalizeFaviconUrl(pageUrl);
  if (!normalized) return Promise.resolve("");
  return resolveProbe(normalized).then(function (src) {
    if (src) return src;
    var root = getFaviconRootUrl(normalized);
    return root ? resolveProbe(root) : "";
  });
}

// Sync. A string once the answer is known (the page's own, or the site root's when the page had none),
// undefined while it is not.
function getCachedFaviconSrc(normalizedUrl) {
  if (!normalizedUrl) return "";
  var entry = faviconResults.get(buildFaviconProbeUrl(normalizedUrl));
  if (!entry || entry.src === undefined) return undefined;
  if (entry.src) return entry.src;
  var root = getFaviconRootUrl(normalizedUrl);
  if (!root) return "";
  var rootEntry = faviconResults.get(buildFaviconProbeUrl(root));
  if (!rootEntry || rootEntry.src === undefined) return undefined;
  return rootEntry.src;
}

// ===== Letter avatar =====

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

// ===== Drawing =====

function isCurrentFaviconState(img, state) {
  return faviconStates.get(img) === state && img.dataset && img.dataset.favUrl === state.url;
}

// src is a blob URL or probe URL, or "" to show the fallback. The fav-letter class is on only while a letter shows.
function showFaviconSrc(img, state, src) {
  var value = src || state.fallback;
  var isFallback = !src;
  if (state.shown !== value) {
    state.shown = value;
    img.src = value;
  }
  if (img.classList) img.classList.toggle("fav-letter", isFallback && state.letter);
}

// soft: keep what the image shows now until the answer arrives (used by refreshes).
function loadFaviconInto(img, state, soft) {
  if (!state.url) {
    showFaviconSrc(img, state, "");
    return Promise.resolve();
  }
  // A newer call cancels the answer of an older one (seq) and its fallback timer.
  var seq = ++state.seq;
  clearTimeout(state.timer);
  var cached = getCachedFaviconSrc(state.url);
  if (cached !== undefined) {
    showFaviconSrc(img, state, cached);
    return Promise.resolve();
  }

  if (!soft) {
    img.removeAttribute("src");
    state.shown = "";
    if (img.classList) img.classList.remove("fav-letter");
    state.timer = setTimeout(function () {
      if (state.seq === seq && isCurrentFaviconState(img, state)) showFaviconSrc(img, state, "");
    }, FAVICON_SHOW_FALLBACK_AFTER_MS);
  }
  return resolveFaviconSrc(state.url).then(function (src) {
    if (state.seq !== seq || !isCurrentFaviconState(img, state)) return;
    clearTimeout(state.timer);
    showFaviconSrc(img, state, src);
  }).catch(function () {});
}

function setFaviconWithFallback(img, url, opts) {
  if (!img) return;
  opts = opts || {};
  var name = typeof opts.name === "string" ? opts.name : "";
  var shape = opts.shape === "circle" ? "circle" : "square";
  var normalized = normalizeFaviconUrl(url);

  var previous = faviconStates.get(img);
  var state;
  var soft = false;
  if (previous && previous.url === normalized && previous.name === name && previous.shape === shape && previous.shown) {
    state = previous;
    soft = true;
  } else {
    if (previous) clearTimeout(previous.timer);
    state = {
      url: normalized,
      name: name,
      shape: shape,
      fallback: buildLetterFavicon(normalized || String(url || ""), name, shape),
      letter: !!faviconLetter(normalized || String(url || ""), name),
      shown: "",
      seq: 0,
      timer: null
    };
    faviconStates.set(img, state);
  }
  img.dataset.favUrl = normalized;
  img.onerror = function () {
    if (!isCurrentFaviconState(img, state) || state.shown === state.fallback) return;
    showFaviconSrc(img, state, "");
  };
  loadFaviconInto(img, state, soft);
}

// ===== Refresh =====

function doFaviconRefresh(origins) {
  var originSet = origins ? new Set(origins) : null;
  var moved = [];
  faviconResults.forEach(function (entry, probeUrl) {
    if (entry.src === undefined) return;
    if (originSet && !originSet.has(entry.origin)) return;
    faviconStale.set(probeUrl, entry);
    faviconResults.delete(probeUrl);
    moved.push(probeUrl);
  });
  faviconDefaultPromise = null;

  var jobs = [];
  if (typeof document !== "undefined" && typeof document.querySelectorAll === "function") {
    var imgs = document.querySelectorAll("img[data-fav-url]");
    for (var i = 0; i < imgs.length; i++) {
      var state = faviconStates.get(imgs[i]);
      if (!state || !state.url || !isCurrentFaviconState(imgs[i], state)) continue;
      if (originSet && !originSet.has(getFaviconUrlOrigin(state.url))) continue;
      jobs.push(loadFaviconInto(imgs[i], state, true));
    }
  }

  return Promise.all(jobs).then(function () {
    for (var j = 0; j < moved.length; j++) {
      var old = faviconStale.get(moved[j]);
      faviconStale.delete(moved[j]);
      if (!old || !old.src) continue;
      var current = faviconResults.get(moved[j]);
      if (!current || current.src !== old.src) revokeFaviconBlobUrl(old.src);
    }
  });
}

// Looks at the icons again. origins is an array like ["https://github.com"]; leave it out for all.
// Images keep showing what they show until the new answer is in, and an unchanged icon keeps its blob.
function refreshRenderedFavicons(origins) {
  var list = Array.isArray(origins) ? origins : null;
  faviconRefreshChain = faviconRefreshChain.then(function () {
    return doFaviconRefresh(list);
  }).catch(function () {});
  return faviconRefreshChain;
}

(function startFaviconWatchers() {
  var lastVisibleRefresh = Date.now();
  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("visibilitychange", function () {
      if (document.hidden || document.visibilityState === "hidden") return;
      var now = Date.now();
      if (now - lastVisibleRefresh < FAVICON_VISIBLE_REFRESH_GAP_MS) return;
      lastVisibleRefresh = now;
      refreshRenderedFavicons();
    });
  }

  if (typeof chrome !== "undefined" && chrome.tabs && chrome.tabs.onUpdated && typeof chrome.tabs.onUpdated.addListener === "function") {
    var pendingOrigins = new Set();
    var tabTimer = null;
    chrome.tabs.onUpdated.addListener(function (tabId, changeInfo, tab) {
      if (!changeInfo || !(changeInfo.favIconUrl || changeInfo.status === "complete")) return;
      if (!tab || tab.incognito || !/^https?:\/\//i.test(tab.url || "")) return;
      var origin = getFaviconUrlOrigin(tab.url);
      if (!origin) return;
      pendingOrigins.add(origin);
      clearTimeout(tabTimer);
      tabTimer = setTimeout(function () {
        var list = Array.from(pendingOrigins);
        pendingOrigins.clear();
        refreshRenderedFavicons(list);
      }, FAVICON_TAB_REFRESH_DEBOUNCE_MS);
    });
  }
})();

// Old versions kept icon snapshots here. They are not used any more.
(function removeLegacyFaviconStore() {
  try {
    if (typeof localStorage !== "undefined") localStorage.removeItem(FAVICON_LEGACY_STORE_KEY);
  } catch (e) {}
  try {
    if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
      chrome.storage.local.get(FAVICON_LEGACY_STORE_KEY, function (result) {
        if (result && Object.prototype.hasOwnProperty.call(result, FAVICON_LEGACY_STORE_KEY)) {
          chrome.storage.local.remove(FAVICON_LEGACY_STORE_KEY);
        }
      });
    }
  } catch (e) {}
})();
