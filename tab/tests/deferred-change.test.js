// Run from the repo root: node tab/tests/deferred-change.test.js
const fs = require('fs');
const vm = require('vm');

function assert(label, condition) {
    if (!condition) throw new Error(label);
    console.log('PASS ' + label);
}

function clone(value) {
    return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function createContext() {
    const chromeLocal = {
        shortcuts: [],
        bookmarks: [],
        bookmarkFolders: [],
        customBg: null
    };
    const localStorageData = {
        _fbu: JSON.stringify({ uid: 'u1', email: 'u@test.local', token: 'token' }),
        _deleted: '{}',
        _syncDeletedState: JSON.stringify({ shortcuts: {}, bookmarks: {}, bookmarkFolders: {} })
    };
    const timeoutQueue = [];
    let nextTimeoutId = 1;
    let uuidCounter = 0;
    const windowListeners = {};
    const documentListeners = {};
    const remoteWrites = [];
    const remoteCollections = { shortcuts: [], bookmarks: [], bookmarkFolders: [] };

    const document = {
        visibilityState: 'visible',
        addEventListener: function (type, fn) { (documentListeners[type] = documentListeners[type] || []).push(fn); },
        getElementById: function () { return null; }
    };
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
            storage: {
                onChanged: { addListener: function () {} },
                local: {
                    get: function (keys, cb) {
                        const list = Array.isArray(keys) ? keys : [keys];
                        const result = {};
                        list.forEach(function (key) {
                            if (chromeLocal[key] !== undefined) result[key] = clone(chromeLocal[key]);
                        });
                        cb(result);
                    },
                    set: function (obj, cb) {
                        Object.assign(chromeLocal, clone(obj));
                        if (cb) cb();
                    }
                }
            },
            runtime: { sendMessage: function () {}, lastError: null }
        },
        document: document,
        window: {
            dispatchEvent: function () {},
            addEventListener: function (type, fn) { (windowListeners[type] = windowListeners[type] || []).push(fn); }
        },
        CustomEvent: function CustomEvent(type, init) { this.type = type; this.detail = init && init.detail; },
        syncGet: async function (key) { return clone(chromeLocal[key]); },
        syncGetMany: async function (keys) {
            const out = {};
            keys.forEach(function (k) { if (chromeLocal[k] !== undefined) out[k] = clone(chromeLocal[k]); });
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
        'tab/bookmarks-store.js',
        'tab/shortcuts-store.js'
    ].forEach(function (filePath) {
        vm.runInContext(fs.readFileSync(filePath, 'utf8'), context);
    });
    Object.assign(context, rawStorage);

    context.fbGet = async function (path) {
        if (path === 'users/u1/meta/sync') return { schemaVersion: 2 };
        return null;
    };
    context.fbSet = async function (path, obj) {
        remoteWrites.push({ path: path, obj: clone(obj) });
    };
    context.fbListCollectionAll = async function (path) {
        if (path === 'users/u1/shortcuts') return clone(remoteCollections.shortcuts);
        if (path === 'users/u1/bookmarks') return clone(remoteCollections.bookmarks);
        if (path === 'users/u1/bookmarkFolders') return clone(remoteCollections.bookmarkFolders);
        return [];
    };
    context.fbToken = async function () { return 'token'; };
    context.currentUser = { uid: 'u1', email: 'u@test.local', token: 'token' };
    context.syncInitialized = true;

    return {
        context: context,
        chromeLocal: chromeLocal,
        localStorageData: localStorageData,
        windowListeners: windowListeners,
        documentListeners: documentListeners,
        document: document,
        remoteWrites: remoteWrites,
        remoteCollections: remoteCollections,
        tombstones: function (collection) {
            return JSON.parse(localStorageData._syncDeletedState || '{}')[collection] || {};
        },
        dirtyKeys: function () {
            return Object.keys(JSON.parse(localStorageData._syncDirtyState || '{}')).sort();
        },
        activeTimeoutDelays: function () {
            return timeoutQueue.filter(function (t) { return !t.cleared; }).map(function (t) { return t.delay; });
        },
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
        localLinks: function (key) { return chromeLocal[key] || {}; }
    };
}

function flush() {
    return new Promise(function (resolve) { setImmediate(resolve); });
}

function bookmark(id, name, folderId, orderKey) {
    return { id: id, name: name, url: 'https://' + id + '.test/', folderId: folderId, orderKey: String(orderKey), position: 0, updatedAt: 1000 };
}

function orderIds(items, scopeField, scope) {
    return items
        .filter(function (item) { return (item[scopeField] || null) === scope; })
        .sort(function (a, b) { return Number(a.orderKey) - Number(b.orderKey); })
        .map(function (item) { return item.id; })
        .join(',');
}

(async function run() {
    // --- A soft delete leaves no tombstone and no dirty flag ---
    const del = createContext();
    del.chromeLocal.bookmarks = [bookmark('a', 'A', null, 1024), bookmark('b', 'B', null, 2048), bookmark('c', 'C', null, 3072)];
    const delHandle = await del.context.softDeleteBookmark('b');
    assert('softDeleteBookmark returns a handle with the name as label', !!delHandle && delHandle.label === 'B' && delHandle.isDone() === false);
    assert('soft delete removes the bookmark locally', orderIds(del.chromeLocal.bookmarks, 'folderId', null) === 'a,c');
    assert('soft delete writes no tombstone', Object.keys(del.tombstones('bookmarks')).length === 0);
    assert('soft delete writes no dirty flag', del.dirtyKeys().length === 0 && !del.context.isSyncDirty('bookmarks'));
    assert('soft delete starts the 5000 ms commit timer', del.activeTimeoutDelays().indexOf(5000) !== -1);
    assert('soft delete of an unknown id returns null', (await del.context.softDeleteBookmark('nope')) === null);

    // --- Commit adds both, and re-filters an id that came back ---
    del.chromeLocal.bookmarks.push(bookmark('b', 'B', null, 2048));
    await delHandle.commit();
    assert('commit writes the tombstone', typeof del.tombstones('bookmarks').b === 'number');
    assert('commit writes the dirty flag', del.dirtyKeys().join(',') === 'bookmarks');
    assert('commit re-filters an id a merge brought back', orderIds(del.chromeLocal.bookmarks, 'folderId', null) === 'a,c');
    assert('commit marks the handle done', delHandle.isDone() === true);
    assert('commit queues an autoSync', del.activeTimeoutDelays().indexOf(10000) !== -1);
    const tombstoneTime = del.tombstones('bookmarks').b;
    await delHandle.commit();
    assert('commit runs once', del.tombstones('bookmarks').b === tombstoneTime);

    // --- Undo after commit is a no-op ---
    const undoAfter = await delHandle.undo();
    assert('undo after commit returns false', undoAfter === false);
    assert('undo after commit leaves the bookmark deleted', orderIds(del.chromeLocal.bookmarks, 'folderId', null) === 'a,c');

    // --- The timer commits after 5000 ms ---
    const timed = createContext();
    timed.chromeLocal.bookmarks = [bookmark('a', 'A', null, 1024)];
    const timedHandle = await timed.context.softDeleteBookmark('a');
    await timed.runTimeout(5000);
    assert('the 5000 ms timer commits the delete', timedHandle.isDone() && typeof timed.tombstones('bookmarks').a === 'number' && timed.dirtyKeys().indexOf('bookmarks') !== -1);

    // --- Undo restores the same orderKey and order ---
    const undo = createContext();
    undo.chromeLocal.bookmarks = [
        bookmark('a', 'A', null, 1024),
        bookmark('b', 'B', null, 2048),
        bookmark('c', 'C', null, 3072),
        bookmark('x', 'X', 'f1', 1024)
    ];
    const beforeIds = undo.chromeLocal.bookmarks.map(function (b) { return b.id; }).join(',');
    const undoHandle = await undo.context.softDeleteBookmark('b');
    const undone = await undoHandle.undo();
    const restored = undo.chromeLocal.bookmarks.filter(function (b) { return b.id === 'b'; })[0];
    assert('undo returns true before commit', undone === true);
    assert('undo restores the same orderKey', !!restored && restored.orderKey === '2048' && restored.name === 'B' && restored.folderId === null);
    assert('undo restores the same order', orderIds(undo.chromeLocal.bookmarks, 'folderId', null) === 'a,b,c');
    assert('undo restores the same array index', undo.chromeLocal.bookmarks.map(function (b) { return b.id; }).join(',') === beforeIds);
    assert('undo writes no tombstone', Object.keys(undo.tombstones('bookmarks')).length === 0);
    assert('undo is a fresh edit: updatedAt is now and the bookmark is marked dirty', restored.updatedAt > 1000 && undo.dirtyKeys().join(',') === 'bookmarks');
    assert('undo cancels the timer', undoHandle.isDone() && undo.activeTimeoutDelays().indexOf(5000) === -1);
    assert('a second undo is a no-op', (await undoHandle.undo()) === false);

    // --- Folder delete, commit and undo ---
    function folderFixture() {
        const t = createContext();
        t.chromeLocal.bookmarkFolders = [
            { id: 'F', name: 'F', parentId: null, orderKey: '1024', position: 0, updatedAt: 1000 },
            { id: 'G', name: 'G', parentId: 'F', orderKey: '1024', position: 0, updatedAt: 1000 },
            { id: 'K', name: 'K', parentId: null, orderKey: '2048', position: 1, updatedAt: 1000 }
        ];
        t.chromeLocal.bookmarks = [
            bookmark('b1', 'B1', 'F', 1024),
            bookmark('b2', 'B2', 'G', 1024),
            bookmark('b3', 'B3', null, 1024),
            bookmark('b4', 'B4', 'K', 1024)
        ];
        return t;
    }
    const fold = folderFixture();
    const foldHandle = await fold.context.softDeleteFolder('F');
    const movedOf = function (id) { return fold.chromeLocal.bookmarks.filter(function (b) { return b.id === id; })[0]; };
    assert('softDeleteFolder returns a handle with label and movedCount', !!foldHandle && foldHandle.label === 'F' && foldHandle.movedCount === 2);
    assert('folder delete removes the folder and its subfolders locally', fold.chromeLocal.bookmarkFolders.map(function (f) { return f.id; }).join(',') === 'K');
    assert('folder delete moves bookmarks to the parent (today\'s rule)', movedOf('b1').folderId === null && movedOf('b2').folderId === null && movedOf('b4').folderId === 'K');
    assert('folder delete writes no tombstone and no dirty flag', Object.keys(fold.tombstones('bookmarkFolders')).length === 0 && fold.dirtyKeys().length === 0);
    assert('moved bookmarks land after the existing root bookmarks', Number(movedOf('b1').orderKey) > Number(movedOf('b3').orderKey) && Number(movedOf('b2').orderKey) > Number(movedOf('b1').orderKey));

    await foldHandle.undo();
    assert('folder undo restores the subtree', fold.chromeLocal.bookmarkFolders.map(function (f) { return f.id; }).sort().join(',') === 'F,G,K'
        && fold.chromeLocal.bookmarkFolders.filter(function (f) { return f.id === 'G'; })[0].parentId === 'F');
    assert('folder undo restores the moved folderIds', movedOf('b1').folderId === 'F' && movedOf('b2').folderId === 'G' && movedOf('b3').folderId === null);
    assert('folder undo restores the moved orderKeys', movedOf('b1').orderKey === '1024' && movedOf('b2').orderKey === '1024' && movedOf('b3').orderKey === '1024');
    assert('folder undo writes no tombstone', Object.keys(fold.tombstones('bookmarkFolders')).length === 0);
    assert('folder undo restores with updatedAt now and marks folders and bookmarks dirty',
        fold.chromeLocal.bookmarkFolders.filter(function (f) { return f.id === 'F' || f.id === 'G'; }).every(function (f) { return f.updatedAt > 1000; })
        && movedOf('b1').updatedAt > 1000 && movedOf('b2').updatedAt > 1000
        && fold.dirtyKeys().join(',') === 'bookmarkFolders,bookmarks');

    const foldTouched = folderFixture();
    const foldTouchedHandle = await foldTouched.context.softDeleteFolder('F');
    foldTouched.chromeLocal.bookmarks.filter(function (b) { return b.id === 'b1'; })[0].folderId = 'K';
    await foldTouchedHandle.undo();
    assert('folder undo skips a bookmark that no longer sits where the delete put it',
        foldTouched.chromeLocal.bookmarks.filter(function (b) { return b.id === 'b1'; })[0].folderId === 'K'
        && foldTouched.chromeLocal.bookmarks.filter(function (b) { return b.id === 'b2'; })[0].folderId === 'G');

    const foldCommit = folderFixture();
    const foldCommitHandle = await foldCommit.context.softDeleteFolder('F');
    await foldCommitHandle.commit();
    assert('folder commit tombstones the whole subtree', typeof foldCommit.tombstones('bookmarkFolders').F === 'number' && typeof foldCommit.tombstones('bookmarkFolders').G === 'number' && !foldCommit.tombstones('bookmarkFolders').K);
    assert('folder commit marks folders and moved bookmarks dirty', foldCommit.dirtyKeys().join(',') === 'bookmarkFolders,bookmarks');
    assert('folder undo after commit is a no-op', (await foldCommitHandle.undo()) === false && foldCommit.chromeLocal.bookmarkFolders.length === 1);
    assert('folder delete of an unknown id returns null', (await foldCommit.context.softDeleteFolder('nope')) === null);

    // --- Undo of an add writes a tombstone ---
    const add = createContext();
    const added = await add.context.addBookmark({ url: 'https://added.test/', name: 'Added', folderId: null, localUrl: 'http://localhost:3000/' });
    assert('addBookmark writes locally and returns {id, handle}', add.chromeLocal.bookmarks.length === 1 && add.chromeLocal.bookmarks[0].id === added.id && !!added.handle);
    assert('addBookmark does not mark dirty before commit', add.dirtyKeys().length === 0 && Object.keys(add.tombstones('bookmarks')).length === 0);
    assert('addBookmark sets the local link now', (add.localLinks('_bookmarkLocalLinks'))[added.id] === 'http://localhost:3000/');
    await added.handle.undo();
    assert('undo of an add removes it', add.chromeLocal.bookmarks.length === 0);
    assert('undo of an add writes a tombstone', typeof add.tombstones('bookmarks')[added.id] === 'number');
    assert('undo of an add marks dirty', add.dirtyKeys().join(',') === 'bookmarks');
    assert('undo of an add clears the local link', !(add.localLinks('_bookmarkLocalLinks'))[added.id]);

    const addKeep = createContext();
    const kept = await addKeep.context.addBookmark({ url: 'https://kept.test/', name: 'Kept' });
    await kept.handle.commit();
    assert('commit of an add marks dirty and writes no tombstone', addKeep.dirtyKeys().join(',') === 'bookmarks' && Object.keys(addKeep.tombstones('bookmarks')).length === 0);
    assert('undo of a committed add is a no-op', (await kept.handle.undo()) === false && addKeep.chromeLocal.bookmarks.length === 1);

    const addFolder = createContext();
    const longName = 'x'.repeat(40);
    const newFolder = await addFolder.context.addFolder({ name: longName, parentId: null });
    assert('addFolder caps the name at 30 characters', addFolder.chromeLocal.bookmarkFolders[0].name.length === 30);
    await newFolder.handle.undo();
    assert('undo of a folder add writes a tombstone', typeof addFolder.tombstones('bookmarkFolders')[newFolder.id] === 'number' && addFolder.chromeLocal.bookmarkFolders.length === 0);

    let threw = false;
    try { await add.context.addBookmark({ url: 'javascript:alert(1)', name: 'Bad' }); } catch (e) { threw = true; }
    assert('addBookmark rejects an unsafe link', threw === true && add.chromeLocal.bookmarks.length === 0);

    // --- updateBookmark marks dirty at once ---
    const edit = createContext();
    edit.chromeLocal.bookmarks = [bookmark('a', 'A', null, 1024), bookmark('b', 'B', 'f1', 1024)];
    const editOk = await edit.context.updateBookmark('a', { name: 'A2', url: 'https://a2.test/', folderId: 'f1', localUrl: '' });
    const editedA = edit.chromeLocal.bookmarks.filter(function (b) { return b.id === 'a'; })[0];
    assert('updateBookmark edits and moves the bookmark', editOk === true && editedA.name === 'A2' && editedA.folderId === 'f1' && Number(editedA.orderKey) > 1024);
    assert('updateBookmark marks dirty at once', edit.dirtyKeys().join(',') === 'bookmarks');
    assert('updateBookmark of an unknown id returns false', (await edit.context.updateBookmark('nope', { name: 'x', url: 'https://x.test/' })) === false);

    // --- Reading helpers ---
    const read = createContext();
    read.chromeLocal.bookmarkFolders = [
        { id: 'F', name: 'F', parentId: null, orderKey: '2048', position: 1, updatedAt: 1 },
        { id: 'E', name: 'E', parentId: null, orderKey: '1024', position: 0, updatedAt: 1 },
        { id: 'G', name: 'G', parentId: 'F', orderKey: '1024', position: 0, updatedAt: 1 }
    ];
    read.chromeLocal.bookmarks = [bookmark('r2', 'R2', null, 2048), bookmark('r1', 'R1', null, 1024), bookmark('g1', 'G1', 'G', 1024), bookmark('f1', 'F1', 'F', 1024)];
    const level = await read.context.listLevel(null);
    assert('listLevel returns sorted folders and bookmarks', level.folders.map(function (f) { return f.id; }).join(',') === 'E,F' && level.bookmarks.map(function (b) { return b.id; }).join(',') === 'r1,r2');
    assert('countFolderItems counts direct children', read.context.countFolderItems('F', read.chromeLocal.bookmarkFolders, read.chromeLocal.bookmarks) === 2);
    assert('countFolderBookmarks counts the whole subtree', read.context.countFolderBookmarks('F', read.chromeLocal.bookmarkFolders, read.chromeLocal.bookmarks) === 2);
    const found = await read.context.findBookmarksByUrl('https://r1.test/#section');
    assert('findBookmarksByUrl ignores the fragment', found.length === 1 && found[0].id === 'r1');

    // --- Shortcuts ---
    const sc = createContext();
    sc.chromeLocal.shortcuts = [
        { id: 's1', name: 'S1', url: 'https://s1.test/', orderKey: '1024', position: 0, updatedAt: 1000 },
        { id: 's2', name: 'S2', url: 'https://s2.test/', orderKey: '2048', position: 1, updatedAt: 1000 },
        { id: 's3', name: 'S3', url: 'https://s3.test/', orderKey: '3072', position: 2, updatedAt: 1000 }
    ];
    const scHandle = await sc.context.softDeleteShortcut('s2');
    assert('softDeleteShortcut removes locally with no tombstone and no dirty flag', sc.chromeLocal.shortcuts.length === 2 && Object.keys(sc.tombstones('shortcuts')).length === 0 && sc.dirtyKeys().length === 0 && scHandle.label === 'S2');
    await scHandle.undo();
    assert('shortcut undo puts the tile back in the same place', sc.chromeLocal.shortcuts.map(function (s) { return s.id + ':' + s.orderKey; }).join(',') === 's1:1024,s2:2048,s3:3072');
    const scHandle2 = await sc.context.softDeleteShortcut('s2');
    await scHandle2.commit();
    assert('shortcut commit writes tombstone and dirty flag', typeof sc.tombstones('shortcuts').s2 === 'number' && sc.dirtyKeys().join(',') === 'shortcuts');

    const scNew = createContext();
    const savedNew = await scNew.context.saveShortcut({ name: 'New', url: 'https://new.test/', localUrl: '' });
    assert('saveShortcut adds locally with a handle and no dirty flag', savedNew.created === true && !!savedNew.handle && scNew.chromeLocal.shortcuts.length === 1 && scNew.dirtyKeys().length === 0);
    await savedNew.handle.undo();
    assert('undo of a shortcut add writes a tombstone', typeof scNew.tombstones('shortcuts')[savedNew.id] === 'number' && scNew.chromeLocal.shortcuts.length === 0);
    const savedEdit = await sc.context.saveShortcut({ id: 's1', name: 'S1b', url: 'https://s1.test/', localUrl: '' });
    assert('saveShortcut edit marks dirty at once and has no handle', savedEdit.created === false && savedEdit.handle === null && sc.chromeLocal.shortcuts.filter(function (s) { return s.id === 's1'; })[0].name === 'S1b');

    // --- commitAll is called inside fbSaveAll ---
    const save = createContext();
    save.chromeLocal.bookmarks = [bookmark('keep', 'Keep', null, 1024), bookmark('gone', 'Gone', null, 2048)];
    save.remoteCollections.bookmarks = [
        { id: 'keep', name: 'Keep', url: 'https://keep.test/', folderId: null, orderKey: '1024', updatedAt: 1000, rev: 1000, deletedAt: null },
        { id: 'gone', name: 'Gone', url: 'https://gone.test/', folderId: null, orderKey: '2048', updatedAt: 1000, rev: 1000, deletedAt: null }
    ];
    const saveHandle = await save.context.softDeleteBookmark('gone');
    assert('before fbSaveAll nothing is committed', saveHandle.isDone() === false && save.dirtyKeys().length === 0);
    await save.context.fbSaveAll();
    assert('fbSaveAll commits open deferred changes first', saveHandle.isDone() === true && typeof save.tombstones('bookmarks').gone === 'number');
    assert('fbSaveAll pushes the tombstone of a soft-deleted bookmark', save.remoteWrites.some(function (w) {
        return w.path === 'users/u1/bookmarks/gone' && typeof w.obj.deletedAt === 'number';
    }));
    assert('fbSaveAll does not push the restore of a kept bookmark', !save.remoteWrites.some(function (w) { return w.path === 'users/u1/bookmarks/keep' && w.obj.deletedAt; }));
    assert('fbSaveAll sets the synced state', save.localStorageData._syncState === 'synced' && Number(save.localStorageData._lastSyncedAt) > 0);

    // --- The pagehide flush writes the tombstone synchronously ---
    const hide = createContext();
    hide.chromeLocal.bookmarks = [bookmark('a', 'A', null, 1024), bookmark('b', 'B', null, 2048)];
    const hideHandle = await hide.context.softDeleteBookmark('a');
    assert('the pagehide listener is registered', (hide.windowListeners.pagehide || []).length === 1);
    hide.windowListeners.pagehide[0]();
    assert('the pagehide flush writes the tombstone synchronously', typeof hide.tombstones('bookmarks').a === 'number');
    assert('the pagehide flush writes the dirty flag synchronously', hide.dirtyKeys().join(',') === 'bookmarks' && hideHandle.isDone() === true);

    assert('there is no visibilitychange listener', (hide.documentListeners.visibilitychange || []).length === 0);
    const vis = createContext();
    vis.chromeLocal.bookmarks = [bookmark('a', 'A', null, 1024)];
    const visHandle = await vis.context.softDeleteBookmark('a');
    vis.document.visibilityState = 'hidden';
    (vis.documentListeners.visibilitychange || []).forEach(function (fn) { fn(); });
    assert('switching tabs does not commit, so Undo still works', visHandle.isDone() === false && vis.dirtyKeys().length === 0 && (await visHandle.undo()) === true && vis.chromeLocal.bookmarks.length === 1);


    // --- Undo respects tombstones that arrive during the window ---
    function tombstone(t, collection, id) {
        const state = JSON.parse(t.localStorageData._syncDeletedState);
        state[collection][id] = Date.now();
        t.localStorageData._syncDeletedState = JSON.stringify(state);
    }
    const tb = createContext();
    tb.chromeLocal.bookmarks = [bookmark('a', 'A', null, 1024), bookmark('b', 'B', null, 2048)];
    const tbHandle = await tb.context.softDeleteBookmark('b');
    tombstone(tb, 'bookmarks', 'b');
    assert('undo resolves false when the id was tombstoned elsewhere', (await tbHandle.undo()) === false);
    assert('undo does not re-insert a tombstoned bookmark', orderIds(tb.chromeLocal.bookmarks, 'folderId', null) === 'a');
    assert('undo of a tombstoned bookmark marks nothing dirty', tb.dirtyKeys().length === 0);

    const back = createContext();
    back.chromeLocal.bookmarks = [bookmark('a', 'A', null, 1024), bookmark('b', 'B', null, 2048)];
    const backHandle = await back.context.softDeleteBookmark('b');
    back.chromeLocal.bookmarks.push(Object.assign(bookmark('b', 'B pulled', null, 2048), { updatedAt: 5000 }));
    assert('undo resolves true when a pull brought the item back', (await backHandle.undo()) === true);
    assert('undo keeps the item the pull brought back (no duplicate)', back.chromeLocal.bookmarks.filter(function (b) { return b.id === 'b'; }).length === 1
        && back.chromeLocal.bookmarks.filter(function (b) { return b.id === 'b'; })[0].name === 'B pulled' && back.dirtyKeys().length === 0);

    const tbFolder = folderFixture();
    const tbFolderHandle = await tbFolder.context.softDeleteFolder('F');
    tombstone(tbFolder, 'bookmarkFolders', 'F');
    assert('folder undo resolves false when the folder was tombstoned elsewhere', (await tbFolderHandle.undo()) === false);
    assert('folder undo does not re-insert a tombstoned folder or move its bookmarks', tbFolder.chromeLocal.bookmarkFolders.map(function (f) { return f.id; }).join(',') === 'K'
        && tbFolder.chromeLocal.bookmarks.filter(function (b) { return b.id === 'b1'; })[0].folderId === null);

    const tbSub = folderFixture();
    const tbSubHandle = await tbSub.context.softDeleteFolder('F');
    tombstone(tbSub, 'bookmarkFolders', 'G');
    assert('folder undo resolves true when only a subfolder was tombstoned', (await tbSubHandle.undo()) === true);
    assert('folder undo leaves the tombstoned subfolder and its bookmark where the delete put them',
        tbSub.chromeLocal.bookmarkFolders.map(function (f) { return f.id; }).sort().join(',') === 'F,K'
        && tbSub.chromeLocal.bookmarks.filter(function (b) { return b.id === 'b2'; })[0].folderId === null
        && tbSub.chromeLocal.bookmarks.filter(function (b) { return b.id === 'b1'; })[0].folderId === 'F');

    const tbSc = createContext();
    tbSc.chromeLocal.shortcuts = [{ id: 's1', name: 'S1', url: 'https://s1.test/', orderKey: '1024', position: 0, updatedAt: 1000 }];
    const tbScHandle = await tbSc.context.softDeleteShortcut('s1');
    tombstone(tbSc, 'shortcuts', 's1');
    assert('shortcut undo resolves false when tombstoned elsewhere and does not re-insert', (await tbScHandle.undo()) === false && tbSc.chromeLocal.shortcuts.length === 0);
    sc.chromeLocal.shortcuts = sc.chromeLocal.shortcuts.filter(function (s) { return s.id !== 's3'; });
    const scBack = await sc.context.softDeleteShortcut('s1');
    sc.chromeLocal.shortcuts.push({ id: 's1', name: 'pulled', url: 'https://s1.test/', orderKey: '1024', position: 0, updatedAt: 9000 });
    assert('shortcut undo keeps one the pull brought back', (await scBack.undo()) === true && sc.chromeLocal.shortcuts.filter(function (s) { return s.id === 's1'; }).length === 1);

    const tbAdd = createContext();
    const tbAdded = await tbAdd.context.addBookmark({ url: 'https://z.test/', name: 'Z' });
    tombstone(tbAdd, 'bookmarks', tbAdded.id);
    assert('undo of an add that was deleted elsewhere resolves false and leaves it removed', (await tbAdded.handle.undo()) === false && tbAdd.chromeLocal.bookmarks.length === 0);

    // --- Undo of a folder delete wins over bookmarks another page pushed ---
    const fresh = folderFixture();
    const freshHandle = await fresh.context.softDeleteFolder('F');
    await freshHandle.undo();
    const freshB1 = fresh.chromeLocal.bookmarks.filter(function (b) { return b.id === 'b1'; })[0];
    assert('undo keeps the same orderKey but uses a new updatedAt', freshB1.orderKey === '1024' && freshB1.updatedAt > 1000 && freshB1.updatedAt >= Date.now() - 5000);
    assert('undo marks bookmarks and bookmarkFolders dirty so the restored state is pushed', fresh.dirtyKeys().join(',') === 'bookmarkFolders,bookmarks');

    // --- Undo of an added folder applies the folder delete rules to what is inside it now ---
    const af = createContext();
    af.chromeLocal.bookmarks = [bookmark('r1', 'R1', null, 1024)];
    const newF = await af.context.addFolder({ name: 'New', parentId: null });
    const sub = await af.context.addFolder({ name: 'Sub', parentId: newF.id });
    const inBm = await af.context.addBookmark({ url: 'https://in.test/', name: 'In', folderId: newF.id });
    const inSub = await af.context.addBookmark({ url: 'https://insub.test/', name: 'InSub', folderId: sub.id });
    assert('an undo window lets other items be added into a new folder', af.chromeLocal.bookmarks.length === 3);
    assert('undo of the added folder resolves true', (await newF.handle.undo()) === true);
    const afIds = af.chromeLocal.bookmarkFolders.map(function (f) { return f.id; });
    assert('undo of an added folder deletes the folder and its subfolder', afIds.indexOf(newF.id) === -1 && afIds.indexOf(sub.id) === -1);
    assert('undo of an added folder tombstones the folder and the deleted subfolder', typeof af.tombstones('bookmarkFolders')[newF.id] === 'number' && typeof af.tombstones('bookmarkFolders')[sub.id] === 'number');
    assert('undo of an added folder moves its bookmarks to the parent', af.chromeLocal.bookmarks.filter(function (b) { return b.id === inBm.id || b.id === inSub.id; }).every(function (b) { return b.folderId === null; }));
    assert('undo of an added folder marks folders and bookmarks dirty', af.dirtyKeys().join(',') === 'bookmarkFolders,bookmarks');

    // --- A merge keeps a tombstone another page wrote while it was running ---
    const merge = createContext();
    merge.chromeLocal.bookmarks = [bookmark('local', 'Local', null, 1024)];
    merge.remoteCollections.bookmarks = [
        { id: 'remote', name: 'Remote', url: 'https://remote.test/', folderId: null, orderKey: '2048', updatedAt: 1000, rev: 1000, deletedAt: null }
    ];
    // The merge writes with syncSetUnlocked (it holds the local data lock).
    const realSyncSetUnlocked = merge.context.syncSetUnlocked;
    merge.context.syncSetUnlocked = async function (obj) {
        await realSyncSetUnlocked(obj);
        // Another page commits a delete while this merge is writing.
        const state = JSON.parse(merge.localStorageData._syncDeletedState);
        state.bookmarks.other = 4242;
        merge.localStorageData._syncDeletedState = JSON.stringify(state);
    };
    merge.context.markSyncDirty('bookmarks');
    await merge.context.fbSaveAll();
    assert('the merge applied the remote bookmark', merge.chromeLocal.bookmarks.some(function (b) { return b.id === 'remote'; }));
    assert('a tombstone another page wrote mid-merge is not lost', merge.tombstones('bookmarks').other === 4242);

    const prune = createContext();
    prune.localStorageData._syncDeletedState = JSON.stringify({ shortcuts: {}, bookmarks: { stale: 1 }, bookmarkFolders: {} });
    prune.chromeLocal.bookmarks = [bookmark('local', 'Local', null, 1024)];
    prune.remoteCollections.bookmarks = [
        { id: 'remote', name: 'Remote', url: 'https://remote.test/', folderId: null, orderKey: '2048', updatedAt: 1000, rev: 1000, deletedAt: null }
    ];
    prune.context.markSyncDirty('bookmarks');
    await prune.context.fbSaveAll();
    assert('a tombstone older than the TTL that no remote write confirmed is kept', prune.tombstones('bookmarks').stale === 1);

    const confirmed = createContext();
    confirmed.localStorageData._syncDeletedState = JSON.stringify({ shortcuts: {}, bookmarks: { stale: 1 }, bookmarkFolders: {} });
    confirmed.chromeLocal.bookmarks = [bookmark('local', 'Local', null, 1024)];
    confirmed.remoteCollections.bookmarks = [
        { id: 'stale', deletedAt: 1, rev: 1 },
        { id: 'remote', name: 'Remote', url: 'https://remote.test/', folderId: null, orderKey: '2048', updatedAt: 1000, rev: 1000, deletedAt: null }
    ];
    confirmed.context.markSyncDirty('bookmarks');
    await confirmed.context.fbSaveAll();
    assert('a tombstone older than the TTL that the remote has is pruned', confirmed.tombstones('bookmarks').stale === undefined);

    // --- Dirty flags are cleared only up to the time the sync started ---
    const stamp = createContext();
    stamp.chromeLocal.bookmarks = [bookmark('local', 'Local', null, 1024)];
    stamp.context.markSyncDirty('bookmarks');
    let markedMidSync = false;
    stamp.context.fbSet = async function (path, obj) {
        stamp.remoteWrites.push({ path: path, obj: clone(obj) });
        if (!markedMidSync) {
            markedMidSync = true;
            await new Promise(function (resolve) { setTimeout(resolve, 8); });
            stamp.context.markSyncDirty('shortcuts');
        }
    };
    await stamp.context.fbSaveAll();
    assert('a change marked dirty after the sync started stays dirty', markedMidSync && stamp.context.isSyncDirty('shortcuts') === true);
    assert('dirty keys marked before the sync started are cleared', stamp.context.isSyncDirty('bookmarks') === false);
    const clearTest = createContext();
    clearTest.context.markSyncDirty('bookmarks');
    clearTest.context.clearSyncDirty(['bookmarks']);
    assert('clearSyncDirty without a stamp still clears everything', clearTest.context.isSyncDirty('bookmarks') === false);

    // --- Sync state hook ---
    const state = createContext();
    const events = [];
    state.context.window.dispatchEvent = function (event) { events.push(event); };
    state.context.setSyncIcon('syncing');
    assert('setSyncIcon stores the state and fires syncstatechange', state.localStorageData._syncState === 'syncing' && events.length === 1 && events[0].type === 'syncstatechange' && events[0].detail.state === 'syncing');
    assert('setSyncIcon only writes _lastSyncedAt on synced', state.localStorageData._lastSyncedAt === undefined);
})().catch(function (err) {
    console.error('FAIL ' + err.message);
    if (err.stack) console.error(err.stack);
    process.exit(1);
});
