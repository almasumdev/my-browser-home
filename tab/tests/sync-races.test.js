// Run from the repo root: node tab/tests/sync-races.test.js
// Second review of the sync fixes: a token refresh that ends after a sign-out, an account switch while a merge
// is being written, two extension pages merging and pushing at once (one Web Lock), a panel that follows a later
// sign-in, Undo beside hidden AI tools, the panel count and duplicate check, remote timestamps that cannot be
// trusted, unsafe ids in the legacy migration, folder ids like "constructor", and shortcuts without an id.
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

// State shared by every "page" of one test: the storage, the sign-in in localStorage and the remote.
function createShared(options) {
    options = options || {};
    // Like Web Locks: one queue per lock name, so mct-sync and mct-local can be held together (nested) but
    // each name is held by one holder at a time. A nested request for a name already held by the caller hangs.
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
        useLocks: options.locks !== false,
        locks: locks,
        uuid: 0,
        chromeLocal: { shortcuts: [], bookmarks: [], bookmarkFolders: [], customBg: null, aiRails: { left: [], right: [] } },
        localStorageData: {
            _fbu: JSON.stringify({ uid: 'u1', email: 'u@test.local', token: 'token', gen: 'g1' }),
            _deleted: '{}',
            _syncDeletedState: JSON.stringify({ shortcuts: {}, bookmarks: {}, bookmarkFolders: {}, aiRails: {} })
        },
        remoteWrites: [],
        remoteCollections: { shortcuts: [], bookmarks: [], bookmarkFolders: [], aiRails: [] }
    };
}

function createPage(shared) {
    const timeoutQueue = [];
    let nextTimeoutId = 1;
    const windowListeners = {};
    const hooks = { afterReadMany: null, beforeSet: null, afterSet: null, fetch: null };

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
            setItem: function (key, value) { shared.localStorageData[key] = String(value); },
            removeItem: function (key) { delete shared.localStorageData[key]; }
        },
        chrome: { storage: { onChanged: { addListener: function () {} } }, runtime: { sendMessage: function () {}, lastError: null } },
        document: { visibilityState: 'visible', addEventListener: function () {}, getElementById: function () { return null; } },
        window: {
            dispatchEvent: function () {},
            addEventListener: function (type, fn) { (windowListeners[type] = windowListeners[type] || []).push(fn); }
        },
        CustomEvent: function CustomEvent(type, init) { this.type = type; this.detail = init && init.detail; },
        syncGet: async function (key) { return clone(shared.chromeLocal[key]); },
        syncGetMany: async function (keys) {
            const out = {};
            keys.forEach(function (k) { if (shared.chromeLocal[k] !== undefined) out[k] = clone(shared.chromeLocal[k]); });
            if (hooks.afterReadMany) hooks.afterReadMany(keys);
            return out;
        },
        syncSetUnlocked: async function (obj) { Object.assign(shared.chromeLocal, clone(obj)); },
        updateSyncUI: function () {}
    };
    if (shared.useLocks) context.navigator = { locks: shared.locks };
    vm.createContext(context);
    // storage.js loads before sync-runtime.js so it does not start initSync. It brings the real syncSet and
    // mutateSyncData; only the three raw storage functions are replaced by in-memory ones afterwards.
    const rawStorage = { syncGet: context.syncGet, syncGetMany: context.syncGetMany, syncSetUnlocked: context.syncSetUnlocked };
    [
        'tab/sync.js', 'tab/sync-auth.js', 'tab/sync-merge.js', 'tab/storage.js', 'tab/sync-runtime.js',
        'tab/sync-defer.js', 'tab/utils.js', 'tab/ai-rails-store.js'
    ].forEach(function (filePath) {
        vm.runInContext(fs.readFileSync(filePath, 'utf8'), context);
    });
    Object.assign(context, rawStorage);

    context.fbGet = async function (path) {
        if (path === 'users/u1/meta/sync' || path === 'users/u2/meta/sync') return { schemaVersion: 2 };
        return null;
    };
    context.fbSet = async function (path, obj) {
        context.assertSyncAccount(path);
        if (hooks.beforeSet) await hooks.beforeSet(path, obj);
        shared.remoteWrites.push({ path: path, obj: clone(obj) });
        const coll = path.split('/')[2];
        if (shared.remoteCollections[coll]) {
            shared.remoteCollections[coll] = shared.remoteCollections[coll].filter(function (d) { return d.id !== obj.id; });
            shared.remoteCollections[coll].push(clone(obj));
        }
        if (hooks.afterSet) hooks.afterSet(path, obj);
    };
    context.fbListCollectionAll = async function (path) {
        const coll = path.split('/')[2];
        return clone(shared.remoteCollections[coll] || []);
    };
    context.fbToken = async function () { return 'token'; };
    context.currentUser = JSON.parse(shared.localStorageData._fbu || 'null');
    context.syncInitialized = true;

    return {
        context: context,
        hooks: hooks,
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

function railItem(id, url, extra) {
    return Object.assign({ id: id, url: url, name: id, orderKey: '1024', addedAt: 1000, updatedAt: 1000 }, extra || {});
}

function remoteRail(id, url, side, extra) {
    return Object.assign({ id: id, url: url, name: id, side: side, orderKey: '1024', addedAt: 1000, updatedAt: 1000, deletedAt: null, rev: 1000 }, extra || {});
}

function shortcut(id, extra) {
    return Object.assign({ id: id, url: 'https://' + id + '.test/', name: id, position: 0, orderKey: '1024', updatedAt: 1000 }, extra || {});
}

function signInAs(shared, uid, gen) {
    shared.localStorageData._fbu = JSON.stringify({ uid: uid, email: uid + '@test.local', token: 'token-' + uid, refreshToken: 'r-' + uid, gen: gen });
}

(async function run() {
    // --- A. A token refresh that ends after a sign-out ---
    {
        const shared = createShared();
        signInAs(shared, 'u1', 'g1');
        const page = createPage(shared);
        let release = null;
        page.hooks.fetch = function () {
            return new Promise(function (resolve) {
                release = function () { resolve({ ok: true, status: 200, json: async function () { return { id_token: 'fresh', refresh_token: 'r2' }; } }); };
            });
        };
        const pending = page.context.refreshToken();
        delete shared.localStorageData._fbu; // signed out in another tab
        release();
        let refused = '';
        try { await pending; } catch (e) { refused = e.message; }
        assert('a refresh that ends after a sign-out is refused', refused.indexOf('account changed') !== -1);
        assert('the old account is not written back', shared.localStorageData._fbu === undefined);
        assert('and this page is signed out', page.context.getSyncId() === null);
        page.context.markSyncDirty('aiRails');
        await page.context.addAiRail({ url: 'https://example.com', side: 'left' });
        await page.runTimeout(10000);
        assert('nothing is uploaded to the old account afterwards', shared.remoteWrites.length === 0);

        // Signed out and in again as the same account while the refresh ran: another session.
        const again = createShared();
        signInAs(again, 'u1', 'g1');
        const page2 = createPage(again);
        page2.hooks.fetch = function () {
            return new Promise(function (resolve) {
                release = function () { resolve({ ok: true, status: 200, json: async function () { return { id_token: 'stale-result', refresh_token: 'rX' }; } }); };
            });
        };
        const pending2 = page2.context.refreshToken();
        signInAs(again, 'u1', 'g2');
        release();
        let refused2 = '';
        try { await pending2; } catch (e) { refused2 = e.message; }
        const kept = JSON.parse(again.localStorageData._fbu);
        assert('a refresh from the earlier session of the same account is dropped', refused2.indexOf('account changed') !== -1 && kept.token === 'token-u1' && kept.gen === 'g2');

        // The normal case still works.
        const ok = createShared();
        signInAs(ok, 'u1', 'g1');
        const page3 = createPage(ok);
        page3.hooks.fetch = async function () { return { ok: true, status: 200, json: async function () { return { id_token: 'fresh', refresh_token: 'r2' }; } }; };
        const token = await page3.context.refreshToken();
        const saved = JSON.parse(ok.localStorageData._fbu);
        assert('a normal refresh stores the new token and keeps the session id', token === 'fresh' && saved.token === 'fresh' && saved.refreshToken === 'r2' && saved.gen === 'g1' && saved.uid === 'u1');
    }

    // --- B. An account switch while a merge is being written ---
    {
        const shared = createShared();
        shared.remoteCollections.aiRails = [remoteRail('r1', 'https://remote.example/', 'left', { updatedAt: 3000, addedAt: 3000 })];
        const page = createPage(shared);
        page.context.markSyncDirty('aiRails');
        // The final read before the local write is the one that reads all five keys.
        page.hooks.afterReadMany = function (keys) {
            if (keys.indexOf('aiRails') !== -1) {
                page.hooks.afterReadMany = null;
                signInAs(shared, 'u2', 'g9');
            }
        };
        await page.context.fbSaveAll();
        assert('account A data is not written to the local storage after the switch', shared.chromeLocal.aiRails.left.length === 0);
        assert('nothing is uploaded after the switch', shared.remoteWrites.length === 0);
        assert('the dirty flag stays', page.context.isSyncDirty('aiRails'));

        // Same account, new session id.
        const sameUid = createShared();
        sameUid.remoteCollections.aiRails = [remoteRail('r1', 'https://remote.example/', 'left', { updatedAt: 3000, addedAt: 3000 })];
        const page2 = createPage(sameUid);
        page2.hooks.afterReadMany = function (keys) {
            if (keys.indexOf('aiRails') !== -1) {
                page2.hooks.afterReadMany = null;
                signInAs(sameUid, 'u1', 'g2');
            }
        };
        await page2.context.fbSaveAll();
        assert('a new sign-in of the same account also aborts the commit', sameUid.chromeLocal.aiRails.left.length === 0 && sameUid.remoteWrites.length === 0);

        // Between two batches of remote writes.
        const batch = createShared();
        const many = [];
        for (let i = 0; i < 45; i++) many.push(shortcut('s' + i, { position: i, orderKey: String((i + 1) * 1024) }));
        batch.chromeLocal.shortcuts = many;
        const page3 = createPage(batch);
        page3.context.markSyncDirty('shortcuts');
        page3.hooks.afterSet = function () {
            if (batch.remoteWrites.length === 20) signInAs(batch, 'u2', 'g2');
        };
        await page3.context.fbSaveAll();
        assert('the account is checked before every batch of remote writes', batch.remoteWrites.length === 20 && batch.remoteWrites.every(function (w) { return w.path.indexOf('users/u1/') === 0; }));
        assert('an unfinished push keeps the dirty flag', page3.context.isSyncDirty('shortcuts'));
    }

    // --- C. Two pages push at once: one lock, the newer edit is not overwritten ---
    async function twoPages(useLocks) {
        const shared = createShared({ locks: useLocks });
        shared.chromeLocal.aiRails = { left: [railItem('x', 'https://x.example/', { name: 'old', updatedAt: 1000 })], right: [] };
        shared.remoteCollections.aiRails = [];
        const first = createPage(shared);
        const second = createPage(shared);
        first.context.markSyncDirty('aiRails');
        // The first push is slow: its remote write waits for the gate.
        let open = null;
        const gate = new Promise(function (resolve) { open = resolve; });
        first.hooks.beforeSet = function (path) { return path.indexOf('/aiRails/') !== -1 ? gate : null; };
        const pushOld = first.context.fbSaveAll();
        await new Promise(function (resolve) { setTimeout(resolve, 20); });
        // The person edits in the other page, then that page pushes.
        await second.context.updateAiRail('x', { name: 'new', url: 'https://x.example/' });
        const pushNew = second.context.fbSaveAll();
        await new Promise(function (resolve) { setTimeout(resolve, 20); });
        open();
        await Promise.all([pushOld, pushNew]);
        const remote = shared.remoteCollections.aiRails.filter(function (d) { return d.id === 'x'; })[0];
        return { shared: shared, first: first, second: second, remoteName: remote && remote.name };
    }
    {
        const withLock = await twoPages(true);
        assert('with the lock the newer edit is the one on the remote', withLock.remoteName === 'new');
        assert('the lock was taken by both pushes, one at a time', withLock.shared.locks.stats('mct-sync').requests >= 2 && withLock.shared.locks.stats('mct-sync').maxActive === 1);
        assert('and the local value is the new one', withLock.shared.chromeLocal.aiRails.left[0].name === 'new');
        assert('nothing is left dirty after both pushes', !withLock.second.context.isSyncDirty('aiRails'));

        const noLock = await twoPages(false);
        assert('without the lock the older push would land last (the race this test guards)', noLock.remoteName === 'old');
    }

    // --- D. Dirty flags: only for the value that was pushed ---
    {
        const shared = createShared();
        shared.chromeLocal.aiRails = { left: [railItem('a', 'https://a.example/')], right: [] };
        shared.chromeLocal.shortcuts = [shortcut('s1')];
        const page = createPage(shared);
        page.context.markSyncDirty('aiRails');
        page.context.markSyncDirty('shortcuts');
        let open = null;
        const gate = new Promise(function (resolve) { open = resolve; });
        page.hooks.beforeSet = function () { return gate; };
        const push = page.context.fbSaveAll();
        await new Promise(function (resolve) { setTimeout(resolve, 20); });
        // Another page saves the AI tools while the push waits (its dirty mark is not newer than the sync start).
        shared.chromeLocal.aiRails = { left: [railItem('a', 'https://a.example/'), railItem('b', 'https://b.example/', { orderKey: '2048' })], right: [] };
        open();
        await push;
        assert('a key that changed during the push stays dirty', page.context.isSyncDirty('aiRails'));
        assert('a key that did not change is cleared', !page.context.isSyncDirty('shortcuts'));
        assert('the changed value is untouched', shared.chromeLocal.aiRails.left.length === 2);
        await page.context.fbSaveAll();
        assert('the next push uploads it and clears the flag', shared.remoteCollections.aiRails.some(function (d) { return d.id === 'b'; }) && !page.context.isSyncDirty('aiRails'));
    }

    // --- E. A panel that is signed out follows a later sign-in ---
    {
        const shared = createShared();
        const panel = createPage(shared);
        delete shared.localStorageData._fbu;
        panel.windowListeners.storage.forEach(function (fn) { fn({ key: '_fbu' }); });
        assert('the panel follows the sign-out', panel.context.currentUser === null);
        signInAs(shared, 'u1', 'g5');
        panel.windowListeners.storage.forEach(function (fn) { fn({ key: '_fbu' }); });
        assert('the panel picks up the new sign-in', panel.context.currentUser && panel.context.currentUser.uid === 'u1' && panel.context.getSyncId() === 'u1');
        await panel.context.addAiRail({ url: 'https://example.org', side: 'right' });
        assert('a change made there is queued for upload', panel.hasTimeout(10000));
        await panel.runTimeout(10000);
        assert('and is uploaded', shared.remoteWrites.some(function (w) { return w.path.indexOf('users/u1/aiRails/') === 0; }));

        // Without a storage event: the next read of the sign-in is enough.
        const lazy = createPage(shared);
        delete shared.localStorageData._fbu;
        lazy.context.getSyncId();
        signInAs(shared, 'u2', 'g6');
        assert('the next read of the sign-in is enough, no event needed', lazy.context.getSyncId() === 'u2');
        // A sign-in that was there before this page started.
        const late = createPage(shared);
        late.context.currentUser = null;
        assert('a stored sign-in with an empty page copy counts as signed in', late.context.getSyncId() === 'u2');
    }

    // --- F. Undo beside hidden items ---
    {
        const shared = createShared();
        const seven = [];
        for (let i = 0; i < 7; i++) seven.push(railItem('l' + i, 'https://left' + i + '.example/', { orderKey: String((i + 1) * 1024) }));
        shared.chromeLocal.aiRails = { left: seven, right: [] };
        const page = createPage(shared);
        const handle = await page.context.softDeleteAiRail('l2');
        assert('seven stored, the removal leaves six', shared.chromeLocal.aiRails.left.length === 6);
        const undone = await handle.undo();
        assert('Undo works although hidden items exist', undone === true && shared.chromeLocal.aiRails.left.length === 7);
        assert('the item is back at its place', shared.chromeLocal.aiRails.left[2].id === 'l2');
        assert('Undo is a fresh edit: it is dirty and nothing is tombstoned', page.context.isSyncDirty('aiRails') && Object.keys(JSON.parse(shared.localStorageData._syncDeletedState).aiRails).length === 0);

        // A refused Undo does not drop the deletion.
        const refusedShared = createShared();
        refusedShared.chromeLocal.aiRails = { left: [railItem('k1', 'https://k1.example/')], right: [] };
        const rp = createPage(refusedShared);
        const h2 = await rp.context.softDeleteAiRail('k1');
        await rp.context.addAiRail({ url: 'https://k1.example/', side: 'right' }); // the site is added again
        const back = await h2.undo();
        assert('Undo is refused when the site was added again', back === false);
        assert('the handle is not used up by the refusal', h2.isDone() === false && rp.hasTimeout(5000));
        await rp.runTimeout(5000);
        assert('the deletion commits after the usual time', h2.isDone() === true && typeof JSON.parse(refusedShared.localStorageData._syncDeletedState).aiRails.k1 === 'number');
    }

    // --- G. Hidden items: duplicates, count and the removal guidance ---
    {
        const shared = createShared();
        const seven = [];
        for (let i = 0; i < 6; i++) seven.push(railItem('l' + i, 'https://left' + i + '.example/', { orderKey: String((i + 1) * 1024) }));
        seven.push(railItem('chat', 'https://chatgpt.com/', { orderKey: '9000' }));
        shared.chromeLocal.aiRails = { left: seven, right: [] };
        const page = createPage(shared);
        const all = await page.context.getAiRailsAll();
        const shown = await page.context.getAiRails();
        assert('the hidden ChatGPT counts as added', !!page.context.aiRailsFindHost(all, 'https://chatgpt.com/', null) && !page.context.aiRailsFindHost(shown, 'https://chatgpt.com/', null));
        let err = '';
        try { await page.context.addAiRail({ url: 'https://chatgpt.com/', side: 'right' }); } catch (e) { err = e.message; }
        assert('adding it on the other side is refused as a duplicate', err.indexOf('already added') !== -1);
        let full = '';
        try { await page.context.addAiRail({ url: 'https://new.example/', side: 'left' }); } catch (e) { full = e.message; }
        assert('with seven stored two must be removed first', full.indexOf('Remove two first') !== -1);
        assert('with six stored one is enough', page.context.aiRailsFullMessage('left', 6).indexOf('Remove one first') !== -1 && page.context.aiRailsFullMessage('left').indexOf('Remove one first') !== -1);

        // The panel itself, with a small stand-in for the page.
        function El(tag) { this.tag = tag; this.children = []; this.attrs = {}; this.dataset = {}; this.hidden = false; this.textContent = ''; this.title = ''; this.disabled = false; this.className = ''; this.classList = { toggle: function () {}, add: function () {} }; }
        El.prototype.appendChild = function (c) { this.children.push(c); return c; };
        El.prototype.setAttribute = function (k, v) { this.attrs[k] = v; };
        El.prototype.getAttribute = function (k) { return this.attrs[k]; };
        El.prototype.addEventListener = function () {};
        const checks = {};
        const pane = {
            console: console, URL: URL,
            document: { addEventListener: function () {}, createElement: function (t) { return new El(t); } },
            setFaviconWithFallback: function () {}, gButton: function () { return new El('button'); },
            aiRailsHostKey: page.context.aiRailsHostKey,
            gEl: function (tag, cls, text) { const e = new El(tag); e.className = cls || ''; e.textContent = text || ''; return e; },
            gIcon: function () { return new El('svg'); },
            aiRailsEmpty: page.context.aiRailsEmpty, aiRailsFindHost: page.context.aiRailsFindHost,
            aiRailsFullMessage: page.context.aiRailsFullMessage, AI_RAILS_MAX_PER_SIDE: 6, AI_RAILS_KEY: 'aiRails',
            AI_RAILS_PROVIDERS: page.context.AI_RAILS_PROVIDERS
        };
        vm.createContext(pane);
        vm.runInContext(fs.readFileSync('panel/panel-ai.js', 'utf8'), pane);
        const group = vm.runInContext('panelAiGroup', pane)('left', shown.left, 1);
        const countText = group.children[0].children[1].textContent;
        assert('the count reads "6 of 6 · 1 hidden"', countText === '6 of 6 \u00b7 1 hidden');
        const none = vm.runInContext('panelAiGroup', pane)('right', [], 0);
        assert('no hidden items, no extra text', none.children[0].children[1].textContent === '0 of 6');
        pane.__grid = [];
        pane.AI_RAILS_PROVIDERS.forEach(function (p) {
            const b = new El('button');
            b.dataset.key = p.key;
            const chk = { hidden: true };
            checks[p.key] = chk;
            b.querySelector = function () { return chk; };
            pane.__grid.push(b);
        });
        vm.runInContext('panelAi.grid = { children: __grid }; panelAi.fullHint = { hidden: true, textContent: "" }; panelAi.addBtn = { disabled: false };', pane);
        pane.__all = all;
        vm.runInContext('panelAi.all = __all; panelAi.rails = aiRailsEmpty(); panelAi.side = "right"; panelAiRenderGrid();', pane);
        assert('the hidden ChatGPT shows a check in the grid', checks.chatgpt.hidden === false && checks.claude.hidden === true);
        vm.runInContext('panelAi.side = "left"; panelAiRenderGrid();', pane);
        assert('the full left side greys the grid and says how many to remove', vm.runInContext('panelAi.fullHint.hidden', pane) === false &&
            vm.runInContext('panelAi.fullHint.textContent', pane).indexOf('Remove two first') !== -1);
    }

    // --- H. Remote timestamps that cannot be trusted ---
    {
        const shared = createShared();
        const page = createPage(shared);
        const localRails = page.context.sanitizeAiRailsAll({ left: [railItem('k1', 'https://good.example/', { name: 'local', updatedAt: 2000 })] });
        const bad = [1e15, '9999999999999', null, undefined, -5, 1500.5, Date.now() + 3 * DAY, NaN, Infinity];
        bad.forEach(function (stamp, i) {
            const doc = remoteRail('k1', 'https://good.example/', 'left', { name: 'remote', updatedAt: stamp });
            if (stamp === undefined) delete doc.updatedAt;
            const state = page.context.mergeRemoteSyncCollection('aiRails', page.context.aiRailsToSyncItems(localRails), [doc], {});
            const back = page.context.aiRailsFromSyncItems(state.mergedItems).rails;
            if (!(back.left.length === 1 && back.left[0].name === 'local' && back.left[0].updatedAt === 2000)) throw new Error('bad stamp won: ' + String(stamp));
        });
        console.log('PASS an invalid remote updatedAt never takes part (' + bad.length + ' kinds)');
        const noStamp = remoteRail('only', 'https://only.example/', 'right');
        delete noStamp.updatedAt;
        const added = page.context.mergeRemoteSyncCollection('aiRails', [], [noStamp], {});
        assert('a remote record without updatedAt is ignored, not given the time of now', added.mergedItems.length === 0);
        const badAdded = page.context.mergeRemoteSyncCollection('aiRails', [], [remoteRail('b1', 'https://b1.example/', 'right', { addedAt: 'x' })], {});
        assert('an invalid addedAt makes the record invalid too', badAdded.mergedItems.length === 0);
        const good = page.context.mergeRemoteSyncCollection('aiRails', page.context.aiRailsToSyncItems(localRails), [remoteRail('k1', 'https://good.example/', 'left', { name: 'remote', updatedAt: 5000 })], {});
        assert('a valid newer remote record still wins', page.context.aiRailsFromSyncItems(good.mergedItems).rails.left[0].name === 'remote');
        const soon = page.context.mergeRemoteSyncCollection('aiRails', [], [remoteRail('s1', 'https://s1.example/', 'left', { updatedAt: Date.now() + 1000 })], {});
        assert('a clock a little ahead is fine', soon.mergedItems.length === 1);
        const sc = page.context.mergeRemoteSyncCollection('shortcuts', [shortcut('s1', { name: 'local', updatedAt: 2000 })],
            [{ id: 's1', url: 'https://s1.test/', name: 'remote', orderKey: '1024', updatedAt: 1e15, deletedAt: null, rev: 1 }], {});
        assert('shortcuts get the same rule', sc.mergedItems.length === 1 && sc.mergedItems[0].name === 'local');
    }

    // --- I. Legacy migration and document ids ---
    {
        const shared = createShared();
        const page = createPage(shared);
        let threw = '';
        try { page.context.getSyncItemDocPath('u1', 'bookmarks', 'a/b'); } catch (e) { threw = e.message; }
        assert('a path is never built from an unsafe id', threw.indexOf('Unsafe') === 0 && page.context.getSyncItemDocPath('u1', 'bookmarks', 'ok-1') === 'users/u1/bookmarks/ok-1');
        const legacy = {
            bookmarks: [{ id: 'x/y', url: 'https://slash.test/', name: 'slash', updatedAt: 1000 }, { id: 'fine', url: 'https://fine.test/', name: 'fine', updatedAt: 1000 }],
            shortcuts: [{ id: '..', url: 'https://dots.test/', name: 'dots', updatedAt: 1000 }]
        };
        const paths = [];
        page.context.fbGet = async function (path) { return path === 'users/u1/data/main' ? legacy : null; };
        page.context.fbSet = async function (path) { paths.push(path); };
        await page.context.ensureSyncSchemaMigrated('u1');
        assert('the migration skips the unsafe ids and writes the rest', paths.indexOf('users/u1/bookmarks/fine') !== -1 &&
            !paths.some(function (p) { return p.indexOf('x/y') !== -1 || p.indexOf('/..') !== -1; }) && paths.indexOf('users/u1/meta/sync') !== -1);
    }

    // --- J. Scope keys that look like object properties ---
    {
        const shared = createShared();
        const page = createPage(shared);
        let threw = '';
        let merged = null;
        try {
            merged = page.context.mergeScopedItems(
                [{ id: 'b1', url: 'https://b1.test/', name: 'b1', folderId: 'constructor', updatedAt: 1000 },
                 { id: 'b2', url: 'https://b2.test/', name: 'b2', folderId: 'hasOwnProperty', updatedAt: 1000 },
                 { id: 'b3', url: 'https://b3.test/', name: 'b3', folderId: 'constructor', updatedAt: 1000, orderKey: '2048' }],
                [], {}, {}, page.context.isUrlSyncItem, function (item) { return item.folderId; });
        } catch (e) { threw = e.message; }
        assert('bookmarks in a folder named constructor merge', threw === '' && merged.length === 3);
        const folders = page.context.mergeScopedItems(
            [{ id: 'f1', name: 'f1', parentId: 'hasOwnProperty', updatedAt: 1000 }, { id: 'f2', name: 'f2', parentId: 'hasOwnProperty', updatedAt: 1000, orderKey: '2048' }],
            [], {}, {}, page.context.isFolderSyncItem, function (item) { return item.parentId; });
        assert('folders under a parent named hasOwnProperty merge', folders.length === 2 && folders[0].position === 0 && folders[1].position === 1);
    }

    // --- K. Shortcuts without an id get one once ---
    {
        const shared = createShared();
        shared.chromeLocal.shortcuts = [{ name: 'old one', url: 'https://old.test/' }];
        const page = createPage(shared);
        page.context.markSyncDirty('shortcuts');
        await page.context.fbSaveAll();
        const firstId = shared.chromeLocal.shortcuts[0].id;
        assert('the id is saved locally', typeof firstId === 'string' && firstId.length > 0);
        page.context.markSyncDirty('shortcuts');
        await page.context.fbSaveAll();
        assert('the second sync keeps that id', shared.chromeLocal.shortcuts.length === 1 && shared.chromeLocal.shortcuts[0].id === firstId);
        assert('only one shortcut is on the remote', shared.remoteCollections.shortcuts.filter(function (d) { return !d.deletedAt; }).length === 1);
        // A pull (nothing dirty) also saves the id once.
        const pull = createShared();
        pull.chromeLocal.shortcuts = [{ name: 'old two', url: 'https://old2.test/' }];
        const pullPage = createPage(pull);
        await pullPage.context.fbLoadAll();
        assert('a pull saves the id too', typeof pull.chromeLocal.shortcuts[0].id === 'string');
    }

    // --- L. Every request of the sync and sign-in path has a 30 second timeout ---
    {
        // The original reading and writing functions (createPage puts test doubles over some of them).
        function rawPage(shared) {
            const page = createPage(shared);
            vm.runInContext(fs.readFileSync('tab/sync-merge.js', 'utf8'), page.context);
            return page;
        }
        const shared = createShared();
        signInAs(shared, 'u1', 'g1');
        const page = rawPage(shared);
        const asked = [];
        page.context.AbortSignal = { timeout: function (ms) { asked.push(ms); return { timeoutAfter: ms }; } };
        const signals = [];
        page.hooks.fetch = async function (url, init) {
            signals.push(init && init.signal);
            if (init && init.method === 'PATCH') return { ok: true, status: 200, json: async function () { return {}; } };
            if (url.indexOf('securetoken') !== -1) return { ok: true, status: 200, json: async function () { return { id_token: 'fresh', refresh_token: 'r2' }; } };
            if (url.indexOf('signInWithIdp') !== -1) return { ok: true, status: 200, json: async function () { return {}; } };
            if (url.indexOf('mask.fieldPaths') !== -1) return { ok: true, status: 200, json: async function () { return { fields: {} }; } };
            return { ok: true, status: 200, json: async function () { return { documents: [] }; } };
        };
        await page.context.fbGet('users/u1/meta/sync');
        await page.context.fbGetMasked('users/u1/data/main', ['_syncMeta']);
        await page.context.fbListCollection('users/u1/shortcuts');
        await page.context.fbSet('users/u1/shortcuts/a', { id: 'a' });
        await page.context.refreshToken();
        page.context.sendToServiceWorker = async function () { return { idToken: 'g', redirectUri: 'r' }; };
        try { await page.context.signIn(); } catch (e) {}
        assert('all six requests (read, masked read, list, write, token refresh, sign-in) carry a signal', signals.length === 6 && signals.every(function (sig) { return sig && sig.timeoutAfter === 30000; }));
        assert('the timeout is 30 seconds', asked.length === 6 && asked.every(function (ms) { return ms === 30000; }));

        // Without AbortSignal.timeout the request still runs, without a signal.
        const old = createShared();
        const oldPage = rawPage(old);
        let sawSignal = 'none';
        oldPage.hooks.fetch = async function (url, init) { sawSignal = init && init.signal; return { ok: true, status: 404, json: async function () { return {}; } }; };
        const missing = await oldPage.context.fbGet('users/u1/meta/sync');
        assert('an old browser without AbortSignal.timeout still reads', missing === null && sawSignal === undefined);

        // A timeout is a normal failure: one retry, then the error goes up.
        const slow = createShared();
        const slowPage = rawPage(slow);
        let calls = 0;
        slowPage.hooks.fetch = async function () { calls++; const err = new Error('timed out'); err.name = 'TimeoutError'; throw err; };
        let failed = '';
        try { await slowPage.context.fbGet('users/u1/data/main'); } catch (e) { failed = e.message; }
        assert('a timed out read is retried once and then fails', failed === 'timed out' && calls === 2);
        calls = 0;
        failed = '';
        try { await slowPage.context.fbSet('users/u1/shortcuts/a', { id: 'a' }); } catch (e) { failed = e.message; }
        assert('a timed out write is retried once and then fails', failed === 'timed out' && calls === 2);

        // A migration read that fails is an error, not "no document": nothing is written, nothing is marked migrated.
        const mig = createShared();
        const migPage = rawPage(mig);
        const sent = [];
        migPage.hooks.fetch = async function (url, init) {
            sent.push((init && init.method) || 'GET');
            const err = new Error('timed out'); err.name = 'TimeoutError'; throw err;
        };
        let migFailed = '';
        try { await migPage.context.ensureSyncSchemaMigrated('u1'); } catch (e) { migFailed = e.message; }
        assert('a migration whose read times out fails', migFailed === 'timed out');
        assert('and writes nothing (no "migrated" mark)', sent.indexOf('PATCH') === -1);
        const mig2 = createShared();
        const migPage2 = rawPage(mig2);
        const sent2 = [];
        migPage2.hooks.fetch = async function (url, init) {
            sent2.push((init && init.method) || 'GET');
            return { ok: false, status: 500, json: async function () { return { error: { message: 'server broke' } }; } };
        };
        let migFailed2 = '';
        try { await migPage2.context.ensureSyncSchemaMigrated('u1'); } catch (e) { migFailed2 = e.message; }
        assert('a migration read that answers 500 fails too, and writes nothing', migFailed2 !== '' && sent2.indexOf('PATCH') === -1);
    }

    // --- M. Every write of a batch settles before an error goes up ---
    {
        const shared = createShared();
        const page = createPage(shared);
        let open = null;
        const gate = new Promise(function (resolve) { open = resolve; });
        let slowDone = false;
        page.context.fbSet = async function (path) {
            if (path.indexOf('/bad') !== -1) throw new Error('boom');
            await gate;
            slowDone = true;
        };
        let outcome = '';
        const jobs = [{ path: 'users/u1/shortcuts/bad', obj: {} }, { path: 'users/u1/shortcuts/slow', obj: {} }];
        const run = page.context.runSyncWriteBatches(jobs, page.context.getSyncSession()).then(function () { outcome = 'ok'; }, function (e) { outcome = e.message; });
        await new Promise(function (resolve) { setTimeout(resolve, 20); });
        assert('a failed write does not end the batch while another write is still on its way', outcome === '' && !slowDone);
        open();
        await run;
        assert('the error comes after every write settled, and it is the first one', outcome === 'boom' && slowDone);

        // The same for the migration writes, and the "migrated" mark is not written when a write failed.
        const mig = createShared();
        const migPage = createPage(mig);
        const legacy = { shortcuts: [{ id: 'bad', url: 'https://bad.test/', name: 'bad', updatedAt: 1000 }, { id: 'slow', url: 'https://slow.test/', name: 'slow', updatedAt: 1000 }] };
        let release = null;
        const migGate = new Promise(function (resolve) { release = resolve; });
        let slowMigDone = false;
        const written = [];
        migPage.context.fbGet = async function (path) { return path === 'users/u1/data/main' ? legacy : null; };
        migPage.context.fbSet = async function (path) {
            if (path.indexOf('/bad') !== -1) throw new Error('migration boom');
            await migGate;
            if (path.indexOf('/slow') !== -1) slowMigDone = true;
            written.push(path);
        };
        let migOutcome = '';
        const migRun = migPage.context.ensureSyncSchemaMigrated('u1').then(function () { migOutcome = 'ok'; }, function (e) { migOutcome = e.message; });
        await new Promise(function (resolve) { setTimeout(resolve, 20); });
        assert('a failed migration write waits for the others too', migOutcome === '' && !slowMigDone);
        release();
        await migRun;
        assert('then it fails, and the account is not marked as migrated', migOutcome === 'migration boom' && slowMigDone && written.indexOf('users/u1/meta/sync') === -1);
    }

    // --- N. Remote tombstones go through the same timestamp check ---
    {
        const shared = createShared();
        const page = createPage(shared);
        const now = Date.now();
        const docs = [
            { id: 'neg', deletedAt: -1 },
            { id: 'frac', deletedAt: 1.5 },
            { id: 'far', deletedAt: now + 3 * DAY },
            { id: 'inf', deletedAt: Infinity },
            { id: 'nan', deletedAt: NaN },
            { id: 'nanStr', deletedAt: 'NaN' },
            { id: 'str', deletedAt: String(now) },
            { id: 'good', deletedAt: now - 1000 },
            { id: 'soon', deletedAt: now + 1000 }
        ];
        const deleted = page.context.getRemoteDeletedSyncItems(docs, 'shortcuts');
        const ids = Object.keys(deleted).sort();
        assert('only the valid tombstones are read (-1, 1.5, far future, Infinity, NaN, strings are skipped)', ids.join(',') === 'good,soon');
        const state = page.context.mergeRemoteSyncCollection('shortcuts', [shortcut('neg'), shortcut('frac'), shortcut('far')], docs, {});
        assert('a local shortcut survives a remote tombstone with an invalid time', state.mergedItems.length === 3);
    }

    // --- O. A remote record that was refused is never overwritten or deleted ---
    {
        const shared = createShared();
        const futureDoc = Object.assign({ deletedAt: null, rev: 1 }, shortcut('ahead', { updatedAt: Date.now() + 2 * DAY }));
        delete futureDoc.position;
        const badTomb = { id: 'badtomb', deletedAt: -1, rev: -1 };
        const staleDoc = Object.assign({ deletedAt: null, rev: 1 }, shortcut('gone', { updatedAt: Date.now() + 2 * DAY }));
        delete staleDoc.position;
        shared.remoteCollections.shortcuts = [futureDoc, badTomb, staleDoc];
        shared.chromeLocal.shortcuts = [shortcut('ahead', { name: 'older local' }), shortcut('badtomb'), shortcut('fine')];
        shared.chromeLocal.bookmarks = [{ id: 'b1', url: 'https://b1.test/', name: 'b1', position: 0, orderKey: '1024', updatedAt: 1000, folderId: null }];
        shared.localStorageData._syncDeletedState = JSON.stringify({ shortcuts: { gone: Date.now() }, bookmarks: {}, bookmarkFolders: {}, aiRails: {} });
        const page = createPage(shared);
        page.context.markSyncDirty('shortcuts');
        page.context.markSyncDirty('bookmarks');
        await page.context.fbSaveAll();
        const wrotePaths = shared.remoteWrites.map(function (w) { return w.path; });
        assert('nothing is written over the record with a clock two days ahead', wrotePaths.indexOf('users/u1/shortcuts/ahead') === -1);
        assert('nothing is written over the record with an invalid deletedAt', wrotePaths.indexOf('users/u1/shortcuts/badtomb') === -1);
        assert('a local delete does not delete the refused record', wrotePaths.indexOf('users/u1/shortcuts/gone') === -1);
        assert('the remote records are still as they were', shared.remoteCollections.shortcuts.some(function (d) { return d.id === 'ahead' && d.name === 'ahead'; }) &&
            shared.remoteCollections.shortcuts.some(function (d) { return d.id === 'badtomb' && d.deletedAt === -1; }));
        assert('the local items are kept', shared.chromeLocal.shortcuts.some(function (x) { return x.id === 'ahead' && x.name === 'older local'; }) &&
            shared.chromeLocal.shortcuts.some(function (x) { return x.id === 'badtomb'; }));
        assert('the other records of that collection are still pushed', wrotePaths.indexOf('users/u1/shortcuts/fine') !== -1);
        assert('the collection with a refused record stays dirty', page.context.isSyncDirty('shortcuts'));
        assert('the other collections are cleared as usual', !page.context.isSyncDirty('bookmarks') && wrotePaths.indexOf('users/u1/bookmarks/b1') !== -1);
        assert('the sync is reported as incomplete (the error state)', shared.localStorageData._syncState === 'error');

        // A pull with nothing dirty: a refused record that this computer has too is reported as incomplete.
        const pull = createShared();
        pull.remoteCollections.shortcuts = [futureDoc];
        pull.chromeLocal.shortcuts = [shortcut('ahead', { name: 'older local' })];
        const pullPage = createPage(pull);
        await pullPage.context.fbLoadAll();
        assert('a pull that left a refused record of a local item alone is not "synced"', pull.localStorageData._syncState === 'error' && pull.remoteWrites.length === 0);
        // A refused record this computer knows nothing about does not hold the sync back (and is still left alone).
        const unknown = createShared();
        unknown.remoteCollections.shortcuts = [futureDoc, { id: 'fine2', url: 'https://fine2.test/', name: 'fine2', orderKey: '2048', updatedAt: 1000, deletedAt: null, rev: 1000 }];
        unknown.chromeLocal.shortcuts = [shortcut('x1')];
        const unknownPage = createPage(unknown);
        unknownPage.context.markSyncDirty('shortcuts');
        await unknownPage.context.fbSaveAll();
        assert('an unknown refused remote record does not keep the sync incomplete', unknown.localStorageData._syncState === 'synced' && !unknownPage.context.isSyncDirty('shortcuts'));
        assert('it is never written over or deleted, and not taken into the local list', !unknown.remoteWrites.some(function (w) { return w.path === 'users/u1/shortcuts/ahead'; }) &&
            unknown.remoteCollections.shortcuts.some(function (d) { return d.id === 'ahead' && d.name === 'ahead'; }) && !unknown.chromeLocal.shortcuts.some(function (x) { return x.id === 'ahead'; }));
        const unknownPull = createShared();
        unknownPull.remoteCollections.shortcuts = [futureDoc];
        await createPage(unknownPull).context.fbLoadAll();
        assert('a pull with only an unknown refused record is "synced"', unknownPull.localStorageData._syncState !== 'error' && unknownPull.remoteWrites.length === 0);

        // Without refused records the status is the normal one.
        const fine = createShared();
        fine.chromeLocal.shortcuts = [shortcut('x1')];
        const finePage = createPage(fine);
        finePage.context.markSyncDirty('shortcuts');
        await finePage.context.fbSaveAll();
        assert('a normal sync still ends as synced and clean', fine.localStorageData._syncState === 'synced' && !finePage.context.isSyncDirty('shortcuts'));
    }

    console.log('sync-races tests passed');
})().catch(function (error) {
    console.error('FAIL ' + (error && error.message ? error.message : error));
    if (error && error.stack) console.error(error.stack);
    process.exit(1);
});
