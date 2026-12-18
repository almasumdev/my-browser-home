// Run from the repo root: node tab/tests/sync-isolation.test.js
// Local edits during a merge (the local data lock), account isolation (owner mark, the switch to another
// account only when the old one is synced), and legacy items without id or stamp. The harness is tab/tests/sync-harness.js.
const fs = require('fs');
const vm = require('vm');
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

    // --- Signing in to another account never touches this computer's items ---
    {
        const shared = H.createShared();
        shared.chromeLocal.shortcuts = [shortcut('mine')];
        shared.chromeLocal.customBg = 'bg-of-u1';
        shared.chromeLocal._syncOwnerUid = 'u1';
        shared.localStorageData._syncDeletedState = JSON.stringify({ shortcuts: { gone: 4242 }, bookmarks: {}, bookmarkFolders: {}, aiRails: {} });
        shared.remoteByUid.u1.shortcuts = [remoteShortcut('r', { updatedAt: 3000, rev: 3000 })];
        shared.remoteByUid.u2.shortcuts = [remoteShortcut('x', { updatedAt: 3000, rev: 3000 })];
        const page = H.createPage(shared);
        page.context.markSyncDirty('shortcuts');
        await signInThrough(page, 'u2');
        assert('the sign-in succeeds', JSON.parse(shared.localStorageData._fbu).uid === 'u2' && page.context.getSyncId() === 'u2');
        assert('the items, background, owner, tombstones and dirty flag are exactly as they were', idsOf(shared.chromeLocal.shortcuts) === 'mine' && shared.chromeLocal.customBg === 'bg-of-u1' &&
            shared.chromeLocal._syncOwnerUid === 'u1' && tombstonesOf(shared).shortcuts.gone === 4242 && page.context.isSyncDirty('shortcuts'));
        assert('nothing was written to either account', shared.remoteWrites.length === 0);
        assert('the person is told whose items these are', page.bubbles.some(function (b) { return b.text === 'This computer\'s items belong to another account.' && b.kind === 'error'; }));
        assert('the mismatch is reported to the popup', (await page.context.hasSyncOwnerMismatch()) === true);
        // Nothing merges, uploads or pulls while the owner differs.
        await page.context.fbSaveAll();
        await page.context.fbLoadAll();
        assert('a sync writes nothing, locally or remotely', shared.remoteWrites.length === 0 && idsOf(shared.chromeLocal.shortcuts) === 'mine' && shared.localStorageData._syncState === 'error');
        assert('and the dirty flag stays', page.context.isSyncDirty('shortcuts'));
        assert('the autosave of a change made now does not touch the other account either', (function () { page.context.autoSync(); return true; })() && (await page.runTimeout(10000), shared.remoteWrites.length === 0));

        // Signing back in to the owner: everything is still there and goes up.
        await signInThrough(page, 'u1');
        assert('back in the owner\'s account no mismatch is left', (await page.context.hasSyncOwnerMismatch()) === false);
        assert('and the items are uploaded to it', activeIds(shared.remoteByUid.u1.shortcuts) === 'mine,r' && shared.remoteByUid.u1.shortcuts.some(function (d) { return d.id === 'gone' && d.deletedAt === 4242; }));
        assert('the other account never saw them', shared.remoteByUid.u2.shortcuts.length === 1 && activeIds(shared.remoteByUid.u2.shortcuts) === 'x');
    }

    // --- "Add them to this account" ---
    {
        const shared = H.createShared();
        shared.chromeLocal.shortcuts = [shortcut('mine')];
        shared.chromeLocal._syncOwnerUid = 'u1';
        shared.remoteByUid.u2.shortcuts = [remoteShortcut('x', { updatedAt: 3000, rev: 3000 })];
        const page = H.createPage(shared);
        const other = H.createPage(shared);
        await signInThrough(page, 'u2');
        other.context.scheduleAutoSync(10000);
        await page.context.adoptLocalSyncDataForSignedInAccount();
        assert('the items become the signed-in account\'s', shared.chromeLocal._syncOwnerUid === 'u2' && (await page.context.hasSyncOwnerMismatch()) === false);
        assert('and a normal sync merged them into it', activeIds(shared.remoteByUid.u2.shortcuts) === 'mine,x' && idsOf(shared.chromeLocal.shortcuts).split(',').sort().join(',') === 'mine,x' && shared.localStorageData._syncState === 'synced');
        assert('the first account got nothing', shared.remoteByUid.u1.shortcuts.length === 0);
        other.storageChanged({ _syncOwnerUid: { oldValue: 'u1', newValue: 'u2' } });
        assert('other pages drop what they remembered for the first account', !other.hasTimeout(10000));
        let error = '';
        const signedOut = H.createShared();
        delete signedOut.localStorageData._fbu;
        const out = H.createPage(signedOut);
        try { await out.context.adoptLocalSyncDataForSignedInAccount(); } catch (e) { error = e.message; }
        assert('without a sign-in there is nothing to add them to', error === 'Not signed in.' && signedOut.chromeLocal._syncOwnerUid === undefined);
    }

    // --- Signed out with another account's items: the same ---
    {
        const shared = H.createShared();
        delete shared.localStorageData._fbu;
        shared.chromeLocal.shortcuts = [shortcut('mine')];
        shared.chromeLocal._syncOwnerUid = 'u1';
        shared.remoteByUid.u2.shortcuts = [remoteShortcut('x', { updatedAt: 3000, rev: 3000 })];
        const page = H.createPage(shared);
        page.context.markSyncDirty('shortcuts');
        await signInThrough(page, 'u2');
        assert('signed out with another account\'s items: the sign-in works and nothing changes', JSON.parse(shared.localStorageData._fbu).uid === 'u2' && idsOf(shared.chromeLocal.shortcuts) === 'mine' &&
            shared.chromeLocal._syncOwnerUid === 'u1' && shared.remoteWrites.length === 0 && page.context.isSyncDirty('shortcuts'));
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

    // --- The popup: switching keeps the old account signed in, and offers the two choices ---
    {
        const popupSource = fs.readFileSync('tab/scripts/sync-popup.js', 'utf8');
        const shared = H.createShared();
        shared.chromeLocal.shortcuts = [shortcut('mine')];
        shared.chromeLocal._syncOwnerUid = 'u1';
        shared.remoteByUid.u1.shortcuts = [remoteShortcut('mine')];
        shared.remoteByUid.u2.shortcuts = [remoteShortcut('x', { updatedAt: 3000, rev: 3000 })];
        const page = H.createPage(shared);
        page.context.document.getElementById = function () { return null; };
        const realBubble = page.context.showSyncBubble;
        vm.runInContext(popupSource, page.context);
        page.context.showSyncBubble = realBubble;
        page.context.updateSyncUI = function () {};
        page.context.markSyncDirty('shortcuts');
        let signedInWhileAsking = null;
        page.context.sendToServiceWorker = async function () {
            signedInWhileAsking = page.context.getSyncId() === 'u1' && JSON.parse(shared.localStorageData._fbu).uid === 'u1';
            return { idToken: 'google', redirectUri: 'https://redirect.test' };
        };
        page.hooks.fetch = async function (url) {
            if (url.indexOf('signInWithIdp') !== -1) {
                return { ok: true, status: 200, json: async function () { return { idToken: 'tok-u2', localId: 'u2', email: 'u2@test.local', refreshToken: 'r-u2' }; } };
            }
            return { ok: true, status: 200, json: async function () { return { fields: {} }; } };
        };
        await page.context.syncPopSwitchAccount();
        await H.sleep(5);
        assert('the old account is still signed in while the new sign-in is asked for', signedInWhileAsking === true);
        assert('nothing was removed or uploaded by the switch', idsOf(shared.chromeLocal.shortcuts) === 'mine' && shared.chromeLocal._syncOwnerUid === 'u1' && shared.remoteWrites.length === 0);
        assert('the popup knows about the mismatch', vm.runInContext('_syncPop.mismatch', page.context) === true);
        await page.context.syncPopAdoptItems();
        assert('"Add them to this account" merges the items into the new account', shared.chromeLocal._syncOwnerUid === 'u2' && activeIds(shared.remoteByUid.u2.shortcuts) === 'mine,x' && vm.runInContext('_syncPop.mismatch', page.context) === false);
    }

    // --- Another page's open Undo window and a sign-in to another account: nothing is lost ---
    {
        // An addition waiting for its commit.
        const shared = H.createShared();
        shared.chromeLocal.shortcuts = [];
        shared.chromeLocal._syncOwnerUid = 'u1';
        const a = H.createPage(shared);
        const b = H.createPage(shared);
        const added = await a.context.saveShortcut({ name: 'new one', url: 'https://new.test/' });
        await signInThrough(b, 'u2');
        assert('the addition is still there after the sign-in elsewhere', shared.chromeLocal.shortcuts.length === 1 && shared.chromeLocal._syncOwnerUid === 'u1');
        assert('its commit works and marks the first account\'s data dirty', (await added.handle.commit()) === true && a.context.isSyncDirty('shortcuts'));
        await signInThrough(b, 'u1');
        await b.context.fbSaveAll();
        assert('after signing back in it is pushed to the first account only', shared.remoteByUid.u1.shortcuts.some(function (d) { return d.name === 'new one' && !d.deletedAt; }) && shared.remoteByUid.u2.shortcuts.length === 0);

        // A deletion waiting for its commit: Undo still works, and so does the commit.
        const shared2 = H.createShared();
        shared2.chromeLocal.shortcuts = [shortcut('s1'), shortcut('s2', { orderKey: '2048' })];
        shared2.chromeLocal._syncOwnerUid = 'u1';
        shared2.remoteByUid.u1.shortcuts = [remoteShortcut('s1'), remoteShortcut('s2', { orderKey: '2048' })];
        const c = H.createPage(shared2);
        const d = H.createPage(shared2);
        const undoable = await c.context.softDeleteShortcut('s1');
        const committable = await c.context.softDeleteShortcut('s2');
        await signInThrough(d, 'u2');
        assert('Undo after a sign-in to another account puts the item back', (await undoable.undo()) === true && shared2.chromeLocal.shortcuts.some(function (s) { return s.id === 's1'; }));
        assert('a commit writes the first account\'s tombstone', (await committable.commit()) === true && typeof tombstonesOf(shared2).shortcuts.s2 === 'number');
        await signInThrough(d, 'u1');
        await d.context.fbSaveAll();
        assert('and it reaches the first account later', shared2.remoteByUid.u1.shortcuts.some(function (x) { return x.id === 's2' && x.deletedAt; }) && !shared2.remoteByUid.u2.shortcuts.length);

        // Closing the page: the change commits at once, whatever account is signed in.
        const shared3 = H.createShared();
        shared3.chromeLocal.shortcuts = [shortcut('s1')];
        shared3.chromeLocal._syncOwnerUid = 'u1';
        const e = H.createPage(shared3);
        const f = H.createPage(shared3);
        await e.context.softDeleteShortcut('s1');
        await signInThrough(f, 'u2');
        e.windowListeners.pagehide.forEach(function (fn) { fn(); });
        assert('pagehide commits the delete of the first account\'s data', typeof tombstonesOf(shared3).shortcuts.s1 === 'number' && e.context.isSyncDirty('shortcuts'));

        // The items were given to another account on purpose: an open Undo window is dropped, not mixed in.
        const shared4 = H.createShared();
        shared4.chromeLocal.shortcuts = [shortcut('s1', { name: 'private' }), shortcut('s2', { orderKey: '2048' })];
        shared4.chromeLocal._syncOwnerUid = 'u1';
        const g = H.createPage(shared4);
        const h = H.createPage(shared4);
        const handle = await g.context.softDeleteShortcut('s1');
        assert('the handle knows its account', handle && handle.owner === 'u1');
        await signInThrough(h, 'u2');
        await h.context.adoptLocalSyncDataForSignedInAccount();
        assert('Undo after the items were given to another account is dropped', (await handle.undo()) === false && !shared4.chromeLocal.shortcuts.some(function (s) { return s.id === 's1'; }));
        assert('and it does not stay armed', handle.isDone() === true && !g.hasTimeout(5000));
        const shared5 = H.createShared();
        shared5.chromeLocal.shortcuts = [shortcut('s1')];
        shared5.chromeLocal._syncOwnerUid = 'u1';
        const i = H.createPage(shared5);
        const j = H.createPage(shared5);
        const del = await i.context.softDeleteShortcut('s1');
        await signInThrough(j, 'u2');
        await j.context.adoptLocalSyncDataForSignedInAccount();
        assert('a commit after that is dropped, no tombstone', (await del.commit()) === false && tombstonesOf(shared5).shortcuts.s1 === undefined);

        // The same account: Undo and commit work.
        const same = H.createShared();
        same.chromeLocal.shortcuts = [shortcut('s1')];
        same.chromeLocal._syncOwnerUid = 'u1';
        const p = H.createPage(same);
        const hh = await p.context.softDeleteShortcut('s1');
        assert('Undo within the same account works', (await hh.undo()) === true && same.chromeLocal.shortcuts.length === 1);
        const h2 = await p.context.softDeleteShortcut('s1');
        assert('and commit writes the tombstone', (await h2.commit()) === true && typeof tombstonesOf(same).shortcuts.s1 === 'number' && p.context.isSyncDirty('shortcuts'));
    }

    // --- A storage read that fails while a change commits is retried, not given up ---
    {
        const shared = H.createShared();
        shared.chromeLocal.shortcuts = [shortcut('s1')];
        shared.chromeLocal._syncOwnerUid = 'u1';
        const page = H.createPage(shared, { realStorage: true });
        const handle = await page.context.softDeleteShortcut('s1');
        shared.failGet = function (keys) { return keys.indexOf('_syncOwnerUid') !== -1; };
        assert('a failed owner read does not commit', (await handle.commit()) === false);
        assert('the change is not retired: it waits for the next try', handle.isDone() === false && page.hasTimeout(5000) && tombstonesOf(shared).shortcuts.s1 === undefined);
        shared.failGet = null;
        await page.runTimeout(5000);
        assert('the next try writes the tombstone', typeof tombstonesOf(shared).shortcuts.s1 === 'number' && page.context.isSyncDirty('shortcuts') && handle.isDone() === true);
        // An addition: still there and still committed later.
        const add = H.createShared();
        add.chromeLocal._syncOwnerUid = 'u1';
        const addPage = H.createPage(add, { realStorage: true });
        const saved = await addPage.context.saveShortcut({ name: 'kept', url: 'https://kept.test/' });
        add.failGet = function (keys) { return keys.indexOf('_syncOwnerUid') !== -1; };
        await saved.handle.commit();
        add.failGet = null;
        await addPage.runTimeout(5000);
        assert('an addition whose commit hit a failed read is still there and gets its dirty flag', add.chromeLocal.shortcuts.length === 1 && addPage.context.isSyncDirty('shortcuts'));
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

        // A worker deletion that cannot be acknowledged yet: the sync stops before it uploads anything, so the
        // deletion cannot come back from the remote.
        const shared = H.createShared();
        shared.chromeLocal.shortcuts = [shortcut('mine')];
        shared.chromeLocal._syncOwnerUid = 'u1';
        shared.chromeLocal._syncOutboxV1 = { seq: 1, owner: 'u1', keys: { bookmarks: 5000 }, tombstones: { bookmarks: { old: 5000 } } };
        shared.failSet = function (obj) { return obj._syncOutboxAckV1 !== undefined; };
        const page = H.createPage(shared, { realStorage: true });
        page.context.markSyncDirty('shortcuts');
        let error = '';
        try { await page.context.fbSaveAll(); } catch (e) { error = e.message; }
        assert('a drain that cannot be acknowledged stops the sync, nothing is uploaded', error !== '' && shared.remoteWrites.length === 0 && shared.localStorageData._syncState === 'error');
        shared.failSet = null;
        await page.context.fbSaveAll();
        assert('and the next sync applies it', tombstonesOf(shared).bookmarks.old === 5000 && shared.chromeLocal._syncOutboxAckV1 === 1 && activeIds(shared.remoteByUid.u1.shortcuts) === 'mine');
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
        // The page that made the change is not reset again by its own change event.
        await switching.context.adoptLocalSyncDataForSignedInAccount();
        switching.context.scheduleAutoSync(10000);
        switching.storageChanged({ _syncOwnerUid: { oldValue: 'u1', newValue: 'u2' } });
        assert('the page that gave the items to the account keeps its timers', switching.hasTimeout(10000));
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


    // --- An item from the first versions takes the synced fields of its remote counterpart (finding 6) ---
    {
        const shared = H.createShared();
        shared.chromeLocal.shortcuts = [{ name: 'dup', url: 'https://dup.test/', orderKey: '1024', favicon: 'fav.png' }];
        shared.remoteByUid.u1.shortcuts = [remoteShortcut('uuid-remote', { name: 'dup', url: 'https://dup.test/', orderKey: '3072', updatedAt: 5000, rev: 5000 })];
        const page = H.createPage(shared);
        page.context.markSyncDirty('shortcuts');
        await page.context.fbSaveAll();
        const item = shared.chromeLocal.shortcuts[0];
        assert('the adopted item has the remote order, id and time', shared.chromeLocal.shortcuts.length === 1 && item.id === 'uuid-remote' && item.orderKey === '3072' && item.updatedAt === 5000);
        assert('the remote order is not set back to the old local one', shared.remoteByUid.u1.shortcuts.filter(function (d) { return d.id === 'uuid-remote'; })[0].orderKey === '3072');
        assert('local-only fields stay', item.favicon === 'fav.png');
    }

    // --- Saved ids are announced to the page that saved them (finding 10) ---
    {
        const shared = H.createShared();
        shared.chromeLocal.shortcuts = [{ name: 'dup', url: 'https://dup.test/', orderKey: '1024' }];
        shared.remoteByUid.u1.shortcuts = [remoteShortcut('uuid-remote', { name: 'dup', url: 'https://dup.test/', orderKey: '1024', updatedAt: 5000, rev: 5000 })];
        const page = H.createPage(shared);
        page.context.markSyncDirty('shortcuts');
        await page.context.fbSaveAll();
        const events = page.dispatched.filter(function (e) { return e.type === 'syncdataloaded'; });
        assert('the id that was saved is announced, even when the merge itself changed nothing', events.length > 0 && events.some(function (e) { return e.detail.structuralKeys.indexOf('shortcuts') !== -1; }));
    }

    // --- Signed in without an owner mark (the upgrade mark could not be written): the items are the signed-in account's ---
    {
        const shared = H.createShared();
        shared.chromeLocal.shortcuts = [shortcut('mine')];
        const page = H.createPage(shared);
        await signInThrough(page, 'u2');
        assert('the items go to the account that was signed in before, not to the new one', shared.chromeLocal._syncOwnerUid === 'u1' && idsOf(shared.chromeLocal.shortcuts) === 'mine');
        assert('the sign-in reports the mismatch and uploads nothing', shared.remoteWrites.length === 0 && (await page.context.hasSyncOwnerMismatch()) === true);

        // The startup mark is retried: every 2 seconds, up to 5 times.
        const startup = H.createShared();
        startup.chromeLocal.shortcuts = [shortcut('mine')];
        startup.failGet = function (keys) { return keys.indexOf('_syncOwnerUid') !== -1; };
        const startPage = H.createPage(startup, { realStorage: true });
        await startPage.context.initSync();
        assert('a failed start leaves no mark and schedules a retry', startup.chromeLocal._syncOwnerUid === undefined && startPage.hasTimeout(2000));
        await startPage.runTimeout(2000);
        assert('a retry that fails again schedules the next one', startPage.hasTimeout(2000));
        startup.failGet = null;
        await startPage.runTimeout(2000);
        assert('the retry that works marks the signed-in account as owner', startup.chromeLocal._syncOwnerUid === 'u1' && !startPage.hasTimeout(2000));
        const giveUp = H.createShared();
        giveUp.failGet = function (keys) { return keys.indexOf('_syncOwnerUid') !== -1; };
        const giveUpPage = H.createPage(giveUp, { realStorage: true });
        await giveUpPage.context.initSync();
        let tries = 0;
        while (await giveUpPage.runTimeout(2000)) tries++;
        assert('after 5 tries it stops', tries === 5);
    }

    // --- "Add them to this account" adds items only (no deletions, no unsent background) ---
    {
        const shared = H.createShared();
        shared.chromeLocal.shortcuts = [shortcut('mine')];
        shared.chromeLocal.customBg = 'bg-of-u1';
        shared.chromeLocal._syncOwnerUid = 'u1';
        // The first account deleted "shared1", which the second account has.
        shared.localStorageData._syncDeletedState = JSON.stringify({ shortcuts: { shared1: Date.now() }, bookmarks: {}, bookmarkFolders: {}, aiRails: {} });
        shared.remoteByUid.u2.shortcuts = [remoteShortcut('shared1', { updatedAt: 3000, rev: 3000 })];
        const page = H.createPage(shared);
        page.context.markSyncDirty('customBg');
        page.context.markSyncDirty('shortcuts');
        await signInThrough(page, 'u2');
        await page.context.adoptLocalSyncDataForSignedInAccount();
        assert('the second account keeps its shortcut', activeIds(shared.remoteByUid.u2.shortcuts).split(',').indexOf('shared1') !== -1 && !shared.remoteByUid.u2.shortcuts.some(function (d) { return d.id === 'shared1' && d.deletedAt; }));
        assert('and it is on this computer too', idsOf(shared.chromeLocal.shortcuts).split(',').indexOf('shared1') !== -1);
        assert('the items were added', activeIds(shared.remoteByUid.u2.shortcuts).split(',').indexOf('mine') !== -1);
        assert('no tombstone of the first account is left', tombstonesOf(shared).shortcuts.shared1 === undefined);
        assert('the unsent background of the first account is not carried over', !page.context.isSyncDirty('customBg'));
    }

    {
        // Offline: the push fails, so what was cleared at adoption is visible.
        const shared = H.createShared();
        shared.chromeLocal.shortcuts = [shortcut('mine')];
        shared.chromeLocal.customBg = 'bg-of-u1';
        shared.chromeLocal._syncOwnerUid = 'u1';
        shared.localStorageData._syncDeletedState = JSON.stringify({ shortcuts: { shared1: Date.now() }, bookmarks: {}, bookmarkFolders: {}, aiRails: {} });
        const page = H.createPage(shared);
        page.context.markSyncDirty('customBg');
        await signInThrough(page, 'u2');
        page.hooks.beforeSet = async function () { throw new Error('offline'); };
        await page.context.adoptLocalSyncDataForSignedInAccount();
        assert('the first account\'s tombstones and unsent background are gone, even when the push fails', tombstonesOf(shared).shortcuts.shared1 === undefined && !page.context.isSyncDirty('customBg'));
        assert('the items themselves stay', idsOf(shared.chromeLocal.shortcuts) === 'mine' && shared.chromeLocal.customBg === 'bg-of-u1' && shared.chromeLocal._syncOwnerUid === 'u2');
    }

    // --- Closing the page after the items were given to another account drops the change ---
    {
        const shared = H.createShared();
        shared.chromeLocal.shortcuts = [shortcut('s1')];
        shared.chromeLocal._syncOwnerUid = 'u1';
        const a = H.createPage(shared);
        const b = H.createPage(shared);
        await a.context.softDeleteShortcut('s1');
        await signInThrough(b, 'u2');
        await b.context.adoptLocalSyncDataForSignedInAccount();
        // The browser tells page a about the new owner.
        a.storageChanged({ _syncOwnerUid: { oldValue: 'u1', newValue: 'u2' } });
        a.windowListeners.pagehide.forEach(function (fn) { fn(); });
        await H.sleep(5);
        assert('pagehide does not write the first account\'s tombstone into the second', tombstonesOf(shared).shortcuts.s1 === undefined && !a.context.isSyncDirty('shortcuts'));
    }

    console.log('sync-isolation tests passed');
})().catch(function (error) {
    console.error('FAIL ' + (error && error.message ? error.message : error));
    if (error && error.stack) console.error(error.stack);
    process.exit(1);
});
