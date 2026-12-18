importScripts('../tab/utils.js', '../tab/sync-auth.js', '../tab/bookmarks-store.js', '../tab/sync-outbox.js', '../tab/accounts-services.js', '../tab/favicon-core.js', '../tab/page-bar-model.js', '../content/page-bar-core.js', '../background/page-bar.js');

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

// Which windows have the side panel open, and on which tab. The panel connects a port named "panel"
// and posts its window id and shown tab. The map is mirrored to storage.session ("panelOpenWindows",
// windowId -> tab) so the new tab page can read it without asking. A restarted worker starts empty
// and clears the mirror; the open panels reconnect and post again.
var PANEL_OPEN_WINDOWS_KEY = 'panelOpenWindows';
var PANEL_PORT_NAME = 'panel';
var PANEL_TAB_NAMES = ['bookmarks', 'backgrounds', 'accounts', 'ai'];
var panelOpenWindows = new Map();

function publishPanelOpenWindows() {
    try {
        if (!chrome.storage || !chrome.storage.session) return;
        var state = {};
        panelOpenWindows.forEach(function (entry, windowId) { state[windowId] = entry.tab; });
        var toStore = {};
        toStore[PANEL_OPEN_WINDOWS_KEY] = state;
        var saved = chrome.storage.session.set(toStore);
        if (saved && typeof saved.catch === 'function') saved.catch(function () {});
    } catch (e) {}
}

function forgetPanelWindow(windowId, port) {
    var entry = panelOpenWindows.get(windowId);
    if (!entry || (port && entry.port !== port)) return;
    panelOpenWindows.delete(windowId);
    publishPanelOpenWindows();
}

publishPanelOpenWindows();

if (chrome.runtime.onConnect && typeof chrome.runtime.onConnect.addListener === 'function') {
    chrome.runtime.onConnect.addListener(function (port) {
        // Only the extension's own side panel page may register as an open panel.
        if (!port || port.name !== PANEL_PORT_NAME || !isPanelSender(port.sender)) return;
        var portWindowId = null;
        port.onMessage.addListener(function (message) {
            if (!message || message.type !== 'PANEL_STATE') return;
            if (!Number.isInteger(message.windowId) || PANEL_TAB_NAMES.indexOf(message.tab) === -1) return;
            if (portWindowId !== null && portWindowId !== message.windowId) forgetPanelWindow(portWindowId, port);
            portWindowId = message.windowId;
            var entry = panelOpenWindows.get(portWindowId);
            if (entry && entry.port === port && entry.tab === message.tab) return;
            panelOpenWindows.set(portWindowId, { tab: message.tab, port: port });
            publishPanelOpenWindows();
        });
        port.onDisconnect.addListener(function () {
            if (portWindowId !== null) forgetPanelWindow(portWindowId, port);
        });
    });
}

// Newer Chrome says when a panel closes. The port already covers this, so it is only a second signal.
if (chrome.sidePanel && chrome.sidePanel.onClosed && typeof chrome.sidePanel.onClosed.addListener === 'function') {
    try {
        chrome.sidePanel.onClosed.addListener(function (info) {
            if (info && Number.isInteger(info.windowId)) forgetPanelWindow(info.windowId, null);
        });
    } catch (e) {}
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
    // Asks the open side panel in a window to close itself. Used when chrome.sidePanel.close does not exist.
    if (request.type === 'PANEL_CLOSE') {
        if (!isExtensionPageSender(sender) || !Number.isInteger(request.windowId)) {
            sendResponse({ ok: false });
            return true;
        }
        var openPanel = panelOpenWindows.get(request.windowId);
        var asked = false;
        if (openPanel) {
            try {
                openPanel.port.postMessage({ type: 'PANEL_CLOSE' });
                asked = true;
            } catch (e) {}
        }
        sendResponse({ ok: asked });
        return true;
    }
    // Asks the open side panel in a window to close itself. Used when chrome.sidePanel.close does not exist.
    if (request.type === 'PANEL_CLOSE') {
        if (!isExtensionPageSender(sender) || !Number.isInteger(request.windowId)) {
            sendResponse({ ok: false });
            return true;
        }
        var openPanel = panelOpenWindows.get(request.windowId);
        var asked = false;
        if (openPanel) {
            try {
                openPanel.port.postMessage({ type: 'PANEL_CLOSE' });
                asked = true;
            } catch (e) {}
        }
        sendResponse({ ok: asked });
        return true;
    }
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
