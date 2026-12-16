// The sync outbox (tab/sync-outbox.js) and the pure bookmark store helpers.
// Run from the repo root: node tab/tests/sync-outbox.test.js
const fs = require('fs');
const vm = require('vm');

function assert(label, condition) {
  if (!condition) throw new Error(label);
  console.log('PASS ' + label);
}

// Objects made inside the vm have another prototype, so compare through JSON.
function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
function clone(value) { return value === undefined ? undefined : JSON.parse(JSON.stringify(value)); }

function createContext() {
  const chromeLocal = {};
  const localStorageData = {
    _deleted: '{}',
    _syncDeletedState: JSON.stringify({ shortcuts: {}, bookmarks: {}, bookmarkFolders: {} })
  };
  const calls = { get: 0, set: 0, order: [] };
  let uuidCounter = 0;
  const context = {
    console, Date, JSON, String, Error, Array, Object, Promise, Math, Number, isFinite, URL,
    crypto: { randomUUID() { uuidCounter++; return 'uuid-' + uuidCounter; } },
    localStorage: {
      getItem(key) { return Object.prototype.hasOwnProperty.call(localStorageData, key) ? localStorageData[key] : null; },
      setItem(key, value) {
        calls.order.push('ls:' + key);
        localStorageData[key] = String(value);
      },
      removeItem(key) { delete localStorageData[key]; }
    },
    chrome: {
      runtime: { lastError: null },
      storage: {
        local: {
          get(keys, cb) {
            calls.get++;
            const list = Array.isArray(keys) ? keys : [keys];
            const result = {};
            list.forEach(function (key) { if (chromeLocal[key] !== undefined) result[key] = clone(chromeLocal[key]); });
            Promise.resolve().then(function () { cb(result); });
          },
          set(obj, cb) {
            calls.set++;
            Object.keys(obj).forEach(function (key) { calls.order.push('set:' + key); });
            Object.assign(chromeLocal, clone(obj));
            Promise.resolve().then(function () { if (cb) cb(); });
          }
        }
      }
    }
  };
  vm.createContext(context);
  for (const file of ['tab/utils.js', 'tab/sync.js', 'tab/sync-auth.js', 'tab/sync-merge.js', 'tab/bookmarks-store.js', 'tab/sync-outbox.js']) {
    vm.runInContext(fs.readFileSync(file, 'utf8'), context);
  }
  return { context, chromeLocal, localStorageData, calls };
}

(async function main() {
  const t = createContext();
  const c = t.context;
  const KEY = c.SYNC_OUTBOX_KEY;
  const ACK = c.SYNC_OUTBOX_ACK_KEY;

  assert('outbox keys are named as planned', KEY === '_syncOutboxV1' && ACK === '_syncOutboxAckV1');

  // === Pure add / pending ===
  const first = c.syncOutboxAdd(undefined, undefined, { keys: ['bookmarks'] }, 1000);
  assert('first add starts at seq 1 with the key stamped', first.seq === 1 && first.keys.bookmarks === 1000);

  const second = c.syncOutboxAdd(first, 0, { keys: ['bookmarks'], tombstones: { bookmarks: ['b1'] } }, 2000);
  assert('merging into an unacknowledged outbox bumps seq', second.seq === 2);
  assert('merge keeps the newest key stamp', second.keys.bookmarks === 2000);
  assert('merge adds the tombstone with its time', same(second.tombstones, { bookmarks: { b1: 2000 } }));
  assert('add does not change its input', first.seq === 1 && first.keys.bookmarks === 1000 && !first.tombstones.bookmarks);

  const third = c.syncOutboxAdd(second, 1, { tombstones: { bookmarks: ['b1', 'b2'] } }, 3000);
  assert('a tombstone seen again keeps the max time', third.tombstones.bookmarks.b1 === 3000 && third.tombstones.bookmarks.b2 === 3000);
  assert('earlier stamps are kept when the change has no keys', third.keys.bookmarks === 2000 && third.seq === 3);

  const afterAck = c.syncOutboxAdd(third, 3, { keys: ['bookmarks'] }, 4000);
  assert('once acknowledged, the next add starts fresh', afterAck.seq === 4 && same(afterAck.tombstones, {}) && afterAck.keys.bookmarks === 4000);
  const ackAhead = c.syncOutboxAdd(third, 10, { keys: ['bookmarks'] }, 4000);
  assert('fresh seq is above a larger ack', ackAhead.seq === 11);
  const noOutbox = c.syncOutboxAdd(null, 7, { keys: ['bookmarks'] }, 4000);
  assert('a missing outbox starts above the ack', noOutbox.seq === 8);
  const badOutbox = c.syncOutboxAdd({ seq: 'x', keys: 5 }, 2, { keys: ['bookmarks'] }, 4000);
  assert('a broken outbox is replaced', badOutbox.seq === 3 && badOutbox.keys.bookmarks === 4000);

  const pend = c.syncOutboxPending(second, 1);
  assert('pending returns the outbox when newer than ack', pend && pend.seq === 2 && pend.tombstones.bookmarks.b1 === 2000);
  assert('pending is null when acknowledged', c.syncOutboxPending(second, 2) === null);
  assert('pending is null for bad shapes', c.syncOutboxPending(null, 0) === null
    && c.syncOutboxPending('x', 0) === null
    && c.syncOutboxPending({ seq: 'a' }, 0) === null
    && c.syncOutboxPending({ seq: -1, keys: {} }, 0) === null
    && c.syncOutboxPending({ seq: 1.5 }, 0) === null);

  // === Cleaning and caps ===
  const dirty = c.syncOutboxPending({
    seq: 5,
    keys: { bookmarks: 10, shortcuts: 'no', other: 20, bookmarkFolders: -3 },
    tombstones: {
      bookmarks: { good: 100, '': 5, bad: 'x', neg: -1, [`x`.repeat(101)]: 7, ok2: 8 },
      other: { a: 1 },
      shortcuts: 'nope'
    }
  }, 0);
  assert('pending drops unknown collections and bad keys', same(dirty.keys, { bookmarks: 10 }));
  assert('pending drops bad ids and times', same(dirty.tombstones, { bookmarks: { good: 100, ok2: 8 } }));

  const many = { seq: 1, keys: {}, tombstones: { bookmarks: {} } };
  for (let i = 0; i < 5100; i++) many.tombstones.bookmarks['id' + i] = i + 1;
  const capped = c.syncOutboxPending(many, 0);
  const cappedIds = Object.keys(capped.tombstones.bookmarks);
  assert('pending caps a collection at 5000 ids', cappedIds.length === 5000);
  assert('the oldest ids are dropped', !capped.tombstones.bookmarks.id0 && !!capped.tombstones.bookmarks.id5099);

  const ids = [];
  for (let i = 0; i < 5005; i++) ids.push('n' + i);
  const bigAdd = c.syncOutboxAdd(null, 0, { tombstones: { bookmarks: ids, other: ['z'] }, keys: ['bookmarks', 'nope'] }, 50);
  assert('add caps at 5000 ids', Object.keys(bigAdd.tombstones.bookmarks).length === 5000);
  assert('add ignores unknown collections and keys', !bigAdd.tombstones.other && same(bigAdd.keys, { bookmarks: 50 }));
  const badIds = c.syncOutboxAdd(null, 0, { tombstones: { bookmarks: ['ok', '', 5, null, 'y'.repeat(101), '__proto__'] } }, 60);
  assert('add keeps only valid ids', same(badIds.tombstones, { bookmarks: { ok: 60 } }));
  const protoIds = c.syncOutboxAdd(null, 0, { tombstones: { bookmarks: ['constructor', 'toString', 'hasOwnProperty'] } }, 70);
  assert('ids named like Object members are kept', same(Object.keys(protoIds.tombstones.bookmarks).sort(), ['constructor', 'hasOwnProperty', 'toString']) && protoIds.tombstones.bookmarks.constructor === 70);
  const protoAgain = c.syncOutboxAdd(protoIds, 0, { tombstones: { bookmarks: ['constructor'] } }, 80);
  assert('such an id is updated and survives a clean copy', protoAgain.tombstones.bookmarks.constructor === 80 && protoAgain.tombstones.bookmarks.toString === 70);
  const protoClean = c.syncOutboxPending({ seq: 1, keys: {}, tombstones: { bookmarks: JSON.parse('{"constructor":5,"valueOf":6}') } }, 0);
  assert('pending keeps ids named like Object members', protoClean.tombstones.bookmarks.constructor === 5 && protoClean.tombstones.bookmarks.valueOf === 6);

  // === Drain ===
  const none = await c.drainSyncOutbox();
  assert('drain does nothing when the outbox is empty', none === false && t.calls.set === 0);

  t.chromeLocal[KEY] = { seq: 2, keys: { bookmarks: 5000 }, tombstones: { bookmarks: { gone1: 4000, gone2: 4500 } } };
  t.localStorageData._syncDeletedState = JSON.stringify({ shortcuts: {}, bookmarks: { gone1: 9000 }, bookmarkFolders: {} });
  const drains = [c.drainSyncOutbox(), c.drainSyncOutbox()];
  assert('a second call while running shares the promise', drains[0] === drains[1]);
  const applied = await drains[0];
  const tombs = JSON.parse(t.localStorageData._syncDeletedState);
  assert('drain resolves true', applied === true);
  assert('drain keeps the larger tombstone time', tombs.bookmarks.gone1 === 9000 && tombs.bookmarks.gone2 === 4500);
  const dirtyMap = JSON.parse(t.localStorageData._syncDirtyState);
  assert('drain marks the key dirty', Object.keys(dirtyMap).join() === 'bookmarks' && dirtyMap.bookmarks > 0);
  assert('drain writes the ack', t.chromeLocal[ACK] === 2);
  const lastLs = t.calls.order.map(function (e, i) { return e.indexOf('ls:') === 0 ? i : -1; }).reduce(function (a, b) { return Math.max(a, b); }, -1);
  assert('the ack is written after localStorage', t.calls.order.indexOf('set:' + ACK) > lastLs && lastLs >= 0);
  assert('drain never writes the outbox itself', t.calls.order.indexOf('set:' + KEY) === -1);

  const setsBefore = t.calls.set;
  const lsBefore = JSON.stringify(t.localStorageData);
  const again = await c.drainSyncOutbox();
  assert('a second drain with the same seq does nothing', again === false && t.calls.set === setsBefore && JSON.stringify(t.localStorageData) === lsBefore);

  t.chromeLocal[KEY] = c.syncOutboxAdd(t.chromeLocal[KEY], t.chromeLocal[ACK], { keys: ['bookmarks'], tombstones: { bookmarks: ['gone3'] } }, 7000);
  assert('a new add after the ack has a higher seq', t.chromeLocal[KEY].seq === 3 && !t.chromeLocal[KEY].tombstones.bookmarks.gone1);
  assert('the next drain applies it', (await c.drainSyncOutbox()) === true && t.chromeLocal[ACK] === 3
    && JSON.parse(t.localStorageData._syncDeletedState).bookmarks.gone3 === 7000);

  // A drain that fails halfway leaves the ack alone so it is applied again.
  const failing = createContext();
  failing.chromeLocal[KEY] = { seq: 1, keys: { bookmarks: 1 }, tombstones: {} };
  failing.context.markSyncDirty = function () { throw new Error('quota'); };
  assert('a failed drain resolves false', (await failing.context.drainSyncOutbox()) === false);
  assert('a failed drain writes no ack', failing.chromeLocal[ACK] === undefined);

  // The service worker has no localStorage.
  const worker = createContext();
  worker.context.localStorage = undefined;
  worker.chromeLocal[KEY] = { seq: 1, keys: { bookmarks: 1 }, tombstones: {} };
  assert('drain resolves false without localStorage', (await worker.context.drainSyncOutbox()) === false && worker.chromeLocal[ACK] === undefined);

  // === Bookmark store helpers ===
  function bm(id, name, url, folderId, orderKey) {
    return { id, name, url, folderId: folderId || null, orderKey, position: 0, updatedAt: 1 };
  }
  const list = [
    bm('a', 'A', 'https://a.example/x?y=1#top', null, 1000),
    bm('b', 'B', 'https://b.example/', 'f1', 1000),
    bm('c', 'C', 'https://a.example/x?y=1', null, 2000),
    null,
    { id: 'nourl', name: 'No url' }
  ];

  const matched = c.matchBookmarksByUrl(list, 'https://a.example/x?y=1#other');
  assert('matchBookmarksByUrl ignores the fragment', matched.length === 2 && matched[0].id === 'a' && matched[1].id === 'c');
  assert('matchBookmarksByUrl keeps list order and returns [] for no match', c.matchBookmarksByUrl(list, 'https://zzz.example/').length === 0);
  assert('matchBookmarksByUrl handles empty input', c.matchBookmarksByUrl(list, '').length === 0 && c.matchBookmarksByUrl(null, 'https://a.example/x?y=1').length === 0);

  const rec = c.createBookmarkRecord(list, { name: 'New', url: 'https://n.example/', folderId: 'f1' }, 5000);
  assert('createBookmarkRecord builds the record', rec.id === 'uuid-1' && rec.name === 'New' && rec.url === 'https://n.example/'
    && rec.folderId === 'f1' && rec.position === 0 && rec.updatedAt === 5000);
  assert('createBookmarkRecord puts it after the folder items', rec.orderKey > 1000);
  assert('createBookmarkRecord does not touch the list', list.length === 5);
  assert('createBookmarkRecord defaults the folder to null', c.createBookmarkRecord(list, { name: 'X', url: 'https://x.example/' }, 1).folderId === null);

  const edit = list.map(function (item) { return item && Object.assign({}, item); });
  const edited = c.applyBookmarkEdit(edit, 'a', { name: '  Renamed  ' }, 9000);
  assert('applyBookmarkEdit renames in place', edited === edit[0] && edited.name === 'Renamed' && edited.updatedAt === 9000 && edited.folderId === null);
  assert('applyBookmarkEdit keeps untouched fields', edited.url === 'https://a.example/x?y=1#top' && edited.orderKey === 1000);
  const moved = c.applyBookmarkEdit(edit, 'a', { folderId: 'f1' }, 9500);
  assert('applyBookmarkEdit moves to a folder', moved.folderId === 'f1' && moved.orderKey > 1000);
  const toRoot = c.applyBookmarkEdit(edit, 'a', { folderId: null }, 9600);
  assert('applyBookmarkEdit moves back to the root', toRoot.folderId === null);
  const blank = c.applyBookmarkEdit(edit, 'a', { name: '   ', url: '' }, 9700);
  assert('applyBookmarkEdit ignores an empty name or link', blank.name === 'Renamed' && blank.url === 'https://a.example/x?y=1#top');
  assert('applyBookmarkEdit returns null for an unknown id', c.applyBookmarkEdit(edit, 'nope', { name: 'Z' }, 1) === null);

  const rem = list.map(function (item) { return item && Object.assign({}, item); });
  const plan = c.removeBookmarkFromList(rem, 'a', 10000);
  assert('removeBookmarkFromList returns removed, index and scope', plan && plan.removed.id === 'a' && plan.index === 0 && plan.scope === null);
  assert('removeBookmarkFromList splices the list', rem.length === 4 && rem.every(function (item) { return !item || item.id !== 'a'; }));
  const planF = c.removeBookmarkFromList(rem, 'b', 10001);
  assert('removeBookmarkFromList reports the folder scope', planF && planF.scope === 'f1');
  assert('removeBookmarkFromList returns null for an unknown id', c.removeBookmarkFromList(rem, 'a', 1) === null && c.removeBookmarkFromList(rem, '', 1) === null);

  console.log('All sync outbox tests passed.');
})().catch(function (error) {
  console.error('FAIL', error && error.stack ? error.stack : error);
  process.exit(1);
});
