// Run from the repo root: node tab/tests/ai-rails-store.test.js
// The AI tools store: cleaning what storage or sync hands it, one site once, six per side, and the sync merge.
const fs = require('fs');
const vm = require('vm');

function assert(label, condition) {
    if (!condition) throw new Error(label);
    console.log('PASS ' + label);
}

let uuid = 0;
const context = {
    console, Date, JSON, String, Number, Math, Error, Array, Object, Promise, URL, isFinite,
    crypto: { randomUUID() { uuid++; return 'uuid-' + uuid; } },
    cloneSyncValue(value) { return value == null ? value : JSON.parse(JSON.stringify(value)); },
    // In-memory storage for the write tests at the bottom. storage.js writes through mutateSyncData; sync.js is
    // not loaded here, so there is no waitForSyncReady, markSyncDirty or autoSync (storage.js skips what is missing).
    setTimeout() { return 0; }, clearTimeout() {},
    localStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
    chrome: {
        runtime: { lastError: null },
        storage: { local: {
            get(keys, cb) {
                const out = {};
                (Array.isArray(keys) ? keys : [keys]).forEach(function (k) { if (stored[k] !== undefined) out[k] = JSON.parse(JSON.stringify(stored[k])); });
                setImmediate(function () { cb(out); });
            },
            set(obj, cb) { setImmediate(function () { Object.assign(stored, JSON.parse(JSON.stringify(obj))); cb(); }); }
        } }
    }
};
const stored = {};
vm.createContext(context);
['tab/utils.js', 'tab/sync-auth.js', 'tab/sync-merge.js', 'tab/storage.js', 'tab/sync-defer.js', 'tab/ai-rails-store.js'].forEach(function (file) {
    vm.runInContext(fs.readFileSync(file, 'utf8'), context);
});
const c = context;

function item(id, url, extra) {
    return Object.assign({ id: id, url: url, name: id, orderKey: '1024', addedAt: 1000, updatedAt: 1000 }, extra || {});
}

(function sanitize() {
    const out = c.sanitizeAiRails({
        left: [
            item('a1', 'https://chatgpt.com/'),
            item('bad/id', 'https://claude.ai/'),
            item('a2', 'javascript:alert(1)'),
            item('a3', 'ftp://files.example.com/'),
            item('a4', 'chrome://settings'),
            { id: 'a5', url: 'https://gemini.google.com/#frag', name: '  Gemini\u0000\u202e  tool  ' + 'x'.repeat(80), addedAt: -5, updatedAt: 'no' },
            'not an item',
            null
        ],
        right: 'not a list',
        __proto__: { left: [item('evil', 'https://evil.example/')] }
    }, 5000);
    assert('only http and https items with a clean id survive', out.left.length === 2 && out.right.length === 0);
    assert('the link loses its hash', out.left[1].url === 'https://gemini.google.com/');
    assert('the name is one plain line, at most 40 characters', out.left[1].name.indexOf('\u0000') === -1 && out.left[1].name.indexOf('\u202e') === -1 &&
        out.left[1].name.length <= 40 && out.left[1].name.indexOf('Gemini tool') === 0);
    assert('bad stamps become the given time', out.left[1].addedAt === 5000 && out.left[1].updatedAt === 5000);
    assert('only known fields are kept', Object.keys(out.left[0]).join(',') === 'id,url,name,orderKey,addedAt,updatedAt');
    assert('nothing at all gives two empty sides', JSON.stringify(c.sanitizeAiRails(undefined)) === '{"left":[],"right":[]}');
    assert('a missing name comes from the site', c.sanitizeAiRails({ left: [{ id: 'n1', url: 'https://www.perplexity.ai/' }] }).left[0].name === 'Perplexity');
})();

(function dedupe() {
    const detailed = c.sanitizeAiRailsDetailed({
        left: [item('late', 'https://www.claude.ai/new', { addedAt: 3000 })],
        right: [item('early', 'https://claude.ai/', { addedAt: 2000 }), item('other', 'https://grok.com/')]
    });
    const r = detailed.rails;
    assert('one site shows once, across both sides', r.left.length === 0 && r.right.length === 2);
    assert('the one added first is kept (the same on every computer)', r.right.some(function (x) { return x.id === 'early'; }));
    assert('the one that lost is reported for a tombstone', detailed.dropped.length === 1 && detailed.dropped[0] === 'late');
    const sameId = c.sanitizeAiRailsDetailed({ left: [item('x', 'https://a.example/')], right: [item('x', 'https://b.example/', { addedAt: 900 })] });
    assert('the same id twice keeps one and tombstones nothing', aiCount(sameId.rails) === 1 && sameId.dropped.length === 0);
})();

function aiCount(r) { return r.left.length + r.right.length; }

(function maxSix() {
    const many = [];
    for (let i = 0; i < 9; i++) many.push(item('m' + i, 'https://site' + i + '.example/', { orderKey: String((i + 1) * 1024) }));
    const r = c.sanitizeAiRailsDetailed({ left: many });
    assert('storage and sync keep every item, also past six', r.rails.left.length === 9 && r.rails.left[8].id === 'm8');
    assert('nothing past six is tombstoned', r.dropped.length === 0);
    const shown = c.sanitizeAiRails({ left: many });
    assert('at most six per side are shown', shown.left.length === 6 && shown.left[5].id === 'm5');
    assert('the shown ones are the first six in order', c.aiRailsDisplay(r.rails).left.map(function (x) { return x.id; }).join(',') === 'm0,m1,m2,m3,m4,m5');
    let full = c.sanitizeAiRails({ left: many.slice(0, 6) });
    let threw = '';
    try { c.aiRailsWithAdded(full, { url: 'https://new.example', side: 'left' }, 9000, 'n1'); } catch (e) { threw = e.message; }
    assert('adding to a full side says so', threw.indexOf('The left side is full') === 0);
    const added = c.aiRailsWithAdded(full, { url: 'new.example', side: 'right' }, 9000, 'n1');
    assert('a bare host gets https and goes to the other side', added.item.url === 'https://new.example/' && added.rails.right.length === 1);
    threw = '';
    try { c.aiRailsWithAdded(added.rails, { url: 'https://www.new.example/x', side: 'right' }, 9001, 'n2'); } catch (e) { threw = e.message; }
    assert('the same site twice is refused', threw === c.AI_RAILS_MSG_DUPLICATE);
    threw = '';
    try { c.aiRailsWithAdded(added.rails, { url: 'javascript:alert(1)', side: 'right' }, 9002, 'n3'); } catch (e) { threw = e.message; }
    assert('a non web link is refused with the house message', threw === "This link type isn't supported. Use a web link (http or https).");
    threw = '';
    try { c.aiRailsWithSwitchedSide(added.rails, 'n1', 9003); } catch (e) { threw = e.message; }
    assert('moving to a full side says so', threw.indexOf('The left side is full') === 0);
    const moved = c.aiRailsWithMoved(full, 'm3', -1, 9004);
    assert('move up swaps places and stamps the moved items', moved.left[2].id === 'm3' && moved.left[3].id === 'm2' && moved.left[2].updatedAt === 9004);
    assert('move past the end does nothing', c.aiRailsWithMoved(full, 'm0', -1, 9005) === null);
})();

(function merge() {
    const RECENT = Date.now() - 1000;   // tombstones older than 7 days are pruned
    const local = c.sanitizeAiRails({
        left: [item('k1', 'https://chatgpt.com/', { name: 'Local name', updatedAt: 1000 }), item('k2', 'https://claude.ai/')],
        right: [item('k3', 'https://grok.com/')]
    });
    const remoteDocs = [
        // Renamed and moved to the right on another computer, later.
        { id: 'k1', url: 'https://chatgpt.com/', name: 'Remote name', side: 'right', orderKey: '512', addedAt: 1000, updatedAt: 2000, deletedAt: null, rev: 2000 },
        // Removed on another computer.
        { id: 'k3', deletedAt: RECENT, rev: RECENT },
        // Added on another computer, a site this one has too (added later there, so it loses).
        { id: 'k9', url: 'https://www.claude.ai/', name: 'Claude', side: 'right', orderKey: '2048', addedAt: 5000, updatedAt: 5000, deletedAt: null },
        // A doc with a bad link is ignored.
        { id: 'k8', url: 'javascript:alert(1)', name: 'x', side: 'left', orderKey: '1', addedAt: 1, updatedAt: 9999, deletedAt: null },
        // A new one.
        { id: 'k7', url: 'https://chat.mistral.ai/', name: 'Mistral', side: 'left', orderKey: '4096', addedAt: 6000, updatedAt: 6000, deletedAt: null }
    ];
    const state = c.mergeRemoteSyncCollection('aiRails', c.aiRailsToSyncItems(local), remoteDocs, {});
    const back = c.aiRailsFromSyncItems(state.mergedItems);
    const r = back.rails;
    const ids = function (list) { return list.map(function (x) { return x.id; }).join(','); };
    assert('the newer edit wins, with its side', ids(r.right) === 'k1' && r.right[0].name === 'Remote name');
    assert('a remote tombstone removes the item', !c.aiRailsFind(r, 'k3') && state.mergedDeleted.k3 === RECENT);
    assert('a duplicate site from another computer loses and is reported', !c.aiRailsFind(r, 'k9') && back.dropped.join(',') === 'k9');
    assert('a remote doc with a bad link is ignored', !c.aiRailsFind(r, 'k8'));
    assert('new remote items arrive in order', ids(r.left) === 'k2,k7');
    const again = c.mergeRemoteSyncCollection('aiRails', c.aiRailsToSyncItems(r), [], { k2: RECENT });
    assert('a local tombstone removes the item', !c.aiRailsFind(c.aiRailsFromSyncItems(again.mergedItems).rails, 'k2'));
    const doc = c.buildActiveSyncItemDocument('aiRails', c.aiRailsToSyncItems(r)[0]);
    assert('the synced doc has its side and no position', doc.side === 'left' && doc.position === undefined && doc.url === 'https://claude.ai/');
    const roundTrip = c.aiRailsFromSyncItems(c.aiRailsToSyncItems(r)).rails;
    assert('flat items and back give the same value', JSON.stringify(roundTrip) === JSON.stringify(r));
})();

(async function writes() {
    const dirty = [];
    c.markSyncDirty = function (key) { dirty.push(key); };
    const a = await c.addAiRail({ url: 'https://chatgpt.com/', side: 'left' });
    assert('addAiRail writes the item and marks aiRails dirty', stored.aiRails.left.length === 1 && stored.aiRails.left[0].id === a.id && dirty.join(',') === 'aiRails');
    let message = '';
    try { await c.addAiRail({ url: 'chatgpt.com', side: 'left' }); } catch (e) { message = e.message; }
    assert('a refused add rejects with the message and writes nothing', message === c.AI_RAILS_MSG_DUPLICATE && stored.aiRails.left.length === 1 && dirty.length === 1);
    const handle = await c.softDeleteAiRail(a.id);
    assert('soft delete is local only', !!handle && stored.aiRails.left.length === 0 && dirty.length === 1);
    assert('undo puts the item back', (await handle.undo()) === true && stored.aiRails.left.length === 1);
})().catch(function (error) {
    console.error(error);
    process.exit(1);
});
