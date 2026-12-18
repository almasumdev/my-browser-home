// Run from the repo root: node tab/tests/local-lock-core.test.js
// The local data lock helper (sync-auth.js) and storage.js: mutateSyncData and syncSet.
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

// A fresh "page": real sync-auth.js (the lock helper) and storage.js, an async chrome.storage.local, one
// queue per lock name like Web Locks, and recorders for the sync functions storage.js calls.
function createPage(options) {
    options = options || {};
    const chromeLocal = {};
    const localStorageData = {};
    const log = [];
    const tails = {};
    const stats = {};
    const state = { failNextSet: false, warnings: [] };

    const locks = {
        request: function (name, cb) {
            const stat = stats[name] = stats[name] || { requests: 0, active: 0, maxActive: 0 };
            stat.requests++;
            log.push('lock:' + name);
            const run = (tails[name] || Promise.resolve()).then(async function () {
                stat.active++;
                stat.maxActive = Math.max(stat.maxActive, stat.active);
                try { return await cb(); } finally { stat.active--; }
            });
            tails[name] = run.catch(function () {});
            return run;
        }
    };

    const context = {
        console: { log: console.log, warn: function () { state.warnings.push(Array.prototype.slice.call(arguments).join(' ')); } },
        JSON, Object, Array, Promise, Error, Date, Math,
        localStorage: {
            getItem: function (key) { return Object.prototype.hasOwnProperty.call(localStorageData, key) ? localStorageData[key] : null; },
            setItem: function (key, value) { localStorageData[key] = String(value); },
            removeItem: function (key) { delete localStorageData[key]; }
        },
        chrome: {
            runtime: { lastError: null },
            storage: {
                local: {
                    get: function (keys, cb) {
                        const list = Array.isArray(keys) ? keys : [keys];
                        const result = {};
                        list.forEach(function (key) { if (chromeLocal[key] !== undefined) result[key] = clone(chromeLocal[key]); });
                        Promise.resolve().then(function () { cb(result); });
                    },
                    set: function (obj, cb) {
                        Promise.resolve().then(function () {
                            if (state.failNextSet) {
                                state.failNextSet = false;
                                context.chrome.runtime.lastError = { message: 'QUOTA_BYTES exceeded' };
                                try { cb(); } finally { context.chrome.runtime.lastError = null; }
                                return;
                            }
                            Object.assign(chromeLocal, clone(obj));
                            log.push('write:' + Object.keys(obj).join(','));
                            cb();
                        });
                    }
                }
            }
        },
        // What storage.js calls from sync.js and sync-runtime.js.
        waitForSyncReady: async function () { log.push('ready'); },
        markSyncDirty: function (key) { log.push('dirty:' + key); },
        autoSync: function () { log.push('auto'); }
    };
    if (options.locks !== false) context.navigator = { locks: locks };
    vm.createContext(context);
    ['tab/sync-auth.js', 'tab/storage.js'].forEach(function (file) {
        vm.runInContext(fs.readFileSync(file, 'utf8'), context);
    });
    return { context, chromeLocal, localStorageData, log, stats, state };
}

(async function () {
    // --- The helper ---
    {
        const page = createPage();
        assert('the lock name is mct-local', vm.runInContext('LOCAL_DATA_LOCK_NAME', page.context) === 'mct-local');
        const value = await page.context.withLocalDataLock(async function () { return 42; });
        assert('withLocalDataLock resolves with the work result', value === 42);
        assert('withLocalDataLock requests mct-local', page.log.indexOf('lock:mct-local') !== -1);

        const bare = createPage({ locks: false });
        const direct = await bare.context.withLocalDataLock(function () { return 'ran'; });
        assert('without Web Locks the work runs directly', direct === 'ran');
    }

    // --- mutateSyncData: write, result, dirty marks ---
    {
        const page = createPage();
        page.chromeLocal.shortcuts = [{ id: 'a' }];
        let seen = null;
        const result = await page.context.mutateSyncData(['shortcuts'], function (got) {
            seen = got;
            return { set: { shortcuts: got.shortcuts.concat([{ id: 'b' }]) }, dirty: ['shortcuts'], result: 'added-b' };
        });
        assert('change receives the stored values', seen && seen.shortcuts.length === 1 && seen.shortcuts[0].id === 'a');
        assert('mutateSyncData resolves with out.result', result === 'added-b');
        assert('the new value is written', page.chromeLocal.shortcuts.length === 2 && page.chromeLocal.shortcuts[1].id === 'b');
        assert('the localStorage mirror is written too', JSON.parse(page.localStorageData.shortcuts).length === 2);
        assert('the keys in dirty are marked', page.log.indexOf('dirty:shortcuts') !== -1);
        assert('autoSync is asked once', page.log.filter(function (e) { return e === 'auto'; }).length === 1);
        assert('it waits for sync to be ready before taking the lock', page.log.indexOf('ready') < page.log.indexOf('lock:mct-local'));
        assert('dirty marks follow the write', page.log.indexOf('write:shortcuts') < page.log.indexOf('dirty:shortcuts'));
        assert('autoSync runs after the lock is released', page.stats['mct-local'].active === 0 && page.log.indexOf('auto') > page.log.indexOf('dirty:shortcuts'));
    }

    // Two keys, one write.
    {
        const page = createPage();
        await page.context.mutateSyncData(['bookmarks', 'bookmarkFolders'], function () {
            return { set: { bookmarks: [{ id: 'b' }], bookmarkFolders: [{ id: 'f' }] }, dirty: ['bookmarks', 'bookmarkFolders'] };
        });
        assert('several keys are written with one storage write', page.log.filter(function (e) { return e.indexOf('write:') === 0; }).length === 1 &&
            page.log.indexOf('write:bookmarks,bookmarkFolders') !== -1);
        assert('every dirty key is marked', page.log.indexOf('dirty:bookmarks') !== -1 && page.log.indexOf('dirty:bookmarkFolders') !== -1);
    }

    // null, or an empty set: nothing is written.
    {
        const page = createPage();
        page.chromeLocal.shortcuts = [{ id: 'a' }];
        const none = await page.context.mutateSyncData(['shortcuts'], function () { return null; });
        assert('change returning null writes nothing', none === undefined &&
            !page.log.some(function (e) { return e.indexOf('write:') === 0 || e.indexOf('dirty:') === 0 || e === 'auto'; }));
        const empty = await page.context.mutateSyncData(['shortcuts'], function () { return { set: {}, dirty: ['shortcuts'], result: 'same' }; });
        assert('an empty set writes nothing, marks nothing, still returns the result', empty === 'same' &&
            !page.log.some(function (e) { return e.indexOf('write:') === 0 || e.indexOf('dirty:') === 0 || e === 'auto'; }));
        const noDirty = await page.context.mutateSyncData(['shortcuts'], function () { return { set: { shortcuts: [] }, dirty: [] }; });
        assert('a write with no dirty keys does not ask autoSync', noDirty === undefined && page.chromeLocal.shortcuts.length === 0 &&
            page.log.indexOf('auto') === -1);
    }

    // change throws: rejects, nothing written.
    {
        const page = createPage();
        page.chromeLocal.aiRails = { left: [], right: [] };
        let error = null;
        try {
            await page.context.mutateSyncData(['aiRails'], function () { throw new Error('side is full'); });
        } catch (e) { error = e; }
        assert('an error from change reaches the caller unchanged', error && error.message === 'side is full');
        assert('nothing is written, marked or scheduled', !page.log.some(function (e) { return e.indexOf('write:') === 0 || e.indexOf('dirty:') === 0 || e === 'auto'; }));
        assert('the lock is released after the error', page.stats['mct-local'].active === 0);
        const after = await page.context.mutateSyncData(['aiRails'], function () { return { set: { aiRails: { left: [1], right: [] } }, dirty: ['aiRails'], result: 'ok' }; });
        assert('the next change still works', after === 'ok' && page.chromeLocal.aiRails.left.length === 1);
    }

    // The write fails: rejects, nothing written or marked.
    {
        const page = createPage();
        page.chromeLocal.shortcuts = [{ id: 'a' }];
        page.state.failNextSet = true;
        let error = null;
        try {
            await page.context.mutateSyncData(['shortcuts'], function () {
                return { set: { shortcuts: [{ id: 'z' }] }, dirty: ['shortcuts'], result: 'x' };
            });
        } catch (e) { error = e; }
        assert('a failed write rejects with the storage message', error && /QUOTA_BYTES/.test(error.message));
        assert('the stored value is unchanged', page.chromeLocal.shortcuts.length === 1 && page.chromeLocal.shortcuts[0].id === 'a');
        assert('the localStorage mirror is not written', page.localStorageData.shortcuts === undefined);
        assert('nothing is marked dirty and autoSync is not asked', page.log.indexOf('dirty:shortcuts') === -1 && page.log.indexOf('auto') === -1);
        assert('the lock is released after the failed write', page.stats['mct-local'].active === 0);
    }

    // Two pages at once: each change sees the other's result.
    {
        const page = createPage();
        page.chromeLocal.shortcuts = [];
        const add = function (id) {
            return page.context.mutateSyncData(['shortcuts'], async function (got) {
                await sleep(5);
                return { set: { shortcuts: got.shortcuts.concat([{ id: id }]) }, dirty: ['shortcuts'] };
            });
        };
        await Promise.all([add('a'), add('b'), add('c')]);
        assert('concurrent changes run one at a time and are all kept', page.chromeLocal.shortcuts.length === 3 && page.stats['mct-local'].maxActive === 1);
    }

    // --- syncSet ---
    {
        const page = createPage();
        await page.context.syncSet({ shortcuts: [{ id: 'a' }] });
        assert('syncSet of a data key takes the local lock', page.log.indexOf('lock:mct-local') !== -1 && page.chromeLocal.shortcuts.length === 1);
        assert('syncSet writes the mirror', JSON.parse(page.localStorageData.shortcuts)[0].id === 'a');

        const other = createPage();
        await other.context.syncSet({ someSetting: 1 });
        assert('syncSet of other keys does not take the lock', other.log.indexOf('lock:mct-local') === -1 && other.chromeLocal.someSetting === 1);
    }

    // syncSet resolves on lastError, as before.
    {
        const page = createPage();
        page.state.failNextSet = true;
        let error = null;
        let resolved = false;
        try {
            await page.context.syncSet({ shortcuts: [{ id: 'q' }] });
            resolved = true;
        } catch (e) { error = e; }
        assert('syncSet still resolves when the write fails', resolved && !error);
        assert('it warns about the failure', page.state.warnings.some(function (w) { return /storage\.local\.set failed/.test(w) && /QUOTA_BYTES/.test(w); }));
        assert('the mirror is still written, as before', JSON.parse(page.localStorageData.shortcuts)[0].id === 'q');
        assert('the stored value is not changed', page.chromeLocal.shortcuts === undefined);

        const plain = createPage();
        plain.state.failNextSet = true;
        await plain.context.syncSet({ someSetting: 2 });
        assert('syncSet of a plain key also resolves on a failed write', plain.state.warnings.length === 1);
    }

    // syncSetUnlocked rejects on lastError.
    {
        const page = createPage();
        page.state.failNextSet = true;
        let error = null;
        try { await page.context.syncSetUnlocked({ shortcuts: [] }); } catch (e) { error = e; }
        assert('syncSetUnlocked rejects when the write fails', error && /QUOTA_BYTES/.test(error.message));
    }

    // Misuse shows as a hang: syncSet inside a held mct-local waits for itself.
    {
        const page = createPage();
        const nested = page.context.mutateSyncData(['shortcuts'], async function () {
            await page.context.syncSet({ shortcuts: [] });
            return null;
        });
        const outcome = await Promise.race([nested.then(function () { return 'done'; }), sleep(60).then(function () { return 'hung'; })]);
        assert('a nested syncSet inside the held lock hangs (so misuse is caught by tests)', outcome === 'hung');
    }

    console.log('local-lock-core tests passed');
})().catch(function (error) {
    console.error('FAIL ' + (error && error.message ? error.message : error));
    process.exit(1);
});
