// Run from the repo root: node tab/tests/sync-popup-stale.test.js
// A "Syncing" that stays in the other tabs after the tab that held the sync lock was closed.
const fs = require('fs');
const vm = require('vm');

function assert(label, condition) {
    if (!condition) throw new Error(label);
    console.log('PASS ' + label);
}

function fakeEl() {
    return {
        dataset: {}, classList: { add: function () {}, remove: function () {} },
        children: [],
        appendChild: function (c) { this.children.push(c); return c; },
        replaceChildren: function () { this.children = Array.prototype.slice.call(arguments); },
        setAttribute: function () {}, addEventListener: function () {}, querySelector: function () { return null; },
        contains: function () { return false; }, focus: function () {}
    };
}

function createPage(options) {
    const storage = { _syncState: 'syncing' };
    const handlers = { window: {}, document: {} };
    const lockState = { held: [], pending: [] };
    const context = {
        console: console, setInterval: function () { return 0; }, clearInterval: function () {},
        localStorage: {
            getItem: function (k) { return Object.prototype.hasOwnProperty.call(storage, k) ? storage[k] : null; },
            setItem: function (k, v) { storage[k] = String(v); }
        },
        document: {
            visibilityState: 'visible', activeElement: null,
            getElementById: function (id) { return id === 'sync-btn' ? btn : null; },
            addEventListener: function (type, fn) { handlers.document[type] = fn; }
        },
        window: { addEventListener: function (type, fn) { handlers.window[type] = fn; } },
        gIcon: function () { return fakeEl(); }, gEl: function () { return fakeEl(); },
        getCurrentUser: function () { return { email: 'u@test.local' }; },
        hasDirtySyncState: function () { return !!options.dirty; },
        SYNC_LOCK_NAME: 'mct-sync'
    };
    const btn = fakeEl();
    if (options.locks !== false) {
        context.navigator = { locks: { query: async function () { return JSON.parse(JSON.stringify(lockState)); } } };
    }
    vm.createContext(context);
    vm.runInContext(fs.readFileSync('tab/scripts/sync-popup.js', 'utf8'), context);
    return { context: context, storage: storage, handlers: handlers, lockState: lockState };
}

async function settle() { await new Promise(function (resolve) { setTimeout(resolve, 10); }); }

(async function run() {
    // The state "syncing" arrives from another tab.
    function showSyncing(page) {
        page.storage._syncState = 'syncing';
        page.handlers.window.storage({ key: '_syncState' });
    }

    // The holder closed: nobody holds or waits for the lock.
    {
        const page = createPage({ dirty: false });
        showSyncing(page);
        assert('the page shows syncing', vm.runInContext('syncPopState()', page.context) === 'syncing');
        page.handlers.document.visibilitychange();
        await settle();
        assert('no holder and nobody waiting: back to the normal state on visibilitychange', vm.runInContext('syncPopState()', page.context) === 'synced');
        assert('the stored state follows, so other tabs clear too', page.storage._syncState === 'synced');
    }

    // Unsent changes: the retry state.
    {
        const page = createPage({ dirty: true });
        showSyncing(page);
        page.handlers.document.visibilitychange();
        await settle();
        assert('with unsent changes the retry state ("Try again") comes back', vm.runInContext('syncPopState()', page.context) === 'error' && page.storage._syncState === 'error');
    }

    // A real sync is running somewhere.
    {
        const page = createPage({ dirty: false });
        showSyncing(page);
        page.lockState.held.push({ name: 'mct-sync', mode: 'exclusive' });
        page.handlers.document.visibilitychange();
        await settle();
        assert('a held sync lock keeps showing syncing', vm.runInContext('syncPopState()', page.context) === 'syncing');
        page.lockState.held.length = 0;
        page.lockState.pending.push({ name: 'mct-sync', mode: 'exclusive' });
        page.handlers.document.visibilitychange();
        await settle();
        assert('a request waiting for the lock keeps it too', vm.runInContext('syncPopState()', page.context) === 'syncing');
        page.lockState.pending.length = 0;
        page.lockState.held.push({ name: 'something-else', mode: 'exclusive' });
        page.handlers.document.visibilitychange();
        await settle();
        assert('another lock does not count', vm.runInContext('syncPopState()', page.context) === 'synced');
    }

    // On popup open.
    {
        const page = createPage({ dirty: false });
        page.context.gOpenSurface = function () {};
        page.context.gCurrentSurface = function () { return null; };
        page.context.gButton = function () { return fakeEl(); };
        showSyncing(page);
        vm.runInContext('openSyncPopup()', page.context);
        await settle();
        assert('opening the popup also clears a stale syncing', vm.runInContext('syncPopState()', page.context) === 'synced');
    }

    // This page is syncing itself, or the browser has no Web Locks.
    {
        const page = createPage({ dirty: false });
        showSyncing(page);
        vm.runInContext('_syncPop.manual = true', page.context);
        page.handlers.document.visibilitychange();
        await settle();
        assert('a manual sync of this page is never cleared', vm.runInContext('syncPopState()', page.context) === 'syncing');
        const noLocks = createPage({ dirty: false, locks: false });
        showSyncing(noLocks);
        noLocks.handlers.document.visibilitychange();
        await settle();
        assert('without Web Locks nothing is guessed', vm.runInContext('syncPopState()', noLocks.context) === 'syncing');
        const hidden = createPage({ dirty: false });
        showSyncing(hidden);
        hidden.context.document.visibilityState = 'hidden';
        hidden.handlers.document.visibilitychange();
        await settle();
        assert('a page that went to the background does nothing', vm.runInContext('syncPopState()', hidden.context) === 'syncing');
    }

    console.log('sync-popup-stale tests passed');
})().catch(function (error) {
    console.error('FAIL ' + (error && error.message ? error.message : error));
    if (error && error.stack) console.error(error.stack);
    process.exit(1);
});
