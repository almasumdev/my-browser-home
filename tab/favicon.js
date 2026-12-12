/*
 * Site icons for shortcuts, bookmarks and account services.
 *
 * Page side only. Never add this file to importScripts in the service worker.
 * Needs utils.js (getRootDomain, normalizeFaviconUrl, getFaviconUrlOrigin, stableColorFor) loaded first.
 *
 * Icons come from Chrome's own favicon database (chrome-extension://<id>/_favicon/), like Chrome's
 * bookmarks bar. Each unique URL is fetched once per page. When Chrome has no icon for it, Chrome
 * answers with its default globe, so the answer is compared with the default icon (asked for once)
 * and treated as "no icon". The site root is tried next. When Chrome has nothing for both, the
 * site itself is asked (home page links, then /favicon.ico) and the icon is kept as a small PNG
 * data URL in chrome.storage.local (not synced). A site that gave nothing is remembered as failed
 * and is not asked again until the user visits it or 14 days pass. Last, a letter avatar is drawn.
 * Chrome's own icon always wins over the stored one. Icons are looked at again when the page
 * becomes visible and when a tab finishes loading or changes its icon.
 *
 *   setFaviconWithFallback(img, url, { name, shape })   shape is "circle" or "square" (default)
 *   refreshRenderedFavicons(origins)                    origins is an array of origins, or none for all
 *   resolveFaviconSrc(pageUrl, hooks)                   Promise of a blob URL (or the _favicon URL itself when the
 *                                                       fetch failed), a PNG data URL from the site itself, or "".
 *                                                       hooks.onNetPending() is called when Chrome has nothing and
 *                                                       the site has to be asked.
 *
 * While an image waits for its answer it carries the class fav-loading (a shimmer, see glass.css) and
 * shows a blank GIF. Answers known at once never show it. When the answer is drawn after waiting, the
 * image also gets fav-in (a short fade).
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
// When Chrome has no icon and the site is being asked, the shimmer may last this long in total.
var FAVICON_NET_WAIT_MAX_MS = 4000;
// Shown (invisible) while an image waits, so no broken-image mark can appear.
var FAVICON_BLANK = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
var FAVICON_VISIBLE_REFRESH_GAP_MS = 10000;
var FAVICON_TAB_REFRESH_DEBOUNCE_MS = 1200;
var FAVICON_REFERENCE_URL = "https://favicon-missing.invalid/";

// probe URL -> { origin, src, bytes, promise }. src is undefined while the fetch is running,
// "" when Chrome has no icon, otherwise a blob URL.
var faviconResults = new Map();
// Entries taken out for a refresh. A new answer with the same bytes reuses the old blob.
var faviconStale = new Map();
// img -> { url, name, shape, fallback, letter, shown, loading, seq, timer }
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

// Promise of a blob URL, a PNG data URL from the site itself, or "" when there is no icon anywhere.
// Order: Chrome's icon for the page, Chrome's icon for the site root, the stored or fetched site icon.
function resolveFaviconSrc(pageUrl, hooks) {
  var normalized = normalizeFaviconUrl(pageUrl);
  if (!normalized) return Promise.resolve("");
  return resolveProbe(normalized).then(function (src) {
    if (src) return src;
    var root = getFaviconRootUrl(normalized);
    return root ? resolveProbe(root) : "";
  }).then(function (src) {
    if (src) return src;
    var origin = getFaviconUrlOrigin(normalized);
    if (hooks && typeof hooks.onNetPending === "function" && getFaviconNetCachedSrc(origin) === undefined) {
      try { hooks.onNetPending(); } catch (e) {}
    }
    return resolveFaviconNetSrc(origin);
  });
}

// Sync. A string once the answer is known (the page's own, or the site root's when the page had none,
// or the stored site icon), undefined while it is not.
function getCachedFaviconSrc(normalizedUrl) {
  if (!normalizedUrl) return "";
  var entry = faviconResults.get(buildFaviconProbeUrl(normalizedUrl));
  if (!entry || entry.src === undefined) return undefined;
  if (entry.src) return entry.src;
  var root = getFaviconRootUrl(normalizedUrl);
  if (root) {
    var rootEntry = faviconResults.get(buildFaviconProbeUrl(root));
    if (!rootEntry || rootEntry.src === undefined) return undefined;
    if (rootEntry.src) return rootEntry.src;
  }
  return getFaviconNetCachedSrc(getFaviconUrlOrigin(normalizedUrl));
}

// ===== Network fallback =====
// Used only when Chrome has no icon for the page and the site root. Works per origin and keeps the
// answer in chrome.storage.local under FAVICON_NET_KEY: { [origin]: { icon, at, fail } }.
// icon is a PNG data URL or "", at is when it was stored, fail is true when the site gave nothing.

var FAVICON_NET_KEY = "_faviconNetCacheV1";
var FAVICON_NET_MAX_ORIGINS = 300;
var FAVICON_NET_FAIL_TTL_MS = 14 * 24 * 60 * 60 * 1000;
var FAVICON_NET_REFRESH_MS = 7 * 24 * 60 * 60 * 1000;
var FAVICON_NET_MAX_IN_FLIGHT = 3;
var FAVICON_NET_TIMEOUT_MS = 5000;
var FAVICON_NET_HTML_MAX_BYTES = 512 * 1024;
var FAVICON_NET_IMAGE_MAX_BYTES = 256 * 1024;
var FAVICON_NET_MAX_CANDIDATES = 6;
var FAVICON_NET_OUT_SIZE = 64;
var FAVICON_NET_MAX_ICON_CHARS = 24 * 1024;
var FAVICON_NET_ICON_PREFIX = "data:image/png;base64,";
var FAVICON_NET_WRITE_DEBOUNCE_MS = 1500;

// origin -> { icon, at, fail }
var faviconNetCache = {};
// Origins forgotten since the last write, so a merge with another page's copy does not bring them back.
var faviconNetDeleted = new Set();
var faviconNetLoaded = false;
var faviconNetDirty = false;
var faviconNetWriteTimer = null;
// origin -> promise of an icon data URL or "" (one lookup per origin at a time)
var faviconNetInFlight = new Map();
var faviconNetActive = 0;
var faviconNetQueue = [];

function isFaviconNetOrigin(origin) {
  return typeof origin === "string" && /^https?:\/\//i.test(origin);
}

function isValidFaviconNetIcon(icon) {
  return typeof icon === "string" && icon.indexOf(FAVICON_NET_ICON_PREFIX) === 0 &&
    icon.length > FAVICON_NET_ICON_PREFIX.length && icon.length <= FAVICON_NET_MAX_ICON_CHARS;
}

// A clean copy of a stored entry, or null when it is not usable.
function cleanFaviconNetEntry(origin, item) {
  if (!isFaviconNetOrigin(origin) || !item || typeof item !== "object") return null;
  var at = Number(item.at);
  if (!isFinite(at) || at <= 0) return null;
  if (item.icon) {
    return isValidFaviconNetIcon(item.icon) ? { icon: item.icon, at: at, fail: false } : null;
  }
  return item.fail === true ? { icon: "", at: at, fail: true } : null;
}

// Takes entries from storage into memory. The newer entry wins; forgotten origins stay forgotten.
function mergeFaviconNetEntries(stored) {
  if (!stored || typeof stored !== "object") return;
  Object.keys(stored).forEach(function (origin) {
    var item = cleanFaviconNetEntry(origin, stored[origin]);
    if (!item) return;
    var mine = faviconNetCache[origin];
    if (mine) {
      if (item.at > mine.at) faviconNetCache[origin] = item;
    } else if (!faviconNetDeleted.has(origin)) {
      faviconNetCache[origin] = item;
    }
  });
}

// Keeps the newest FAVICON_NET_MAX_ORIGINS origins.
function trimFaviconNetCache() {
  var keys = Object.keys(faviconNetCache);
  if (keys.length <= FAVICON_NET_MAX_ORIGINS) return;
  keys.sort(function (a, b) { return faviconNetCache[a].at - faviconNetCache[b].at; });
  for (var i = 0; i < keys.length - FAVICON_NET_MAX_ORIGINS; i++) delete faviconNetCache[keys[i]];
}

function loadFaviconNetCache() {
  return new Promise(function (resolve) {
    function done() {
      faviconNetLoaded = true;
      resolve();
    }
    try {
      if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.local) { done(); return; }
      chrome.storage.local.get(FAVICON_NET_KEY, function (result) {
        try {
          void (chrome.runtime && chrome.runtime.lastError);
          mergeFaviconNetEntries(result && result[FAVICON_NET_KEY]);
          trimFaviconNetCache();
        } catch (e) {}
        done();
      });
    } catch (e) {
      done();
    }
  });
}

// Loaded once per page, before any answer depends on it.
var faviconNetReady = loadFaviconNetCache();

// Writes the map now. Merges with what another page stored in the meantime. Quota and other
// storage errors are ignored. Never rejects.
function flushFaviconNetCache() {
  clearTimeout(faviconNetWriteTimer);
  faviconNetWriteTimer = null;
  if (!faviconNetDirty) return Promise.resolve();
  faviconNetDirty = false;
  return new Promise(function (resolve) {
    try {
      if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.local) { resolve(); return; }
      chrome.storage.local.get(FAVICON_NET_KEY, function (result) {
        try {
          void (chrome.runtime && chrome.runtime.lastError);
          mergeFaviconNetEntries(result && result[FAVICON_NET_KEY]);
          faviconNetDeleted.clear();
          trimFaviconNetCache();
          var data = {};
          data[FAVICON_NET_KEY] = faviconNetCache;
          chrome.storage.local.set(data, function () {
            void (chrome.runtime && chrome.runtime.lastError);
            resolve();
          });
        } catch (e) {
          resolve();
        }
      });
    } catch (e) {
      resolve();
    }
  });
}

function scheduleFaviconNetWrite() {
  faviconNetDirty = true;
  if (faviconNetWriteTimer) return;
  faviconNetWriteTimer = setTimeout(flushFaviconNetCache, FAVICON_NET_WRITE_DEBOUNCE_MS);
}

// Drops the "failed" mark of these origins (the user visited them). Promise, never rejects.
function forgetFaviconNetFailures(origins) {
  return faviconNetReady.then(function () {
    var changed = false;
    for (var i = 0; i < origins.length; i++) {
      var entry = faviconNetCache[origins[i]];
      if (entry && entry.fail) {
        delete faviconNetCache[origins[i]];
        faviconNetDeleted.add(origins[i]);
        changed = true;
      }
    }
    if (changed) scheduleFaviconNetWrite();
  }).catch(function () {});
}

// Sync. A string when the stored answer for the origin is known, undefined when the site has to be asked.
function getFaviconNetCachedSrc(origin) {
  if (!isFaviconNetOrigin(origin)) return "";
  if (!faviconNetLoaded) return undefined;
  var entry = faviconNetCache[origin];
  if (!entry) return undefined;
  if (entry.icon) return entry.icon;
  if (entry.fail && Date.now() - entry.at < FAVICON_NET_FAIL_TTL_MS) return "";
  return undefined;
}

// Promise of the stored icon, a freshly fetched one, or "". Never rejects.
function resolveFaviconNetSrc(origin) {
  if (!isFaviconNetOrigin(origin)) return Promise.resolve("");
  return faviconNetReady.then(function () {
    var entry = faviconNetCache[origin];
    var now = Date.now();
    if (entry && entry.icon) {
      // Show the stored icon now and look for a newer one in the background, at most once per week.
      if (now - entry.at >= FAVICON_NET_REFRESH_MS) lookupFaviconNet(origin);
      return entry.icon;
    }
    if (entry && entry.fail && now - entry.at < FAVICON_NET_FAIL_TTL_MS) return "";
    return lookupFaviconNet(origin);
  }).catch(function () { return ""; });
}

// One lookup per origin at a time; at most FAVICON_NET_MAX_IN_FLIGHT run together. Never rejects.
function lookupFaviconNet(origin) {
  var running = faviconNetInFlight.get(origin);
  if (running) return running;
  var job = new Promise(function (resolve) {
    faviconNetQueue.push({ origin: origin, resolve: resolve });
    pumpFaviconNetQueue();
  }).then(function (icon) {
    faviconNetInFlight.delete(origin);
    return icon;
  });
  faviconNetInFlight.set(origin, job);
  return job;
}

function pumpFaviconNetQueue() {
  while (faviconNetActive < FAVICON_NET_MAX_IN_FLIGHT && faviconNetQueue.length) {
    startFaviconNetJob(faviconNetQueue.shift());
  }
}

function startFaviconNetJob(job) {
  faviconNetActive++;
  findFaviconNetIcon(job.origin).then(function (icon) {
    faviconNetActive--;
    job.resolve(recordFaviconNetResult(job.origin, icon));
    pumpFaviconNetQueue();
  });
}

// icon is a data URL (found), "" (the site gave nothing) or null (not tried, so nothing is remembered).
function recordFaviconNetResult(origin, icon) {
  if (icon === null) {
    var kept = faviconNetCache[origin];
    return kept && kept.icon ? kept.icon : "";
  }
  var old = faviconNetCache[origin];
  var now = Date.now();
  if (icon) {
    faviconNetCache[origin] = { icon: icon, at: now, fail: false };
  } else if (old && old.icon) {
    // A failed weekly refresh keeps the icon it has and waits another week.
    old.at = now;
  } else {
    faviconNetCache[origin] = { icon: "", at: now, fail: true };
  }
  trimFaviconNetCache();
  scheduleFaviconNetWrite();
  var entry = faviconNetCache[origin];
  return entry && entry.icon ? entry.icon : "";
}

// Fetches a URL without cookies, with a timeout and a size limit. Resolves to
// { bytes, type, url } (url is the final URL after redirects) or null. Never rejects.
// opts: max (bytes), truncate (true: stop reading at max and keep that much; false: too big is a failure),
// htmlOnly (true: anything but an html answer is a failure).
function fetchFaviconNet(url, opts) {
  var controller = typeof AbortController === "function" ? new AbortController() : null;
  var timer = setTimeout(function () {
    if (!controller) return;
    try { controller.abort(); } catch (e) {}
  }, FAVICON_NET_TIMEOUT_MS);
  var init = { credentials: "omit", redirect: "follow", cache: "no-store" };
  if (controller) init.signal = controller.signal;

  var work;
  try {
    work = fetch(url, init).then(function (res) {
      if (!res || !res.ok) return null;
      var type = res.headers && typeof res.headers.get === "function" ? String(res.headers.get("content-type") || "").toLowerCase() : "";
      if (opts.htmlOnly && type.indexOf("html") === -1) {
        cancelFaviconNetBody(res);
        return null;
      }
      var finalUrl = typeof res.url === "string" && res.url ? res.url : url;
      return readFaviconNetBody(res, opts.max, opts.truncate).then(function (bytes) {
        return bytes ? { bytes: bytes, type: type, url: finalUrl } : null;
      });
    });
  } catch (e) {
    work = Promise.resolve(null);
  }
  return work.catch(function () { return null; }).then(function (value) {
    clearTimeout(timer);
    return value;
  });
}

function cancelFaviconNetBody(res) {
  try {
    if (res.body && typeof res.body.cancel === "function") Promise.resolve(res.body.cancel()).catch(function () {});
  } catch (e) {}
}

// Reads the body in chunks and stops at maxBytes. Resolves to a Uint8Array, or null when it is
// too big and truncate is false.
function readFaviconNetBody(res, maxBytes, truncate) {
  var body = res.body;
  if (!body || typeof body.getReader !== "function") {
    return res.arrayBuffer().then(function (buffer) {
      var all = new Uint8Array(buffer);
      if (all.length <= maxBytes) return all;
      return truncate ? all.subarray(0, maxBytes) : null;
    });
  }
  var reader = body.getReader();
  var chunks = [];
  var total = 0;
  function join() {
    var out = new Uint8Array(total);
    var offset = 0;
    for (var i = 0; i < chunks.length; i++) {
      out.set(chunks[i], offset);
      offset += chunks[i].length;
    }
    return out;
  }
  function stop() {
    try { Promise.resolve(reader.cancel()).catch(function () {}); } catch (e) {}
  }
  function pump() {
    return reader.read().then(function (step) {
      if (step.done) return join();
      var chunk = step.value;
      if (total + chunk.length > maxBytes) {
        stop();
        if (!truncate) return null;
        chunks.push(chunk.subarray(0, maxBytes - total));
        total = maxBytes;
        return join();
      }
      chunks.push(chunk);
      total += chunk.length;
      return pump();
    });
  }
  return pump();
}

function resolveFaviconNetHref(href, baseUrl) {
  var parsed;
  try { parsed = new URL(href, baseUrl); } catch (e) { return ""; }
  if (parsed.protocol === "http:" || parsed.protocol === "https:") return parsed.href;
  if (parsed.protocol === "data:" && /^data:image\//i.test(parsed.href)) return parsed.href;
  return "";
}

// True when one of the declared sizes ("32x32 48x48") is between 32 and 96.
function hasFaviconNetGoodSize(sizes) {
  var parts = String(sizes || "").toLowerCase().split(/\s+/);
  for (var i = 0; i < parts.length; i++) {
    var m = /^(\d+)x(\d+)$/.exec(parts[i]);
    if (m && Number(m[1]) >= 32 && Number(m[1]) <= 96 && Number(m[2]) >= 32 && Number(m[2]) <= 96) return true;
  }
  return false;
}

// Icon URLs a home page declares, best first. The page is parsed by DOMParser (scripts never run,
// nothing loads) and <base> tags are removed so they cannot move the links. baseUrl is the final
// URL of the page. Only http(s) and data:image/ links are kept.
function pickFaviconNetCandidates(html, baseUrl) {
  var doc;
  try {
    doc = new DOMParser().parseFromString(String(html).replace(/<base\b[^>]*>/gi, ""), "text/html");
  } catch (e) {
    return [];
  }
  var links = doc.querySelectorAll("link[rel]");
  var found = [];
  for (var i = 0; i < links.length; i++) {
    var rel = String(links[i].getAttribute("rel") || "").toLowerCase().split(/\s+/);
    var apple = rel.indexOf("apple-touch-icon") !== -1 || rel.indexOf("apple-touch-icon-precomposed") !== -1;
    if (!apple && rel.indexOf("icon") === -1) continue;
    var href = String(links[i].getAttribute("href") || "").trim();
    if (!href) continue;
    var resolved = resolveFaviconNetHref(href, baseUrl);
    if (!resolved) continue;
    var tier = hasFaviconNetGoodSize(links[i].getAttribute("sizes")) ? 0 : (apple ? 1 : 2);
    found.push({ url: resolved, tier: tier, index: i });
  }
  found.sort(function (a, b) { return a.tier - b.tier || a.index - b.index; });
  var urls = [];
  for (var j = 0; j < found.length; j++) {
    if (urls.indexOf(found[j].url) === -1) urls.push(found[j].url);
  }
  return urls;
}

function faviconBytesToDataUrl(bytes) {
  var binary = "";
  for (var i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return FAVICON_NET_ICON_PREFIX + btoa(binary);
}

// Each decoder resolves to { source, width, height, release() } or rejects.
function decodeFaviconWithBitmap(blob) {
  if (typeof createImageBitmap !== "function") return Promise.reject(new Error("no createImageBitmap"));
  try {
    return createImageBitmap(blob).then(function (bitmap) {
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        release: function () { try { bitmap.close(); } catch (e) {} }
      };
    });
  } catch (e) {
    return Promise.reject(e);
  }
}

// SVG goes through an image element on a blob URL: an SVG used as an image never runs scripts or loads
// other files. createImageBitmap cannot decode SVG.
function decodeFaviconWithImage(blob) {
  return new Promise(function (resolve, reject) {
    var blobUrl;
    try {
      blobUrl = URL.createObjectURL(blob);
      var image = new Image();
      var release = function () { revokeFaviconBlobUrl(blobUrl); };
      image.onload = function () {
        resolve({
          source: image,
          width: image.naturalWidth || FAVICON_NET_OUT_SIZE,
          height: image.naturalHeight || FAVICON_NET_OUT_SIZE,
          release: release
        });
      };
      image.onerror = function () {
        release();
        reject(new Error("decode failed"));
      };
      image.src = blobUrl;
    } catch (e) {
      if (blobUrl) revokeFaviconBlobUrl(blobUrl);
      reject(e);
    }
  });
}

// Draws into a 64x64 canvas, keeping the aspect ratio, and resolves to a PNG data URL.
function drawFaviconNetIcon(decoded) {
  var size = FAVICON_NET_OUT_SIZE;
  var w = decoded.width;
  var h = decoded.height;
  if (!(w > 0 && h > 0)) return Promise.reject(new Error("empty image"));
  var scale = Math.min(size / w, size / h);
  var dw = Math.max(1, Math.round(w * scale));
  var dh = Math.max(1, Math.round(h * scale));
  var dx = Math.round((size - dw) / 2);
  var dy = Math.round((size - dh) / 2);
  try {
    if (typeof OffscreenCanvas === "function") {
      var off = new OffscreenCanvas(size, size);
      var offCtx = off.getContext("2d");
      offCtx.drawImage(decoded.source, dx, dy, dw, dh);
      return off.convertToBlob({ type: "image/png" }).then(function (blob) {
        return blob.arrayBuffer();
      }).then(function (buffer) {
        return faviconBytesToDataUrl(new Uint8Array(buffer));
      });
    }
    var canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    canvas.getContext("2d").drawImage(decoded.source, dx, dy, dw, dh);
    return Promise.resolve(canvas.toDataURL("image/png"));
  } catch (e) {
    return Promise.reject(e);
  }
}

// Image bytes to a small PNG data URL, or "" when they do not decode or the result is too big.
function normalizeFaviconNetImage(bytes, type) {
  var blob;
  try {
    blob = new Blob([bytes], { type: type });
  } catch (e) {
    return Promise.resolve("");
  }
  var decode = type === "image/svg+xml"
    ? decodeFaviconWithImage(blob)
    : decodeFaviconWithBitmap(blob).catch(function () { return decodeFaviconWithImage(blob); });
  return decode.then(function (decoded) {
    return drawFaviconNetIcon(decoded).then(function (dataUrl) {
      decoded.release();
      return dataUrl;
    }, function (error) {
      decoded.release();
      throw error;
    });
  }).then(function (dataUrl) {
    return isValidFaviconNetIcon(dataUrl) ? dataUrl : "";
  }).catch(function () { return ""; });
}

function loadFaviconNetCandidate(url) {
  return fetchFaviconNet(url, { max: FAVICON_NET_IMAGE_MAX_BYTES, truncate: false, htmlOnly: false }).then(function (got) {
    if (!got || got.bytes.length < 1) return "";
    var type = sniffFaviconType(got.bytes);
    return type ? normalizeFaviconNetImage(got.bytes, type) : "";
  });
}

// Asks the site: the home page for its icon links, then /favicon.ico. Resolves to a PNG data URL,
// "" when the site gave nothing, or null when it was not tried (the device is offline). Never rejects.
function findFaviconNetIcon(origin) {
  if (typeof navigator !== "undefined" && navigator && navigator.onLine === false) return Promise.resolve(null);
  return fetchFaviconNet(origin + "/", { max: FAVICON_NET_HTML_MAX_BYTES, truncate: true, htmlOnly: true }).then(function (page) {
    var declared = [];
    if (page) {
      try {
        declared = pickFaviconNetCandidates(new TextDecoder("utf-8").decode(page.bytes), page.url);
      } catch (e) {}
    }
    var list = declared.slice(0, FAVICON_NET_MAX_CANDIDATES);
    var fallback = origin + "/favicon.ico";
    if (list.indexOf(fallback) === -1) list.push(fallback);
    var next = 0;
    function tryNext() {
      if (next >= list.length) return "";
      return loadFaviconNetCandidate(list[next++]).then(function (icon) {
        return icon || tryNext();
      });
    }
    return tryNext();
  }).catch(function () { return ""; });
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
// This ends the loading look. An answer that comes after waiting fades in.
function showFaviconSrc(img, state, src) {
  var value = src || state.fallback;
  var isFallback = !src;
  var wasLoading = state.loading;
  state.loading = false;
  if (state.shown !== value) {
    state.shown = value;
    img.src = value;
  }
  if (img.classList) {
    img.classList.remove("fav-loading");
    if (wasLoading) img.classList.add("fav-in");
    img.classList.toggle("fav-letter", isFallback && state.letter);
  }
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

  var started = Date.now();
  var hooks = null;
  if (!soft) {
    // Wait with a shimmer on a blank image (same size as the icon, no broken-image mark).
    img.alt = "";
    img.src = FAVICON_BLANK;
    state.shown = "";
    state.loading = true;
    if (img.classList) {
      img.classList.remove("fav-letter");
      img.classList.remove("fav-in");
      img.classList.add("fav-loading");
    }
    var giveUp = function () {
      if (state.seq === seq && isCurrentFaviconState(img, state)) showFaviconSrc(img, state, "");
    };
    state.timer = setTimeout(giveUp, FAVICON_SHOW_FALLBACK_AFTER_MS);
    // Chrome has no icon and the site is being asked: keep the shimmer a little longer.
    hooks = {
      onNetPending: function () {
        if (state.seq !== seq || !state.loading || !isCurrentFaviconState(img, state)) return;
        clearTimeout(state.timer);
        state.timer = setTimeout(giveUp, Math.max(0, FAVICON_NET_WAIT_MAX_MS - (Date.now() - started)));
      }
    };
  }
  return resolveFaviconSrc(state.url, hooks).then(function (src) {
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
      loading: false,
      seq: 0,
      timer: null
    };
    faviconStates.set(img, state);
  }
  img.dataset.favUrl = normalized;
  img.dataset.favShape = shape;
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
        // The user visited these sites, so a remembered "no icon" is dropped and they are looked at again.
        forgetFaviconNetFailures(list).then(function () {
          refreshRenderedFavicons(list);
        });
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
