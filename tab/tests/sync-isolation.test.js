// Run from the repo root: node tab/tests/sync-isolation.test.js
// Local edits during a merge (the local data lock), account isolation (owner mark, the switch to another
// account only when the old one is synced), and legacy items without id or stamp. The harness is tab/tests/sync-harness.js.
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

    // Signs a page in through the real signIn(), with the token and sign-in requests answered here.
    function signInThrough(page, uid) {
        page.context.sendToServiceWorker = async function () { return { idToken: 'google', redirectUri: 'https://redirect.test' }; };
        page.hooks.fetch = async function (url) {
            if (url.indexOf('signInWithIdp') !== -1) {
                return { ok: true, status: 200, json: async function () { return { idToken: 'tok-' + uid, localId: uid, email: uid + '@test.local', refreshToken: 'r-' + uid }; } };
            }
            return { ok: true, status: 200, json: async function () { return { fields: {} }; } };
        };
        return page.context.signIn();
    }
    const REFUSED = 'Your changes from the other account haven\'t synced yet. Sign in to that account and sync first, or try again online.';
    async function refusedWith(promise) {
        try { await promise; } catch (e) { return !!e && e.syncSwitchRefused === true && e.message === REFUSED; }
        return false;
    }
    function tombstonesOf(shared) { return JSON.parse(shared.localStorageData._syncDeletedState); }
    function idsOf(list) { return list.map(function (x) { return x.id; }).join(','); }
    function wroteToU2(shared) {
        return shared.remoteWrites.some(function (w) { return w.path.indexOf('users/u2/') === 0 && w.path.indexOf('/meta/') === -1 && w.path.indexOf('/settings/') === -1; });
    }

    // --- 3. A sign-in to another account while the merge of the first one is being written: the merge is
    //        finished and pushed first, the switch happens after it ---
    {
        const shared = H.createShared();
        shared.chromeLocal.shortcuts = [shortcut('mine')];
        shared.chromeLocal._syncOwnerUid = 'u1';
        shared.remoteByUid.u1.shortcuts = [remoteShortcut('r', { updatedAt: 3000, rev: 3000 })];
        shared.remoteByUid.u2.shortcuts = [remoteShortcut('x', { updatedAt: 3000, rev: 3000 })];
        const first = H.createPage(shared);
        const second = H.createPage(shared);
        first.context.markSyncDirty('shortcuts');
        let switching = null;
        const realSet = first.context.syncSetUnlocked;
        first.context.syncSetUnlocked = async function (obj) {
            await realSet(obj);
            if (obj.shortcuts && !switching) switching = signInThrough(second, 'u2');
        };
        await first.context.fbSaveAll();
        await switching;
        assert('the first account got its merged data before the switch', activeIds(shared.remoteByUid.u1.shortcuts) === 'mine,r');
        assert('nothing of it is written to the second account', activeIds(shared.remoteByUid.u2.shortcuts) === 'x' && !wroteToU2(shared));
        assert('the computer now holds the second account\'s data', idsOf(shared.chromeLocal.shortcuts) === 'x' && shared.chromeLocal._syncOwnerUid === 'u2');
        assert('the screens are told to redraw', second.dispatched.some(function (e) { return e.type === 'syncdataloaded'; }));
    }

    // --- Switch refused: the old account has unsynced changes ---
    {
        // The push for the old account fails (offline).
        const shared = H.createShared();
        shared.chromeLocal.shortcuts = [shortcut('mine')];
        shared.chromeLocal._syncOwnerUid = 'u1';
        const page = H.createPage(shared);
        page.context.markSyncDirty('shortcuts');
        page.hooks.beforeSet = async function () { throw new Error('offline'); };
        assert('the sign-in is refused when the old account cannot be pushed', await refusedWith(signInThrough(page, 'u2')));
        assert('the person is told what to do', page.bubbles.some(function (b) { return b.text === REFUSED && b.kind === 'error'; }));
        assert('nothing changed: old session, data, owner and dirty flag', JSON.parse(shared.localStorageData._fbu).uid === 'u1' && shared.chromeLocal.shortcuts.length === 1 &&
            shared.chromeLocal._syncOwnerUid === 'u1' && page.context.isSyncDirty('shortcuts') && !shared.chromeLocal._syncResetFor);
        assert('nothing was sent to the new account', !shared.remoteWrites.some(function (w) { return w.path.indexOf('users/u2/') === 0; }));
        assert('and the page still works as the old account', page.context.getSyncId() === 'u1');

        // Signed out with unsynced changes: nothing to push with, so the switch is refused.
        const out = H.createShared();
        delete out.localStorageData._fbu;
        out.chromeLocal.shortcuts = [shortcut('mine')];
        out.chromeLocal._syncOwnerUid = 'u1';
        const outPage = H.createPage(out);
        outPage.context.markSyncDirty('shortcuts');
        assert('signed out with unsynced changes: refused', await refusedWith(signInThrough(outPage, 'u2')));
        assert('and still signed out with the data kept', out.localStorageData._fbu === undefined && out.chromeLocal.shortcuts.length === 1 && out.chromeLocal._syncOwnerUid === 'u1');

        // Signed out and nothing unsynced: switching is fine (otherwise nobody could ever sign in to another account).
        const clean = H.createShared();
        delete clean.localStorageData._fbu;
        clean.chromeLocal.shortcuts = [shortcut('mine')];
        clean.chromeLocal._syncOwnerUid = 'u1';
        clean.remoteByUid.u2.shortcuts = [remoteShortcut('x', { updatedAt: 3000, rev: 3000 })];
        const cleanPage = H.createPage(clean);
        await signInThrough(cleanPage, 'u2');
        assert('signed out and synced: the switch works and the new account\'s data arrives', clean.chromeLocal._syncOwnerUid === 'u2' && idsOf(clean.chromeLocal.shortcuts) === 'x');

        // Something became dirty while the push ran: refused, nothing changes.
        const late = H.createShared();
        late.chromeLocal.shortcuts = [shortcut('mine')];
        late.chromeLocal._syncOwnerUid = 'u1';
        const latePage = H.createPage(late);
        latePage.context.markSyncDirty('shortcuts');
        latePage.hooks.beforeSet = async function () { latePage.hooks.beforeSet = null; await H.sleep(5); latePage.context.markSyncDirty('bookmarks'); };
        assert('a change made during the push stops the switch', await refusedWith(signInThrough(latePage, 'u2')) && late.chromeLocal.shortcuts.length === 1 && late.chromeLocal._syncOwnerUid === 'u1');
    }

    // --- Switch allowed: old account synced, data cleared, new account's data loaded, nothing leaks ---
    {
        const shared = H.createShared();
        shared.chromeLocal.shortcuts = [shortcut('mine')];
        shared.chromeLocal.customBg = 'bg-of-u1';
        shared.chromeLocal._syncOwnerUid = 'u1';
        shared.localStorageData._syncDeletedState = JSON.stringify({ shortcuts: { gone: 4242 }, bookmarks: {}, bookmarkFolders: {}, aiRails: {} });
        shared.remoteByUid.u2.shortcuts = [remoteShortcut('x', { updatedAt: 3000, rev: 3000 })];
        const page = H.createPage(shared);
        page.context.markSyncDirty('shortcuts');
        await signInThrough(page, 'u2');
        assert('the old account was pushed first, tombstone included', activeIds(shared.remoteByUid.u1.shortcuts) === 'mine' && shared.remoteByUid.u1.shortcuts.some(function (d) { return d.id === 'gone' && d.deletedAt === 4242; }));
        assert('the computer now holds the new account\'s data only', idsOf(shared.chromeLocal.shortcuts) === 'x' && shared.chromeLocal.customBg === null && shared.chromeLocal._syncOwnerUid === 'u2');
        assert('nothing of the old account reached the new one', activeIds(shared.remoteByUid.u2.shortcuts) === 'x' && !shared.remoteByUid.u2.shortcuts.some(function (d) { return d.id === 'gone' || d.id === 'mine'; }));
        assert('tombstones and dirty flags are the new account\'s (empty)', tombstonesOf(shared).shortcuts.gone === undefined && !page.context.isSyncDirty('shortcuts') && !page.context.isSyncDirty('customBg'));
        assert('the sign-in is the new account and the reset mark is gone', JSON.parse(shared.localStorageData._fbu).uid === 'u2' && !shared.chromeLocal._syncResetFor);
        assert('nothing is parked and no message is shown', shared.chromeLocal._syncParkedV1 === undefined && page.bubbles.length === 0);
        assert('the screens are told to redraw', page.dispatched.some(function (e) { return e.type === 'syncdataloaded'; }));
        // And back: the first account's data comes from its remote.
        await signInThrough(page, 'u1');
        assert('signing back in brings the first account\'s data from the remote', idsOf(shared.chromeLocal.shortcuts) === 'mine' && shared.chromeLocal._syncOwnerUid === 'u1');
        assert('and the second account is untouched', activeIds(shared.remoteByUid.u2.shortcuts) === 'x');
    }

    // --- The deletion window of the switching page is committed and pushed to the old account first ---
    {
        const shared = H.createShared();
        shared.chromeLocal.shortcuts = [shortcut('s1'), shortcut('s2', { orderKey: '2048' })];
        shared.chromeLocal._syncOwnerUid = 'u1';
        shared.remoteByUid.u1.shortcuts = [remoteShortcut('s1'), remoteShortcut('s2', { orderKey: '2048' })];
        const page = H.createPage(shared);
        await page.context.softDeleteShortcut('s1');
        await signInThrough(page, 'u2');
        assert('the pending deletion reached the old account, not the new one', shared.remoteByUid.u1.shortcuts.some(function (d) { return d.id === 's1' && d.deletedAt; }) && !wroteToU2(shared));
        assert('and the switch went through', shared.chromeLocal._syncOwnerUid === 'u2' && shared.chromeLocal.shortcuts.length === 0);
    }

    // --- A first sign-in keeps the local data (no owner yet); the same account signing in again changes nothing ---
    {
        const shared = H.createShared();
        delete shared.localStorageData._fbu;
        shared.chromeLocal.shortcuts = [shortcut('mine')];
        const page = H.createPage(shared);
        await signInThrough(page, 'u1');
        assert('a first sign-in keeps the local data and takes it as its own', shared.chromeLocal.shortcuts.length === 1 && shared.chromeLocal._syncOwnerUid === 'u1');
        assert('its local shortcut is uploaded', activeIds(shared.remoteByUid.u1.shortcuts) === 'mine');
        page.context.signOut();
        await signInThrough(page, 'u1');
        assert('signing in again to the same account clears nothing and says nothing', shared.chromeLocal.shortcuts.length === 1 && page.bubbles.length === 0);
    }

    // --- Deferred Undo / commit never cross to another account (finding 1) ---
    {
        const shared = H.createShared();
        shared.chromeLocal.shortcuts = [shortcut('s1', { name: 'private' }), shortcut('s2', { orderKey: '2048' })];
        shared.chromeLocal._syncOwnerUid = 'u1';
        const first = H.createPage(shared);
        const second = H.createPage(shared);
        const handle = await first.context.softDeleteShortcut('s1');
        assert('the handle knows its account', handle && handle.owner === 'u1');
        await signInThrough(second, 'u2');
        const undone = await handle.undo();
        assert('Undo after the switch is dropped', undone === false && shared.chromeLocal.shortcuts.length === 0);
        assert('and it does not stay armed to commit later', handle.isDone() === true && !first.hasTimeout(5000));
        await first.context.fbSaveAll();
        assert('nothing of the first account is uploaded to the second', !shared.remoteByUid.u2.shortcuts.some(function (d) { return d.id === 's1'; }) && shared.chromeLocal.shortcuts.length === 0);

        // The deletion window ends after the switch: no tombstone and no dirty flag for the new account.
        const shared2 = H.createShared();
        shared2.chromeLocal.shortcuts = [shortcut('s1', { name: 'private' })];
        shared2.chromeLocal._syncOwnerUid = 'u1';
        const a = H.createPage(shared2);
        const b = H.createPage(shared2);
        const del = await a.context.softDeleteShortcut('s1');
        await signInThrough(b, 'u2');
        const committed = await del.commit();
        assert('a commit after the switch is dropped', committed === false);
        assert('no tombstone of the first account in the second', tombstonesOf(shared2).shortcuts.s1 === undefined && !b.context.isSyncDirty('shortcuts'));
        await a.context.fbSaveAll();
        assert('and nothing is uploaded for it', !shared2.remoteByUid.u2.shortcuts.some(function (d) { return d.id === 's1'; }));

        // Closing the page after the switch: the same check, without waiting for a lock.
        const shared3 = H.createShared();
        shared3.chromeLocal.shortcuts = [shortcut('s1')];
        shared3.chromeLocal._syncOwnerUid = 'u1';
        const c = H.createPage(shared3);
        const d = H.createPage(shared3);
        await c.context.softDeleteShortcut('s1');
        await signInThrough(d, 'u2');
        c.windowListeners.pagehide.forEach(function (fn) { fn(); });
        await H.sleep(5);
        assert('pagehide after the switch writes no tombstone', tombstonesOf(shared3).shortcuts.s1 === undefined && !c.context.isSyncDirty('shortcuts'));

        // The same account: Undo and commit still work.
        const same = H.createShared();
        same.chromeLocal.shortcuts = [shortcut('s1')];
        same.chromeLocal._syncOwnerUid = 'u1';
        const p = H.createPage(same);
        const h = await p.context.softDeleteShortcut('s1');
        assert('Undo within the same account works', (await h.undo()) === true && same.chromeLocal.shortcuts.length === 1);
        const h2 = await p.context.softDeleteShortcut('s1');
        assert('and commit writes the tombstone', (await h2.commit()) === true && typeof tombstonesOf(same).shortcuts.s1 === 'number' && p.context.isSyncDirty('shortcuts'));
        // Closing the page commits at once (no lock to wait for).
        const close = H.createShared();
        close.chromeLocal.shortcuts = [shortcut('s1')];
        close.chromeLocal._syncOwnerUid = 'u1';
        const cp = H.createPage(close);
        await cp.context.softDeleteShortcut('s1');
        cp.windowListeners.pagehide.forEach(function (fn) { fn(); });
        assert('pagehide commits the delete without waiting', typeof tombstonesOf(close).shortcuts.s1 === 'number');
    }

    // --- A failed storage read is not "no owner" (finding 3) ---
    {
        const shared = H.createShared();
        shared.chromeLocal.shortcuts = [shortcut('mine')];
        shared.chromeLocal._syncOwnerUid = 'u1';
        shared.failGet = function (keys) { return keys.indexOf('_syncOwnerUid') !== -1; };
        const page = H.createPage(shared, { realStorage: true });
        let error = '';
        try { await signInThrough(page, 'u2'); } catch (e) { error = e.message; }
        assert('a failed owner read ends the sign-in, nothing is adopted', error === 'storage failed' && shared.chromeLocal.shortcuts.length === 1 && shared.chromeLocal._syncOwnerUid === 'u1' && JSON.parse(shared.localStorageData._fbu).uid === 'u1');
        // Another page signed in to the second account, and the owner is unreadable here: no merge, no upload.
        const other = H.createShared();
        other.chromeLocal.shortcuts = [shortcut('mine')];
        other.chromeLocal._syncOwnerUid = 'u1';
        H.signInAs(other, 'u2', 'g2');
        other.remoteByUid.u2.shortcuts = [remoteShortcut('x', { updatedAt: 3000, rev: 3000 })];
        other.failGet = function (keys) { return keys.indexOf('_syncOwnerUid') !== -1; };
        const otherPage = H.createPage(other, { realStorage: true });
        otherPage.context.markSyncDirty('shortcuts');
        let pushError = '';
        try { await otherPage.context.fbSaveAll(); } catch (e) { pushError = e.message; }
        assert('a merge with an unreadable owner stops with an error', pushError !== '' && other.localStorageData._syncState === 'error');
        assert('and the first account\'s shortcut is not uploaded to the second', !wroteToU2(other) && idsOf(other.chromeLocal.shortcuts) === 'mine');
        // The helpers themselves.
        shared.failGet = function () { return true; };
        let readError = '';
        try { await page.context.syncGetMany(['shortcuts']); } catch (e) { readError = e.message; }
        assert('syncGetMany rejects when chrome.runtime.lastError is set', readError === 'storage failed');
        let mutateError = '';
        let ran = false;
        try { await page.context.mutateSyncData(['shortcuts'], function () { ran = true; return null; }); } catch (e) { mutateError = e.message; }
        assert('mutateSyncData rejects too and does not run the change', mutateError === 'storage failed' && !ran);
        shared.failGet = null;
        // A successful read of an absent owner is adopted (a fresh computer).
        const fresh = H.createShared();
        delete fresh.localStorageData._fbu;
        fresh.chromeLocal.shortcuts = [shortcut('mine')];
        const freshPage = H.createPage(fresh, { realStorage: true });
        await signInThrough(freshPage, 'u1');
        assert('an owner that is really absent is adopted by the first sign-in', fresh.chromeLocal._syncOwnerUid === 'u1' && fresh.chromeLocal.shortcuts.length === 1);
    }

    // --- A switch that did not finish is completed before anything else uses the state (finding 4) ---
    {
        const shared = H.createShared();
        shared.chromeLocal.shortcuts = [shortcut('mine')];
        shared.chromeLocal._syncOwnerUid = 'u1';
        shared.localStorageData._syncDeletedState = JSON.stringify({ shortcuts: { gone: 4242 }, bookmarks: {}, bookmarkFolders: {}, aiRails: {} });
        const page = H.createPage(shared);
        page.context.markSyncDirty('shortcuts');
        // The collections and the owner are written in one write; then localStorage cannot be written.
        shared.failLocalSet = function (key) { return key === '_syncDeletedState' && !!shared.chromeLocal._syncResetFor; };
        let error = '';
        try { await signInThrough(page, 'u2'); } catch (e) { error = e.message; }
        shared.failLocalSet = null;
        assert('the sign-in fails, and the write that happened is complete and marked', error !== '' && shared.chromeLocal._syncOwnerUid === 'u2' &&
            shared.chromeLocal.shortcuts.length === 0 && shared.chromeLocal._syncResetFor === 'u2' && JSON.parse(shared.localStorageData._fbu).uid === 'u1');
        // The next use completes it: here a save in another page.
        shared.localStorageData._syncDeletedState = JSON.stringify({ shortcuts: { gone: 4242 }, bookmarks: {}, bookmarkFolders: {}, aiRails: {} });
        await H.addShortcutThroughLock(H.createPage(shared), shortcut('new', { orderKey: '2048' }));
        assert('the next saved change first empties the old tombstones, flags and the mark', tombstonesOf(shared).shortcuts.gone === undefined && !shared.chromeLocal._syncResetFor);
        // The old session meets the new owner: error, nothing uploaded.
        const old = H.createPage(shared);
        shared.remoteWrites.length = 0;
        old.context.markSyncDirty('shortcuts');
        await old.context.fbSaveAll();
        assert('the old session is refused (owner mismatch), nothing is uploaded', shared.localStorageData._syncState === 'error' && shared.remoteWrites.length === 0);

        // The mark is also completed by a merge and by a start.
        const viaMerge = H.createShared();
        H.signInAs(viaMerge, 'u2', 'g2');
        viaMerge.chromeLocal._syncOwnerUid = 'u2';
        viaMerge.chromeLocal._syncResetFor = 'u2';
        viaMerge.localStorageData._syncDeletedState = JSON.stringify({ shortcuts: { gone: 4242 }, bookmarks: {}, bookmarkFolders: {}, aiRails: {} });
        viaMerge.remoteByUid.u2.shortcuts = [remoteShortcut('x', { updatedAt: 3000, rev: 3000 })];
        const mergePage = H.createPage(viaMerge);
        await mergePage.context.fbSaveAll();
        assert('a merge completes the reset before it reads the tombstones', !viaMerge.chromeLocal._syncResetFor && !viaMerge.remoteByUid.u2.shortcuts.some(function (d) { return d.id === 'gone'; }));
        const viaStart = H.createShared();
        viaStart.chromeLocal._syncOwnerUid = 'u2';
        viaStart.chromeLocal._syncResetFor = 'u2';
        viaStart.localStorageData._syncDeletedState = JSON.stringify({ shortcuts: { gone: 4242 }, bookmarks: {}, bookmarkFolders: {}, aiRails: {} });
        await H.createPage(viaStart).context.initSync();
        assert('the start completes it too', !viaStart.chromeLocal._syncResetFor && tombstonesOf(viaStart).shortcuts.gone === undefined);

        // Interrupted before the data write: nothing changed, the switch can simply be tried again.
        const early = H.createShared();
        early.chromeLocal.shortcuts = [shortcut('mine')];
        early.chromeLocal._syncOwnerUid = 'u1';
        const earlyPage = H.createPage(early);
        const realUnlocked = earlyPage.context.syncSetUnlocked;
        earlyPage.context.syncSetUnlocked = async function (obj) { if (obj._syncResetFor) throw new Error('write failed'); return realUnlocked(obj); };
        let earlyError = '';
        try { await signInThrough(earlyPage, 'u2'); } catch (e) { earlyError = e.message; }
        assert('a failed switch write changes nothing', earlyError === 'write failed' && early.chromeLocal._syncOwnerUid === 'u1' && early.chromeLocal.shortcuts.length === 1 && early.chromeLocal._syncResetFor === undefined);
    }

    // --- The outbox carries the account (finding 5) ---
    {
        const add = H.createPage(H.createShared()).context.syncOutboxAdd;
        const first = add(undefined, 0, { keys: ['bookmarks'] }, 1000, 'u1');
        assert('an outbox entry records its owner', first.owner === 'u1' && first.seq === 1);
        const more = add(first, 0, { keys: ['bookmarks'], tombstones: { bookmarks: ['b1'] } }, 2000, 'u1');
        assert('more entries of the same owner are added', more.seq === 2 && more.owner === 'u1' && more.tombstones.bookmarks.b1 === 2000);
        const other = add(first, 0, { keys: ['bookmarks'] }, 3000, 'u2');
        assert('an unacknowledged outbox of another owner is not mixed in', other.owner === 'u2' && Object.keys(other.tombstones).length === 0);

        function outboxShared(entryOwner, dataOwner) {
            const shared = H.createShared();
            shared.chromeLocal._syncOwnerUid = dataOwner;
            shared.chromeLocal._syncOutboxV1 = { seq: 1, keys: { bookmarks: 5000 }, tombstones: { bookmarks: { old: 5000 } } };
            if (entryOwner) shared.chromeLocal._syncOutboxV1.owner = entryOwner;
            return shared;
        }
        const mine = outboxShared('u1', 'u1');
        const minePage = H.createPage(mine);
        const before = mine.locks.stats('mct-local').requests;
        assert('a drain applies the entries of the account that owns the data', (await minePage.context.drainSyncOutbox()) === true && tombstonesOf(mine).bookmarks.old === 5000 && minePage.context.isSyncDirty('bookmarks') && mine.chromeLocal._syncOutboxAckV1 === 1);
        assert('every drain runs under the local data lock', mine.locks.stats('mct-local').requests > before);
        const foreign = outboxShared('u1', 'u2');
        const foreignPage = H.createPage(foreign);
        await foreignPage.context.drainSyncOutbox();
        assert('entries of another account are dropped (acknowledged, not applied)', tombstonesOf(foreign).bookmarks.old === undefined && !foreignPage.context.isSyncDirty('bookmarks') && foreign.chromeLocal._syncOutboxAckV1 === 1);
        const legacy = outboxShared(null, 'u2');
        await H.createPage(legacy).context.drainSyncOutbox();
        assert('entries from an older version (no owner) apply as before', tombstonesOf(legacy).bookmarks.old === 5000);

        // A deletion recorded for account 1, a drain that cannot be acknowledged: the switch is refused.
        const shared = H.createShared();
        shared.chromeLocal.shortcuts = [shortcut('mine')];
        shared.chromeLocal._syncOwnerUid = 'u1';
        shared.chromeLocal._syncOutboxV1 = { seq: 1, owner: 'u1', keys: { bookmarks: 5000 }, tombstones: { bookmarks: { old: 5000 } } };
        shared.failSet = function (obj) { return obj._syncOutboxAckV1 !== undefined; };
        const page = H.createPage(shared, { realStorage: true });
        assert('a drain that cannot be acknowledged refuses the switch', await refusedWith(signInThrough(page, 'u2')));
        assert('and the deletion never reaches the second account', !wroteToU2(shared) && shared.chromeLocal._syncOwnerUid === 'u1' && shared.chromeLocal.shortcuts.length === 1);
        // An entry arrives during the push (the worker saved a deletion) and cannot be acknowledged: the last check finds it.
        const late = H.createShared();
        late.chromeLocal.shortcuts = [shortcut('mine')];
        late.chromeLocal._syncOwnerUid = 'u1';
        const latePage = H.createPage(late, { realStorage: true });
        latePage.context.markSyncDirty('shortcuts');
        latePage.hooks.afterSet = function () {
            latePage.hooks.afterSet = null;
            late.chromeLocal._syncOutboxV1 = { seq: 1, owner: 'u1', keys: { bookmarks: 5000 }, tombstones: { bookmarks: { old: 5000 } } };
            late.failSet = function (obj) { return obj._syncOutboxAckV1 !== undefined; };
        };
        assert('a worker entry that arrives during the push and cannot be acknowledged refuses the switch', await refusedWith(signInThrough(latePage, 'u2')) && late.chromeLocal._syncOwnerUid === 'u1');
    }

    // --- Dirty state and timers follow the account in every page (finding 6) ---
    {
        const shared = H.createShared();
        shared.chromeLocal._syncOwnerUid = 'u1';
        const switching = H.createPage(shared);
        const other = H.createPage(shared);
        // The other page remembers a dirty background in memory only.
        other.context.syncDirty.customBg = Date.now();
        other.context.scheduleAutoSync(10000);
        assert('the other page thinks the background is dirty and has a timer', other.context.isSyncDirty('customBg') && other.hasTimeout(10000));
        await signInThrough(switching, 'u2');
        assert('the other page drops it when it sees the new account', other.context.getSyncId() === 'u2' && !other.context.isSyncDirty('customBg'));
        assert('its autosave timer is cancelled too', !other.hasTimeout(10000));

        // The owner key changing is enough (a page that does not read the sign-in first).
        const third = H.createPage(shared);
        third.context.syncDirty.customBg = Date.now();
        third.context.pendingChanges = true;
        third.context.scheduleAutoSync(10000);
        third.storageChanged({ _syncOwnerUid: { oldValue: 'u1', newValue: 'u2' } });
        assert('the owner key change resets the page state and timers', !third.context.isSyncDirty('customBg') && !third.hasTimeout(10000) && third.context.pendingChanges === false);
        // The page that made the switch is not reset again by its own change event.
        switching.context.scheduleAutoSync(10000);
        switching.storageChanged({ _syncOwnerUid: { oldValue: 'u1', newValue: 'u2' } });
        assert('the page that switched keeps its timers', switching.hasTimeout(10000));
        // Sign-out in another page.
        const signedOut = H.createPage(shared);
        signedOut.context.syncDirty.customBg = Date.now();
        delete shared.localStorageData._fbu;
        assert('a sign-out elsewhere also clears the in-memory dirty marks', signedOut.context.getSyncId() === null && !signedOut.context.isSyncDirty('customBg'));
    }

    // --- Position helpers never invent ids or stamps (finding 2) ---
    {
        const shared = H.createShared();
        shared.chromeLocal.shortcuts = [{ name: 'legacy', url: 'https://legacy.test/' }, { id: 'edited', name: 'old name', url: 'https://e.test/' }];
        shared.remoteByUid.u1.shortcuts = [
            remoteShortcut('uuid-remote', { name: 'legacy', url: 'https://legacy.test/', updatedAt: 4000, rev: 4000 }),
            remoteShortcut('edited', { name: 'new name', url: 'https://e.test/', updatedAt: 6000, rev: 6000 })
        ];
        const page = H.createPage(shared);
        const added = await page.context.saveShortcut({ name: 'unrelated', url: 'https://unrelated.test/' });
        const afterAdd = shared.chromeLocal.shortcuts;
        const legacyItem = afterAdd.filter(function (s) { return s.name === 'legacy'; })[0];
        const editedItem = afterAdd.filter(function (s) { return s.id === 'edited'; })[0];
        assert('adding a shortcut does not give the legacy item an id or a time', legacyItem.id === undefined && legacyItem.updatedAt === undefined && editedItem.updatedAt === undefined);
        const removal = await page.context.softDeleteShortcut(added.id);
        await removal.undo();
        assert('delete and undo do not either', shared.chromeLocal.shortcuts.filter(function (s) { return s.name === 'legacy'; })[0].id === undefined);
        page.context.markSyncDirty('shortcuts');
        await page.context.fbSaveAll();
        const synced = shared.chromeLocal.shortcuts;
        assert('the first sync gives the legacy item its remote id, once', synced.filter(function (s) { return s.name === 'legacy'; }).length === 1 && synced.filter(function (s) { return s.name === 'legacy'; })[0].id === 'uuid-remote');
        assert('the remote has the legacy shortcut once', shared.remoteByUid.u1.shortcuts.filter(function (d) { return d.name === 'legacy' && !d.deletedAt; }).length === 1);
        assert('a newer remote edit beats an item that never had a time', synced.filter(function (s) { return s.id === 'edited'; })[0].name === 'new name');

        // Reordering does not invent them either.
        const reorder = H.createShared();
        reorder.chromeLocal.shortcuts = [{ name: 'a', url: 'https://a.test/' }, { name: 'b', url: 'https://b.test/' }];
        const rp = H.createPage(reorder);
        await rp.context.updateShortcuts(function (list) { return rp.context.moveSyncOrderItem(list, 0, 1); });
        assert('a move keeps legacy items without an id', reorder.chromeLocal.shortcuts.every(function (s) { return s.id === undefined; }));
    }


    console.log('sync-isolation tests passed');
})().catch(function (error) {
    console.error('FAIL ' + (error && error.message ? error.message : error));
    if (error && error.stack) console.error(error.stack);
    process.exit(1);
});
