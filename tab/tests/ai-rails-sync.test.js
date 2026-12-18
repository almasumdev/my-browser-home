// Run from the repo root: node tab/tests/ai-rails-sync.test.js
// Review fixes for the AI icons sync: sign-out in another page, the six per side limit, a merge that must not
// overwrite a newer local edit, tombstones that do not expire before they are confirmed, ids from the remote,
// invalid remote records, ids that look like object properties, and the pending-write list.
const fs = require('fs');
const vm = require('vm');

function assert(label, condition) {
    if (!condition) throw new Error(label);
    console.log('PASS ' + label);
}

function clone(value) {
    return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

const DAY = 24 * 60 * 60 * 1000;

function createContext(options) {
    options = options || {};
    const chromeLocal = { shortcuts: [], bookmarks: [], bookmarkFolders: [], customBg: null, aiRails: { left: [], right: [] } };
    const localStorageData = {
        _fbu: JSON.stringify({ uid: 'u1', email: 'u@test.local', token: 'token' }),
        _deleted: '{}',
        _syncDeletedState: JSON.stringify({ shortcuts: {}, bookmarks: {}, bookmarkFolders: {}, aiRails: {} })
    };
    const timeoutQueue = [];
    let nextTimeoutId = 1;
    let uuidCounter = 0;
    const windowListeners = {};
    const remoteWrites = [];
    const remoteCollections = { shortcuts: [], bookmarks: [], bookmarkFolders: [], aiRails: [] };
    const hooks = { afterRead: null, onRemoteList: null };

    const context = {
        console: console,
        URL: URL,
        setTimeout: function (fn, delay) {
            const entry = { id: nextTimeoutId++, fn: fn, delay: delay, cleared: false };
            timeoutQueue.push(entry);
            return entry.id;
        },
        clearTimeout: function (id) {
            for (let i = 0; i < timeoutQueue.length; i++) {
                if (timeoutQueue[i].id === id) timeoutQueue[i].cleared = true;
            }
        },
        setInterval: function () { return 0; },
        fetch: async function () { return { ok: true, status: 200, json: async function () { return { fields: {} }; } }; },
        crypto: { randomUUID: function () { uuidCounter++; return 'uuid-' + uuidCounter; } },
        localStorage: {
            getItem: function (key) { return Object.prototype.hasOwnProperty.call(localStorageData, key) ? localStorageData[key] : null; },
            setItem: function (key, value) { localStorageData[key] = String(value); },
            removeItem: function (key) { delete localStorageData[key]; }
        },
        chrome: {
            storage: { onChanged: { addListener: function () {} } },
            runtime: { sendMessage: function () {}, lastError: null }
        },
        document: { visibilityState: 'visible', addEventListener: function () {}, getElementById: function () { return null; } },
        window: {
            dispatchEvent: function () {},
            addEventListener: function (type, fn) { (windowListeners[type] = windowListeners[type] || []).push(fn); }
        },
        CustomEvent: function CustomEvent(type, init) { this.type = type; this.detail = init && init.detail; },
        // Like chrome.storage: every read is a copy. afterRead lets a test save something right after a read.
        syncGet: async function (key) {
            const value = clone(chromeLocal[key]);
            if (hooks.afterRead) {
                const hook = hooks.afterRead;
                const result = hook(key);
                if (result === 'once') hooks.afterRead = null;
            }
            return value;
        },
        syncGetMany: async function (keys) {
            const out = {};
            keys.forEach(function (k) { if (chromeLocal[k] !== undefined) out[k] = clone(chromeLocal[k]); });
            // afterRead as for syncGet: a save right after the read, once the values were copied.
            keys.forEach(function (k) {
                if (!hooks.afterRead) return;
                const hook = hooks.afterRead;
                if (hook(k) === 'once') hooks.afterRead = null;
            });
            return out;
        },
        syncSetUnlocked: async function (obj) { Object.assign(chromeLocal, clone(obj)); },
        updateSyncUI: function () {}
    };
    vm.createContext(context);
    // storage.js loads before sync-runtime.js so it does not start initSync. Only the three raw storage
    // functions are replaced by in-memory ones afterwards; syncSet stays the real one.
    const rawStorage = { syncGet: context.syncGet, syncGetMany: context.syncGetMany, syncSetUnlocked: context.syncSetUnlocked };
    [
        'tab/sync.js',
        'tab/sync-auth.js',
        'tab/sync-merge.js',
        'tab/storage.js',
        'tab/sync-runtime.js',
        'tab/sync-defer.js',
        'tab/utils.js',
        'tab/ai-rails-store.js'
    ].forEach(function (filePath) {
        vm.runInContext(fs.readFileSync(filePath, 'utf8'), context);
    });
    Object.assign(context, rawStorage);

    context.fbGet = async function (path) {
        if (path === 'users/u1/meta/sync') return { schemaVersion: 2 };
        return null;
    };
    context.fbSet = async function (path, obj) {
        // The real fbSet refuses a path of another account first.
        context.assertSyncAccount(path);
        remoteWrites.push({ path: path, obj: clone(obj) });
        const parts = path.split('/');
        const coll = parts[2];
        if (remoteCollections[coll]) {
            remoteCollections[coll] = remoteCollections[coll].filter(function (d) { return d.id !== obj.id; });
            remoteCollections[coll].push(clone(obj));
        }
    };
    context.fbListCollectionAll = async function (path) {
        if (hooks.onRemoteList) hooks.onRemoteList(path);
        const coll = path.split('/')[2];
        return clone(remoteCollections[coll] || []);
    };
    context.fbToken = async function () { return 'token'; };
    context.currentUser = { uid: 'u1', email: 'u@test.local', token: 'token' };
    context.syncInitialized = true;

    return {
        context: context,
        chromeLocal: chromeLocal,
        localStorageData: localStorageData,
        windowListeners: windowListeners,
        remoteWrites: remoteWrites,
        remoteCollections: remoteCollections,
        hooks: hooks,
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
        tombstones: function (collection) {
            return JSON.parse(localStorageData._syncDeletedState)[collection] || {};
        }
    };
}

function railItem(id, url, extra) {
    return Object.assign({ id: id, url: url, name: id, orderKey: '1024', addedAt: 1000, updatedAt: 1000 }, extra || {});
}

function remoteRail(id, url, side, extra) {
    return Object.assign({ id: id, url: url, name: id, side: side, orderKey: '1024', addedAt: 1000, updatedAt: 1000, deletedAt: null, rev: 1000 }, extra || {});
}

function aiWrites(t) {
    return t.remoteWrites.filter(function (w) { return w.path.indexOf('/aiRails/') !== -1; });
}

(async function run() {
    // --- 1. Signed out in another page ---
    const out = createContext();
    await out.context.addAiRail({ url: 'https://example.com', side: 'left' });
    assert('the new link is dirty and an upload is queued', out.context.isSyncDirty('aiRails'));
    // The user signs out in another tab: the shared sign-in is gone, no event reached this page yet.
    delete out.localStorageData._fbu;
    assert('a page that never heard of the sign-out still reads the shared sign-in', out.context.getSyncId() === null);
    await out.runTimeout(10000);
    assert('nothing is uploaded after the sign-out', out.remoteWrites.length === 0);
    assert('the change stays dirty for the next sign-in', out.context.isSyncDirty('aiRails'));

    const outEvent = createContext();
    delete outEvent.localStorageData._fbu;
    outEvent.windowListeners.storage.forEach(function (fn) { fn({ key: '_fbu' }); });
    assert('the storage event signs this page out at once', outEvent.context.currentUser === null);

    const outMid = createContext();
    await outMid.context.addAiRail({ url: 'https://example.org', side: 'right' });
    outMid.hooks.onRemoteList = function () { delete outMid.localStorageData._fbu; };
    await outMid.context.fbSaveAll();
    assert('signing out while the sync runs uploads nothing', outMid.remoteWrites.length === 0);

    const swapMid = createContext();
    await swapMid.context.addAiRail({ url: 'https://example.net', side: 'left' });
    swapMid.hooks.onRemoteList = function () {
        swapMid.localStorageData._fbu = JSON.stringify({ uid: 'u2', email: 'v@test.local', token: 'token2' });
    };
    await swapMid.context.fbSaveAll();
    assert('another account while the sync runs: nothing goes to the old account', swapMid.remoteWrites.every(function (w) { return w.path.indexOf('users/u1/') !== 0; }));
    let refused = '';
    try { swapMid.context.assertSyncAccount('users/u1/aiRails/x'); } catch (e) { refused = e.message; }
    assert('a write to the other account is refused at the write', refused.indexOf('account changed') !== -1);

    const shortcutOut = createContext();
    shortcutOut.chromeLocal.shortcuts = [{ id: 's1', url: 'https://s1.test/', name: 's1', position: 0, orderKey: '1024', updatedAt: 1000 }];
    shortcutOut.context.markSyncDirty('shortcuts');
    delete shortcutOut.localStorageData._fbu;
    await shortcutOut.context.fbSaveAll();
    assert('shortcuts use the same check', shortcutOut.remoteWrites.length === 0);

    // --- 2. Six per side is for adding and showing, not for storing or syncing ---
    const six = createContext();
    const six6 = [];
    for (let i = 0; i < 6; i++) six6.push(railItem('l' + i, 'https://left' + i + '.example/', { orderKey: String((i + 1) * 1024) }));
    six.chromeLocal.aiRails = { left: six6, right: [] };
    six.remoteCollections.aiRails = [remoteRail('r7', 'https://seventh.example/', 'left', { orderKey: '9999', addedAt: 5000, updatedAt: 5000 })];
    six.context.markSyncDirty('aiRails');
    await six.context.fbSaveAll();
    assert('a seventh item from another computer is kept in storage', six.chromeLocal.aiRails.left.length === 7);
    assert('it is not tombstoned or removed remotely', !six.remoteCollections.aiRails.some(function (d) { return d.deletedAt; }) &&
        six.remoteCollections.aiRails.some(function (d) { return d.id === 'r7' && !d.deletedAt; }));
    assert('all seven are on the remote', six.remoteCollections.aiRails.filter(function (d) { return !d.deletedAt; }).length === 7);
    assert('only six are shown', (await six.context.getAiRails()).left.length === 6 && (await six.context.getAiRailsAll()).left.length === 7);
    let full = '';
    try { await six.context.addAiRail({ url: 'https://eighth.example', side: 'left' }); } catch (e) { full = e.message; }
    assert('the person still cannot add past six', full.indexOf('The left side is full') === 0);
    const moved = await six.context.moveAiRail('l0', 1);
    assert('a change made with seven items keeps all seven', moved === true && six.chromeLocal.aiRails.left.length === 7);

    // --- 3. A merge never overwrites an edit made after it read its snapshot ---
    const stale = createContext();
    stale.chromeLocal.aiRails = { left: [railItem('a1', 'https://a1.example/')], right: [] };
    stale.remoteCollections.aiRails = [remoteRail('b1', 'https://b1.example/', 'right', { updatedAt: 3000, addedAt: 3000 })];
    stale.context.markSyncDirty('aiRails');
    stale.hooks.afterRead = function (key) {
        if (key !== 'aiRails') return null;
        // A quick edit in the panel, right after the merge read aiRails.
        stale.chromeLocal.aiRails = { left: [railItem('a1', 'https://a1.example/'), railItem('a2', 'https://a2.example/', { orderKey: '2048', addedAt: 2000, updatedAt: 2000 })], right: [] };
        return 'once';
    };
    await stale.context.fbSaveAll();
    const staleIds = stale.chromeLocal.aiRails.left.concat(stale.chromeLocal.aiRails.right).map(function (x) { return x.id; }).sort().join(',');
    assert('the edit made during the merge is kept, with the remote item', staleIds === 'a1,a2,b1');
    assert('and it is uploaded', stale.remoteCollections.aiRails.some(function (d) { return d.id === 'a2' && !d.deletedAt; }));

    const staleShortcut = createContext();
    staleShortcut.chromeLocal.shortcuts = [{ id: 's1', url: 'https://s1.test/', name: 's1', position: 0, orderKey: '1024', updatedAt: 1000 }];
    staleShortcut.remoteCollections.shortcuts = [{ id: 's9', url: 'https://s9.test/', name: 's9', orderKey: '4096', updatedAt: 3000, deletedAt: null, rev: 3000 }];
    staleShortcut.context.markSyncDirty('shortcuts');
    staleShortcut.hooks.afterRead = function (key) {
        if (key !== 'shortcuts') return null;
        staleShortcut.chromeLocal.shortcuts = [
            { id: 's1', url: 'https://s1.test/', name: 's1', position: 0, orderKey: '1024', updatedAt: 1000 },
            { id: 's2', url: 'https://s2.test/', name: 's2', position: 1, orderKey: '2048', updatedAt: 2000 }
        ];
        return 'once';
    };
    await staleShortcut.context.fbSaveAll();
    assert('shortcuts get the same protection', staleShortcut.chromeLocal.shortcuts.map(function (x) { return x.id; }).sort().join(',') === 's1,s2,s9');

    // --- 4. A local tombstone lives until a remote write confirmed it ---
    const OLD = Date.now() - 30 * DAY;
    const unconfirmed = createContext();
    const offline = unconfirmed.context.mergeRemoteSyncCollection('aiRails', [], [], { gone: OLD });
    assert('an unconfirmed old tombstone is kept', offline.mergedDeleted.gone === OLD);
    assert('and is written to the remote', unconfirmed.context.getCollectionRemoteWrites('aiRails', [], offline.mergedDeleted, []).tombstones.length === 1);
    const confirmed = unconfirmed.context.mergeRemoteSyncCollection('aiRails', [], [{ id: 'gone', deletedAt: OLD, rev: OLD }], { gone: OLD });
    assert('a confirmed old tombstone is pruned', confirmed.mergedDeleted.gone === undefined);
    const newer = unconfirmed.context.mergeRemoteSyncCollection('aiRails', [], [{ id: 'gone', deletedAt: OLD - DAY, rev: OLD - DAY }], { gone: OLD });
    assert('an older remote tombstone does not confirm a newer local one', newer.mergedDeleted.gone === OLD);
    const resurrect = unconfirmed.context.mergeRemoteSyncCollection('aiRails', [], [remoteRail('gone', 'https://back.example/', 'left')], { gone: OLD });
    assert('an offline delete does not come back from the remote', resurrect.mergedItems.length === 0);

    // --- 5. Remote ids that could leave the collection ---
    const ids = createContext();
    const badDocs = [
        { id: '../settings/main', deletedAt: Date.now() - 1000, rev: 1 },
        { id: 'a/b', deletedAt: Date.now() - 1000, rev: 1 },
        { id: '__abc__', deletedAt: Date.now() - 1000, rev: 1 },
        { id: '..', deletedAt: Date.now() - 1000, rev: 1 },
        { id: 'good-id', deletedAt: Date.now() - 1000, rev: 1 },
        remoteRail('x/y', 'https://slash.example/', 'left')
    ];
    const idState = ids.context.mergeRemoteSyncCollection('aiRails', [], badDocs, {});
    assert('only the clean tombstone id is used', Object.keys(idState.mergedDeleted).join(',') === 'good-id');
    assert('an item with a bad id is ignored', idState.mergedItems.length === 0);
    const idWrites = ids.context.getCollectionRemoteWrites('aiRails', [], { '../x': 5, 'good-id': 5 }, []);
    assert('no write is made for a bad id', idWrites.tombstones.length === 1 && idWrites.tombstones[0].id === 'good-id');
    ids.context.fetch = async function () {
        return {
            ok: true, status: 200,
            json: async function () {
                return {
                    documents: [
                        { name: 'projects/p/databases/(default)/documents/users/u1/aiRails/fine', fields: { id: { stringValue: 'fine' }, deletedAt: { doubleValue: 5 } } },
                        { name: 'projects/p/databases/(default)/documents/users/u1/aiRails/real', fields: { id: { stringValue: 'other' }, deletedAt: { doubleValue: 5 } } },
                        { name: 'projects/p/databases/(default)/documents/users/u1/aiRails/bare', fields: { deletedAt: { doubleValue: 5 } } }
                    ]
                };
            }
        };
    };
    const listed = await ids.context.fbListCollection('users/u1/aiRails');
    assert('a document whose id differs from its path id is dropped', listed.documents.map(function (d) { return d.id; }).join(',') === 'fine,bare');

    // --- 8. A newer invalid remote record does not beat a valid local one ---
    const inv = createContext();
    const localValid = inv.context.sanitizeAiRailsAll({ left: [railItem('k1', 'https://good.example/', { updatedAt: 1000 })] });
    const invState = inv.context.mergeRemoteSyncCollection('aiRails', inv.context.aiRailsToSyncItems(localValid),
        [remoteRail('k1', 'https://', 'left', { updatedAt: 9999 })], {});
    const invBack = inv.context.aiRailsFromSyncItems(invState.mergedItems).rails;
    assert('the valid local link stays', invBack.left.length === 1 && invBack.left[0].url === 'https://good.example/');

    // --- 9. Ids and hosts that look like object properties ---
    const proto = createContext();
    let protoThrew = '';
    let protoRails = null;
    try {
        protoRails = proto.context.sanitizeAiRailsAll({ left: [railItem('p1', 'https://constructor/'), railItem('toString', 'https://valueof/', { orderKey: '2048' })] });
    } catch (e) { protoThrew = e.message; }
    assert('a link to a host named constructor is an ordinary link', protoThrew === '' && protoRails.left.length === 2);
    const protoMerge = proto.context.mergeRemoteSyncCollection('aiRails',
        proto.context.aiRailsToSyncItems(protoRails),
        [{ id: 'hasOwnProperty', deletedAt: Date.now() - 1000, rev: 1 }, remoteRail('constructor', 'https://third.example/', 'right')],
        { toString: Date.now() - 500 });
    const protoBack = proto.context.aiRailsFromSyncItems(protoMerge.mergedItems).rails;
    assert('a tombstone with the id hasOwnProperty does not stop the merge', Object.keys(protoMerge.mergedDeleted).indexOf('hasOwnProperty') !== -1);
    assert('a tombstone with the id toString removes that item only', protoBack.left.length === 1 && protoBack.left[0].id === 'p1');
    assert('an item with the id constructor is kept', protoBack.right.length === 1 && protoBack.right[0].id === 'constructor');
    proto.localStorageData._syncDeletedState = JSON.stringify({ shortcuts: {}, bookmarks: {}, bookmarkFolders: {}, aiRails: { hasOwnProperty: 5 } });
    assert('a stored tombstone with that id is read', proto.context.getDeletedSyncTombstones('aiRails').hasOwnProperty === 5);
    assert('other ids are not tombstoned by inheritance', proto.context.isSyncIdTombstoned('aiRails', 'constructor') === false);
    proto.context.markSyncDirty('aiRails');
    proto.chromeLocal.aiRails = { left: [railItem('p1', 'https://constructor/')], right: [] };
    proto.remoteCollections.aiRails = [{ id: 'hasOwnProperty', deletedAt: Date.now() - 1000, rev: 1 }];
    await proto.context.fbSaveAll();
    assert('a full sync with such tombstone ids finishes', proto.chromeLocal.aiRails.left.length === 1);

    // --- 18. Reserved ids ---
    const res = createContext();
    assert('a reserved id is refused', res.context.aiRailsCleanId('__abc__') === '' && res.context.aiRailsCleanId('__abc') === '__abc' && res.context.aiRailsCleanId('..') === '');
    assert('an item with a reserved id is dropped', res.context.sanitizeAiRailsAll({ left: [railItem('__x__', 'https://x.example/')] }).left.length === 0);
    const addedReserved = res.context.aiRailsWithAdded({ left: [], right: [] }, { url: 'https://y.example', side: 'left' }, 5000, '__id__');
    assert('adding with a reserved id makes a fresh one', addedReserved.item.id !== '__id__' && res.context.aiRailsCleanId(addedReserved.item.id) === addedReserved.item.id);

    // --- 17. The pending-write list ---
    const pend = {
        console: console, URL: URL, Date: Date,
        localStorage: { getItem: function () { return null; }, setItem: function () {}, removeItem: function () {} },
        window: { dispatchEvent: function () {}, addEventListener: function () {} },
        document: { getElementById: function () { return null; }, addEventListener: function () {} },
        CustomEvent: function CustomEvent() {},
        setTimeout: function () { return 0; }, clearTimeout: function () {},
        crypto: { randomUUID: function () { return 'u'; } }
    };
    let onChanged = null;
    const stored = {};
    pend.chrome = {
        storage: {
            onChanged: { addListener: function (fn) { onChanged = fn; } },
            local: {
                get: function (key, cb) { const r = {}; if (stored[key] !== undefined) r[key] = stored[key]; cb(r); },
                set: function (obj, cb) { Object.assign(stored, obj); cb(); }
            }
        },
        runtime: { sendMessage: function () {}, lastError: null }
    };
    vm.createContext(pend);
    ['tab/sync.js', 'tab/sync-auth.js', 'tab/sync-merge.js', 'tab/sync-runtime.js', 'tab/storage.js'].forEach(function (f) {
        vm.runInContext(fs.readFileSync(f, 'utf8'), pend);
    });
    const value = { left: [railItem('p1', 'https://p1.example/')], right: [] };
    await pend.syncSet({ aiRails: value });
    assert('a write is noted', vm.runInContext('pendingLocalSyncWrites.aiRails.length', pend) === 1);
    onChanged({ aiRails: { oldValue: null, newValue: value } }, 'local');
    assert('the change event for aiRails uses the note up', vm.runInContext('pendingLocalSyncWrites.aiRails', pend) === undefined);
    vm.runInContext('pendingLocalSyncWrites.aiRails = [{ valueHash: "old", expiresAt: 1 }]', pend);
    await pend.syncSet({ aiRails: value });
    assert('expired notes are dropped on the next write', vm.runInContext('pendingLocalSyncWrites.aiRails.length', pend) === 1);

    console.log('ai-rails-sync tests passed');
})().catch(function (error) {
    console.error('FAIL ' + (error && error.message ? error.message : error));
    if (error && error.stack) console.error(error.stack);
    process.exit(1);
});
