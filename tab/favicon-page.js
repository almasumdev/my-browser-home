function sendSavedItemFaviconMessage(payload) {
  return new Promise(function (resolve) {
    if (typeof chrome === "undefined" || !chrome.runtime || typeof chrome.runtime.sendMessage !== "function") {
      resolve({ ok: false });
      return;
    }
    chrome.runtime.sendMessage(payload, function (response) {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message, unreachable: true });
        return;
      }
      resolve(response || { ok: false });
    });
  });
}

function openSavedItemInCurrentTab(kind, itemId, url) {
  if (!itemId || !url) return Promise.resolve(false);
  if (typeof isSafeNavigationUrl === "function" && !isSafeNavigationUrl(url)) return Promise.resolve(false);
  var fallbackUrl = normalizeFaviconUrl(url);
  return sendSavedItemFaviconMessage({
    type: ITEM_FAVICON_OPEN_CURRENT_TAB_MESSAGE,
    kind: normalizeSavedItemKind(kind),
    itemId: String(itemId),
    url: fallbackUrl
  }).then(function (response) {
    if (response && response.ok) return true;
    if (typeof window !== "undefined" && window.location && fallbackUrl) {
      window.location.href = fallbackUrl;
      return true;
    }
    return false;
  });
}

function openSavedItemInNewTab(kind, itemId, url) {
  if (!itemId || !url) return Promise.resolve(false);
  if (typeof isSafeNavigationUrl === "function" && !isSafeNavigationUrl(url)) return Promise.resolve(false);
  var fallbackUrl = normalizeFaviconUrl(url);
  return sendSavedItemFaviconMessage({
    type: ITEM_FAVICON_OPEN_NEW_TAB_MESSAGE,
    kind: normalizeSavedItemKind(kind),
    itemId: String(itemId),
    url: fallbackUrl
  }).then(function (response) {
    if (response && response.ok) return true;
    if (typeof window !== "undefined" && typeof window.open === "function" && fallbackUrl) {
      window.open(fallbackUrl, "_blank");
      return true;
    }
    return false;
  });
}

// Opens a saved item in an existing tab, for the side panel (it has no page of its
// own to navigate). Never touches window.location: if the service worker cannot do
// it, the fallback is chrome.tabs.update on the same tab after the safe-URL check.
function openSavedItemInTab(tabId, kind, itemId, url) {
  if (!Number.isInteger(tabId) || tabId < 0 || !itemId || !url) return Promise.resolve(false);
  if (typeof isSafeNavigationUrl !== "function" || !isSafeNavigationUrl(url)) return Promise.resolve(false);
  var fallbackUrl = normalizeFaviconUrl(url);
  if (!fallbackUrl || !isSafeNavigationUrl(fallbackUrl)) return Promise.resolve(false);
  return sendSavedItemFaviconMessage({
    type: ITEM_FAVICON_OPEN_IN_TAB_MESSAGE,
    tabId: tabId,
    kind: normalizeSavedItemKind(kind),
    itemId: String(itemId),
    url: fallbackUrl
  }).then(function (response) {
    if (response && response.ok) return true;
    if (!response || !response.unreachable) return false;
    if (typeof chrome === "undefined" || !chrome.tabs || typeof chrome.tabs.update !== "function") return false;
    return new Promise(function (resolve) {
      chrome.tabs.update(tabId, { url: fallbackUrl }, function () {
        resolve(!chrome.runtime.lastError);
      });
    });
  });
}
