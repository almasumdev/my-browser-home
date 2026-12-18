// Run from the repo root: node tab/tests/sync-preconditions.test.js
// Remote writes carry a precondition (the updateTime the document had when it was read, or "does not exist"), so
// a document another computer changed meanwhile is never overwritten: the push reads again and merges again.
// The pages talk to a small stand-in for the Firestore REST API (createFirestore below).
const H = require('./sync-harness.js');
const assert = H.assert;
const shortcut = H.shortcut;
const remoteShortcut = H.remoteShortcut;

const DOCS = 'https://firestore.googleapis.com/v1/projects/my-browser-tab/databases/(default)/documents/';

// Documents by path, each with an updateTime that changes on every write. Answers like the real API:
//   list    GET .../users/u1/shortcuts?pageSize=500
//   read    GET .../users/u1/settings/main            404 when missing
//   write   PATCH ...?currentDocument.updateTime=T    400 FAILED_PRECONDITION when T is not current, 404 when
//           or ?currentDocument.exists=false          the document is missing; exists=false: 409 when it exists
function createFirestore() {
    const docs = {};
    let tick = 0;
    const fs = {
        docs: docs,
        requests: [],
        listRounds: {},
        onPatch: null,
        nextTime: function () { tick++; return '2026-12-19T03:00:00.' + String(tick).padStart(6, '0') + 'Z'; },
        // A write by someone else (another computer): changes the document and its updateTime.
        put: function (path, fields) { docs[path] = { fields: fields, updateTime: fs.nextTime() }; },
        collection: function (path) {
            return Object.keys(docs).filter(function (p) { return p.indexOf(path + '/') === 0 && p.slice(path.length + 1).indexOf('/') === -1; });
        },
        patches: function () { return fs.requests.filter(function (r) { return r.method === 'PATCH'; }); },
        handle: async function (url, init) {
            init = init || {};
            const method = init.method || 'GET';
            const rest = url.slice(DOCS.length);
            const qi = rest.indexOf('?');
            const path = qi === -1 ? rest : rest.slice(0, qi);
            const query = {};
            (qi === -1 ? '' : rest.slice(qi + 1)).split('&').filter(Boolean).forEach(function (pair) {
                const eq = pair.indexOf('=');
                query[decodeURIComponent(pair.slice(0, eq))] = decodeURIComponent(pair.slice(eq + 1));
            });
            const entry = { method: method, url: url, path: path, query: query, status: 0 };
            fs.requests.push(entry);
            function reply(status, body) {
                entry.status = status;
                return { ok: status >= 200 && status < 300, status: status, json: async function () { return body; } };
            }
            const isCollection = path.split('/').length % 2 === 1;
            if (method === 'GET' && isCollection) {
                fs.listRounds[path] = (fs.listRounds[path] || 0) + 1;
                const list = fs.collection(path).map(function (p) { return { name: 'projects/my-browser-tab/databases/(default)/documents/' + p, fields: docs[p].fields, updateTime: docs[p].updateTime }; });
                return reply(200, list.length ? { documents: list } : {});
            }
            if (method === 'GET') {
                if (!docs[path]) return reply(404, { error: { code: 404, status: 'NOT_FOUND' } });
                return reply(200, { name: 'projects/my-browser-tab/databases/(default)/documents/' + path, fields: docs[path].fields, updateTime: docs[path].updateTime });
            }
            if (fs.onPatch) await fs.onPatch(path, query);
            const existing = docs[path];
            if (query['currentDocument.updateTime'] !== undefined) {
                if (!existing) return reply(404, { error: { code: 404, status: 'NOT_FOUND', message: 'No document to update' } });
                if (existing.updateTime !== query['currentDocument.updateTime']) return reply(400, { error: { code: 400, status: 'FAILED_PRECONDITION', message: 'the stored version does not match the required base version' } });
            }
            if (query['currentDocument.exists'] === 'false' && existing) return reply(409, { error: { code: 409, status: 'ALREADY_EXISTS', message: 'Document already exists' } });
            fs.put(path, JSON.parse(init.body).fields);
            return reply(200, { name: path, updateTime: docs[path].updateTime });
        }
    };
    return fs;
}

// A page whose requests go to the stand-in. A seed helper writes documents in the API's own format.
function createRemotePage(shared, firestore) {
    const page = H.createPage(shared, { realRemote: true });
    page.hooks.fetch = function (url, init) { return firestore.handle(url, init); };
    page.seed = function (path, obj) { firestore.put(path, page.context.map(obj)); };
    return page;
}

function seedMeta(page) { page.seed('users/u1/meta/sync', { schemaVersion: 2 }); }

function remoteDoc(firestore, path) {
    const d = firestore.docs[path];
    return d ? JSON.parse(JSON.stringify(d)) : null;
}

function remoteName(page, firestore, path) {
    const d = firestore.docs[path];
    return d ? page.context.unmap({ fields: d.fields }).name : undefined;
}

(async function run() {
    // --- The precondition of one write (pure) ---
    {
        const page = H.createPage(H.createShared());
        const times = Object.create(null);
        times.known = '2026-12-19T03:00:00.000001Z';
        times.notime = null;
        const p = page.context.getSyncWritePrecondition;
        assert('no listing times: no precondition', p(null, 'a') === null && p(undefined, 'a') === null);
        assert('a listed document must still have its updateTime', JSON.stringify(p(times, 'known')) === JSON.stringify({ updateTime: '2026-12-19T03:00:00.000001Z' }));
        assert('an unlisted document must still not exist', JSON.stringify(p(times, 'fresh')) === JSON.stringify({ exists: false }));
        assert('a listed document without a time is written unconditionally', p(times, 'notime') === null);
        assert('an id like "constructor" is just an unlisted id', JSON.stringify(p(times, 'constructor')) === JSON.stringify({ exists: false }));
        const d = page.context.getSyncDocPrecondition;
        assert('a single document: unknown, missing, present', d(null) === null && d({}) === null && JSON.stringify(d({ exists: false })) === JSON.stringify({ exists: false }) &&
            JSON.stringify(d({ exists: true, updateTime: 'T' })) === JSON.stringify({ updateTime: 'T' }) && d({ exists: true, updateTime: null }) === null);
        const url = page.context.appendSyncQuery('https://x/doc?updateMask.fieldPaths=a', ['currentDocument.exists=false']);
        assert('an existing query string gets "&", a bare URL gets "?"', url === 'https://x/doc?updateMask.fieldPaths=a&currentDocument.exists=false' &&
            page.context.appendSyncQuery('https://x/doc', ['a=1', 'b=2']) === 'https://x/doc?a=1&b=2' && page.context.appendSyncQuery('https://x/doc', []) === 'https://x/doc');
    }

    // --- fbSet against a mocked fetch ---
    {
        const shared = H.createShared();
        const page = H.createPage(shared, { realRemote: true });
        const calls = [];
        function answer(status, body) { return { ok: status >= 200 && status < 300, status: status, json: async function () { return body; } }; }
        function setup(responses) {
            calls.length = 0;
            let i = 0;
            page.hooks.fetch = async function (url, init) {
                calls.push({ url: url, init: init });
                const r = responses[Math.min(i, responses.length - 1)];
                i++;
                if (r instanceof Error) throw r;
                return answer(r[0], r[1]);
            };
        }
        const time = '2026-12-19T03:00:00.123456Z';
        setup([[200, {}]]);
        await page.context.fbSet('users/u1/shortcuts/a', { id: 'a' }, true, { precondition: { updateTime: time } });
        assert('the updateTime goes into the URL, encoded', calls.length === 1 && calls[0].url === DOCS + 'users/u1/shortcuts/a?currentDocument.updateTime=' + encodeURIComponent(time) && calls[0].url.indexOf('%3A') !== -1);
        setup([[200, {}]]);
        await page.context.fbSet('users/u1/shortcuts/a', { id: 'a' }, true, { precondition: { exists: false } });
        assert('a new document is written with exists=false', calls[0].url === DOCS + 'users/u1/shortcuts/a?currentDocument.exists=false');
        setup([[200, {}]]);
        await page.context.fbSet('users/u1/shortcuts/a', { id: 'a' });
        assert('without a precondition the URL is plain and the call is as before', calls[0].url === DOCS + 'users/u1/shortcuts/a' && calls[0].init.method === 'PATCH');

        async function failure(responses, opts) {
            setup(responses);
            try { await page.context.fbSet('users/u1/shortcuts/a', { id: 'a' }, true, opts); } catch (e) { return e; }
            return null;
        }
        const pre = { precondition: { updateTime: time } };
        let err = await failure([[400, { error: { code: 400, status: 'FAILED_PRECONDITION', message: 'x' } }]], pre);
        assert('400 FAILED_PRECONDITION is a conflict, with one request only', err && err.syncConflict === true && calls.length === 1);
        err = await failure([[409, { error: { code: 409, status: 'ALREADY_EXISTS' } }]], { precondition: { exists: false } });
        assert('409 is a conflict, not retried', err && err.syncConflict === true && calls.length === 1);
        err = await failure([[404, { error: { code: 404, status: 'NOT_FOUND' } }]], pre);
        assert('404 on a conditional write (deleted meanwhile) is a conflict', err && err.syncConflict === true && calls.length === 1);
        err = await failure([[400, { error: { code: 400, status: 'INVALID_ARGUMENT', message: 'bad field' } }]], pre);
        assert('another 400 is a plain error, retried once', err && !err.syncConflict && err.message === 'bad field' && calls.length === 2);
        err = await failure([[500, { error: { message: 'server' } }]], pre);
        assert('a 500 is retried once and then fails', err && !err.syncConflict && calls.length === 2);
        err = await failure([[500, { error: { message: 'server' } }], [200, {}]], pre);
        assert('a retry that works ends the write well', err === null && calls.length === 2);
        err = await failure([[409, { error: { message: 'aborted' } }]], undefined);
        assert('without a precondition a 409 is a plain failure, retried once', err && !err.syncConflict && calls.length === 2);
        err = await failure([new Error('timed out')], pre);
        assert('a timeout is retried once', err && err.message === 'timed out' && calls.length === 2);

        // Account changes: no request at all.
        setup([[200, {}]]);
        const session = page.context.getSyncSession();
        H.signInAs(shared, 'u2', 'g2');
        let changed = null;
        try { await page.context.fbSet('users/u1/shortcuts/a', { id: 'a' }, true, { session: session }); } catch (e) { changed = e; }
        assert('a write for a session that is gone is refused before any request', changed && changed.syncAccountChanged === true && calls.length === 0);
        H.signInAs(shared, 'u1', 'g1');
        const sameUidNewSession = page.context.getSyncSession();
        H.signInAs(shared, 'u1', 'g3');
        changed = null;
        try { await page.context.fbSet('users/u1/shortcuts/a', { id: 'a' }, true, { session: sameUidNewSession }); } catch (e) { changed = e; }
        assert('the same account with a new sign-in id is refused too', changed && changed.syncAccountChanged === true && calls.length === 0);
        // The account changes while the token is refreshed after a 401.
        H.signInAs(shared, 'u1', 'g4');
        const mid = page.context.getSyncSession();
        let n = 0;
        page.hooks.fetch = async function (url) {
            n++;
            if (url.indexOf('securetoken') !== -1) { H.signInAs(shared, 'u2', 'g5'); return answer(200, { id_token: 'fresh' }); }
            return answer(401, {});
        };
        changed = null;
        try { await page.context.fbSet('users/u1/shortcuts/a', { id: 'a' }, true, { session: mid }); } catch (e) { changed = e; }
        assert('a sign-in change during the token refresh stops the write for good', changed && changed.syncAccountChanged === true && n === 2);
    }

    // --- runSyncWriteBatches results ---
    {
        const page = H.createPage(H.createShared());
        const session = page.context.getSyncSession();
        const jobs = [{ path: 'users/u1/shortcuts/a', obj: {} }, { path: 'users/u1/shortcuts/b', obj: {} }];
        function withFbSet(fn) { page.context.fbSet = fn; return page.context.runSyncWriteBatches(jobs, session); }
        function flagged(flag, msg) { const e = new Error(msg || flag); e[flag] = true; return e; }
        assert('all writes fine: "ok"', (await withFbSet(async function () {})) === 'ok');
        assert('a conflict: "conflict"', (await withFbSet(async function (p) { if (p.indexOf('/a') !== -1) throw flagged('syncConflict'); })) === 'conflict');
        assert('an account change: "aborted"', (await withFbSet(async function (p) { if (p.indexOf('/a') !== -1) throw flagged('syncAccountChanged'); })) === 'aborted');
        assert('an account change beats a conflict', (await withFbSet(async function (p) { throw flagged(p.indexOf('/a') !== -1 ? 'syncConflict' : 'syncAccountChanged'); })) === 'aborted');
        let thrown = '';
        try { await withFbSet(async function (p) { throw p.indexOf('/a') !== -1 ? flagged('syncConflict') : new Error('real failure'); }); } catch (e) { thrown = e.message; }
        assert('a real failure is thrown, whatever else happened', thrown === 'real failure');
        const many = [];
        for (let i = 0; i < 45; i++) many.push({ path: 'users/u1/shortcuts/s' + i, obj: {} });
        let sent = 0;
        page.context.fbSet = async function () { sent++; if (sent === 3) throw flagged('syncConflict'); };
        const result = await page.context.runSyncWriteBatches(many, session);
        assert('after a conflict the remaining batches are not sent', result === 'conflict' && sent === 20);
    }

    // --- The push carries preconditions ---
    {
        const shared = H.createShared();
        const fire = createFirestore();
        const page = createRemotePage(shared, fire);
        seedMeta(page);
        page.seed('users/u1/shortcuts/old', Object.assign(remoteShortcut('old', { name: 'before' }), { id: 'old' }));
        const seededTime = fire.docs['users/u1/shortcuts/old'].updateTime;
        shared.chromeLocal.shortcuts = [shortcut('old', { name: 'after', updatedAt: 5000 }), shortcut('fresh', { orderKey: '2048' })];
        shared.chromeLocal.customBg = 'bg-1';
        page.context.markSyncDirty('shortcuts');
        page.context.markSyncDirty('customBg');
        await page.context.fbSaveAll();
        const byPath = {};
        fire.patches().forEach(function (r) { byPath[r.path] = r; });
        assert('an existing document is written only if it is unchanged', byPath['users/u1/shortcuts/old'].query['currentDocument.updateTime'] === seededTime);
        assert('a new document is written only if it still does not exist', byPath['users/u1/shortcuts/fresh'].query['currentDocument.exists'] === 'false');
        assert('the settings document too (it did not exist)', byPath['users/u1/settings/main'] && byPath['users/u1/settings/main'].query['currentDocument.exists'] === 'false');
        assert('the push worked and is clean', shared.localStorageData._syncState === 'synced' && !page.context.isSyncDirty('shortcuts') && remoteName(page, fire, 'users/u1/shortcuts/old') === 'after');
        // Settings that exist: updateTime.
        const settingsTime = fire.docs['users/u1/settings/main'].updateTime;
        shared.chromeLocal.customBg = 'bg-2';
        page.context.markSyncDirty('customBg');
        fire.requests.length = 0;
        await page.context.fbSaveAll();
        const settingsPatch = fire.patches().filter(function (r) { return r.path === 'users/u1/settings/main'; })[0];
        assert('an existing settings document is written with its updateTime', settingsPatch && settingsPatch.query['currentDocument.updateTime'] === settingsTime && settingsPatch.status === 200);
        // A page with its own reading functions replaced (no times): unconditional writes, as before.
        const sharedPlain = H.createShared();
        sharedPlain.chromeLocal.shortcuts = [shortcut('p1')];
        const plainPage = H.createPage(sharedPlain);
        plainPage.context.markSyncDirty('shortcuts');
        await plainPage.context.fbSaveAll();
        assert('a reader that reports no times leads to writes without a precondition', sharedPlain.remoteWrites.length > 0 && sharedPlain.remoteWrites.every(function (w) { return w.opts && w.opts.precondition === null; }));
    }

    // --- One conflict: read again, merge again, finish ---
    {
        const shared = H.createShared();
        const fire = createFirestore();
        const page = createRemotePage(shared, fire);
        seedMeta(page);
        page.seed('users/u1/shortcuts/old', Object.assign(remoteShortcut('old', { name: 'before' }), { id: 'old' }));
        shared.chromeLocal.shortcuts = [shortcut('old', { name: 'mine', updatedAt: 5000 })];
        page.context.markSyncDirty('shortcuts');
        let once = false;
        fire.onPatch = async function (path) {
            if (path === 'users/u1/shortcuts/old' && !once) {
                once = true;
                // Another computer saves an older edit of the same shortcut just before this write arrives.
                fire.put(path, page.context.map(Object.assign(remoteShortcut('old', { name: 'theirs', updatedAt: 2000, rev: 2000 }), { id: 'old' })));
            }
        };
        await page.context.fbSaveAll();
        assert('the refused write led to a second read of the remote', fire.listRounds['users/u1/shortcuts'] === 2);
        assert('the newer local edit then went through', remoteName(page, fire, 'users/u1/shortcuts/old') === 'mine' && shared.localStorageData._syncState === 'synced' && !page.context.isSyncDirty('shortcuts'));
        assert('the conflict was a 400 from the server, written once more with the new updateTime', fire.patches().filter(function (r) { return r.path === 'users/u1/shortcuts/old'; }).map(function (r) { return r.status; }).join(',') === '400,200');

        // The other computer's edit is newer: it wins and the local copy follows.
        const shared2 = H.createShared();
        const fire2 = createFirestore();
        const page2 = createRemotePage(shared2, fire2);
        seedMeta(page2);
        page2.seed('users/u1/shortcuts/old', Object.assign(remoteShortcut('old', { name: 'before' }), { id: 'old' }));
        shared2.chromeLocal.shortcuts = [shortcut('old', { name: 'mine', updatedAt: 5000 })];
        page2.context.markSyncDirty('shortcuts');
        let again = false;
        fire2.onPatch = async function (path) {
            if (path === 'users/u1/shortcuts/old' && !again) {
                again = true;
                fire2.put(path, page2.context.map(Object.assign(remoteShortcut('old', { name: 'theirs', updatedAt: 9000, rev: 9000 }), { id: 'old' })));
            }
        };
        await page2.context.fbSaveAll();
        assert('a newer edit from the other computer is kept on the remote', remoteName(page2, fire2, 'users/u1/shortcuts/old') === 'theirs');
        assert('and the local copy took it', shared2.chromeLocal.shortcuts[0].name === 'theirs' && shared2.localStorageData._syncState === 'synced');
    }

    // --- Three conflicts: the error state, the dirty flag stays, three rounds only ---
    {
        const shared = H.createShared();
        const fire = createFirestore();
        const page = createRemotePage(shared, fire);
        seedMeta(page);
        page.seed('users/u1/shortcuts/old', Object.assign(remoteShortcut('old', { name: 'before' }), { id: 'old' }));
        shared.chromeLocal.shortcuts = [shortcut('old', { name: 'mine', updatedAt: 5000 })];
        page.context.markSyncDirty('shortcuts');
        fire.onPatch = async function (path) {
            if (path === 'users/u1/shortcuts/old') fire.put(path, page.context.map(Object.assign(remoteShortcut('old', { name: 'theirs', updatedAt: 2000, rev: 2000 }), { id: 'old' })));
        };
        let threw = '';
        try { await page.context.fbSaveAll(); } catch (e) { threw = e.message; }
        assert('three refused rounds end without an exception', threw === '');
        assert('exactly three reads of the collection were made', fire.listRounds['users/u1/shortcuts'] === 3);
        assert('the error state shows', shared.localStorageData._syncState === 'error');
        assert('the dirty flag stays, so the retry runs later', page.context.isSyncDirty('shortcuts'));
        assert('the local edit is untouched', shared.chromeLocal.shortcuts[0].name === 'mine');
        fire.onPatch = null;
        await page.context.fbSaveAll();
        assert('the next push, when the other computer is quiet, goes through', remoteName(page, fire, 'users/u1/shortcuts/old') === 'mine' && !page.context.isSyncDirty('shortcuts'));
    }

    // --- A delayed old push loses to a newer one from another computer ---
    {
        const fire = createFirestore();
        const sharedA = H.createShared();
        const sharedB = H.createShared();
        const pageA = createRemotePage(sharedA, fire);
        const pageB = createRemotePage(sharedB, fire);
        seedMeta(pageA);
        pageA.seed('users/u1/shortcuts/x', Object.assign(remoteShortcut('x', { name: 'original', updatedAt: 1000 }), { id: 'x' }));
        sharedA.chromeLocal.shortcuts = [shortcut('x', { name: 'older edit', updatedAt: 3000 })];
        sharedB.chromeLocal.shortcuts = [shortcut('x', { name: 'newer edit', updatedAt: 5000 })];
        pageA.context.markSyncDirty('shortcuts');
        pageB.context.markSyncDirty('shortcuts');
        let release = null;
        const gate = new Promise(function (resolve) { release = resolve; });
        let holdFirst = true;
        fire.onPatch = async function (path) {
            if (path === 'users/u1/shortcuts/x' && holdFirst) {
                holdFirst = false;
                await gate;
            }
        };
        const pushA = pageA.context.fbSaveAll();
        await H.sleep(30);
        await pageB.context.fbSaveAll();
        assert('the other computer\'s newer edit is on the remote', remoteName(pageB, fire, 'users/u1/shortcuts/x') === 'newer edit');
        release();
        await pushA;
        assert('the delayed older write did not overwrite it', remoteName(pageA, fire, 'users/u1/shortcuts/x') === 'newer edit');
        assert('the first computer took the newer edit and is clean', sharedA.chromeLocal.shortcuts[0].name === 'newer edit' && !pageA.context.isSyncDirty('shortcuts') && sharedA.localStorageData._syncState === 'synced');
    }

    // --- A document that appeared meanwhile (two computers adding the same id) ---
    {
        const shared = H.createShared();
        const fire = createFirestore();
        const page = createRemotePage(shared, fire);
        seedMeta(page);
        shared.chromeLocal.shortcuts = [shortcut('same', { name: 'mine', updatedAt: 5000 })];
        page.context.markSyncDirty('shortcuts');
        let first = true;
        fire.onPatch = async function (path) {
            if (path === 'users/u1/shortcuts/same' && first) {
                first = false;
                fire.put(path, page.context.map(Object.assign(remoteShortcut('same', { name: 'theirs', updatedAt: 9000, rev: 9000 }), { id: 'same' })));
            }
        };
        await page.context.fbSaveAll();
        assert('a document created by someone else meanwhile is merged, not overwritten', remoteName(page, fire, 'users/u1/shortcuts/same') === 'theirs' && shared.chromeLocal.shortcuts[0].name === 'theirs');
        assert('the first write was refused with 409', fire.patches()[0].status === 409);
    }

    // --- A conflict never marks the sync as done ---
    {
        const shared = H.createShared();
        const fire = createFirestore();
        const page = createRemotePage(shared, fire);
        seedMeta(page);
        shared.chromeLocal.shortcuts = [shortcut('a')];
        page.context.markSyncDirty('shortcuts');
        let first = true;
        fire.onPatch = async function (path) {
            if (path === 'users/u1/shortcuts/a' && first) {
                first = false;
                H.signInAs(shared, 'u2', 'g2');
            }
        };
        await page.context.fbSaveAll();
        assert('an account change during the write stops the push without "synced"', shared.localStorageData._syncState !== 'synced' && page.context.isSyncDirty('shortcuts'));
        assert('only the batch that was already on its way was sent, and only to the old account', fire.patches().length <= 2 && fire.patches().every(function (r) { return r.path.indexOf('users/u1/') === 0; }));
    }

    console.log('sync-preconditions tests passed');
})().catch(function (error) {
    console.error('FAIL ' + (error && error.message ? error.message : error));
    if (error && error.stack) console.error(error.stack);
    process.exit(1);
});
