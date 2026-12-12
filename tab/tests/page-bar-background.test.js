// The service worker side of the bar on web pages: who may ask, what it gets back, and how a bookmark opens.
// Run from the repo root: node tab/tests/page-bar-background.test.js
const fs = require('fs');
const vm = require('vm');

function assert(label, condition) {
  if (!condition) throw new Error(label);
  console.log('PASS ' + label);
}

function png(n, size) {
  const bytes = new Uint8Array(size || 12);
  bytes.set([0x89, 0x50, 0x4E, 0x47], 0);
  bytes[8] = n;
  return bytes;
}
function svg() { return Uint8Array.from(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')); }
function b64(bytes) { return Buffer.from(bytes).toString('base64'); }

const DEFAULT_ICON = png(200);
const NET_ICON = 'data:image/png;base64,AAAAAAAAAAAA';

function bm(id, name, url, folderId, orderKey) {
  return { id, name, url, folderId: folderId || null, orderKey, updatedAt: 1700000000000 + orderKey };
}
function folder(id, name, parentId, orderKey) {
  return { id, name, parentId: parentId || null, orderKey, updatedAt: 1700000000000 + orderKey };
}

function createContext() {
  const log = {
    updated: [], created: [], windows: [], sent: [], panelOpen: [], fetched: [], queries: [], sessionSet: [],
    panelOpenedSync: false, accessLevels: []
  };
  const listeners = { runtimeMessage: [], storageChanged: [], tabsUpdated: [], zoom: [], command: [] };
  const local = {
    bookmarks: [
      bm('b3', 'Third', 'https://third.example/c', null, 3000),
      bm('b1', 'First', 'https://www.first.example/a?x=1#top', null, 1000),
      bm('b2', 'Second', 'https://second.example/b', null, 2000),
      bm('b4', 'In news', 'https://news.example/', 'f1', 1000),
      bm('b5', 'In deep', 'https://deep.example/', 'f3', 1000),
      bm('bad', 'Bad', 'javascript:alert(1)', 'f1', 500),
      bm('svg', 'Vector', 'https://vector.example/p', null, 4000),
      bm('big', 'Big', 'https://big.example/p', null, 5000)
    ],
    bookmarkFolders: [folder('f1', 'News', null, 1000), folder('f3', 'Deep', 'f1', 1000)],
    _bookmarkLocalLinks: { b2: 'https://local.example/override#part' },
    _faviconNetCacheV1: { 'https://third.example': { icon: NET_ICON, at: 1700000000000, fail: false } }
  };
  const session = {};
  const probes = {
    'https://www.first.example/a?x=1': png(1),
    'https://local.example/': png(2),
    'https://vector.example/p': svg(),
    'https://big.example/p': png(3, 70 * 1024)
  };
  const timers = new Map();
  let timerId = 0;
  let zoomFactor = 1.25;

  const chrome = {
    storage: {
      local: {
        setAccessLevel(info) { log.accessLevels.push('local:' + info.accessLevel); return Promise.resolve(); },
        get(keys, cb) {
          const list = typeof keys === 'string' ? [keys] : keys;
          const out = {};
          list.forEach(function (key) { if (key in local) out[key] = JSON.parse(JSON.stringify(local[key])); });
          cb(out);
        },
        set(items, cb) {
          const changes = {};
          Object.keys(items).forEach(function (key) {
            changes[key] = { newValue: items[key] };
            local[key] = JSON.parse(JSON.stringify(items[key]));
          });
          if (typeof cb === 'function') cb();
          listeners.storageChanged.forEach(function (fn) { fn(changes, 'local'); });
        }
      },
      sync: {
        setAccessLevel(info) { log.accessLevels.push('sync:' + info.accessLevel); return Promise.resolve(); }
      },
      session: {
        get(key, cb) { const out = {}; if (key in session) out[key] = session[key]; cb(out); },
        set(items, cb) {
          log.sessionSet.push(items);
          Object.assign(session, items);
          if (typeof cb === 'function') cb();
          return Promise.resolve();
        },
        remove(key) { delete session[key]; return Promise.resolve(); }
      },
      onChanged: { addListener(fn) { listeners.storageChanged.push(fn); } }
    },
    tabs: {
      update(tabId, info, cb) { log.updated.push({ tabId, url: info.url }); if (cb) cb({ id: tabId }); },
      create(info, cb) { log.created.push(info); if (cb) cb({ id: 90 + log.created.length }); },
      query(info, cb) { log.queries.push(info); cb([{ id: 5 }, { id: 6, discarded: true }, { id: 7 }]); },
      sendMessage(tabId, message, options, cb) { log.sent.push({ tabId, message, options }); if (cb) cb(); },
      getZoom(tabId, cb) { cb(zoomFactor); },
      onUpdated: { addListener(fn) { listeners.tabsUpdated.push(fn); } },
      onZoomChange: { addListener(fn) { listeners.zoom.push(fn); } }
    },
    windows: { create(info, cb) { log.windows.push(info); if (cb) cb({ id: 1 }); } },
    sidePanel: {
      setPanelBehavior() { return Promise.resolve(); },
      open(info) {
        log.panelOpen.push(info);
        log.panelOpenedSync = 'panelRequestedTab' in session;
        return Promise.resolve();
      }
    },
    commands: { onCommand: { addListener(fn) { listeners.command.push(fn); } } },
    runtime: {
      lastError: null,
      id: 'test',
      getURL(path) { return 'chrome-extension://test/' + path.replace(/^\//, ''); },
      onMessage: { addListener(fn) { listeners.runtimeMessage.push(fn); } }
    },
    identity: {}
  };

  const context = {
    console, Date, JSON, String, URL, URLSearchParams, Error, Array, Object, Promise, Math, Number, Map, Set,
    Buffer,
    btoa(value) { return Buffer.from(value, 'binary').toString('base64'); },
    crypto: require('crypto').webcrypto,
    setTimeout(fn, ms) { timerId++; timers.set(timerId, fn); return timerId; },
    clearTimeout(id) { timers.delete(id); },
    fetch(url) {
      log.fetched.push(url);
      const parsed = new URL(url);
      if (parsed.protocol !== 'chrome-extension:' || parsed.host !== 'test' || parsed.pathname !== '/_favicon/') {
        return Promise.reject(new Error('only the extension favicon store may be asked'));
      }
      const pageUrl = parsed.searchParams.get('pageUrl');
      let bytes = probes[pageUrl];
      if (pageUrl === 'https://favicon-missing.invalid/' || !bytes) bytes = DEFAULT_ICON;
      if (bytes === 'fail') return Promise.resolve({ ok: false });
      return Promise.resolve({
        ok: true,
        arrayBuffer() { return Promise.resolve(Uint8Array.from(bytes).buffer); }
      });
    },
    chrome,
    importScripts(...paths) {
      for (const relativePath of paths) {
        const filePath = relativePath.replace(/^\.\.\//, '');
        vm.runInContext(fs.readFileSync(filePath, 'utf8'), context);
      }
    }
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync('background/background.js', 'utf8'), context);

  function runTimers() {
    const pending = Array.from(timers.entries());
    timers.clear();
    pending.forEach(function (entry) { entry[1](); });
  }
  return {
    context, chrome, listeners, local, session, probes, log, runTimers,
    setZoom(value) { zoomFactor = value; }
  };
}

const SITE = { id: 'test', tab: { id: 3, index: 4, windowId: 9 }, frameId: 0, url: 'https://www.example.org/page?x=1' };
function sender(extra) { return Object.assign({}, SITE, extra || {}); }

function ask(test, request, from) {
  return new Promise(function (resolve) {
    let answered = false;
    const result = test.listeners.runtimeMessage[0](request, from, function (value) {
      answered = true;
      resolve(value);
    });
    if (result !== true && !answered) resolve('ignored');
  });
}

function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

function keysOf(value, found) {
  if (Array.isArray(value)) value.forEach(function (v) { keysOf(v, found); });
  else if (value && typeof value === 'object') Object.keys(value).forEach(function (k) { found.push(k); keysOf(value[k], found); });
  return found;
}

(async function run() {
  // ----- Boot -----
  let test = createContext();
  assert('exactly one onMessage listener', test.listeners.runtimeMessage.length === 1);
  assert('the service worker listens to storage, tab updates, zoom and commands',
    test.listeners.storageChanged.length === 1 && test.listeners.tabsUpdated.length === 1 &&
    test.listeners.zoom.length === 1 && test.listeners.command.length === 1);

  // ----- GET_MODEL -----
  let res = await ask(test, { type: 'PAGE_BAR_GET_MODEL' }, sender());
  assert('GET_MODEL answers a content script', res && res.ok === true && res.mode === 'auto' && res.siteHidden === false);
  assert('GET_MODEL gives the host of the page without www.', res.site === 'example.org');
  assert('GET_MODEL gives the page zoom', res.zoom === 1.25);
  assert('GET_MODEL gives the model', res.model && res.model.bookmarks.length === 7 && res.model.folders.length === 2);
  assert('the bad link is not in the model', !res.model.bookmarks.some(b => b.id === 'bad'));
  const modelText = JSON.stringify(res);
  assert('the model has no url keys', !keysOf(res, []).some(k => /url|orderKey|updatedAt/i.test(k)));
  assert('the model has no link at all', !/first\.example|second\.example|local\.example|third\.example|news\.example/.test(modelText));
  assert('the model has no host key', !keysOf(res, []).some(k => k === 'host'));
  const lite = await ask(test, { type: 'PAGE_BAR_GET_MODEL', lite: true }, sender());
  assert('GET_MODEL lite gives the mode, site, state and zoom, and no model', lite.ok === true && lite.mode === 'auto' && lite.site === 'example.org' &&
    lite.siteHidden === false && lite.zoom === 1.25 && !('model' in lite));
  const notLite = await ask(test, { type: 'PAGE_BAR_GET_MODEL', lite: 'yes' }, sender());
  assert('only lite true skips the model', notLite.ok === true && !!notLite.model);
  assert('storage.local and storage.sync are limited to trusted contexts', same(test.log.accessLevels, ['local:TRUSTED_CONTEXTS', 'sync:TRUSTED_CONTEXTS']));
  test.setZoom(7);
  res = await ask(test, { type: 'PAGE_BAR_GET_MODEL' }, sender());
  assert('an odd zoom becomes 1', res.zoom === 1);

  // ----- Senders -----
  const types = ['PAGE_BAR_GET_MODEL', 'PAGE_BAR_GET_ICONS', 'PAGE_BAR_OPEN', 'PAGE_BAR_OPEN_FOLDER', 'PAGE_BAR_OPEN_PANEL', 'PAGE_BAR_HIDE_SITE', 'PAGE_BAR_TURN_OFF'];
  const refusedSenders = {
    'a frame that is not the top frame': sender({ frameId: 1 }),
    'no frame id': sender({ frameId: undefined }),
    'an extension page': { id: 'test', tab: { id: 2 }, frameId: 0, url: 'chrome-extension://test/tab/index.html' },
    'an extension origin': sender({ origin: 'chrome-extension://test' }),
    'a sender with no tab': { id: 'test', frameId: 0, url: 'https://example.org/' },
    'a tab id that is not a number': sender({ tab: { id: '3' } }),
    'a url that is not http or https': sender({ url: 'file:///C:/a.html' }),
    'no url': sender({ url: undefined })
  };
  const before = JSON.stringify(test.local);
  for (const label of Object.keys(refusedSenders)) {
    for (const type of types) {
      const answer = await ask(test, { type, id: 'b1', where: 'current', ids: ['b1'] }, refusedSenders[label]);
      if (!answer || answer.ok !== false) throw new Error('not refused: ' + type + ' from ' + label);
    }
    console.log('PASS ' + label + ' is refused for every message');
  }
  assert('refused senders changed nothing', test.log.updated.length === 0 && test.log.created.length === 0 &&
    test.log.windows.length === 0 && test.log.panelOpen.length === 0 && JSON.stringify(test.local) === before);
  const otherId = await ask(test, { type: 'PAGE_BAR_GET_MODEL' }, sender({ id: 'other' }));
  assert('a message from another extension is ignored', otherId === 'ignored');
  const noRequest = await ask(test, null, sender());
  assert('an empty message is ignored', noRequest === 'ignored');
  const unknownType = await ask(test, { type: 'PAGE_BAR_SOMETHING' }, sender());
  assert('an unknown type is not a page bar message', unknownType === 'ignored');

  // ----- OPEN -----
  res = await ask(test, { type: 'PAGE_BAR_OPEN', id: 'nope', where: 'current' }, sender());
  assert('an unknown id opens nothing', res.ok === false && test.log.updated.length === 0 && test.log.created.length === 0);
  res = await ask(test, { type: 'PAGE_BAR_OPEN', id: 'bad', where: 'current' }, sender());
  assert('an unsafe link opens nothing', res.ok === false && test.log.updated.length === 0);
  res = await ask(test, { type: 'PAGE_BAR_OPEN', id: 'b1', where: 'sideways' }, sender());
  assert('an unknown place opens nothing', res.ok === false && test.log.updated.length === 0);
  res = await ask(test, { type: 'PAGE_BAR_OPEN', id: 123, where: 'current' }, sender());
  assert('an id that is not a string opens nothing', res.ok === false && test.log.updated.length === 0);

  res = await ask(test, { type: 'PAGE_BAR_OPEN', id: 'b1', where: 'current' }, sender());
  assert('OPEN current updates the sender tab, hash kept', res.ok === true && same(test.log.updated, [{ tabId: 3, url: 'https://www.first.example/a?x=1#top' }]));
  res = await ask(test, { type: 'PAGE_BAR_OPEN', id: 'b2', where: 'current' }, sender());
  assert('OPEN uses the local override link', test.log.updated[1].url === 'https://local.example/override#part');
  res = await ask(test, { type: 'PAGE_BAR_OPEN', id: 'b3', where: 'current', url: 'https://evil.example/', localUrl: 'https://evil.example/', tabId: 99 }, sender());
  assert('a url in the request is ignored', test.log.updated[2].url === 'https://third.example/c' && test.log.updated[2].tabId === 3);
  res = await ask(test, { type: 'PAGE_BAR_OPEN', id: 'nope', where: 'current', url: 'https://evil.example/' }, sender());
  assert('a url in the request cannot open an unknown id', res.ok === false && test.log.updated.length === 3);

  res = await ask(test, { type: 'PAGE_BAR_OPEN', id: 'b1', where: 'new-bg' }, sender());
  assert('new-bg opens an inactive tab next to the current one',
    res.ok === true && same(test.log.created[0], { url: 'https://www.first.example/a?x=1#top', active: false, openerTabId: 3, windowId: 9, index: 5 }));
  await ask(test, { type: 'PAGE_BAR_OPEN', id: 'b1', where: 'new-fg' }, sender());
  assert('new-fg opens an active tab', test.log.created[1].active === true && test.log.created[1].index === 5);
  await ask(test, { type: 'PAGE_BAR_OPEN', id: 'b1', where: 'window' }, sender());
  assert('window opens a new window, not incognito', same(test.log.windows, [{ url: 'https://www.first.example/a?x=1#top', incognito: false }]));
  await ask(test, { type: 'PAGE_BAR_OPEN', id: 'b1', where: 'window' }, sender({ tab: { id: 3, index: 4, windowId: 9, incognito: true } }));
  assert('an incognito tab opens an incognito window', test.log.windows[1].incognito === true);

  // ----- Limit on opens -----
  {
    const lim = createContext();
    const tabA = sender({ tab: { id: 31, index: 1, windowId: 9 } });
    const tabB = sender({ tab: { id: 32, index: 1, windowId: 9 } });
    let okCount = 0;
    for (let i = 0; i < 120; i++) {
      const answer = await ask(lim, { type: 'PAGE_BAR_OPEN', id: 'b1', where: 'new-bg' }, tabA);
      if (answer.ok === true) okCount++;
    }
    assert('120 opens in 10 seconds from one tab are allowed', okCount === 120 && lim.log.created.length === 120);
    res = await ask(lim, { type: 'PAGE_BAR_OPEN', id: 'b1', where: 'new-bg' }, tabA);
    assert('the 121st open in 10 seconds is refused and opens nothing', res.ok === false && lim.log.created.length === 120);
    res = await ask(lim, { type: 'PAGE_BAR_OPEN_FOLDER', id: 'f1' }, tabA);
    assert('OPEN_FOLDER from a tab at the limit is refused', res.ok === false && lim.log.created.length === 120);
    res = await ask(lim, { type: 'PAGE_BAR_OPEN', id: 'b1', where: 'new-bg' }, tabB);
    assert('another tab has its own limit', res.ok === true && lim.log.created.length === 121);
    const realNow = lim.context.Date.now;
    const later = realNow() + 10001;
    lim.context.Date = Object.assign(function () {}, lim.context.Date, { now() { return later; } });
    res = await ask(lim, { type: 'PAGE_BAR_OPEN', id: 'b1', where: 'new-bg' }, tabA);
    assert('after 10 seconds the tab may open again', res.ok === true && lim.log.created.length === 122);
    // OPEN_FOLDER counts one for each link: 2 links with room for 118 more.
    const fol = createContext();
    for (let i = 0; i < 119; i++) await ask(fol, { type: 'PAGE_BAR_OPEN', id: 'b1', where: 'new-bg' }, tabA);
    res = await ask(fol, { type: 'PAGE_BAR_OPEN_FOLDER', id: 'f1' }, tabA);
    assert('OPEN_FOLDER counts every link it opens (2 links past 119 is over 120)', res.ok === false && fol.log.created.length === 119);
    await ask(fol, { type: 'PAGE_BAR_OPEN_FOLDER', id: 'f1' }, tabB);
    assert('OPEN_FOLDER inside the limit still opens its links', fol.log.created.length === 121);
    // The log is capped, so a page cannot grow it with many tab ids.
    const cap = createContext();
    for (let i = 0; i < 250; i++) await ask(cap, { type: 'PAGE_BAR_OPEN', id: 'b1', where: 'current' }, sender({ tab: { id: 1000 + i, index: 0, windowId: 9 } }));
    assert('the open log holds at most 200 tabs', cap.context.pageBarOpenLog.size === 200 && !cap.context.pageBarOpenLog.has(1000) && cap.context.pageBarOpenLog.has(1249));
  }

  // ----- OPEN_FOLDER -----
  const createdBefore = test.log.created.length;
  res = await ask(test, { type: 'PAGE_BAR_OPEN_FOLDER', id: 'f1' }, sender());
  const folderTabs = test.log.created.slice(createdBefore);
  assert('OPEN_FOLDER opens every safe bookmark inside, in menu order', res.ok === true && res.count === 2 &&
    same(folderTabs.map(t => t.url), ['https://news.example/', 'https://deep.example/']));
  assert('OPEN_FOLDER tabs are in the background, in a row after the current tab',
    folderTabs.every(t => t.active === false && t.openerTabId === 3 && t.windowId === 9) && same(folderTabs.map(t => t.index), [5, 6]));
  res = await ask(test, { type: 'PAGE_BAR_OPEN_FOLDER', id: 'missing' }, sender());
  assert('an unknown folder opens nothing', res.ok === false && test.log.created.length === createdBefore + 2);
  res = await ask(test, { type: 'PAGE_BAR_OPEN_FOLDER', id: 'f1', urls: ['https://evil.example/'] }, sender());
  assert('urls in an OPEN_FOLDER request are ignored', test.log.created.slice(-2).every(t => /news|deep/.test(t.url)));

  // ----- OPEN_PANEL -----
  const sessionSetsBefore = test.log.sessionSet.length;
  const panelPromise = ask(test, { type: 'PAGE_BAR_OPEN_PANEL' }, sender());
  assert('OPEN_PANEL calls sidePanel.open before anything is awaited', same(test.log.panelOpen, [{ windowId: 9 }]) && test.log.panelOpenedSync === true);
  res = await panelPromise;
  assert('OPEN_PANEL asks the panel for the bookmarks tab', res.ok === true && test.session.panelRequestedTab === 'bookmarks' && test.log.sessionSet.length === sessionSetsBefore + 1);
  const noWindow = await ask(test, { type: 'PAGE_BAR_OPEN_PANEL' }, sender({ tab: { id: 3 } }));
  assert('OPEN_PANEL without a window id fails', noWindow.ok === false && test.log.panelOpen.length === 1);

  // ----- GET_ICONS -----
  res = await ask(test, { type: 'PAGE_BAR_GET_ICONS', ids: new Array(101).fill('b1') }, sender());
  assert('GET_ICONS with 101 ids is refused', res.ok === false);
  res = await ask(test, { type: 'PAGE_BAR_GET_ICONS', ids: [] }, sender());
  assert('GET_ICONS with no ids is refused', res.ok === false);
  res = await ask(test, { type: 'PAGE_BAR_GET_ICONS', ids: ['b1', 5] }, sender());
  assert('GET_ICONS with a non-string id is refused', res.ok === false);
  res = await ask(test, { type: 'PAGE_BAR_GET_ICONS', ids: ['x'.repeat(101)] }, sender());
  assert('GET_ICONS with a too long id is refused', res.ok === false);
  res = await ask(test, { type: 'PAGE_BAR_GET_ICONS', ids: 'b1' }, sender());
  assert('GET_ICONS with ids that are not a list is refused', res.ok === false);
  assert('refused GET_ICONS asked nothing', test.log.fetched.length === 0);

  res = await ask(test, { type: 'PAGE_BAR_GET_ICONS', ids: ['b1', 'b2', 'b3', 'svg', 'big', 'nope', 'bad', 'b1'], url: 'https://evil.example/' }, sender());
  assert('GET_ICONS answers', res.ok === true && res.icons && typeof res.icons === 'object');
  assert('GET_ICONS gives Chrome\'s icon as a raster data URL', res.icons.b1 === 'data:image/png;base64,' + b64(png(1)));
  assert('GET_ICONS falls back to the site root', res.icons.b2 === 'data:image/png;base64,' + b64(png(2)));
  assert('GET_ICONS falls back to the icon the new tab page stored', res.icons.b3 === NET_ICON);
  assert('GET_ICONS skips SVG, oversize images, unknown ids and unsafe links',
    same(Object.keys(res.icons).sort(), ['b1', 'b2', 'b3']));
  assert('only the extension favicon store was asked', test.log.fetched.every(u => u.indexOf('chrome-extension://test/_favicon/') === 0));
  assert('the page was asked for with its hash removed', test.log.fetched.some(u => new URL(u).searchParams.get('pageUrl') === 'https://www.first.example/a?x=1'));
  assert('Chrome\'s default icon was asked for only once', test.log.fetched.filter(u => new URL(u).searchParams.get('pageUrl') === 'https://favicon-missing.invalid/').length === 1);
  const fetchedAfterFirst = test.log.fetched.length;
  res = await ask(test, { type: 'PAGE_BAR_GET_ICONS', ids: ['b1', 'b2', 'b3'] }, sender());
  assert('icons come from memory the second time', test.log.fetched.length === fetchedAfterFirst && Object.keys(res.icons).length === 3);

  test.runTimers();
  const mirror = test.session.pageBarIconsV1;
  assert('icons are mirrored to session storage', mirror && typeof mirror === 'object' && Object.keys(mirror).length >= 3 &&
    mirror['https://www.first.example/a?x=1'].icon === 'data:image/png;base64,' + b64(png(1)));

  // A tab that finished loading drops the icons of its site.
  test.listeners.tabsUpdated[0](7, { status: 'complete' }, { url: 'https://www.first.example/other' });
  test.runTimers();
  res = await ask(test, { type: 'PAGE_BAR_GET_ICONS', ids: ['b1'] }, sender());
  assert('a finished page load drops that site\'s icons', test.log.fetched.length > fetchedAfterFirst && res.icons.b1);

  // A cold worker takes the icons back from session storage.
  const warm = createContext();
  warm.session.pageBarIconsV1 = mirror;
  res = await ask(warm, { type: 'PAGE_BAR_GET_ICONS', ids: ['b1', 'b2'] }, sender());
  assert('a restarted worker loads icons from session storage', res.ok === true && Object.keys(res.icons).length === 2 && warm.log.fetched.length === 0);

  // A slow icon gives "" after the wait and does not hold the answer.
  const slow = createContext();
  slow.context.fetch = function () { return new Promise(function () {}); };
  const slowAnswer = ask(slow, { type: 'PAGE_BAR_GET_ICONS', ids: ['b1'] }, sender());
  await new Promise(function (resolve) { setImmediate(resolve); });
  await new Promise(function (resolve) { setImmediate(resolve); });
  slow.runTimers();
  res = await slowAnswer;
  assert('a slow icon is left out after the wait', res.ok === true && same(res.icons, {}));

  // ----- Settings: hide on a site, turn off -----
  test = createContext();
  const incognitoTab = sender({ tab: { id: 3, index: 4, windowId: 9, incognito: true } });
  res = await ask(test, { type: 'PAGE_BAR_HIDE_SITE' }, incognitoTab);
  assert('HIDE_SITE from an Incognito tab is refused with a reason', res.ok === false && res.reason === 'incognito');
  assert('nothing about an Incognito site is stored', !('pageBarSettingsV1' in test.local));
  res = await ask(test, { type: 'PAGE_BAR_TURN_OFF' }, incognitoTab);
  assert('TURN_OFF still works from an Incognito tab (it stores no site)', res.ok === true && test.local.pageBarSettingsV1.mode === 'off');
  test = createContext();
  res = await ask(test, { type: 'PAGE_BAR_HIDE_SITE', site: 'evil.example', url: 'https://evil.example/' }, sender());
  assert('HIDE_SITE stores the host of the sender without www.', res.ok === true && res.site === 'example.org' &&
    same(test.local.pageBarSettingsV1, { mode: 'auto', hiddenSites: ['example.org'] }));
  res = await ask(test, { type: 'PAGE_BAR_GET_MODEL' }, sender());
  assert('a hidden site gets no model', res.ok === true && res.siteHidden === true && res.mode === 'auto' && !('model' in res));
  res = await ask(test, { type: 'PAGE_BAR_OPEN', id: 'b1', where: 'current' }, sender());
  assert('a hidden site cannot open bookmarks', res.ok === false && test.log.updated.length === 0);
  res = await ask(test, { type: 'PAGE_BAR_OPEN_FOLDER', id: 'f1' }, sender());
  assert('a hidden site cannot open a folder', res.ok === false && test.log.created.length === 0);
  res = await ask(test, { type: 'PAGE_BAR_GET_ICONS', ids: ['b1'] }, sender());
  assert('a hidden site gets no icons', res.ok === false && test.log.fetched.length === 0);
  res = await ask(test, { type: 'PAGE_BAR_GET_MODEL' }, sender({ url: 'https://other.example/' }));
  assert('another site still gets the model', res.siteHidden === false && res.model && res.model.bookmarks.length > 0);
  res = await ask(test, { type: 'PAGE_BAR_HIDE_SITE' }, sender({ url: 'https://example.org/again' }));
  assert('hiding a site twice keeps one entry', same(test.local.pageBarSettingsV1.hiddenSites, ['example.org']));
  res = await ask(test, { type: 'PAGE_BAR_HIDE_SITE' }, sender({ url: 'https://News.Example.com:8080/x' }));
  assert('hidden hosts are lower case, without the port', same(test.local.pageBarSettingsV1.hiddenSites, ['example.org', 'news.example.com']));

  test.local.pageBarSettingsV1 = { mode: 'auto', hiddenSites: Array.from({ length: 500 }, (_, i) => 'site' + i + '.example') };
  res = await ask(test, { type: 'PAGE_BAR_HIDE_SITE' }, sender({ url: 'https://one-more.example/' }));
  assert('a full hide list refuses one more and keeps the old ones', res.ok === false && test.local.pageBarSettingsV1.hiddenSites.length === 500 &&
    test.local.pageBarSettingsV1.hiddenSites.indexOf('one-more.example') === -1);

  test = createContext();
  res = await ask(test, { type: 'PAGE_BAR_TURN_OFF', mode: 'always' }, sender());
  assert('TURN_OFF stores mode off', res.ok === true && test.local.pageBarSettingsV1.mode === 'off');
  res = await ask(test, { type: 'PAGE_BAR_GET_MODEL' }, sender());
  assert('a turned off bar gets no model', res.ok === true && res.mode === 'off' && !('model' in res));
  res = await ask(test, { type: 'PAGE_BAR_OPEN', id: 'b1', where: 'current' }, sender());
  assert('a turned off bar cannot open bookmarks', res.ok === false && test.log.updated.length === 0);

  // ----- Changes reach the open tabs and the cache -----
  test = createContext();
  res = await ask(test, { type: 'PAGE_BAR_GET_MODEL' }, sender());
  const firstCount = res.model.bookmarks.length;
  test.chrome.storage.local.set({ bookmarks: test.local.bookmarks.concat([bm('b9', 'New', 'https://new.example/', null, 9000)]) });
  test.chrome.storage.local.set({ bookmarkFolders: test.local.bookmarkFolders });
  assert('nothing is sent before the wait', test.log.sent.length === 0 && test.log.queries.length === 0);
  test.runTimers();
  assert('one change message goes to each tab that is awake, to the top frame',
    same(test.log.queries, [{ url: ['http://*/*', 'https://*/*'] }]) && test.log.sent.length === 2 &&
    test.log.sent.every(s => s.message.type === 'PAGE_BAR_CHANGED' && s.options.frameId === 0 && Object.keys(s.message).length === 1) &&
    same(test.log.sent.map(s => s.tabId), [5, 7]));
  res = await ask(test, { type: 'PAGE_BAR_GET_MODEL' }, sender());
  assert('a stored change shows in the next model', res.model.bookmarks.length === firstCount + 1);
  test.log.sent.length = 0;
  test.chrome.storage.local.set({ somethingElse: 1 });
  test.runTimers();
  assert('an unrelated change tells nobody', test.log.sent.length === 0);

  test.listeners.zoom[0]({ tabId: 4, newZoomFactor: 1.5 });
  assert('a zoom change goes to the top frame of the tab', same(test.log.sent, [{ tabId: 4, message: { type: 'PAGE_BAR_ZOOM', zoom: 1.5 }, options: { frameId: 0 } }]));
  test.log.sent.length = 0;
  test.listeners.command[0]('toggle-page-bar', { id: 8 });
  assert('the shortcut toggles the bar in the top frame', same(test.log.sent, [{ tabId: 8, message: { type: 'PAGE_BAR_TOGGLE' }, options: { frameId: 0 } }]));
  test.log.sent.length = 0;
  test.listeners.command[0]('other-command', { id: 8 });
  test.listeners.command[0]('toggle-page-bar', undefined);
  assert('other commands and a missing tab do nothing', test.log.sent.length === 0);

  // ----- Old Chrome: missing APIs do not stop the worker -----
  const bare = {
    console, Date, JSON, String, URL, Error, Array, Object, Promise, Math, Number, Map, Set,
    chrome: { runtime: { id: 'test', getURL(p) { return 'chrome-extension://test/' + p; }, onMessage: { addListener() {} } } },
    importScripts(...paths) {
      for (const relativePath of paths) vm.runInContext(fs.readFileSync(relativePath.replace(/^\.\.\//, ''), 'utf8'), bare);
    }
  };
  vm.createContext(bare);
  vm.runInContext(fs.readFileSync('background/background.js', 'utf8'), bare);
  assert('the worker boots without storage, tabs, commands or side panel APIs', typeof bare.handlePageBarMessage === 'function');
})().catch(function (error) {
  console.error('FAIL', error && error.stack ? error.stack : error);
  process.exit(1);
});
