// Shared test harness for sync-isolation.test.js and sync-preconditions.test.js (not a test itself: ci.mjs
// runs only *.test.js files). One "shared" object is the browser (chrome.storage.local, localStorage, the
// remote, the Web Locks), and each createPage() is one extension page with its own copy of the sync code.
const fs = require('fs');
const vm = require('vm');

function assert(label, condition) {
    if (!condition) throw new Error(label);
    console.log('PASS ' + label);
}

function clone(value) {
    return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

function createShared() {
    // Like Web Locks: one queue per name, so mct-sync and mct-local can be held together (nested) but each name
    // by one holder at a time. A nested request for a name the caller already holds hangs.
    const tails = {};
    const locks = {
        byName: {},
        stats: function (name) {
            if (!locks.byName[name]) locks.byName[name] = { requests: 0, active: 0, maxActive: 0 };
            return locks.byName[name];
        },
        request: function (name, cb) {
            const stat = locks.stats(name);
            stat.requests++;
            const run = (tails[name] || Promise.resolve()).then(async function () {
                stat.active++;
                stat.maxActive = Math.max(stat.maxActive, stat.active);
                try { return await cb(); } finally { stat.active--; }
            });
            tails[name] = run.catch(function () {});
            return run;
        }
    };
    return {
        locks: locks,
        uuid: 0,
        chromeLocal: { shortcuts: [], bookmarks: [], bookmarkFolders: [], customBg: null, aiRails: { left: [], right: [] } },
        localStorageData: {
            _fbu: JSON.stringify({ uid: 'u1', email: 'u1@test.local', token: 'token', gen: 'g1' }),
            _deleted: '{}',
            _syncDeletedState: JSON.stringify({ shortcuts: {}, bookmarks: {}, bookmarkFolders: {}, aiRails: {} })
        },
        remoteWrites: [],
        // Remote documents per uid: remoteByUid.u1.shortcuts = [doc, ...]. remoteCollections is the one of u1 and u2.
        remoteByUid: {
            u1: { shortcuts: [], bookmarks: [], bookmarkFolders: [], aiRails: [] },
            u2: { shortcuts: [], bookmarks: [], bookmarkFolders: [], aiRails: [] }
        },
        get remoteCollections() { return this.remoteByUid.u1; }
    };
}

// options.realRemote: leave the real fbGet, fbSet, fbListCollection(All) in place (the page then talks to
// hooks.fetch). Otherwise they are replaced by in-memory versions over shared.remoteByUid.
// options.realStorage: leave the real syncGet, syncGetMany and syncSetUnlocked in place. They then use the
// chrome.storage.local of this harness (over shared.chromeLocal), where shared.failGet(keys) and
// shared.failSet(obj) can return true to make one call fail with chrome.runtime.lastError. shared.failLocalSet(key)
// can return true to make a localStorage.setItem throw.
function createPage(shared, options) {
    options = options || {};
    const timeoutQueue = [];
    let nextTimeoutId = 1;
    const windowListeners = {};
    const dispatched = [];
    const bubbles = [];
    const hooks = { afterReadMany: null, beforeSet: null, afterSet: null, fetch: null, onList: null };
    const changedListeners = [];
    let lastError = null;
    function storageCall(failed, work, cb) {
        // chrome.runtime.lastError is only set while the callback runs.
        if (failed) {
            lastError = { message: 'storage failed' };
            try { cb(work(true)); } finally { lastError = null; }
            return;
        }
        cb(work(false));
    }

    const context = {
        console: console,
        URL: URL,
        setTimeout: function (fn, delay) {
            const entry = { id: nextTimeoutId++, fn: fn, delay: delay, cleared: false };
            timeoutQueue.push(entry);
            return entry.id;
        },
        clearTimeout: function (id) {
            for (let i = 0; i < timeoutQueue.length; i++) if (timeoutQueue[i].id === id) timeoutQueue[i].cleared = true;
        },
        setInterval: function () { return 0; },
        fetch: function (url, init) {
            if (hooks.fetch) return hooks.fetch(url, init);
            return Promise.resolve({ ok: true, status: 200, json: async function () { return { fields: {} }; } });
        },
        crypto: { randomUUID: function () { shared.uuid++; return 'uuid-' + shared.uuid; } },
        localStorage: {
            getItem: function (key) { return Object.prototype.hasOwnProperty.call(shared.localStorageData, key) ? shared.localStorageData[key] : null; },
            setItem: function (key, value) {
                if (shared.failLocalSet && shared.failLocalSet(key)) throw new Error('localStorage is full');
                shared.localStorageData[key] = String(value);
            },
            removeItem: function (key) { delete shared.localStorageData[key]; }
        },
        chrome: {
            storage: {
                onChanged: { addListener: function (fn) { changedListeners.push(fn); } },
                local: {
                    get: function (keys, cb) {
                        const list = Array.isArray(keys) ? keys : [keys];
                        storageCall(shared.failGet && shared.failGet(list), function (failed) {
                            const result = {};
                            if (!failed) list.forEach(function (k) { if (shared.chromeLocal[k] !== undefined) result[k] = clone(shared.chromeLocal[k]); });
                            return result;
                        }, cb);
                    },
                    set: function (obj, cb) {
                        storageCall(shared.failSet && shared.failSet(obj), function (failed) {
                            if (!failed) Object.assign(shared.chromeLocal, clone(obj));
                        }, function () { if (cb) cb(); });
                    }
                }
            },
            runtime: { sendMessage: function () {}, get lastError() { return lastError; } }
        },
        document: { visibilityState: 'visible', addEventListener: function () {}, getElementById: function () { return null; } },
        window: {
            dispatchEvent: function (event) { dispatched.push(event); },
            addEventListener: function (type, fn) { (windowListeners[type] = windowListeners[type] || []).push(fn); }
        },
        CustomEvent: function CustomEvent(type, init) { this.type = type; this.detail = init && init.detail; },
        navigator: { locks: shared.locks },
        syncGet: async function (key) { return clone(shared.chromeLocal[key]); },
        syncGetMany: async function (keys) {
            const out = {};
            keys.forEach(function (k) { if (shared.chromeLocal[k] !== undefined) out[k] = clone(shared.chromeLocal[k]); });
            if (hooks.afterReadMany) hooks.afterReadMany(keys);
            return out;
        },
        syncSetUnlocked: async function (obj) { Object.assign(shared.chromeLocal, clone(obj)); },
        updateSyncUI: function () {},
        showSyncBubble: function (text, kind) { bubbles.push({ text: text, kind: kind }); }
    };
    vm.createContext(context);
    // storage.js loads before sync-runtime.js so it does not start initSync. It brings the real syncSet and
    // mutateSyncData; only the three raw storage functions are replaced by in-memory ones afterwards.
    const rawStorage = { syncGet: context.syncGet, syncGetMany: context.syncGetMany, syncSetUnlocked: context.syncSetUnlocked };
    [
        'tab/sync.js', 'tab/sync-outbox.js', 'tab/sync-auth.js', 'tab/sync-merge.js', 'tab/storage.js', 'tab/sync-runtime.js',
        'tab/sync-defer.js', 'tab/utils.js', 'tab/ai-rails-store.js', 'tab/bookmarks-store.js', 'tab/shortcuts-store.js'
    ].forEach(function (filePath) {
        vm.runInContext(fs.readFileSync(filePath, 'utf8'), context);
    });
    if (!options.realStorage) Object.assign(context, rawStorage);

    if (!options.realRemote) {
        context.fbGet = async function (path) {
            if (/^users\/[^\/]+\/meta\/sync$/.test(path)) return { schemaVersion: 2 };
            return null;
        };
        context.fbSet = async function (path, obj, retry, opts) {
            context.assertSyncAccount(path);
            if (hooks.beforeSet) await hooks.beforeSet(path, obj, opts);
            shared.remoteWrites.push({ path: path, obj: clone(obj), opts: opts });
            const parts = path.split('/');
            const bucket = shared.remoteByUid[parts[1]];
            if (bucket && bucket[parts[2]]) {
                bucket[parts[2]] = bucket[parts[2]].filter(function (d) { return d.id !== obj.id; });
                bucket[parts[2]].push(clone(obj));
            }
            if (hooks.afterSet) hooks.afterSet(path, obj);
        };
        context.fbListCollectionAll = async function (path) {
            const parts = path.split('/');
            if (hooks.onList) hooks.onList(path);
            const bucket = shared.remoteByUid[parts[1]] || {};
            return clone(bucket[parts[2]] || []);
        };
        context.fbToken = async function () { return 'token'; };
    }
    context.currentUser = JSON.parse(shared.localStorageData._fbu || 'null');
    context.syncInitialized = true;

    return {
        context: context,
        hooks: hooks,
        dispatched: dispatched,
        bubbles: bubbles,
        // Fires chrome.storage.onChanged for this page, as the browser does after a write by another page.
        storageChanged: function (changes) { changedListeners.forEach(function (fn) { fn(changes, 'local'); }); },
        windowListeners: windowListeners,
        runTimeout: async function (delay) {
            for (let i = 0; i < timeoutQueue.length; i++) {
                if (!timeoutQueue[i].cleared && timeoutQueue[i].delay === delay) {
                    const entry = timeoutQueue.splice(i, 1)[0];
                    await entry.fn();
                    return true;
                }
            }
            return false;
        },
        hasTimeout: function (delay) {
            return timeoutQueue.some(function (e) { return !e.cleared && e.delay === delay; });
        }
    };
}

function shortcut(id, extra) {
    return Object.assign({ id: id, url: 'https://' + id + '.test/', name: id, position: 0, orderKey: '1024', updatedAt: 1000 }, extra || {});
}

function remoteShortcut(id, extra) {
    return Object.assign({ id: id, url: 'https://' + id + '.test/', name: id, orderKey: '1024', updatedAt: 1000, deletedAt: null, rev: 1000 }, extra || {});
}

function signInAs(shared, uid, gen) {
    shared.localStorageData._fbu = JSON.stringify({ uid: uid, email: uid + '@test.local', token: 'token-' + uid, refreshToken: 'r-' + uid, gen: gen });
}

// Adds one shortcut the way a store does it: read, change, write under the local data lock.
function addShortcutThroughLock(page, item) {
    return page.context.mutateSyncData(['shortcuts'], function (got) {
        const list = got.shortcuts || [];
        list.push(item);
        return { set: { shortcuts: list }, dirty: ['shortcuts'], result: item.id };
    });
}

module.exports = {
    assert: assert, clone: clone, sleep: sleep, createShared: createShared, createPage: createPage,
    shortcut: shortcut, remoteShortcut: remoteShortcut, signInAs: signInAs, addShortcutThroughLock: addShortcutThroughLock
};
