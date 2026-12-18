// Run from the repo root: node tab/tests/local-lock.test.js
// The stores write through the local data lock: two pages that change the same list at the same time keep
// both changes. Real sync.js, sync-auth.js, storage.js and the stores, an async chrome.storage.local shared
// by every "page", and one queue per lock name like Web Locks.
const fs = require('fs');
const vm = require('vm');

function assert(label, condition) {
    if (!condition) throw new Error(label);
    console.log('PASS ' + label);
}

function clone(value) {
    return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function tick() {
    return new Promise(function (resolve) { setImmediate(resolve); });
}

// What every page of the browser shares: the extension storage, localStorage and the lock queues.
function createWorld(options) {
    options = options || {};
    const world = {
        chromeLocal: {},
        localStorageData: {
            _fbu: JSON.stringify({ uid: 'u1', email: 'u@test.local', token: 'token' }),
            _deleted: '{}',
            _syncDeletedState: JSON.stringify({ shortcuts: {}, bookmarks: {}, bookmarkFolders: {}, aiRails: {} })
        },
        tails: {},
        locksOn: options.locks !== false,
        writes: 0,
        failNextSet: false
    };
    return world;
}

// One page: its own vm context and its own memory, on the shared world.
function createPage(world) {
    const locks = {
        request: function (name, cb) {
            const run = (world.tails[name] || Promise.resolve()).then(function () { return cb(); });
            world.tails[name] = run.catch(function () {});
            return run;
        }
    };
    let uuid = 0;
    const context = {
        console: { log: console.log, warn: function () {} },
        URL, JSON, Object, Array, Promise, Error, Date, Math, Map, Set, isFinite, parseInt,
        setTimeout: function () { return 0; },
        clearTimeout: function () {},
        setInterval: function () { return 0; },
        fetch: async function () { return { ok: true, status: 200, json: async function () { return {}; } }; },
        crypto: { randomUUID: function () { uuid++; return 'p' + Math.random().toString(36).slice(2, 8) + '-' + uuid; } },
        localStorage: {
            getItem: function (key) { return Object.prototype.hasOwnProperty.call(world.localStorageData, key) ? world.localStorageData[key] : null; },
            setItem: function (key, value) { world.localStorageData[key] = String(value); },
            removeItem: function (key) { delete world.localStorageData[key]; }
        },
        chrome: {
            runtime: { lastError: null, sendMessage: function () {} },
            storage: {
                onChanged: { addListener: function () {} },
                local: {
                    get: function (keys, cb) {
                        const list = Array.isArray(keys) ? keys : [keys];
                        const result = {};
                        list.forEach(function (key) { if (world.chromeLocal[key] !== undefined) result[key] = clone(world.chromeLocal[key]); });
                        // A real read answers later, so a page that reads and then writes without a lock can be overtaken.
                        setImmediate(function () { cb(result); });
                    },
                    set: function (obj, cb) {
                        setImmediate(function () {
                            if (world.failNextSet) {
                                world.failNextSet = false;
                                context.chrome.runtime.lastError = { message: 'QUOTA_BYTES exceeded' };
                                try { cb(); } finally { context.chrome.runtime.lastError = null; }
                                return;
                            }
                            Object.assign(world.chromeLocal, clone(obj));
                            world.writes++;
                            cb();
                        });
                    }
                }
            }
        },
        document: { visibilityState: 'visible', addEventListener: function () {}, getElementById: function () { return null; } },
        window: { dispatchEvent: function () {}, addEventListener: function () {} },
        CustomEvent: function CustomEvent(type, init) { this.type = type; this.detail = init && init.detail; },
        updateSyncUI: function () {}
    };
    if (world.locksOn) context.navigator = { locks: locks };
    vm.createContext(context);
    [
        'tab/sync.js',
        'tab/sync-auth.js',
        'tab/sync-merge.js',
        'tab/storage.js',
        'tab/sync-defer.js',
        'tab/utils.js',
        'tab/bookmarks-store.js',
        'tab/shortcuts-store.js',
        'tab/ai-rails-store.js',
        'tab/theme-core.js'
    ].forEach(function (file) {
        vm.runInContext(fs.readFileSync(file, 'utf8'), context);
    });
    return context;
}

function dirtyKeys(world) {
    return Object.keys(JSON.parse(world.localStorageData._syncDirtyState || '{}')).sort();
}

function ids(list) {
    return (list || []).map(function (item) { return item.id; });
}

function names(list) {
    return (list || []).map(function (item) { return item.name; }).sort();
}

function bookmark(id, name, folderId, orderKey) {
    return { id: id, name: name, url: 'https://' + id + '.test/', folderId: folderId, orderKey: String(orderKey), position: 0, updatedAt: 1000 };
}

(async function () {
    // --- The test setup really can lose an update when nothing is locked ---
    {
        const world = createWorld({ locks: false });
        const a = createPage(world);
        const b = createPage(world);
        await Promise.all([
            a.saveShortcut({ name: 'A one', url: 'https://a1.test/' }),
            b.saveShortcut({ name: 'B one', url: 'https://b1.test/' })
        ]);
        assert('without the lock one of two concurrent adds is lost (the test setup can see it)', world.chromeLocal.shortcuts.length === 1);
    }

    // --- Two pages add shortcuts at the same time ---
    {
        const world = createWorld();
        const a = createPage(world);
        const b = createPage(world);
        const jobs = [];
        for (let i = 0; i < 3; i++) {
            jobs.push(a.saveShortcut({ name: 'A' + i, url: 'https://a' + i + '.test/' }));
            jobs.push(b.saveShortcut({ name: 'B' + i, url: 'https://b' + i + '.test/' }));
        }
        const results = await Promise.all(jobs);
        assert('every add resolves with an id and a handle', results.every(function (r) { return r && r.created && r.id && r.handle; }));
        assert('both pages keep all six shortcuts', world.chromeLocal.shortcuts.length === 6 &&
            names(world.chromeLocal.shortcuts).join(',') === 'A0,A1,A2,B0,B1,B2');
        assert('positions are numbered once, in the final order', world.chromeLocal.shortcuts.map(function (s) { return s.position; }).join(',') === '0,1,2,3,4,5');
        assert('a deferred add is local only: not dirty yet', dirtyKeys(world).length === 0);
        await a.saveShortcut({ id: results[0].id, name: 'Renamed', url: 'https://renamed.test/' });
        assert('an edit changes the shortcut and marks it dirty', world.chromeLocal.shortcuts[0].name === 'Renamed' && dirtyKeys(world).join(',') === 'shortcuts');
        assert('an edit of a missing id resolves null and writes nothing', (await a.saveShortcut({ id: 'gone', name: 'X', url: 'https://x.test/' })) === null);
    }

    // --- Undo and delete of shortcuts from two pages ---
    {
        const world = createWorld();
        const a = createPage(world);
        const b = createPage(world);
        const first = await a.saveShortcut({ name: 'One', url: 'https://one.test/' });
        const second = await b.saveShortcut({ name: 'Two', url: 'https://two.test/' });
        const undoAdd = a.saveShortcut({ name: 'Three', url: 'https://three.test/' });
        const added = await undoAdd;
        const [undone, deleted] = await Promise.all([added.handle.undo(), b.softDeleteShortcut(first.id)]);
        assert('undo of an add removes that shortcut and leaves the rest', undone === true &&
            names(world.chromeLocal.shortcuts).join(',') === 'Two');
        assert('the undone add is tombstoned for sync', typeof JSON.parse(world.localStorageData._syncDeletedState).shortcuts[added.id] === 'number');
        assert('the soft delete happened too, with its handle', !!deleted && deleted.label === 'One');
        assert('undo of the delete puts it back at its place', (await deleted.undo()) === true && world.chromeLocal.shortcuts.length === 2);
        assert('the list holds both shortcuts again', !!second && names(world.chromeLocal.shortcuts).join(',') === 'One,Two');
    }

    // --- addBookmark and softDeleteFolder at the same time ---
    {
        const world = createWorld();
        world.chromeLocal.bookmarkFolders = [{ id: 'f1', name: 'Work', parentId: null, orderKey: '1024', position: 0, updatedAt: 1000 }];
        world.chromeLocal.bookmarks = [bookmark('b1', 'Inside', 'f1', 1024), bookmark('b2', 'Root', null, 1024)];
        const a = createPage(world);
        const b = createPage(world);
        const [deleteHandle, added] = await Promise.all([
            a.softDeleteFolder('f1'),
            b.addBookmark({ name: 'New one', url: 'https://new.test/' })
        ]);
        assert('the folder is gone', world.chromeLocal.bookmarkFolders.length === 0 && deleteHandle.label === 'Work');
        assert('its bookmark moved to the root and the new bookmark is kept', world.chromeLocal.bookmarks.length === 3 &&
            world.chromeLocal.bookmarks.every(function (x) { return x.folderId === null; }) &&
            ids(world.chromeLocal.bookmarks).indexOf(added.id) !== -1);
        assert('the move is counted', deleteHandle.movedCount === 1);
        assert('nothing is dirty before the undo window ends', dirtyKeys(world).length === 0);
        await deleteHandle.undo();
        assert('undo of the folder delete restores the folder and the moved bookmark', world.chromeLocal.bookmarkFolders.length === 1 &&
            world.chromeLocal.bookmarks.filter(function (x) { return x.id === 'b1'; })[0].folderId === 'f1' &&
            ids(world.chromeLocal.bookmarks).indexOf(added.id) !== -1);
    }

    // --- Edit, reorder and delete bookmarks from two pages ---
    {
        const world = createWorld();
        world.chromeLocal.bookmarks = [bookmark('a', 'A', null, 1024), bookmark('b', 'B', null, 2048), bookmark('c', 'C', null, 3072)];
        const a = createPage(world);
        const b = createPage(world);
        const results = await Promise.all([
            a.updateBookmark('a', { name: 'A edited' }),
            b.updateBookmarks(function (list) { a.reorderScopedItems(list, 'folderId', null, 2, 0, 'insert'); }),
            b.addBookmark({ name: 'D', url: 'https://d.test/' })
        ]);
        const byId = {};
        world.chromeLocal.bookmarks.forEach(function (x) { byId[x.id] = x; });
        assert('the edit, the reorder and the add all land', results[0] === true && byId.a.name === 'A edited' && names(world.chromeLocal.bookmarks).join(',') === 'A edited,B,C,D');
        assert('an edit of a missing bookmark resolves false', (await a.updateBookmark('nope', { name: 'x' })) === false);
        let threw = '';
        try { await a.updateBookmark('a', { name: '   ' }); } catch (e) { threw = e.message; }
        assert('a bad edit throws the same message and writes nothing more', threw === 'A bookmark needs a name and a link.' && byId.a.name === 'A edited' &&
            world.chromeLocal.bookmarks.filter(function (x) { return x.id === 'a'; })[0].name === 'A edited');
        const repaired = await a.repairBookmarkHierarchy();
        assert('repair with nothing to repair writes nothing and answers false', repaired === false);
    }

    // --- repairBookmarkHierarchy moves orphans to the root ---
    {
        const world = createWorld();
        world.chromeLocal.bookmarkFolders = [{ id: 'f2', name: 'Orphan folder', parentId: 'gone', orderKey: '1024', position: 0, updatedAt: 1000 }];
        world.chromeLocal.bookmarks = [bookmark('x', 'X', 'gone', 1024)];
        const a = createPage(world);
        assert('repair answers true when it changed something', (await a.repairBookmarkHierarchy()) === true);
        assert('orphans go to the root and both keys are dirty', world.chromeLocal.bookmarkFolders[0].parentId === null &&
            world.chromeLocal.bookmarks[0].folderId === null && dirtyKeys(world).join(',') === 'bookmarkFolders,bookmarks');
    }

    // --- Concurrent AI adds from two pages ---
    {
        const world = createWorld();
        const a = createPage(world);
        const b = createPage(world);
        const [one, two, three] = await Promise.all([
            a.addAiRail({ url: 'https://one.example/', side: 'left' }),
            b.addAiRail({ url: 'https://two.example/', side: 'left' }),
            b.addAiRail({ url: 'https://three.example/', side: 'right' })
        ]);
        const rails = world.chromeLocal.aiRails;
        assert('both pages keep their AI tool', rails.left.length === 2 && rails.right.length === 1 && !!one.id && !!two.id && !!three.id);
        assert('an AI add marks aiRails dirty', dirtyKeys(world).join(',') === 'aiRails');
        // Fill the left side, then one more from each page.
        for (let i = 0; i < 4; i++) await a.addAiRail({ url: 'https://fill' + i + '.example/', side: 'left' });
        let message = '';
        try { await b.addAiRail({ url: 'https://seventh.example/', side: 'left' }); } catch (e) { message = e.message; }
        assert('"side is full" reaches the caller unchanged', message.indexOf('The left side is full') === 0 && world.chromeLocal.aiRails.left.length === 6);
        const moved = await Promise.all([a.moveAiRail(one.id, 1), b.updateAiRail(two.id, { name: 'Two renamed', url: 'https://two.example/' })]);
        assert('a move and a rename from two pages both land', moved[0] === true && moved[1] === true &&
            world.chromeLocal.aiRails.left.some(function (x) { return x.name === 'Two renamed'; }));
        assert('an edit of a removed item resolves false', (await a.updateAiRail('gone', { name: 'x', url: 'https://x.example/' })) === false);
    }

    // --- AI soft delete, undo and commit ---
    {
        const world = createWorld();
        const a = createPage(world);
        const b = createPage(world);
        const item = await a.addAiRail({ url: 'https://claude.ai/', side: 'left' });
        const other = await b.addAiRail({ url: 'https://grok.com/', side: 'left' });
        const dirtyBefore = JSON.parse(world.localStorageData._syncDirtyState || '{}').aiRails;
        const handle = await a.softDeleteAiRail(item.id);
        assert('soft delete of an AI tool removes it and returns a handle', !!handle && handle.label === 'Claude' &&
            ids(world.chromeLocal.aiRails.left).join(',') === other.id);
        assert('soft delete does not touch the dirty stamp', JSON.parse(world.localStorageData._syncDirtyState || '{}').aiRails === dirtyBefore);
        const gone = await a.softDeleteAiRail('nope');
        assert('soft delete of an unknown AI tool resolves null', gone === null);
        assert('undo brings it back at its place', (await handle.undo()) === true && ids(world.chromeLocal.aiRails.left).join(',') === item.id + ',' + other.id);
        const second = await a.softDeleteAiRail(item.id);
        world.chromeLocal.aiRails.left.push({ id: item.id, url: 'https://claude.ai/', name: 'Claude', orderKey: '9999', addedAt: 1, updatedAt: 1 });
        await second.commit();
        assert('commit writes the tombstone and removes a copy a merge brought back', ids(world.chromeLocal.aiRails.left).join(',') === other.id &&
            typeof JSON.parse(world.localStorageData._syncDeletedState).aiRails[item.id] === 'number');
    }

    // --- Failed writes ---
    {
        const world = createWorld();
        world.chromeLocal.shortcuts = [{ id: 's', name: 'S', url: 'https://s.test/', position: 0, updatedAt: 1000 }];
        const a = createPage(world);
        world.failNextSet = true;
        let failure = '';
        try { await a.updateShortcuts(function (list) { list.push({ id: 'n', name: 'N', url: 'https://n.test/' }); }); } catch (e) { failure = e.message; }
        assert('a store change rejects when the write fails', failure.indexOf('QUOTA_BYTES') !== -1);
        assert('nothing was written and nothing is dirty', world.chromeLocal.shortcuts.length === 1 && dirtyKeys(world).length === 0);
        world.failNextSet = true;
        let resolved = false;
        await a.syncSet({ shortcuts: [] }).then(function () { resolved = true; });
        assert('a blind syncSet still resolves when the write fails', resolved === true);
        // A change that throws writes nothing and reaches the caller.
        let thrown = '';
        const before = world.writes;
        try { await a.updateShortcuts(function () { throw new Error('boom'); }); } catch (e) { thrown = e.message; }
        assert('a throw in change reaches the caller and writes nothing', thrown === 'boom' && world.writes === before);
        assert('the next change after a failure still runs (the lock was released)', (await a.updateShortcuts(function (list) { list.length = 0; return 'ok'; })) === 'ok');
    }

    // --- Theme choice ---
    {
        const world = createWorld();
        world.chromeLocal.customBg = 'https://old.test/bg.jpg';
        const a = createPage(world);
        assert('the same theme is not saved again', (await a.persistThemeChoice('https://old.test/bg.jpg')) === false && dirtyKeys(world).length === 0);
        const writesBefore = world.writes;
        assert('a new theme is saved and answers true', (await a.persistThemeChoice('https://new.test/bg.jpg')) === true && world.chromeLocal.customBg === 'https://new.test/bg.jpg');
        assert('a new theme marks customBg dirty with one write', dirtyKeys(world).join(',') === 'customBg' && world.writes === writesBefore + 1);
    }

    // --- Drag reorder helpers run under the lock too ---
    {
        const world = createWorld();
        world.chromeLocal.bookmarkFolders = [
            { id: 'f1', name: 'F1', parentId: null, orderKey: '1024', position: 0, updatedAt: 1000 },
            { id: 'f2', name: 'F2', parentId: null, orderKey: '2048', position: 1, updatedAt: 1000 }
        ];
        const a = createPage(world);
        const b = createPage(world);
        await Promise.all([
            a.updateFolders(function (folders) { a.reorderScopedItems(folders, 'parentId', null, 1, 0, 'swap'); a.normalizeScopedItems(folders, 'parentId', null); }),
            b.addFolder({ name: 'F3' })
        ]);
        const sorted = world.chromeLocal.bookmarkFolders.slice().sort(function (x, y) { return Number(x.orderKey) - Number(y.orderKey); });
        assert('a folder reorder and a folder add from two pages both land', sorted.length === 3 && sorted[0].id === 'f2' && sorted[1].id === 'f1' && sorted[2].name === 'F3');
    }

    console.log('local-lock tests passed');
})().catch(function (error) {
    console.error(error);
    process.exit(1);
});
