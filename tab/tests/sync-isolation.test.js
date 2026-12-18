// Run from the repo root: node tab/tests/sync-isolation.test.js
// Local edits during a merge (the local data lock), account isolation (owner mark, parking on a sign-in to
// another account), and legacy items without id or stamp. The harness is tab/tests/sync-harness.js.
const H = require('./sync-harness.js');
const assert = H.assert;
const clone = H.clone;
const shortcut = H.shortcut;
const remoteShortcut = H.remoteShortcut;
const signInAs = H.signInAs;

function activeIds(list) {
    return list.filter(function (d) { return !d.deletedAt; }).map(function (d) { return d.id; }).sort().join(',');
}

(async function run() {
    // --- 1. A second page saves a shortcut while the merge runs: it is kept, stays dirty, and the next push uploads it ---
    {
        const shared = H.createShared();
        shared.chromeLocal.shortcuts = [shortcut('a')];
        shared.remoteByUid.u1.shortcuts = [remoteShortcut('r', { updatedAt: 3000, rev: 3000 })];
        const first = H.createPage(shared);
        const second = H.createPage(shared);
        first.context.markSyncDirty('shortcuts');
        let added = null;
        // Right after the push read the local data for its merge, the other page saves (it waits for the lock).
        first.hooks.afterReadMany = function (keys) {
            if (keys.indexOf('aiRails') !== -1 && !added) {
                first.hooks.afterReadMany = null;
                added = H.sleep(5).then(function () { return H.addShortcutThroughLock(second, shortcut('late', { orderKey: '9000', updatedAt: 5000 })); });
            }
        };
        await first.context.fbSaveAll();
        await added;
        const ids = shared.chromeLocal.shortcuts.map(function (s) { return s.id; }).sort().join(',');
        assert('the shortcut saved during the merge is kept next to the merged ones', ids === 'a,late,r');
        assert('it is not uploaded by the push that was already merging', activeIds(shared.remoteByUid.u1.shortcuts) === 'a,r');
        assert('and it stays dirty', first.context.isSyncDirty('shortcuts'));
        await first.context.fbSaveAll();
        assert('the next push uploads it and clears the flag', activeIds(shared.remoteByUid.u1.shortcuts) === 'a,late,r' && !first.context.isSyncDirty('shortcuts'));
        assert('the local lock is held by one holder at a time', shared.locks.stats('mct-local').maxActive === 1);
    }

    // --- 2. The same during the id save of a legacy item ---
    {
        const shared = H.createShared();
        shared.chromeLocal.shortcuts = [{ name: 'old', url: 'https://old.test/' }];
        const first = H.createPage(shared);
        const second = H.createPage(shared);
        first.context.markSyncDirty('shortcuts');
        let added = null;
        first.hooks.afterReadMany = function (keys) {
            if (keys.indexOf('bookmarkFolders') !== -1 && keys.indexOf('customBg') === -1 && !added) {
                first.hooks.afterReadMany = null;
                added = H.addShortcutThroughLock(second, shortcut('late', { orderKey: '9000', updatedAt: 5000 }));
            }
        };
        await first.context.fbSaveAll();
        await added;
        const names = shared.chromeLocal.shortcuts.map(function (s) { return s.name; }).sort().join(',');
        assert('the shortcut saved while the id was being saved is not lost', names === 'late,old');
        assert('the legacy item got its id', shared.chromeLocal.shortcuts.every(function (s) { return typeof s.id === 'string' && s.id; }));
    }

    // --- 4. A sign-in to another account during the final batch: no "synced", the dirty flag stays ---
    {
        const shared = H.createShared();
        shared.chromeLocal.shortcuts = [shortcut('a')];
        shared.chromeLocal._syncOwnerUid = 'u1';
        const page = H.createPage(shared);
        page.context.markSyncDirty('shortcuts');
        page.hooks.afterSet = function (path) {
            if (path.indexOf('/shortcuts/') !== -1) signInAs(shared, 'u2', 'g2');
        };
        await page.context.fbSaveAll();
        assert('the dirty flag is not cleared when the account changed during the last batch', page.context.isSyncDirty('shortcuts'));
        assert('and it is not reported as synced', shared.localStorageData._syncState !== 'synced');
    }

    // --- 5. A computer without an owner (fresh install): local data is adopted and uploaded ---
    {
        const shared = H.createShared();
        shared.chromeLocal.shortcuts = [shortcut('mine')];
        const page = H.createPage(shared);
        page.context.markSyncDirty('shortcuts');
        await page.context.fbSaveAll();
        assert('the first sync uploads the local shortcut', activeIds(shared.remoteByUid.u1.shortcuts) === 'mine');
        assert('and the computer now belongs to that account', shared.chromeLocal._syncOwnerUid === 'u1');
        assert('the owner mark is not mirrored to localStorage', shared.localStorageData._syncOwnerUid === undefined);
    }

    // --- 7. Upgrade: a signed-in computer gets its owner mark at startup, a signed-out one does not ---
    {
        const shared = H.createShared();
        shared.chromeLocal.shortcuts = [shortcut('mine')];
        const page = H.createPage(shared);
        await page.context.initSync();
        assert('initSync marks the signed-in account as owner', shared.chromeLocal._syncOwnerUid === 'u1');
        const out = H.createShared();
        delete out.localStorageData._fbu;
        const outPage = H.createPage(out);
        await outPage.context.initSync();
        assert('signed out: no owner is made up', out.chromeLocal._syncOwnerUid === undefined);
        const had = H.createShared();
        had.chromeLocal._syncOwnerUid = 'u7';
        const hadPage = H.createPage(had);
        await hadPage.context.initSync();
        assert('an existing owner mark is never replaced by initSync', had.chromeLocal._syncOwnerUid === 'u7');
    }

    // --- 8. Local data of another account: nothing is written, either way ---
    {
        const shared = H.createShared();
        shared.chromeLocal.shortcuts = [shortcut('theirs')];
        shared.chromeLocal._syncOwnerUid = 'u9';
        shared.remoteByUid.u1.shortcuts = [remoteShortcut('r', { updatedAt: 3000, rev: 3000 })];
        const page = H.createPage(shared);
        page.context.markSyncDirty('shortcuts');
        await page.context.fbSaveAll();
        assert('nothing is uploaded from another account\'s data', shared.remoteWrites.length === 0);
        assert('the local data is untouched', shared.chromeLocal.shortcuts.length === 1 && shared.chromeLocal.shortcuts[0].id === 'theirs');
        assert('the error state shows and the dirty flag stays', shared.localStorageData._syncState === 'error' && page.context.isSyncDirty('shortcuts'));
        const pull = H.createShared();
        pull.chromeLocal._syncOwnerUid = 'u9';
        pull.remoteByUid.u1.shortcuts = [remoteShortcut('r', { updatedAt: 3000, rev: 3000 })];
        const pullPage = H.createPage(pull);
        await pullPage.context.fbLoadAll();
        assert('a pull writes nothing local either', pull.chromeLocal.shortcuts.length === 0 && pull.localStorageData._syncState === 'error');
    }

    // --- 9. Items from the first versions (no id, no stamp) ---
    {
        // One local item without id, and the same one on the remote under an id 2.3.0 made up.
        const shared = H.createShared();
        shared.chromeLocal.shortcuts = [{ name: 'dup', url: 'https://dup.test/' }];
        shared.remoteByUid.u1.shortcuts = [remoteShortcut('uuid-remote', { name: 'dup', url: 'https://dup.test/', updatedAt: 4000, rev: 4000 })];
        const page = H.createPage(shared);
        page.context.markSyncDirty('shortcuts');
        await page.context.fbSaveAll();
        await page.context.fbSaveAll();
        assert('the item takes the id of its remote counterpart', shared.chromeLocal.shortcuts.length === 1 && shared.chromeLocal.shortcuts[0].id === 'uuid-remote');
        assert('there is still one remote item after two syncs', activeIds(shared.remoteByUid.u1.shortcuts) === 'uuid-remote');
        assert('it keeps the remote stamp', shared.chromeLocal.shortcuts[0].updatedAt === 4000);

        // Two id-less items, one counterpart on the remote: one to one.
        const two = H.createShared();
        two.chromeLocal.shortcuts = [{ name: 'dup', url: 'https://dup.test/', orderKey: '1024' }, { name: 'dup', url: 'https://dup.test/', orderKey: '2048' }];
        two.remoteByUid.u1.shortcuts = [remoteShortcut('uuid-remote', { name: 'dup', url: 'https://dup.test/', updatedAt: 4000, rev: 4000 })];
        const twoPage = H.createPage(two);
        twoPage.context.markSyncDirty('shortcuts');
        await twoPage.context.fbSaveAll();
        const localIds = two.chromeLocal.shortcuts.map(function (s) { return s.id; });
        assert('two local items stay two (intentional duplicates are not merged)', localIds.length === 2 && localIds[0] !== localIds[1] && localIds.indexOf('uuid-remote') !== -1);
        assert('and both are on the remote', two.remoteByUid.u1.shortcuts.filter(function (d) { return !d.deletedAt; }).length === 2);

        // Different name or url: not a counterpart.
        const other = H.createShared();
        other.chromeLocal.shortcuts = [{ name: 'mine', url: 'https://mine.test/' }];
        other.remoteByUid.u1.shortcuts = [remoteShortcut('uuid-remote', { name: 'dup', url: 'https://dup.test/', updatedAt: 4000, rev: 4000 })];
        const otherPage = H.createPage(other);
        otherPage.context.markSyncDirty('shortcuts');
        await otherPage.context.fbSaveAll();
        assert('an item with no counterpart keeps its own new id', other.chromeLocal.shortcuts.length === 2);

        // Bookmarks match on the folder too.
        const bm = H.createShared();
        bm.chromeLocal.bookmarks = [{ name: 'b', url: 'https://b.test/', folderId: 'f1' }, { name: 'b', url: 'https://b.test/', folderId: null }];
        bm.remoteByUid.u1.bookmarks = [{ id: 'rb', name: 'b', url: 'https://b.test/', folderId: 'f1', orderKey: '1024', updatedAt: 4000, deletedAt: null, rev: 4000 }];
        const bmPage = H.createPage(bm);
        bmPage.context.markSyncDirty('bookmarks');
        await bmPage.context.fbSaveAll();
        const inFolder = bm.chromeLocal.bookmarks.filter(function (b) { return b.folderId === 'f1'; })[0];
        assert('a bookmark matches the remote one of its own folder only', inFolder && inFolder.id === 'rb' && bm.chromeLocal.bookmarks.length === 2);

        // A missing updatedAt: a newer remote edit wins, and the stamp does not become "now".
        const stamp = H.createShared();
        stamp.chromeLocal.shortcuts = [
            { id: 'edited', url: 'https://e.test/', name: 'local', position: 0, orderKey: '1024' },
            { id: 'only', url: 'https://only.test/', name: 'only', position: 1, orderKey: '2048' }
        ];
        stamp.remoteByUid.u1.shortcuts = [remoteShortcut('edited', { url: 'https://e.test/', name: 'remote edit', updatedAt: 6000, rev: 6000 })];
        const stampPage = H.createPage(stamp);
        stampPage.context.markSyncDirty('shortcuts');
        await stampPage.context.fbSaveAll();
        const edited = stamp.chromeLocal.shortcuts.filter(function (s) { return s.id === 'edited'; })[0];
        assert('a newer remote edit wins over an item without updatedAt', edited && edited.name === 'remote edit');
        const only = stamp.chromeLocal.shortcuts.filter(function (s) { return s.id === 'only'; })[0];
        assert('the item without updatedAt gets stamp 1, not the time of now', only.updatedAt === 1);
        stampPage.context.markSyncDirty('shortcuts');
        await stampPage.context.fbSaveAll();
        const onlyAgain = stamp.chromeLocal.shortcuts.filter(function (s) { return s.id === 'only'; })[0];
        assert('the stamp stays 1 across another merge', onlyAgain.updatedAt === 1);
        assert('and 1 is what the remote has', stamp.remoteByUid.u1.shortcuts.filter(function (d) { return d.id === 'only'; })[0].updatedAt === 1);

        // A failed save of the ids stops the sync.
        const fail = H.createShared();
        fail.chromeLocal.shortcuts = [{ name: 'old', url: 'https://old.test/' }];
        const failPage = H.createPage(fail);
        failPage.context.syncSetUnlocked = async function () { throw new Error('disk full'); };
        failPage.context.markSyncDirty('shortcuts');
        let error = '';
        try { await failPage.context.fbSaveAll(); } catch (e) { error = e.message; }
        assert('a failed local save stops the sync with an error', error === 'disk full' && fail.localStorageData._syncState === 'error');
        assert('nothing is uploaded and the dirty flag stays', fail.remoteWrites.length === 0 && failPage.context.isSyncDirty('shortcuts'));
    }

    console.log('sync-isolation tests passed');
})().catch(function (error) {
    console.error('FAIL ' + (error && error.message ? error.message : error));
    if (error && error.stack) console.error(error.stack);
    process.exit(1);
});
