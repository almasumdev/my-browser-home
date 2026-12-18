/*
 * Service worker side of the bar on web pages. Loaded by background.js with importScripts, after
 * utils.js, sync-auth.js, bookmarks-store.js, sync-outbox.js, accounts-services.js, favicon-core.js,
 * page-bar-model.js and page-bar-core.js.
 *
 * The content script runs inside web pages, so it gets ids, names, hosts and icons only. It never
 * gets a url: opening is done here, from an id. Nothing here asks a web site for anything; icons come
 * from Chrome's own favicon store and from the icons the new tab page already stored.
 *
 * Saving a page: the address and title come from the sender (sender.tab.url or sender.url, sender.tab.title), never from
 * the request. A save, edit or remove writes the bookmarks and the sync outbox in one storage.local set().
 * Account emails leave only through PAGE_BAR_GET_ACCOUNTS, and never in an Incognito tab.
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
var PAGE_BAR_WRITE_LIMIT = 20;          // saves, edits and removes one tab may ask for ...
var PAGE_BAR_WRITE_WINDOW_MS = 60000;   // ... in this time
var PAGE_BAR_SITE_MODE_LIMIT = 10;      // float or push choices one tab may ask for ...
var PAGE_BAR_SITE_MODE_WINDOW_MS = 60000;   // ... in this time
var PAGE_BAR_MAX_GRANTS = 20;           // bookmark ids one tab may edit without a matching address
var PAGE_BAR_MAX_GRANT_TABS = 200;
var PAGE_BAR_MAX_ACCOUNTS = 20;
var PAGE_BAR_MAX_ACCOUNT_IMAGE = 150000;
var PAGE_BAR_MAX_ACCOUNT_NAME = 100;
var PAGE_BAR_PAGE_CHANGED_DEBOUNCE_MS = 250;

// ===== Senders =====

// True only for a content script in the top frame of a web page of this extension's own user.
function isPageBarSender(sender) {
    return !!(sender && sender.id === chrome.runtime.id && sender.tab && Number.isInteger(sender.tab.id) &&
        sender.frameId === 0 && typeof sender.url === "string" && /^https?:\/\//i.test(sender.url) &&
        !isExtensionPageSender(sender));
}

// ===== Data cache =====
// { raw: { bookmarks, folders, localLinks }, settings, accounts, model }. Dropped when storage changes.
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
    var keys = ["bookmarks", "bookmarkFolders", BOOKMARK_LOCAL_LINKS_STORAGE_KEY, PAGE_BAR_SETTINGS_KEY, MAIL_STORAGE_KEY];
    var loading = pageBarStorageGet(keys).then(function (result) {
        var state = {
            raw: {
                bookmarks: Array.isArray(result.bookmarks) ? result.bookmarks : [],
                folders: Array.isArray(result.bookmarkFolders) ? result.bookmarkFolders : [],
                localLinks: normalizeLocalLinkMap(result[BOOKMARK_LOCAL_LINKS_STORAGE_KEY])
            },
            settings: pbSanitizeSettings(result[PAGE_BAR_SETTINGS_KEY]),
            accounts: pageBarCleanAccounts(result[MAIL_STORAGE_KEY]),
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

// ===== Writing bookmarks =====
var pageBarWriteChain = Promise.resolve();
var PAGE_BAR_WRITE_KEYS = [
    "bookmarks", "bookmarkFolders", BOOKMARK_LOCAL_LINKS_STORAGE_KEY,
    SYNC_OUTBOX_KEY, SYNC_OUTBOX_ACK_KEY, PAGE_BAR_LAST_FOLDER_KEY
];

// Writes run one after another. Each one reads what it needs from storage.local fresh (never the cache),
// so it works on what the new tab page and the side panel last saved. change(data) gets
// { bookmarks, folders, localLinks, outbox, ack, lastFolder } (a missing list is []) and returns
// { set, result }. set is everything to store, written in ONE storage.local.set() (bookmarks and the
// sync outbox together), or null to write nothing. Resolves to result.
function pageBarWrite(change) {
    var run = pageBarWriteChain.then(function () {
        return pageBarStorageGet(PAGE_BAR_WRITE_KEYS).then(function (stored) {
            var out = change({
                bookmarks: Array.isArray(stored.bookmarks) ? stored.bookmarks : [],
                folders: Array.isArray(stored.bookmarkFolders) ? stored.bookmarkFolders : [],
                localLinks: stored[BOOKMARK_LOCAL_LINKS_STORAGE_KEY],
                outbox: stored[SYNC_OUTBOX_KEY],
                ack: stored[SYNC_OUTBOX_ACK_KEY],
                lastFolder: stored[PAGE_BAR_LAST_FOLDER_KEY]
            }) || {};
            if (!out.set || Object.keys(out.set).length === 0) return out.result;
            return pageBarStorageSet(out.set).then(function () {
                // storage.onChanged does the same, but it may come after the next question.
                pageBarInvalidate();
                pageBarScheduleBroadcast();
                return out.result;
            });
        });
    });
    pageBarWriteChain = run.then(function () {}, function () {});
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

// ===== The page of a tab changed =====
var pageBarPageTimers = new Map();

function pageBarSchedulePageChanged(tabId) {
    var pending = pageBarPageTimers.get(tabId);
    if (pending) clearTimeout(pending);
    pageBarPageTimers.set(tabId, setTimeout(function () {
        pageBarPageTimers.delete(tabId);
        pageBarSendToTab(tabId, { type: PAGE_BAR_PAGE_CHANGED });
    }, PAGE_BAR_PAGE_CHANGED_DEBOUNCE_MS));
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
    // The page of the tab changed (a new address, also inside a single page app): the bar asks again
    // whether the new page is saved.
    if (changeInfo && typeof changeInfo.url === "string" && /^https?:/i.test(changeInfo.url) && Number.isInteger(tabId)) {
        pageBarSchedulePageChanged(tabId);
    }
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
    if (changes.bookmarks || changes.bookmarkFolders || changes[BOOKMARK_LOCAL_LINKS_STORAGE_KEY] || changes[PAGE_BAR_SETTINGS_KEY] ||
        changes[MAIL_STORAGE_KEY]) {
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
var pageBarWriteLog = new Map();
var pageBarSiteModeLog = new Map();

// logMap holds tab id -> times of the requests still inside the window. Records count requests for the
// tab and returns true, or returns false and records nothing when that is over limit in ms.
function pageBarAllow(logMap, tabId, count, limit, ms) {
    var now = Date.now();
    var list = (logMap.get(tabId) || []).filter(function (t) { return now - t < ms; });
    if (list.length + count > limit) return false;
    for (var i = 0; i < count; i++) list.push(now);
    logMap.delete(tabId);
    logMap.set(tabId, list);
    if (logMap.size > PAGE_BAR_OPEN_LOG_MAX_TABS) logMap.delete(logMap.keys().next().value);
    return true;
}

function pageBarAllowOpen(tabId, count) {
    return pageBarAllow(pageBarOpenLog, tabId, count, PAGE_BAR_OPEN_LIMIT, PAGE_BAR_OPEN_WINDOW_MS);
}

function pageBarAllowWrite(tabId) {
    return pageBarAllow(pageBarWriteLog, tabId, 1, PAGE_BAR_WRITE_LIMIT, PAGE_BAR_WRITE_WINDOW_MS);
}

function pageBarAllowSiteMode(tabId) {
    return pageBarAllow(pageBarSiteModeLog, tabId, 1, PAGE_BAR_SITE_MODE_LIMIT, PAGE_BAR_SITE_MODE_WINDOW_MS);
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

// ===== Saving the page of a tab =====
// Bookmark ids a tab was told about (GET_PAGE, SAVE_PAGE). The tab may edit or remove those even after
// its address changed (single page apps). Anything else needs the bookmark's address to match the tab's.
// A grant belongs to the origin of the page that was told: when the tab goes to another origin the old ids
// stop working there (a new page must not edit what an earlier page on that tab was told about).
var pageBarGrants = new Map();   // tabId -> { origin, ids: [] }

// The origin of the sender's address, or "" when it has none.
function pageBarSenderOrigin(sender) {
    try {
        var origin = new URL(sender.url).origin;
        return typeof origin === "string" && origin !== "null" ? origin : "";
    } catch (e) {
        return "";
    }
}

function pageBarGrant(sender, id) {
    var origin = pageBarSenderOrigin(sender);
    if (typeof id !== "string" || !id || !origin) return;
    var tabId = sender.tab.id;
    var entry = pageBarGrants.get(tabId);
    var ids = entry && entry.origin === origin ? entry.ids.filter(function (known) { return known !== id; }) : [];
    ids.push(id);
    while (ids.length > PAGE_BAR_MAX_GRANTS) ids.shift();
    pageBarGrants.delete(tabId);
    pageBarGrants.set(tabId, { origin: origin, ids: ids });
    if (pageBarGrants.size > PAGE_BAR_MAX_GRANT_TABS) pageBarGrants.delete(pageBarGrants.keys().next().value);
}

function pageBarIsGranted(sender, id) {
    var entry = pageBarGrants.get(sender.tab.id);
    if (!entry) return false;
    var origin = pageBarSenderOrigin(sender);
    return !!origin && entry.origin === origin && entry.ids.indexOf(id) !== -1;
}

function pageBarUngrant(sender, id) {
    var entry = pageBarGrants.get(sender.tab.id);
    if (!entry) return;
    var next = entry.ids.filter(function (known) { return known !== id; });
    if (next.length > 0) pageBarGrants.set(sender.tab.id, { origin: entry.origin, ids: next });
    else pageBarGrants.delete(sender.tab.id);
}

function pageBarOnTabRemoved(tabId) {
    pageBarGrants.delete(tabId);
    var pending = pageBarPageTimers.get(tabId);
    if (pending) clearTimeout(pending);
    pageBarPageTimers.delete(tabId);
}

// The address of the page the tab is on now. sender.url is the address the page had when it loaded: a page that
// changes its address with history.pushState (a single page app) keeps the old one there, while sender.tab.url
// follows. The tab address is used when it is on the same origin as sender.url (pushState cannot change the
// origin, and a different origin means a navigation is under way, so the sender is still the old page).
function pageBarPageUrl(sender) {
    var url = sender.url;
    var tabUrl = sender.tab && sender.tab.url;
    if (typeof url !== "string" || typeof tabUrl !== "string" || tabUrl === url) return url;
    try {
        return new URL(tabUrl).origin === new URL(url).origin ? tabUrl : url;
    } catch (e) {
        return url;
    }
}

// True for a plain web address that is safe to store: http or https, no user name or password, not longer
// than PAGE_BAR_MAX_SAVE_URL.
function pageBarSavableUrl(url) {
    if (typeof url !== "string" || url.length > PAGE_BAR_MAX_SAVE_URL) return false;
    if (!/^https?:\/\//i.test(url) || !isSafeNavigationUrl(url)) return false;
    try {
        var parsed = new URL(url);
        return parsed.username === "" && parsed.password === "";
    } catch (e) {
        return false;
    }
}

// The bookmark of a list that is saved for this address (the fragment is ignored): the first one in bar
// order that has a text id. null when there is none.
function pageBarFindSaved(bookmarks, url) {
    var matches = matchBookmarksByUrl(bookmarks, url).filter(function (item) {
        return item && typeof item.id === "string" && item.id;
    });
    return pageBarSorted(matches)[0] || null;
}

// The bookmark with exactly this id, first in stored order (the one applyBookmarkEdit changes), or null.
function pageBarFindById(bookmarks, id) {
    for (var i = 0; i < bookmarks.length; i++) {
        if (bookmarks[i] && bookmarks[i].id === id) return bookmarks[i];
    }
    return null;
}

// What the bar may know of a saved page: id, name and folder (null when the folder is gone). No address.
function pageBarSavedView(item, folders, url) {
    var folderId = pageBarId({ id: item.folderId }) || null;
    if (folderId && !pageBarFolderExists({ folders: folders }, folderId)) folderId = null;
    return { id: item.id, name: pbCleanName(item.name) || getFullDomain(url), folderId: folderId };
}

// True when this tab may change the bookmark: it was told about it, or the bookmark is for the tab's address.
function pageBarMayEdit(sender, item) {
    return pageBarIsGranted(sender, item.id) || matchBookmarksByUrl([item], pageBarPageUrl(sender)).length > 0;
}

function pageBarCleanId(id) {
    return typeof id === "string" && id.length >= 1 && id.length <= PAGE_BAR_MAX_ID_LENGTH;
}

// ===== Accounts =====
// A raster data URL the bar may draw, or "". Pictures that are not stored as a data URL are left out.
function pageBarAccountImage(value) {
    if (typeof value !== "string") return "";
    var image = value.trim();
    if (image.length > PAGE_BAR_MAX_ACCOUNT_IMAGE) return "";
    return /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+\/]+={0,2}$/.test(image) ? image : "";
}

// The stored Google accounts as the bar may see them: at most 20, in stored order, each with a plain email.
function pageBarCleanAccounts(value) {
    var out = [];
    if (!Array.isArray(value)) return out;
    var seen = Object.create(null);
    for (var i = 0; i < value.length && out.length < PAGE_BAR_MAX_ACCOUNTS; i++) {
        var item = value[i];
        if (!item || typeof item !== "object") continue;
        var email = typeof item.email === "string" ? item.email.trim() : "";
        if (email.length < 3 || email.length > 320 || email.indexOf("@") === -1 || /\s/.test(email) ||
            pbCleanName(email) !== email || seen[email]) continue;
        seen[email] = true;
        var name = pbCleanName(typeof item.name === "string" ? item.name : "").slice(0, PAGE_BAR_MAX_ACCOUNT_NAME).trim();
        out.push({
            index: out.length,
            name: name,
            email: email,
            initials: acvInitials(name, email),
            color: stableColorFor(email),
            image: pageBarAccountImage(item.image)
        });
    }
    return out;
}

// djb2 of the emails, as hex. Tells the bar when the list it drew is no longer the stored one.
function pageBarAccountsRev(accounts) {
    var text = accounts.map(function (account) { return account.email; }).join("\n");
    var hash = 5381;
    for (var i = 0; i < text.length; i++) hash = (((hash << 5) + hash) + text.charCodeAt(i)) >>> 0;
    return hash.toString(16);
}

// The service list for the accounts popup: key, title and a raster icon (or "").
function pageBarServiceList() {
    return Promise.all(ACV_SERVICES.map(function (svc) {
        var override = ACV_SERVICE_ICON_OVERRIDES[svc.key];
        var icon = override ? Promise.resolve(override) : pageBarWithTimeout(pageBarIconFor(svc.targetUrl), PAGE_BAR_ICON_WAIT_MS);
        return icon.then(function (value) {
            return { key: svc.key, title: svc.title, icon: typeof value === "string" ? value : "" };
        });
    }));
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

    // Float or push on this site. Stored like the hide list: the host is the sender's, never the request's, nothing is stored for
    // Incognito, and one tab may ask only so often. A host is in one of floatSites and pushSites at a time.
    if (type === PAGE_BAR_SET_SITE_MODE) {
        if (sender.tab.incognito) {
            reply({ ok: false, reason: "incognito" });
            return true;
        }
        var wantMode = request.mode;
        var modeSite = pbNormalizeSite(getFullDomain(sender.url));
        if (PAGE_BAR_SITE_MODES.indexOf(wantMode) === -1 || !modeSite) {
            refuse();
            return true;
        }
        gated(function () {
            if (!pageBarAllowSiteMode(sender.tab.id)) {
                reply({ ok: false, reason: "limit" });
                return;
            }
            return pageBarUpdateSettings(function (settings) {
                settings.floatSites = settings.floatSites.filter(function (h) { return h !== modeSite; });
                settings.pushSites = settings.pushSites.filter(function (h) { return h !== modeSite; });
                (wantMode === "float" ? settings.floatSites : settings.pushSites).push(modeSite);
                // A full list refuses one more and nothing is written.
                if (pbSiteMode(pbSanitizeSettings(settings), modeSite) !== wantMode) return false;
            }).then(function (settings) {
                if (settings) reply({ ok: true, site: modeSite, siteMode: wantMode });
                else fail();
            });
        });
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
                    siteMode: pbSiteMode(state.settings, getFullDomain(sender.url)),
                    zoom: zoom
                };
                // lite: the page only wants the mode, the site state and the zoom. The model comes with
                // the next request, when the bar is about to show.
                if (enabled && request.lite !== true) {
                    answer.model = pageBarModelOf(state);
                    // Only what the round avatar needs. No name and no email, and none in Incognito.
                    if (!sender.tab.incognito && state.accounts.length > 0) {
                        answer.account = {
                            initials: state.accounts[0].initials,
                            color: state.accounts[0].color,
                            image: state.accounts[0].image
                        };
                    }
                }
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

    // Runs work(state) when the bar may be used on this page. Anything it throws is a failure.
    function gated(work) {
        pageBarLoad().then(function (state) {
            if (!pageBarEnabledFor(state, sender)) {
                refuse();
                return;
            }
            return work(state);
        }).catch(fail);
    }

    if (type === PAGE_BAR_GET_PAGE) {
        gated(function (state) {
            var pageUrl = pageBarPageUrl(sender);
            var savable = pageBarSavableUrl(pageUrl);
            var saved = null;
            var item = savable ? pageBarFindSaved(state.raw.bookmarks, pageUrl) : null;
            if (item) {
                saved = pageBarSavedView(item, state.raw.folders, pageUrl);
                pageBarGrant(sender, saved.id);
            }
            reply({ ok: true, savable: savable, saved: saved });
        });
        return true;
    }

    if (type === PAGE_BAR_SAVE_PAGE) {
        // The address and title are the sender's. Nothing in the request is read.
        var saveUrl = pageBarPageUrl(sender);
        // When the address fell back to sender.url (the tab is on another origin, a navigation is under way),
        // the tab's title belongs to the new page, so it is not used and the name falls back to the domain.
        var saveTitle = typeof sender.tab.url === "string" && sender.tab.url !== saveUrl ? "" : sender.tab.title;
        gated(function () {
            if (!pageBarSavableUrl(saveUrl)) {
                reply({ ok: false, reason: "unsupported" });
                return;
            }
            if (!pageBarAllowWrite(sender.tab.id)) {
                reply({ ok: false, reason: "limit" });
                return;
            }
            return pageBarWrite(function (data) {
                var existing = pageBarFindSaved(data.bookmarks, saveUrl);
                if (existing) {
                    return { set: null, result: { ok: true, created: false, saved: pageBarSavedView(existing, data.folders, saveUrl) } };
                }
                var now = Date.now();
                var last = data.lastFolder;
                var folderId = typeof last === "string" && last && pageBarFolderExists({ folders: data.folders }, last) ? last : null;
                var record = createBookmarkRecord(data.bookmarks, {
                    name: pbCleanName(saveTitle) || getFullDomain(saveUrl),
                    url: saveUrl,
                    folderId: folderId
                }, now);
                data.bookmarks.push(record);
                var set = { bookmarks: data.bookmarks };
                set[SYNC_OUTBOX_KEY] = syncOutboxAdd(data.outbox, data.ack, { keys: ["bookmarks"] }, now);
                return { set: set, result: { ok: true, created: true, saved: pageBarSavedView(record, data.folders, saveUrl) } };
            }).then(function (result) {
                if (result && result.saved) pageBarGrant(sender, result.saved.id);
                reply(result);
            });
        });
        return true;
    }

    if (type === PAGE_BAR_UPDATE_SAVED) {
        var updateId = request.id;
        var hasName = request.name !== undefined;
        var hasFolder = request.folderId !== undefined;
        var updateName = hasName && typeof request.name === "string" ? pbCleanName(request.name) : "";
        var updateFolder = hasFolder ? request.folderId : null;
        if (!pageBarCleanId(updateId) || (!hasName && !hasFolder) || (hasName && !updateName) ||
            (hasFolder && updateFolder !== null && !pageBarCleanId(updateFolder))) {
            refuse();
            return true;
        }
        gated(function () {
            if (!pageBarAllowWrite(sender.tab.id)) {
                reply({ ok: false, reason: "limit" });
                return;
            }
            return pageBarWrite(function (data) {
                var item = pageBarFindById(data.bookmarks, updateId);
                if (!item || !pageBarMayEdit(sender, item)) return { set: null, result: { ok: false, reason: "gone" } };
                if (hasFolder && updateFolder !== null && !pageBarFolderExists({ folders: data.folders }, updateFolder)) {
                    return { set: null, result: { ok: false, reason: "folder" } };
                }
                var now = Date.now();
                var fields = {};
                if (hasName) fields.name = updateName;
                if (hasFolder) fields.folderId = updateFolder;
                var changed = applyBookmarkEdit(data.bookmarks, updateId, fields, now);
                var set = { bookmarks: data.bookmarks };
                set[SYNC_OUTBOX_KEY] = syncOutboxAdd(data.outbox, data.ack, { keys: ["bookmarks"] }, now);
                if (hasFolder) set[PAGE_BAR_LAST_FOLDER_KEY] = updateFolder;
                return { set: set, result: { ok: true, saved: pageBarSavedView(changed, data.folders, pageBarPageUrl(sender)) } };
            }).then(reply);
        });
        return true;
    }

    if (type === PAGE_BAR_REMOVE_SAVED) {
        var removeId = request.id;
        if (!pageBarCleanId(removeId)) {
            refuse();
            return true;
        }
        gated(function () {
            if (!pageBarAllowWrite(sender.tab.id)) {
                reply({ ok: false, reason: "limit" });
                return;
            }
            return pageBarWrite(function (data) {
                var item = pageBarFindById(data.bookmarks, removeId);
                if (!item || !pageBarMayEdit(sender, item)) return { set: null, result: { ok: false, reason: "gone" } };
                var now = Date.now();
                removeBookmarkFromList(data.bookmarks, removeId, now);
                var set = { bookmarks: data.bookmarks };
                var links = normalizeLocalLinkMap(data.localLinks);
                if (Object.prototype.hasOwnProperty.call(links, removeId)) {
                    delete links[removeId];
                    set[BOOKMARK_LOCAL_LINKS_STORAGE_KEY] = links;
                }
                set[SYNC_OUTBOX_KEY] = syncOutboxAdd(data.outbox, data.ack, { keys: ["bookmarks"], tombstones: { bookmarks: [removeId] } }, now);
                return { set: set, result: { ok: true } };
            }).then(function (result) {
                if (result && result.ok) pageBarUngrant(sender, removeId);
                reply(result);
            });
        });
        return true;
    }

    // Account emails are only ever sent by GET_ACCOUNTS, and not for Incognito tabs.
    if (type === PAGE_BAR_GET_ACCOUNTS) {
        if (sender.tab.incognito) {
            reply({ ok: false, reason: "incognito" });
            return true;
        }
        gated(function (state) {
            return pageBarServiceList().then(function (services) {
                reply({ ok: true, rev: pageBarAccountsRev(state.accounts), accounts: state.accounts, services: services });
            });
        });
        return true;
    }

    if (type === PAGE_BAR_OPEN_ACCOUNT) {
        if (sender.tab.incognito) {
            reply({ ok: false, reason: "incognito" });
            return true;
        }
        var accountWhere = request.where;
        var accountService = request.service;
        if (PAGE_BAR_OPEN_WHERE.indexOf(accountWhere) === -1 || typeof accountService !== "string") {
            refuse();
            return true;
        }
        gated(function (state) {
            var url = "";
            if (accountService === "add") {
                url = ACV_ADD_ACCOUNT_URL;
            } else {
                var svc = null;
                for (var s = 0; s < ACV_SERVICES.length; s++) {
                    if (ACV_SERVICES[s].key === accountService) svc = ACV_SERVICES[s];
                }
                if (!svc || !Number.isInteger(request.index) || request.index < 0 || request.index >= state.accounts.length) {
                    refuse();
                    return;
                }
                if (request.rev !== pageBarAccountsRev(state.accounts)) {
                    reply({ ok: false, reason: "changed" });
                    return;
                }
                // The link is built from the stored email. A url in the request is never read.
                url = acvServiceUrl(state.accounts[request.index].email, svc);
            }
            if (!isSafeNavigationUrl(url) || !pageBarAllowOpen(sender.tab.id, 1)) {
                refuse();
                return;
            }
            pageBarOpenTab(sender, url, accountWhere, pageBarNextIndex(sender), function (ok) {
                if (ok) reply({ ok: true });
                else fail();
            });
        });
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
pageBarAddListener(chrome.tabs && chrome.tabs.onRemoved, pageBarOnTabRemoved);

pageBarAddListener(chrome.tabs && chrome.tabs.onZoomChange, function (info) {
    if (!info || !Number.isInteger(info.tabId)) return;
    pageBarSendToTab(info.tabId, { type: PAGE_BAR_ZOOM, zoom: pageBarCleanZoom(info.newZoomFactor) });
});

pageBarAddListener(chrome.commands && chrome.commands.onCommand, function (command, tab) {
    if (command !== "toggle-page-bar" || !tab || !Number.isInteger(tab.id)) return;
    pageBarSendToTab(tab.id, { type: PAGE_BAR_TOGGLE });
});
