var pendingSavedItemFaviconCaptures = {};

function arrayBufferToBase64(buffer) {
  var bytes = new Uint8Array(buffer);
  var chunkSize = 32768;
  var binary = "";
  for (var i = 0; i < bytes.length; i += chunkSize) {
    var chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode.apply(null, chunk);
  }
  return btoa(binary);
}

var FAVICON_MAX_BYTES = 256 * 1024;
var FAVICON_ALLOWED_MIME_TYPES = [
  "image/png",
  "image/x-icon",
  "image/vnd.microsoft.icon",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
  "image/bmp",
  "image/svg+xml"
];

function isFaviconProbeSource(sourceUrl) {
  if (sourceUrl.indexOf("/_favicon/?") === 0) return true;
  if (typeof chrome !== "undefined" && chrome.runtime && typeof chrome.runtime.getURL === "function") {
    return sourceUrl.indexOf(chrome.runtime.getURL("_favicon/")) === 0;
  }
  return false;
}

async function readFaviconResponseBytes(response) {
  var body = response.body;
  if (body && typeof body.getReader === "function") {
    var reader = body.getReader();
    var chunks = [];
    var total = 0;
    while (true) {
      var step = await reader.read();
      if (step.done) break;
      var chunk = step.value;
      if (!chunk || !chunk.byteLength) continue;
      total += chunk.byteLength;
      if (total > FAVICON_MAX_BYTES) {
        try { await reader.cancel(); } catch (e) {}
        return null;
      }
      chunks.push(chunk);
    }
    var merged = new Uint8Array(total);
    var offset = 0;
    for (var i = 0; i < chunks.length; i++) {
      merged.set(chunks[i], offset);
      offset += chunks[i].byteLength;
    }
    return merged;
  }

  var buffer = await response.arrayBuffer();
  if (!buffer || buffer.byteLength > FAVICON_MAX_BYTES) return null;
  return new Uint8Array(buffer);
}

async function fetchFaviconSourceAsDataUrl(sourceUrl, options) {
  if (!sourceUrl || typeof sourceUrl !== "string") return "";
  var forceRefresh = !!(options && options.forceRefresh);

  var isProbe = isFaviconProbeSource(sourceUrl);
  var isAllowed = isProbe ||
    /^https?:\/\//i.test(sourceUrl) ||
    sourceUrl.toLowerCase().indexOf("data:image/") === 0;
  if (!isAllowed) return "";

  try {
    var response = await fetch(sourceUrl, {
      cache: forceRefresh ? "no-store" : "force-cache",
      credentials: isProbe ? "same-origin" : "omit",
      referrerPolicy: "no-referrer"
    });
    if (!response.ok) return "";

    var contentType = (response.headers.get("content-type") || "image/png").split(";")[0].trim().toLowerCase();
    if (FAVICON_ALLOWED_MIME_TYPES.indexOf(contentType) === -1) return "";

    var declaredLength = parseInt(response.headers.get("content-length"), 10);
    if (declaredLength > FAVICON_MAX_BYTES) return "";

    var bytes = await readFaviconResponseBytes(response);
    if (!bytes || !bytes.byteLength) return "";
    return "data:" + contentType + ";base64," + arrayBufferToBase64(bytes);
  } catch (error) {
    return "";
  }
}

function getBrowserFaviconProbeUrl(pageUrl, size) {
  var normalizedUrl = normalizeFaviconUrl(pageUrl);
  if (!normalizedUrl) return "";

  var path = "_favicon/?pageUrl=" + encodeURIComponent(normalizedUrl) + "&size=" + encodeURIComponent(String(size || 32));
  if (typeof chrome !== "undefined" && chrome.runtime && typeof chrome.runtime.getURL === "function") {
    return chrome.runtime.getURL(path);
  }
  return "/" + path;
}

function buildSavedItemFaviconSources(ref, options) {
  var sources = [];
  var seen = {};

  function pushSource(url, mode) {
    if (!url || seen[url]) return;
    seen[url] = true;
    sources.push({ url: url, mode: mode });
  }

  var preferredSourceUrl = options && options.preferredSourceUrl ? String(options.preferredSourceUrl) : "";
  if (isRenderableFaviconSource(preferredSourceUrl)) pushSource(preferredSourceUrl, "observed");

  var probeTargetUrl = options && options.finalVisitedUrl ? options.finalVisitedUrl : ref.effectiveUrl;
  var probeUrl = getBrowserFaviconProbeUrl(probeTargetUrl, 32);
  if (probeUrl) pushSource(probeUrl, "probe");

  return sources;
}

function buildSavedItemFaviconPatch(ref, options) {
  return {
    itemId: ref.itemId,
    kind: ref.kind,
    effectiveUrlSnapshot: ref.effectiveUrl,
    finalVisitedUrl: getFaviconUrlOrigin(options && options.finalVisitedUrl ? options.finalVisitedUrl : ref.effectiveUrl),
    sourceType: options && options.sourceType ? String(options.sourceType) : "",
    updatedAt: Date.now()
  };
}

async function captureSavedItemFaviconInternal(ref, options) {
  if (!ref || !ref.itemId || !ref.effectiveUrl) return null;

  var basePatch = buildSavedItemFaviconPatch(ref, options);
  var sources = buildSavedItemFaviconSources(ref, options);
  var forceRefresh = !options || options.forceRefresh !== false;

  for (var i = 0; i < sources.length; i++) {
    var source = sources[i];
    var dataUrl = await fetchFaviconSourceAsDataUrl(source.url, { forceRefresh: forceRefresh });
    if (dataUrl) {
      return setSavedItemFaviconRecord(Object.assign({}, basePatch, {
        iconSourceUrl: source.url,
        iconDataUrl: dataUrl,
        sourceType: source.mode === "observed" ? (basePatch.sourceType || "tab-visit") : (basePatch.sourceType || "save-probe"),
        status: "ready",
        updatedAt: Date.now()
      }));
    }
  }

  return setSavedItemFaviconRecord(Object.assign({}, basePatch, {
    status: "missing",
    updatedAt: Date.now()
  }));
}

function captureSavedItemFavicon(ref, options) {
  if (!ref || !ref.itemId) return Promise.resolve(null);
  if (pendingSavedItemFaviconCaptures[ref.itemId]) return pendingSavedItemFaviconCaptures[ref.itemId];

  pendingSavedItemFaviconCaptures[ref.itemId] = captureSavedItemFaviconInternal(ref, options).then(function (result) {
    delete pendingSavedItemFaviconCaptures[ref.itemId];
    return result;
  }, function (error) {
    delete pendingSavedItemFaviconCaptures[ref.itemId];
    throw error;
  });

  return pendingSavedItemFaviconCaptures[ref.itemId];
}

async function captureMissingSavedItemFavicons(kind) {
  var refs = await getSavedItemRefsFromStorage();
  var store = await loadStoredItemFaviconStore();
  var missing = collectMissingSavedItemRefs(refs, store, kind);

  for (var i = 0; i < missing.length; i++) {
    await captureSavedItemFavicon(missing[i], {
      sourceType: "sync-backfill",
      forceRefresh: true
    });
  }

  return missing.length;
}