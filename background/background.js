importScripts(
    '../tab/utils.js',
    '../tab/favicon-core.js',
    '../tab/favicon-capture.js'
);

var faviconTabBindingsByTabId = {};
var pendingTabFaviconCaptureTimersByTabId = {};
var FAVICON_PENDING_BINDING_TTL_MS = 20000;

function rememberFaviconTabBinding(tabId, ref) {
    if (typeof tabId !== 'number' || !ref || !ref.itemId) return;
    faviconTabBindingsByTabId[tabId] = {
        itemId: String(ref.itemId),
        kind: normalizeSavedItemKind(ref.kind),
        effectiveUrl: normalizeFaviconUrl(ref.effectiveUrl),
        pendingNavigation: true,
        scopeOrigin: '',
        updatedAt: Date.now()
    };
}

function getFaviconTabBinding(tabId) {
    return typeof tabId === 'number' ? faviconTabBindingsByTabId[tabId] || null : null;
}

function clearPendingTabFaviconCapture(tabId) {
    if (typeof tabId !== 'number' || !pendingTabFaviconCaptureTimersByTabId[tabId]) return;
    clearTimeout(pendingTabFaviconCaptureTimersByTabId[tabId]);
    delete pendingTabFaviconCaptureTimersByTabId[tabId];
}

function clearFaviconTabBinding(tabId) {
    if (typeof tabId !== 'number') return;
    clearPendingTabFaviconCapture(tabId);
    delete faviconTabBindingsByTabId[tabId];
}

function finalizeFaviconTabBinding(binding, pageUrl) {
    if (!binding) return;
    var origin = getFaviconUrlOrigin(pageUrl);
    if (!origin) return;
    binding.pendingNavigation = false;
    binding.scopeOrigin = origin;
    binding.updatedAt = Date.now();
}

function isFaviconBindingAllowedForUrl(binding, pageUrl) {
    if (!binding) return false;
    var normalizedUrl = normalizeFaviconUrl(pageUrl);
    if (!normalizedUrl) return false;
    if (binding.pendingNavigation) {
        return Date.now() - (binding.updatedAt || 0) <= FAVICON_PENDING_BINDING_TTL_MS;
    }
    return !!binding.scopeOrigin && getFaviconUrlOrigin(normalizedUrl) === binding.scopeOrigin;
}

function resolveFaviconTargetsForTab(tabId, pageUrl) {
    return getSavedItemRefsFromStorage().then(function (refs) {
        var binding = getFaviconTabBinding(tabId);
        var targets = [];

        if (binding) {
            var boundRef = findSavedItemRefById(refs, binding.kind, binding.itemId);
            if (!boundRef) {
                clearFaviconTabBinding(tabId);
                binding = null;
            } else if (isFaviconBindingAllowedForUrl(binding, pageUrl)) {
                targets.push(boundRef);
            } else {
                clearFaviconTabBinding(tabId);
                binding = null;
            }
        }

        if (!targets.length) {
            targets = findSavedItemRefsByExactUrl(pageUrl, refs);
        }

        return {
            binding: binding,
            targets: targets
        };
    });
}

function captureLatestSavedItemFaviconForTab(tabId, tab, sourceType) {
    if (!tab || !tab.url || !/^https?:\/\//i.test(tab.url)) return Promise.resolve([]);

    return resolveFaviconTargetsForTab(tabId, tab.url).then(function (resolved) {
        if (resolved.binding && resolved.binding.pendingNavigation) {
            finalizeFaviconTabBinding(resolved.binding, tab.url);
        }
        if (!Array.isArray(resolved.targets) || resolved.targets.length === 0) return [];

        var captureJobs = [];
        for (var i = 0; i < resolved.targets.length; i++) {
            captureJobs.push(captureSavedItemFavicon(resolved.targets[i], {
                finalVisitedUrl: tab.url,
                preferredSourceUrl: tab.favIconUrl || '',
                sourceType: sourceType || 'tab-visit',
                forceRefresh: true
            }));
        }
        return Promise.all(captureJobs);
    });
}

function scheduleTabFaviconCapture(tabId, tab, sourceType, delayMs) {
    if (typeof tabId !== 'number' || !tab || !tab.url) return;

    clearPendingTabFaviconCapture(tabId);
    var snapshot = {
        url: tab.url,
        favIconUrl: tab.favIconUrl || '',
        title: tab.title || ''
    };

    pendingTabFaviconCaptureTimersByTabId[tabId] = setTimeout(function () {
        delete pendingTabFaviconCaptureTimersByTabId[tabId];
        captureLatestSavedItemFaviconForTab(tabId, snapshot, sourceType);
    }, typeof delayMs === 'number' ? delayMs : 0);
}

chrome.tabs.onUpdated.addListener(function (tabId, changeInfo, tab) {
    if (tab && tab.incognito) return;

    if (changeInfo && changeInfo.url) {
        var binding = getFaviconTabBinding(tabId);
        if (binding && !binding.pendingNavigation && !isFaviconBindingAllowedForUrl(binding, changeInfo.url)) {
            clearFaviconTabBinding(tabId);
        }
    }

    if (changeInfo && changeInfo.favIconUrl) {
        scheduleTabFaviconCapture(tabId, {
            url: tab && tab.url ? tab.url : changeInfo.url || '',
            favIconUrl: changeInfo.favIconUrl,
            title: tab && tab.title ? tab.title : ''
        }, 'tab-visit', 0);
    }

    if (changeInfo && changeInfo.status === 'complete' && tab && tab.url) {
        scheduleTabFaviconCapture(tabId, tab, 'tab-visit', 150);
    }
});

chrome.webNavigation.onCompleted.addListener(function (details) {
    if (details.frameId !== 0) return;
    chrome.tabs.get(details.tabId, function (tab) {
        if (chrome.runtime.lastError || !tab || tab.incognito) return;
        scheduleTabFaviconCapture(details.tabId, tab, 'tab-visit', 0);
    });
});

chrome.tabs.onRemoved.addListener(function (tabId) {
    clearFaviconTabBinding(tabId);
});

var CLIENT_ID = "692720523871-cd6v5ba5ancrjj92iljqhhcr7vrbl8sn.apps.googleusercontent.com";

// Opens the side panel when the toolbar button is pressed. Older Chrome has no
// chrome.sidePanel, so every call is guarded.
if (typeof chrome.sidePanel !== 'undefined' && chrome.sidePanel && typeof chrome.sidePanel.setPanelBehavior === 'function') {
    try {
        var panelBehavior = chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
        if (panelBehavior && typeof panelBehavior.catch === 'function') panelBehavior.catch(function () {});
    } catch (e) {}
}

// Sent by the side panel only (see isPanelSender). The panel names the tab to navigate.
var ITEM_FAVICON_OPEN_IN_TAB_MESSAGE = "ITEM_FAVICON_OPEN_IN_TAB";

// True only for a message that comes from the extension's own side panel page:
// it has no tab, and its url is inside panel/.
function isPanelSender(sender) {
    if (!sender || sender.tab) return false;
    if (typeof sender.url !== 'string') return false;
    return sender.url.indexOf(chrome.runtime.getURL('panel/')) === 0;
}

// Navigates an existing tab to a saved item and binds that tab to the item so its
// favicon can be refreshed. tabId must be a number. Always answers through sendResponse.
function openSavedItemInExistingTab(tabId, request, sendResponse) {
    var targetUrl = normalizeFaviconUrl(request.url || '');
    if (!isSafeNavigationUrl(targetUrl)) targetUrl = '';
    var targetKind = normalizeSavedItemKind(request.kind);
    if (!Number.isInteger(tabId) || tabId < 0 || !request.itemId || !targetKind || !targetUrl) {
        sendResponse({ ok: false });
        return true;
    }

    if (/^https?:/i.test(targetUrl)) {
        rememberFaviconTabBinding(tabId, {
            itemId: request.itemId,
            kind: targetKind,
            effectiveUrl: targetUrl
        });
    }

    chrome.tabs.update(tabId, { url: targetUrl }, function () {
        if (chrome.runtime.lastError) {
            clearFaviconTabBinding(tabId);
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
    if (request.type === ITEM_FAVICON_OPEN_CURRENT_TAB_MESSAGE) {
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
            if (/^https?:/i.test(nextUrl)) {
                rememberFaviconTabBinding(tab.id, {
                    itemId: request.itemId,
                    kind: nextKind,
                    effectiveUrl: nextUrl
                });
            }
            sendResponse({ ok: true, tabId: tab.id });
        });
        return true;
    }
    if (request.type === "GET_AUTH_TOKEN") {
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
        sendResponse({ done: true });
        return true;
    }
});
