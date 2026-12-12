/*
 * Service worker side of the bar on web pages. Loaded by background.js with importScripts, after
 * utils.js, sync-auth.js, bookmarks-store.js, favicon-core.js, page-bar-model.js and page-bar-core.js.
 *
 * The content script runs inside web pages, so it gets ids, names, hosts and icons only. It never
 * gets a url: opening is done here, from an id. Nothing here asks a web site for anything; icons come
 * from Chrome's own favicon store and from the icons the new tab page already stored.
 */

var PAGE_BAR_BROADCAST_DEBOUNCE_MS = 400;
var PAGE_BAR_ICON_TTL_MS = 12 * 60 * 60 * 1000;
var PAGE_BAR_ICON_MAX_BYTES = 64 * 1024;
var PAGE_BAR_ICON_SIZE = 32;
var PAGE_BAR_ICON_CONCURRENCY = 6;
var PAGE_BAR_ICON_WAIT_MS = 3000;
var PAGE_BAR_ICON_MEMORY_MAX = 1000;
var PAGE_BAR_ICON_SESSION_KEY = "pageBarIconsV1";
var PAGE_BAR_ICON_SESSION_MAX = 500;
var PAGE_BAR_ICON_SESSION_DEBOUNCE_MS = 1500;
var PAGE_BAR_ICON_TAB_DEBOUNCE_MS = 1200;
var PAGE_BAR_RASTER_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp", "image/x-icon"];
var PAGE_BAR_MAX_IDS = 100;
var PAGE_BAR_MAX_ID_LENGTH = 100;
var PAGE_BAR_WEB_URL_PATTERNS = ["http://*/*", "https://*/*"];
var PAGE_BAR_OPEN_LIMIT = 120;          // tab opens one page may ask for ...
var PAGE_BAR_OPEN_WINDOW_MS = 10000;    // ... in this time
var PAGE_BAR_OPEN_LOG_MAX_TABS = 200;

// ===== Senders =====

// True only for a content script in the top frame of a web page of this extension's own user.
function isPageBarSender(sender) {
    return !!(sender && sender.id === chrome.runtime.id && sender.tab && Number.isInteger(sender.tab.id) &&
        sender.frameId === 0 && typeof sender.url === "string" && /^https?:\/\//i.test(sender.url) &&
        !isExtensionPageSender(sender));
}

// ===== Data cache =====
// { raw: { bookmarks, folders, localLinks }, settings, model }. Dropped when storage changes.
var pageBarState = null;
var pageBarGeneration = 0;
var pageBarLoading = null;

function pageBarInvalidate() {
    pageBarGeneration++;
    pageBarState = null;
    pageBarLoading = null;
}

function pageBarStorageGet(keys) {
    return new Promise(function (resolve, reject) {
        try {
            chrome.storage.local.get(keys, function (result) {
                if (chrome.runtime.lastError) {
                    reject(new Error(chrome.runtime.lastError.message));
                    return;
                }
                resolve(result || {});
            });
        } catch (e) {
            reject(e);
        }
    });
}

function pageBarStorageSet(items) {
    return new Promise(function (resolve, reject) {
        try {
            chrome.storage.local.set(items, function () {
                if (chrome.runtime.lastError) {
                    reject(new Error(chrome.runtime.lastError.message));
                    return;
                }
                resolve();
            });
        } catch (e) {
            reject(e);
        }
    });
}

function pageBarLoad() {
    if (pageBarState) return Promise.resolve(pageBarState);
    if (pageBarLoading) return pageBarLoading;
    var generation = pageBarGeneration;
    var keys = ["bookmarks", "bookmarkFolders", BOOKMARK_LOCAL_LINKS_STORAGE_KEY, PAGE_BAR_SETTINGS_KEY];
    var loading = pageBarStorageGet(keys).then(function (result) {
        var state = {
            raw: {
                bookmarks: Array.isArray(result.bookmarks) ? result.bookmarks : [],
                folders: Array.isArray(result.bookmarkFolders) ? result.bookmarkFolders : [],
                localLinks: normalizeLocalLinkMap(result[BOOKMARK_LOCAL_LINKS_STORAGE_KEY])
            },
            settings: pbSanitizeSettings(result[PAGE_BAR_SETTINGS_KEY]),
            model: null
        };
        if (generation === pageBarGeneration) pageBarState = state;
        return state;
    });
    pageBarLoading = loading;
    var clear = function () { if (pageBarLoading === loading) pageBarLoading = null; };
    loading.then(clear, clear);
    return loading;
}

function pageBarModelOf(state) {
    if (!state.model) state.model = buildPageBarModel(state.raw);
    return state.model;
}

// True when the bar may be used from this page: not turned off, and not hidden on this site.
function pageBarEnabledFor(state, sender) {
    return state.settings.mode !== "off" && !pbIsSiteHidden(state.settings, getFullDomain(sender.url));
}

// ===== Settings =====
var pageBarSettingsChain = Promise.resolve();

// Reads the stored settings fresh, lets change(settings) edit them, writes them back.
// Changes run one after another. Resolves to the new settings, or null when change returned false.
function pageBarUpdateSettings(change) {
    var run = pageBarSettingsChain.then(function () {
        return pageBarStorageGet(PAGE_BAR_SETTINGS_KEY).then(function (result) {
            var settings = pbSanitizeSettings(result[PAGE_BAR_SETTINGS_KEY]);
            if (change(settings) === false) return null;
            settings = pbSanitizeSettings(settings);
            var items = {};
            items[PAGE_BAR_SETTINGS_KEY] = settings;
            return pageBarStorageSet(items).then(function () {
                pageBarInvalidate();
                pageBarScheduleBroadcast();
                return settings;
            });
        });
    });
    pageBarSettingsChain = run.then(function () {}, function () {});
    return run;
}

// ===== Telling the open tabs =====
var pageBarBroadcastTimer = null;

function pageBarSendToTab(tabId, message) {
    try {
        chrome.tabs.sendMessage(tabId, message, { frameId: 0 }, function () { void chrome.runtime.lastError; });
    } catch (e) {}
}

function pageBarBroadcastNow() {
    try {
        chrome.tabs.query({ url: PAGE_BAR_WEB_URL_PATTERNS }, function (tabs) {
            if (chrome.runtime.lastError || !Array.isArray(tabs)) return;
            for (var i = 0; i < tabs.length; i++) {
                if (!tabs[i] || !Number.isInteger(tabs[i].id) || tabs[i].discarded) continue;
                pageBarSendToTab(tabs[i].id, { type: PAGE_BAR_CHANGED });
            }
        });
    } catch (e) {}
}

function pageBarScheduleBroadcast() {
    if (pageBarBroadcastTimer) clearTimeout(pageBarBroadcastTimer);
    pageBarBroadcastTimer = setTimeout(function () {
        pageBarBroadcastTimer = null;
        pageBarBroadcastNow();
    }, PAGE_BAR_BROADCAST_DEBOUNCE_MS);
}

// ===== Zoom =====
function pageBarCleanZoom(value) {
    var zoom = Number(value);
    return isFinite(zoom) && zoom >= 0.25 && zoom <= 5 ? zoom : 1;
}

function pageBarGetZoom(tabId) {
    return new Promise(function (resolve) {
        try {
            if (!chrome.tabs || typeof chrome.tabs.getZoom !== "function") {
                resolve(1);
                return;
            }
            chrome.tabs.getZoom(tabId, function (zoom) {
                resolve(chrome.runtime.lastError ? 1 : pageBarCleanZoom(zoom));
            });
        } catch (e) {
            resolve(1);
        }
    });
}

// ===== Icons =====
// normalized page url -> { icon, at }. icon is a raster data URL, or "" when there is none.
var pageBarIcons = new Map();
var pageBarIconInFlight = new Map();
var pageBarIconActive = 0;
var pageBarIconQueue = [];
var pageBarDefaultPromise = null;
var pageBarIconMirrorPromise = null;
var pageBarIconMirrorTimer = null;
var pageBarIconTabTimers = {};

function pageBarPumpFetches() {
    while (pageBarIconActive < PAGE_BAR_ICON_CONCURRENCY && pageBarIconQueue.length > 0) {
        pageBarRunFetchJob(pageBarIconQueue.shift());
    }
}

function pageBarRunFetchJob(job) {
    pageBarIconActive++;
    var work;
    try {
        work = Promise.resolve(job.task());
    } catch (e) {
        work = Promise.resolve(null);
    }
    work.catch(function () { return null; }).then(function (value) {
        pageBarIconActive--;
        job.resolve(value);
        pageBarPumpFetches();
    });
}

// At most PAGE_BAR_ICON_CONCURRENCY requests at a time.
function pageBarLimited(task) {
    return new Promise(function (resolve) {
        pageBarIconQueue.push({ task: task, resolve: resolve });
        pageBarPumpFetches();
    });
}

// Resolves to a Uint8Array (1 byte to 64 KB) of an image from Chrome's favicon store, or null. Never rejects.
function pageBarFetchBytes(probeUrl) {
    return pageBarLimited(function () {
        return fetch(probeUrl, { cache: "no-store" }).then(function (res) {
            if (!res || !res.ok) return null;
            return res.arrayBuffer().then(function (buffer) {
                var bytes = new Uint8Array(buffer);
                return bytes.length >= 1 && bytes.length <= PAGE_BAR_ICON_MAX_BYTES ? bytes : null;
            });
        });
    });
}

// Chrome's default globe, to tell it from a real icon. Asked for once.
function pageBarDefaultBytes() {
    if (!pageBarDefaultPromise) {
        var pending = pageBarFetchBytes(buildFaviconProbeUrl(FAVICON_REFERENCE_URL, PAGE_BAR_ICON_SIZE));
        pageBarDefaultPromise = pending;
        pending.then(function (bytes) {
            if (!bytes && pageBarDefaultPromise === pending) pageBarDefaultPromise = null;
        });
    }
    return pageBarDefaultPromise;
}

// A raster data URL of what Chrome has for the page, or "" when it has nothing or only its default globe.
function pageBarProbeIcon(pageUrl) {
    return Promise.all([pageBarFetchBytes(buildFaviconProbeUrl(pageUrl, PAGE_BAR_ICON_SIZE)), pageBarDefaultBytes()]).then(function (answers) {
        var bytes = answers[0];
        if (!bytes) return "";
        var type = sniffFaviconType(bytes);
        if (PAGE_BAR_RASTER_TYPES.indexOf(type) === -1) return "";
        if (answers[1] && faviconBytesEqual(bytes, answers[1])) return "";
        return faviconBytesToDataUrl(bytes, type);
    }).catch(function () { return ""; });
}

function pageBarRootUrl(normalizedUrl) {
    if (!/^https?:\/\//i.test(normalizedUrl)) return "";
    var root = getFaviconUrlOrigin(normalizedUrl) + "/";
    return root === normalizedUrl ? "" : root;
}

// The icon the new tab page stored for the site (a PNG it fetched itself), or "". Nothing is fetched here.
function pageBarStoredNetIcon(origin) {
    if (!isFaviconNetOrigin(origin)) return Promise.resolve("");
    return pageBarStorageGet(FAVICON_NET_KEY).then(function (result) {
        var all = result && result[FAVICON_NET_KEY];
        var entry = all && typeof all === "object" ? all[origin] : null;
        var icon = entry && typeof entry === "object" ? entry.icon : "";
        return isValidFaviconNetIcon(icon) ? icon : "";
    }).catch(function () { return ""; });
}

// Order: Chrome's icon for the page, Chrome's icon for the site root, the stored site icon.
function pageBarResolveIcon(normalized) {
    return pageBarProbeIcon(normalized).then(function (icon) {
        if (icon) return icon;
        var root = pageBarRootUrl(normalized);
        return root ? pageBarProbeIcon(root) : "";
    }).then(function (icon) {
        return icon || pageBarStoredNetIcon(getFaviconUrlOrigin(normalized));
    });
}

function pageBarRememberIcon(normalized, icon, at) {
    pageBarIcons.delete(normalized);
    pageBarIcons.set(normalized, { icon: icon, at: at });
    while (pageBarIcons.size > PAGE_BAR_ICON_MEMORY_MAX) {
        pageBarIcons.delete(pageBarIcons.keys().next().value);
    }
}

// Promise of a raster data URL, or "" when the page has no icon. Never rejects.
function pageBarIconFor(url) {
    var normalized = normalizeFaviconUrl(url);
    if (!normalized) return Promise.resolve("");
    return pageBarLoadIconMirror().then(function () {
        var hit = pageBarIcons.get(normalized);
        if (hit && Date.now() - hit.at < PAGE_BAR_ICON_TTL_MS) return hit.icon;
        var running = pageBarIconInFlight.get(normalized);
        if (running) return running;
        var job = pageBarResolveIcon(normalized).catch(function () { return ""; }).then(function (icon) {
            pageBarIconInFlight.delete(normalized);
            pageBarRememberIcon(normalized, icon, Date.now());
            pageBarScheduleIconMirror();
            return icon;
        });
        pageBarIconInFlight.set(normalized, job);
        return job;
    });
}

// Waits at most ms for the promise, then gives "".
function pageBarWithTimeout(promise, ms) {
    return new Promise(function (resolve) {
        var timer = setTimeout(function () { resolve(""); }, ms);
        promise.then(function (value) {
            clearTimeout(timer);
            resolve(value);
        }, function () {
            clearTimeout(timer);
            resolve("");
        });
    });
}

// ===== Icon mirror in storage.session =====
// Keeps icons across a service worker restart. Memory is the main copy.

function pageBarIsMirrorIcon(icon) {
    return typeof icon === "string" && icon.length <= PAGE_BAR_ICON_MAX_BYTES * 2 &&
        (icon === "" || /^data:image\/(png|jpeg|gif|webp|x-icon);base64,/.test(icon));
}

function pageBarLoadIconMirror() {
    if (pageBarIconMirrorPromise) return pageBarIconMirrorPromise;
    pageBarIconMirrorPromise = new Promise(function (resolve) {
        try {
            if (!chrome.storage || !chrome.storage.session || typeof chrome.storage.session.get !== "function") {
                resolve();
                return;
            }
            chrome.storage.session.get(PAGE_BAR_ICON_SESSION_KEY, function (result) {
                if (chrome.runtime.lastError) {
                    resolve();
                    return;
                }
                var stored = result && result[PAGE_BAR_ICON_SESSION_KEY];
                if (stored && typeof stored === "object") {
                    var now = Date.now();
                    Object.keys(stored).forEach(function (key) {
                        var entry = stored[key];
                        if (!entry || typeof entry !== "object" || pageBarIcons.has(key)) return;
                        if (!isFinite(entry.at) || now - entry.at >= PAGE_BAR_ICON_TTL_MS || !pageBarIsMirrorIcon(entry.icon)) return;
                        pageBarRememberIcon(key, entry.icon, entry.at);
                    });
                }
                resolve();
            });
        } catch (e) {
            resolve();
        }
    });
    return pageBarIconMirrorPromise;
}

function pageBarWriteIconMirror() {
    pageBarIconMirrorTimer = null;
    try {
        if (!chrome.storage || !chrome.storage.session || typeof chrome.storage.session.set !== "function") return;
        var keys = Array.from(pageBarIcons.keys());
        var newest = keys.slice(-PAGE_BAR_ICON_SESSION_MAX);
        var out = {};
        for (var i = 0; i < newest.length; i++) out[newest[i]] = pageBarIcons.get(newest[i]);
        var items = {};
        items[PAGE_BAR_ICON_SESSION_KEY] = out;
        var written = chrome.storage.session.set(items, function () { void chrome.runtime.lastError; });
        if (written && typeof written.catch === "function") written.catch(function () {});
    } catch (e) {}
}

function pageBarScheduleIconMirror() {
    if (pageBarIconMirrorTimer) return;
    pageBarIconMirrorTimer = setTimeout(pageBarWriteIconMirror, PAGE_BAR_ICON_SESSION_DEBOUNCE_MS);
}

// ===== Dropping stale icons =====
function pageBarDropIcons(shouldDrop) {
    var dropped = false;
    Array.from(pageBarIcons.keys()).forEach(function (key) {
        if (shouldDrop(key, pageBarIcons.get(key))) {
            pageBarIcons.delete(key);
            dropped = true;
        }
    });
    if (dropped) pageBarScheduleIconMirror();
}

function pageBarDropOriginIcons(origin) {
    pageBarDropIcons(function (key) { return getFaviconUrlOrigin(key) === origin; });
}

function pageBarOnTabUpdated(tabId, changeInfo, tab) {
    if (!changeInfo || (changeInfo.favIconUrl === undefined && changeInfo.status !== "complete")) return;
    var origin = tab && typeof tab.url === "string" ? getFaviconUrlOrigin(tab.url) : "";
    if (!isFaviconNetOrigin(origin)) return;
    if (pageBarIconTabTimers[origin]) clearTimeout(pageBarIconTabTimers[origin]);
    pageBarIconTabTimers[origin] = setTimeout(function () {
        delete pageBarIconTabTimers[origin];
        pageBarDropOriginIcons(origin);
    }, PAGE_BAR_ICON_TAB_DEBOUNCE_MS);
}

// ===== Storage changes =====
function pageBarOnStorageChanged(changes, area) {
    if (area !== "local" || !changes) return;
    if (changes.bookmarks || changes.bookmarkFolders || changes[BOOKMARK_LOCAL_LINKS_STORAGE_KEY] || changes[PAGE_BAR_SETTINGS_KEY]) {
        pageBarInvalidate();
        pageBarScheduleBroadcast();
    }
    // The new tab page stored an icon where there was none: ask again.
    if (changes[FAVICON_NET_KEY]) {
        pageBarDropIcons(function (key, entry) { return !entry.icon; });
    }
}

// ===== Opening =====
// A page that talks to the bar cannot make the browser open tabs without end: per tab, at most
// PAGE_BAR_OPEN_LIMIT opens in PAGE_BAR_OPEN_WINDOW_MS. count is how many tabs this request opens.
var pageBarOpenLog = new Map();

function pageBarAllowOpen(tabId, count) {
    var now = Date.now();
    var list = (pageBarOpenLog.get(tabId) || []).filter(function (t) { return now - t < PAGE_BAR_OPEN_WINDOW_MS; });
    if (list.length + count > PAGE_BAR_OPEN_LIMIT) return false;
    for (var i = 0; i < count; i++) list.push(now);
    pageBarOpenLog.delete(tabId);
    pageBarOpenLog.set(tabId, list);
    if (pageBarOpenLog.size > PAGE_BAR_OPEN_LOG_MAX_TABS) pageBarOpenLog.delete(pageBarOpenLog.keys().next().value);
    return true;
}

function pageBarOpenTab(sender, url, where, index, done) {
    var tab = sender.tab;
    function finish() {
        done(!chrome.runtime.lastError);
    }
    if (where === "current") {
        chrome.tabs.update(tab.id, { url: url }, finish);
        return;
    }
    if (where === "window") {
        chrome.windows.create({ url: url, incognito: !!tab.incognito }, finish);
        return;
    }
    var info = { url: url, active: where === "new-fg", openerTabId: tab.id };
    if (Number.isInteger(tab.windowId)) info.windowId = tab.windowId;
    if (Number.isInteger(index)) info.index = index;
    chrome.tabs.create(info, finish);
}

function pageBarNextIndex(sender) {
    return Number.isInteger(sender.tab.index) ? sender.tab.index + 1 : undefined;
}

// ===== Messages =====
function pageBarValidIds(ids) {
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > PAGE_BAR_MAX_IDS) return false;
    for (var i = 0; i < ids.length; i++) {
        if (typeof ids[i] !== "string" || ids[i].length < 1 || ids[i].length > PAGE_BAR_MAX_ID_LENGTH) return false;
    }
    return true;
}

function pageBarFolderExists(raw, folderId) {
    var list = Array.isArray(raw.folders) ? raw.folders : [];
    for (var i = 0; i < list.length; i++) {
        if (list[i] && pageBarId(list[i]) === folderId) return true;
    }
    return false;
}

// Answers a page bar request from a content script. Always answers through sendResponse and returns true.
function handlePageBarMessage(request, sender, sendResponse) {
    var answered = false;
    function reply(value) {
        if (answered) return;
        answered = true;
        try { sendResponse(value); } catch (e) {}
    }
    function refuse() {
        reply({ ok: false });
    }
    function fail() {
        reply({ ok: false });
    }

    if (!isPageBarSender(sender)) {
        refuse();
        return true;
    }

    var type = request && request.type;

    // The side panel can only be opened inside the click. Nothing before sidePanel.open may wait.
    if (type === PAGE_BAR_OPEN_PANEL) {
        var windowId = sender.tab.windowId;
        if (!chrome.sidePanel || typeof chrome.sidePanel.open !== "function" || !Number.isInteger(windowId)) {
            refuse();
            return true;
        }
        var forgetPanelRequest = function () {
            try {
                var removed = chrome.storage.session.remove("panelRequestedTab");
                if (removed && typeof removed.catch === "function") removed.catch(function () {});
            } catch (e) {}
        };
        try {
            if (chrome.storage && chrome.storage.session) {
                var stored = chrome.storage.session.set({ panelRequestedTab: "bookmarks" });
                if (stored && typeof stored.catch === "function") stored.catch(function () {});
            }
            var opened = chrome.sidePanel.open({ windowId: windowId });
            if (opened && typeof opened.then === "function") {
                opened.then(function () { reply({ ok: true }); }, function () {
                    forgetPanelRequest();
                    fail();
                });
            } else {
                reply({ ok: true });
            }
        } catch (e) {
            forgetPanelRequest();
            fail();
        }
        return true;
    }

    if (type === PAGE_BAR_HIDE_SITE) {
        // The hide list is stored on disk. A site visited in Incognito must not end up in it.
        if (sender.tab.incognito) {
            reply({ ok: false, reason: "incognito" });
            return true;
        }
        var site = getFullDomain(sender.url);
        if (!site) {
            refuse();
            return true;
        }
        pageBarUpdateSettings(function (settings) {
            settings.hiddenSites.push(site);
            if (pbSanitizeSettings(settings).hiddenSites.indexOf(pbNormalizeSite(site)) === -1) return false;
        }).then(function (settings) {
            if (settings) reply({ ok: true, site: site });
            else fail();
        }).catch(fail);
        return true;
    }

    if (type === PAGE_BAR_TURN_OFF) {
        pageBarUpdateSettings(function (settings) {
            settings.mode = "off";
        }).then(function () { reply({ ok: true }); }).catch(fail);
        return true;
    }

    if (type === PAGE_BAR_GET_MODEL) {
        pageBarLoad().then(function (state) {
            return pageBarGetZoom(sender.tab.id).then(function (zoom) {
                var enabled = pageBarEnabledFor(state, sender);
                var answer = {
                    ok: true,
                    mode: state.settings.mode,
                    site: getFullDomain(sender.url),
                    siteHidden: pbIsSiteHidden(state.settings, getFullDomain(sender.url)),
                    zoom: zoom
                };
                // lite: the page only wants the mode, the site state and the zoom. The model comes with
                // the next request, when the bar is about to show.
                if (enabled && request.lite !== true) answer.model = pageBarModelOf(state);
                reply(answer);
            });
        }).catch(fail);
        return true;
    }

    if (type === PAGE_BAR_GET_ICONS) {
        if (!pageBarValidIds(request.ids)) {
            refuse();
            return true;
        }
        pageBarLoad().then(function (state) {
            if (!pageBarEnabledFor(state, sender)) {
                refuse();
                return;
            }
            var wanted = [];
            var seen = {};
            for (var i = 0; i < request.ids.length; i++) {
                var id = request.ids[i];
                if (Object.prototype.hasOwnProperty.call(seen, id)) continue;
                seen[id] = true;
                var url = resolvePageBarBookmarkUrl(id, state.raw);
                if (url && isSafeNavigationUrl(url)) wanted.push({ id: id, url: url });
            }
            return Promise.all(wanted.map(function (item) {
                return pageBarWithTimeout(pageBarIconFor(item.url), PAGE_BAR_ICON_WAIT_MS);
            })).then(function (icons) {
                var out = {};
                for (var j = 0; j < wanted.length; j++) {
                    if (icons[j]) out[wanted[j].id] = icons[j];
                }
                reply({ ok: true, icons: out });
            });
        }).catch(fail);
        return true;
    }

    if (type === PAGE_BAR_OPEN) {
        var openId = request.id;
        if (typeof openId !== "string" || !openId || openId.length > PAGE_BAR_MAX_ID_LENGTH ||
            PAGE_BAR_OPEN_WHERE.indexOf(request.where) === -1) {
            refuse();
            return true;
        }
        var where = request.where;
        pageBarLoad().then(function (state) {
            if (!pageBarEnabledFor(state, sender)) {
                refuse();
                return;
            }
            // The link comes from the stored bookmark. A url in the request is never read.
            var url = resolvePageBarBookmarkUrl(openId, state.raw);
            if (!url || !isSafeNavigationUrl(url)) {
                refuse();
                return;
            }
            if (!pageBarAllowOpen(sender.tab.id, 1)) {
                refuse();
                return;
            }
            pageBarOpenTab(sender, url, where, pageBarNextIndex(sender), function (ok) {
                if (ok) reply({ ok: true });
                else fail();
            });
        }).catch(fail);
        return true;
    }

    if (type === PAGE_BAR_OPEN_FOLDER) {
        var folderId = request.id;
        if (typeof folderId !== "string" || !folderId || folderId.length > PAGE_BAR_MAX_ID_LENGTH) {
            refuse();
            return true;
        }
        pageBarLoad().then(function (state) {
            if (!pageBarEnabledFor(state, sender) || !pageBarFolderExists(state.raw, folderId)) {
                refuse();
                return;
            }
            var urls = pageBarFolderOpenList(folderId, state.raw);
            var openable = 0;
            for (var u = 0; u < urls.length && u < PAGE_BAR_MAX_OPEN_ALL; u++) {
                if (isSafeNavigationUrl(urls[u])) openable++;
            }
            if (openable > 0 && !pageBarAllowOpen(sender.tab.id, openable)) {
                refuse();
                return;
            }
            var first = pageBarNextIndex(sender);
            var created = 0;
            var issued = 0;
            // One extra hold until every tab is asked for, so a quick answer does not end it early.
            var pending = 1;
            var finished = false;
            function check() {
                if (finished || pending > 0) return;
                finished = true;
                reply({ ok: true, count: created });
            }
            for (var i = 0; i < urls.length && i < PAGE_BAR_MAX_OPEN_ALL; i++) {
                if (!isSafeNavigationUrl(urls[i])) continue;
                pending++;
                // Each tab gets its own place, in menu order, so the order holds whichever answers first.
                pageBarOpenTab(sender, urls[i], "new-bg", Number.isInteger(first) ? first + issued : undefined, function (ok) {
                    pending--;
                    if (ok) created++;
                    check();
                });
                issued++;
            }
            pending--;
            check();
        }).catch(fail);
        return true;
    }

    refuse();
    return true;
}

// ===== Listeners =====
function pageBarAddListener(eventObject, listener) {
    if (eventObject && typeof eventObject.addListener === "function") {
        try { eventObject.addListener(listener); } catch (e) {}
    }
}

pageBarAddListener(chrome.storage && chrome.storage.onChanged, pageBarOnStorageChanged);
pageBarAddListener(chrome.tabs && chrome.tabs.onUpdated, pageBarOnTabUpdated);

pageBarAddListener(chrome.tabs && chrome.tabs.onZoomChange, function (info) {
    if (!info || !Number.isInteger(info.tabId)) return;
    pageBarSendToTab(info.tabId, { type: PAGE_BAR_ZOOM, zoom: pageBarCleanZoom(info.newZoomFactor) });
});

pageBarAddListener(chrome.commands && chrome.commands.onCommand, function (command, tab) {
    if (command !== "toggle-page-bar" || !tab || !Number.isInteger(tab.id)) return;
    pageBarSendToTab(tab.id, { type: PAGE_BAR_TOGGLE });
});
