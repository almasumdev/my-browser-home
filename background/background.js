importScripts('../tab/utils.js', '../tab/sync-auth.js', '../tab/bookmarks-store.js', '../tab/favicon-core.js', '../tab/page-bar-model.js', '../content/page-bar-core.js', '../background/page-bar.js');

var CLIENT_ID = "692720523871-cd6v5ba5ancrjj92iljqhhcr7vrbl8sn.apps.googleusercontent.com";

// Opens the side panel when the toolbar button is pressed. Older Chrome has no
// chrome.sidePanel, so every call is guarded.
if (typeof chrome.sidePanel !== 'undefined' && chrome.sidePanel && typeof chrome.sidePanel.setPanelBehavior === 'function') {
    try {
        var panelBehavior = chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
        if (panelBehavior && typeof panelBehavior.catch === 'function') panelBehavior.catch(function () {});
    } catch (e) {}
}

// Only the extension's own pages (new tab page, side panel) may read storage.local and storage.sync.
// Keeps content scripts, which run inside web pages, out of them. Older Chrome has no setAccessLevel.
// Old sync keys are left as they are: only who may read them changes.
['local', 'sync'].forEach(function (areaName) {
    try {
        var area = chrome.storage && chrome.storage[areaName];
        if (area && typeof area.setAccessLevel === 'function') {
            var accessLevel = area.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
            if (accessLevel && typeof accessLevel.catch === 'function') {
                accessLevel.catch(function (error) {
                    console.warn('storage.' + areaName + '.setAccessLevel failed', error);
                });
            }
        }
    } catch (e) {
        console.warn('storage.' + areaName + '.setAccessLevel threw', e);
    }
});

// ITEM_FAVICON_OPEN_IN_TAB is sent by the side panel only (see isPanelSender). The panel names the tab to navigate.

// True only for a message that comes from the extension's own side panel page:
// it has no tab, and its url is inside panel/.
function isPanelSender(sender) {
    if (!sender || sender.tab) return false;
    if (typeof sender.url !== 'string') return false;
    return sender.url.indexOf(chrome.runtime.getURL('panel/')) === 0;
}

// True only for a message from one of the extension's own pages (new tab page, side panel).
// A content script has the extension's id too, but its origin and url are the web page's.
// When the browser gives an origin, the origin decides. The url is only used when there is none.
function isExtensionPageSender(sender) {
    if (!sender || sender.id !== chrome.runtime.id) return false;
    if (typeof sender.origin === 'string') return sender.origin === 'chrome-extension://' + chrome.runtime.id;
    return typeof sender.url === 'string' && sender.url.indexOf(chrome.runtime.getURL('')) === 0;
}

// Navigates an existing tab to a saved item. tabId must be a number. Always answers through sendResponse.
function openSavedItemInExistingTab(tabId, request, sendResponse) {
    var targetUrl = normalizeFaviconUrl(request.url || '');
    if (!isSafeNavigationUrl(targetUrl)) targetUrl = '';
    var targetKind = normalizeSavedItemKind(request.kind);
    if (!Number.isInteger(tabId) || tabId < 0 || !request.itemId || !targetKind || !targetUrl) {
        sendResponse({ ok: false });
        return true;
    }

    chrome.tabs.update(tabId, { url: targetUrl }, function () {
        if (chrome.runtime.lastError) {
            sendResponse({ ok: false, error: chrome.runtime.lastError.message });
            return;
        }
        sendResponse({ ok: true });
    });
    return true;
}

chrome.runtime.onMessage.addListener(function (request, sender, sendResponse) {
    if (!sender || sender.id !== chrome.runtime.id) return;
    if (!request) return;
    // The bar on web pages (content script). background/page-bar.js checks the sender and answers.
    if (isPageBarMessageType(request.type)) return handlePageBarMessage(request, sender, sendResponse);
    if (request.type === ITEM_FAVICON_OPEN_CURRENT_TAB_MESSAGE) {
        if (!isExtensionPageSender(sender)) {
            sendResponse({ ok: false });
            return true;
        }
        var currentTabId = sender && sender.tab && typeof sender.tab.id === 'number' ? sender.tab.id : null;
        return openSavedItemInExistingTab(currentTabId, request, sendResponse);
    }
    if (request.type === ITEM_FAVICON_OPEN_IN_TAB_MESSAGE) {
        // Only the side panel may name the tab to navigate. A message from a page
        // (sender.tab is set) or from any other extension page is refused.
        if (!isPanelSender(sender) || !Number.isInteger(request.tabId) || request.tabId < 0) {
            sendResponse({ ok: false });
            return true;
        }
        return openSavedItemInExistingTab(request.tabId, request, sendResponse);
    }
    if (request.type === ITEM_FAVICON_OPEN_NEW_TAB_MESSAGE) {
        if (!isExtensionPageSender(sender)) {
            sendResponse({ ok: false });
            return true;
        }
        var nextUrl = normalizeFaviconUrl(request.url || '');
        if (!isSafeNavigationUrl(nextUrl)) nextUrl = '';
        var nextKind = normalizeSavedItemKind(request.kind);
        if (!request.itemId || !nextKind || !nextUrl) {
            sendResponse({ ok: false });
            return true;
        }

        chrome.tabs.create({ url: nextUrl }, function (tab) {
            if (chrome.runtime.lastError || !tab || typeof tab.id !== 'number') {
                sendResponse({ ok: false, error: chrome.runtime.lastError ? chrome.runtime.lastError.message : 'Unable to open tab' });
                return;
            }
            sendResponse({ ok: true, tabId: tab.id });
        });
        return true;
    }
    if (request.type === "GET_AUTH_TOKEN") {
        if (!isExtensionPageSender(sender)) {
            sendResponse({ error: "Not allowed" });
            return true;
        }
        var interactive = request.interactive !== false;
        var prompt = request.prompt || (interactive ? "select_account" : "none");
        var redirectUri = "https://" + chrome.runtime.id + ".chromiumapp.org/";
        var nonceBytes = new Uint8Array(16);
        crypto.getRandomValues(nonceBytes);
        var nonce = Array.prototype.map.call(nonceBytes, function (byte) {
            return ("0" + byte.toString(16)).slice(-2);
        }).join("");
        var authUrl =
            "https://accounts.google.com/o/oauth2/v2/auth" +
            "?client_id=" + encodeURIComponent(CLIENT_ID) +
            "&response_type=id_token" +
            "&redirect_uri=" + encodeURIComponent(redirectUri) +
            "&scope=" + encodeURIComponent("openid email profile") +
            "&nonce=" + nonce +
            "&prompt=" + encodeURIComponent(prompt);

        chrome.identity.launchWebAuthFlow({ url: authUrl, interactive: interactive }, function (redirectUrl) {
            if (chrome.runtime.lastError || !redirectUrl) {
                sendResponse({ error: chrome.runtime.lastError ? chrome.runtime.lastError.message : "No redirect" });
                return;
            }
            try {
                var hash = redirectUrl.split("#")[1] || "";
                var params = new URLSearchParams(hash);
                var idToken = params.get("id_token");
                if (idToken) {
                    sendResponse({ idToken: idToken, redirectUri: redirectUri });
                } else {
                    sendResponse({ error: "No id_token returned" });
                }
            } catch (e) {
                sendResponse({ error: e.message });
            }
        });
        return true;
    }
    if (request.type === "CLEAR_AUTH_TOKEN") {
        if (!isExtensionPageSender(sender)) {
            sendResponse({ error: "Not allowed" });
            return true;
        }
        sendResponse({ done: true });
        return true;
    }
});
