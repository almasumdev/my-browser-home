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
    panelOpenedSync: false, panelOpenedEdit: false, panelOpenedGlobal: false, accessLevels: [], localSets: [], locks: [], bookmarkSetsHeld: []
  };
  const listeners = { runtimeMessage: [], storageChanged: [], tabsUpdated: [], tabsRemoved: [], zoom: [], command: [] };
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
  // navigator.locks: one queue for each name, like Web Locks. held[name] counts what runs inside right now.
  const held = {};
  const lockQueues = {};
  const navigator = {
    locks: {
      request(name, work) {
        log.locks.push(name);
        const previous = lockQueues[name] || Promise.resolve();
        const run = previous.then(function () {
          held[name] = (held[name] || 0) + 1;
          return Promise.resolve().then(work).then(function (value) { held[name]--; return value; }, function (error) { held[name]--; throw error; });
        });
        lockQueues[name] = run.then(function () {}, function () {});
        return run;
      }
    }
  };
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
          log.localSets.push(Object.keys(items));
          if ('bookmarks' in items) log.bookmarkSetsHeld.push((held['mct-local'] || 0) > 0);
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
        remove(key) { (Array.isArray(key) ? key : [key]).forEach(function (k) { delete session[k]; }); return Promise.resolve(); }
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
      onRemoved: { addListener(fn) { listeners.tabsRemoved.push(fn); } },
      onZoomChange: { addListener(fn) { listeners.zoom.push(fn); } }
    },
    windows: { create(info, cb) { log.windows.push(info); if (cb) cb({ id: 1 }); } },
    sidePanel: {
      setPanelBehavior() { return Promise.resolve(); },
      open(info) {
        log.panelOpen.push(info);
        log.panelOpenedSync = ('panelRequestedTab:' + info.windowId) in session;
        log.panelOpenedEdit = ('panelRequestedEdit:' + info.windowId) in session;
        log.panelOpenedGlobal = ('panelRequestedTab' in session) || ('panelRequestedEdit' in session);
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
    navigator,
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
    test.listeners.zoom.length === 1 && test.listeners.command.length === 1 && test.listeners.tabsRemoved.length === 1);

  // ----- GET_MODEL -----
  let res = await ask(test, { type: 'PAGE_BAR_GET_MODEL' }, sender());
  assert('GET_MODEL answers a content script', res && res.ok === true && res.mode === 'always' && res.siteHidden === false);
  assert('GET_MODEL gives the host of the page without www.', res.site === 'example.org');
  assert('GET_MODEL gives the page zoom', res.zoom === 1.25);
  assert('GET_MODEL gives the model', res.model && res.model.bookmarks.length === 7 && res.model.folders.length === 2);
  assert('the bad link is not in the model', !res.model.bookmarks.some(b => b.id === 'bad'));
  const modelText = JSON.stringify(res);
  assert('the model has no url keys', !keysOf(res, []).some(k => /url|orderKey|updatedAt/i.test(k)));
  assert('the model has no link at all', !/first\.example|second\.example|local\.example|third\.example|news\.example/.test(modelText));
  assert('the model has no host key', !keysOf(res, []).some(k => k === 'host'));
  const lite = await ask(test, { type: 'PAGE_BAR_GET_MODEL', lite: true }, sender());
  assert('GET_MODEL lite gives the mode, site, state and zoom, and no model', lite.ok === true && lite.mode === 'always' && lite.site === 'example.org' &&
    lite.siteHidden === false && lite.zoom === 1.25 && lite.enabled === true && !('model' in lite));
  assert('the full answer says the bar is enabled', res.enabled === true);
  const notLite = await ask(test, { type: 'PAGE_BAR_GET_MODEL', lite: 'yes' }, sender());
  assert('only lite true skips the model', notLite.ok === true && !!notLite.model);
  assert('storage.local and storage.sync are limited to trusted contexts', same(test.log.accessLevels, ['local:TRUSTED_CONTEXTS', 'sync:TRUSTED_CONTEXTS']));
  test.setZoom(7);
  res = await ask(test, { type: 'PAGE_BAR_GET_MODEL' }, sender());
  assert('an odd zoom becomes 1', res.zoom === 1);

  // ----- Senders -----
  const types = ['PAGE_BAR_GET_MODEL', 'PAGE_BAR_GET_ICONS', 'PAGE_BAR_OPEN', 'PAGE_BAR_OPEN_FOLDER', 'PAGE_BAR_OPEN_PANEL', 'PAGE_BAR_HIDE_SITE', 'PAGE_BAR_TURN_OFF',
    'PAGE_BAR_GET_PAGE', 'PAGE_BAR_SAVE_PAGE', 'PAGE_BAR_UPDATE_SAVED', 'PAGE_BAR_REMOVE_SAVED', 'PAGE_BAR_GET_ACCOUNTS', 'PAGE_BAR_OPEN_ACCOUNT'];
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
      const answer = await ask(test, { type, id: 'b1', name: 'X', where: 'current', ids: ['b1'], service: 'gmail', index: 0, rev: '1' }, refusedSenders[label]);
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
  assert('OPEN_PANEL asks the panel for the bookmarks tab', res.ok === true && test.session['panelRequestedTab:9'] === 'bookmarks' && test.log.sessionSet.length === sessionSetsBefore + 1 &&
    test.log.panelOpenedGlobal === false && !Object.keys(test.session).some(k => k === 'panelRequestedTab' || k === 'panelRequestedEdit'));
  const noWindow = await ask(test, { type: 'PAGE_BAR_OPEN_PANEL' }, sender({ tab: { id: 3 } }));
  assert('OPEN_PANEL without a window id fails', noWindow.ok === false && test.log.panelOpen.length === 1);
  assert('OPEN_PANEL without an editId asks for no edit', !('panelRequestedEdit:9' in test.session) && test.log.panelOpenedEdit === false);
  {
    const ed = createContext();
    const pageTab = (url, title, id) => sender({ url, tab: { id: id || 3, index: 4, windowId: 9, title } });
    // The tab is told about b1 first, which is what makes b1 an id it may ask the panel to edit.
    await ask(ed, { type: 'PAGE_BAR_GET_PAGE' }, pageTab('https://www.first.example/a?x=1', 'First', 3));
    const setsBefore = ed.log.sessionSet.length;
    const editPromise = ask(ed, { type: 'PAGE_BAR_OPEN_PANEL', editId: 'b1' }, pageTab('https://www.first.example/a?x=1', 'First', 3));
    assert('OPEN_PANEL with a granted editId has both keys set before sidePanel.open', same(ed.log.panelOpen, [{ windowId: 9 }]) && ed.log.panelOpenedSync === true && ed.log.panelOpenedEdit === true);
    res = await editPromise;
    assert('OPEN_PANEL with a granted editId asks for the tab and the edit with the window id, in one set',
      res.ok === true && ed.session['panelRequestedTab:9'] === 'bookmarks' && same(ed.session['panelRequestedEdit:9'], { id: 'b1', windowId: 9 }) &&
      ed.log.sessionSet.length === setsBefore + 1 && ed.log.panelOpenedGlobal === false &&
      !Object.keys(ed.session).some(k => k === 'panelRequestedTab' || k === 'panelRequestedEdit'));
    delete ed.session['panelRequestedEdit:9']; // the panel clears it once it has opened the form
    res = await ask(ed, { type: 'PAGE_BAR_OPEN_PANEL', editId: 'b2' }, pageTab('https://www.first.example/a?x=1', 'First', 3));
    assert('OPEN_PANEL with an editId the tab was not told about opens the panel without an edit',
      res.ok === true && ed.log.panelOpen.length === 2 && ed.session['panelRequestedTab:9'] === 'bookmarks' && !('panelRequestedEdit:9' in ed.session) && ed.log.panelOpenedEdit === false);
    const openedBefore = ed.log.panelOpen.length;
    const setsBeforeBad = ed.log.sessionSet.length;
    for (const bad of [5, {}, ['b1'], null, '', 'x'.repeat(101)]) {
      res = await ask(ed, { type: 'PAGE_BAR_OPEN_PANEL', editId: bad }, pageTab('https://www.first.example/a?x=1', 'First', 3));
      if (res.ok !== false) throw new Error('OPEN_PANEL accepted an editId of ' + JSON.stringify(bad));
    }
    assert('OPEN_PANEL with an editId that is not a clean id is refused and opens nothing', ed.log.panelOpen.length === openedBefore && ed.log.sessionSet.length === setsBeforeBad);
    res = await ask(ed, { type: 'PAGE_BAR_OPEN_PANEL', editId: 'b1' }, pageTab('https://other-origin.example/', 'Other', 3));
    assert('OPEN_PANEL with an id told to the same tab on another origin gets no edit', res.ok === true && !('panelRequestedEdit:9' in ed.session));
    // Another window gets its own keys and never touches the first window's request.
    const otherWin = (url, title, id) => sender({ url, tab: { id: id || 3, index: 4, windowId: 12, title } });
    await ask(ed, { type: 'PAGE_BAR_GET_PAGE' }, otherWin('https://www.first.example/a?x=1', 'First', 8));
    ed.session['panelRequestedEdit:9'] = { id: 'b1', windowId: 9 };
    res = await ask(ed, { type: 'PAGE_BAR_OPEN_PANEL', editId: 'b1' }, otherWin('https://www.first.example/a?x=1', 'First', 8));
    assert('OPEN_PANEL in another window writes that window\'s own keys and leaves the first window\'s request alone',
      res.ok === true && ed.session['panelRequestedTab:12'] === 'bookmarks' && same(ed.session['panelRequestedEdit:12'], { id: 'b1', windowId: 12 }) &&
      same(ed.session['panelRequestedEdit:9'], { id: 'b1', windowId: 9 }) && ed.log.panelOpen[ed.log.panelOpen.length - 1].windowId === 12);
  }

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
    same(test.local.pageBarSettingsV1, { mode: 'always', hiddenSites: ['example.org'] }));
  res = await ask(test, { type: 'PAGE_BAR_GET_MODEL' }, sender());
  assert('a hidden site gets no model', res.ok === true && res.siteHidden === true && res.mode === 'always' && !('model' in res));
  assert('a hidden site is not enabled', res.enabled === false);
  test.local.pageBarSettingsV1 = { mode: 'auto', hiddenSites: [] };
  res = await ask(test, { type: 'PAGE_BAR_GET_MODEL' }, sender({ url: 'https://other.example/' }));
  assert('a stored Top edge setting (auto) from an older version counts as always', res.ok === true && res.mode === 'always' && !!res.model);
  test.local.pageBarSettingsV1 = { mode: 'always', hiddenSites: ['example.org'] };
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

  test.local.pageBarSettingsV1 = { mode: 'always', hiddenSites: Array.from({ length: 500 }, (_, i) => 'site' + i + '.example') };
  res = await ask(test, { type: 'PAGE_BAR_HIDE_SITE' }, sender({ url: 'https://one-more.example/' }));
  assert('a full hide list refuses one more and keeps the old ones', res.ok === false && test.local.pageBarSettingsV1.hiddenSites.length === 500 &&
    test.local.pageBarSettingsV1.hiddenSites.indexOf('one-more.example') === -1);

  // ----- The removed docked mode: no SET_SITE_MODE, no site mode, old lists are dropped -----
  test = createContext();
  res = await ask(test, { type: 'PAGE_BAR_GET_MODEL' }, sender());
  assert('GET_MODEL no longer answers a site mode', res.ok === true && !('siteMode' in res) && !!res.model);
  res = await ask(test, { type: 'PAGE_BAR_SET_SITE_MODE', mode: 'float' }, sender());
  assert('SET_SITE_MODE is not a message any more and stores nothing', (res === 'ignored' || (res && res.ok === false)) && !('pageBarSettingsV1' in test.local));
  test.local.pageBarSettingsV1 = { mode: 'always', hiddenSites: [], floatSites: ['a.example'], pushSites: ['b.example'] };
  res = await ask(test, { type: 'PAGE_BAR_HIDE_SITE' }, sender());
  assert('settings stored by an older version lose floatSites and pushSites on the next write',
    res.ok === true && same(test.local.pageBarSettingsV1, { mode: 'always', hiddenSites: ['example.org'] }));

  test = createContext();
  res = await ask(test, { type: 'PAGE_BAR_TURN_OFF', mode: 'always' }, sender());
  assert('TURN_OFF stores mode off', res.ok === true && test.local.pageBarSettingsV1.mode === 'off');
  res = await ask(test, { type: 'PAGE_BAR_GET_MODEL' }, sender());
  assert('a turned off bar gets no model', res.ok === true && res.mode === 'off' && !('model' in res));
  assert('a turned off bar is not enabled', res.enabled === false);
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

  // ----- Saving the page (v2) -----
  {
    const U = (code) => String.fromCharCode(code);
    const shop = 'https://shop.example/item?id=7#reviews';
    const pageTab = (url, title, id) => sender({ url, tab: { id: id || 3, index: 4, windowId: 9, title } });
    const outboxOf = (t) => t.local._syncOutboxV1;

    // GET_PAGE
    const gp = createContext();
    res = await ask(gp, { type: 'PAGE_BAR_GET_PAGE' }, pageTab('https://shop.example/item?id=7', 'Item'));
    assert('GET_PAGE of an unsaved page is savable and not saved', res.ok === true && res.savable === true && res.saved === null);
    res = await ask(gp, { type: 'PAGE_BAR_GET_PAGE' }, pageTab('https://u:pw@shop.example/', 'Item'));
    assert('GET_PAGE of an address with a password is not savable', res.ok === true && res.savable === false && res.saved === null);
    res = await ask(gp, { type: 'PAGE_BAR_GET_PAGE' }, pageTab('https://www.first.example/a?x=1#other', 'First'));
    assert('GET_PAGE finds the saved page, hash ignored, and gives no address',
      res.ok === true && res.savable === true && same(res.saved, { id: 'b1', name: 'First', folderId: null }) && !/first\.example/.test(JSON.stringify(res)));
    assert('GET_PAGE writes nothing', gp.log.localSets.length === 0);

    // SAVE_PAGE: address and title come from the sender
    const sv = createContext();
    const setsBefore = sv.log.localSets.length;
    res = await ask(sv, { type: 'PAGE_BAR_SAVE_PAGE', url: 'https://evil.example/', title: 'Evil', name: 'Evil', folderId: 'f1' }, pageTab(shop, 'Item 7' + U(10) + '  Shop'));
    assert('SAVE_PAGE creates a bookmark', res.ok === true && res.created === true && res.saved && typeof res.saved.id === 'string');
    const made = sv.local.bookmarks[sv.local.bookmarks.length - 1];
    assert('SAVE_PAGE uses the sender address (hash kept) and title, and ignores the request',
      made.url === shop && made.name === 'Item 7 Shop' && made.folderId === null && sv.local.bookmarks.length === 9 &&
      !JSON.stringify(sv.local.bookmarks).includes('evil.example'));
    assert('SAVE_PAGE answers with id, name and folder, not the address', same(Object.keys(res.saved).sort(), ['folderId', 'id', 'name']) && res.saved.name === 'Item 7 Shop');
    assert('SAVE_PAGE writes the bookmarks and the outbox in one set', sv.log.localSets.length === setsBefore + 1 &&
      sv.log.localSets[setsBefore].indexOf('bookmarks') !== -1 && sv.log.localSets[setsBefore].indexOf('_syncOutboxV1') !== -1);
    assert('SAVE_PAGE puts seq 1 and keys.bookmarks into the outbox', outboxOf(sv).seq === 1 && typeof outboxOf(sv).keys.bookmarks === 'number' && same(outboxOf(sv).tombstones, {}));
    const savedId = res.saved.id;
    res = await ask(sv, { type: 'PAGE_BAR_GET_PAGE' }, pageTab(shop, 'Item'));
    assert('GET_PAGE sees the page just saved', res.saved && res.saved.id === savedId);
    res = await ask(sv, { type: 'PAGE_BAR_GET_MODEL' }, sender());
    assert('the model has the saved page', res.model.bookmarks.some(b => b.id === savedId));

    // Duplicate
    const writesBefore = sv.log.localSets.length;
    res = await ask(sv, { type: 'PAGE_BAR_SAVE_PAGE' }, pageTab('https://shop.example/item?id=7#other', 'Item'));
    assert('a second save of the same page (only the hash differs) writes nothing', res.ok === true && res.created === false &&
      res.saved.id === savedId && sv.log.localSets.length === writesBefore && sv.local.bookmarks.length === 9);

    // Refused addresses
    res = await ask(sv, { type: 'PAGE_BAR_SAVE_PAGE' }, pageTab('https://user:secret@shop.example/x', 'X'));
    assert('an address with a user name and password is refused as unsupported', res.ok === false && res.reason === 'unsupported');
    res = await ask(sv, { type: 'PAGE_BAR_SAVE_PAGE' }, pageTab('https://user@shop.example/x', 'X'));
    assert('an address with only a user name is refused', res.ok === false && res.reason === 'unsupported');
    res = await ask(sv, { type: 'PAGE_BAR_SAVE_PAGE' }, pageTab('https://shop.example/' + 'a'.repeat(4090), 'X'));
    assert('an address over 4096 characters is refused', res.ok === false && res.reason === 'unsupported');
    res = await ask(sv, { type: 'PAGE_BAR_SAVE_PAGE' }, pageTab('https://shop.example/' + 'a'.repeat(4000), 'Long ok'));
    assert('an address under the limit is saved', res.ok === true && res.created === true);
    assert('refused saves wrote nothing more', sv.local.bookmarks.length === 10);

    // Outbox: the seq grows until the pages acknowledge it
    assert('a second change merges into the pending outbox with the next seq', outboxOf(sv).seq === 2 && typeof outboxOf(sv).keys.bookmarks === 'number');
    sv.local._syncOutboxAckV1 = 2;
    await ask(sv, { type: 'PAGE_BAR_SAVE_PAGE' }, pageTab('https://shop.example/three', 'Three'));
    assert('after the pages acknowledged, the next change starts a fresh outbox with seq 3', outboxOf(sv).seq === 3);

    // A single page app changes its address with pushState: sender.url stays, sender.tab.url follows
    const spa = createContext();
    const spaTab = (url, tabUrl, title) => sender({ url, tab: { id: 3, index: 4, windowId: 9, title, url: tabUrl } });
    res = await ask(spa, { type: 'PAGE_BAR_GET_PAGE' }, spaTab('https://www.first.example/old', 'https://www.first.example/a?x=1#z', 'First'));
    assert('GET_PAGE follows the tab address of the same origin', res.ok === true && res.saved && res.saved.id === 'b1');
    res = await ask(spa, { type: 'PAGE_BAR_GET_PAGE' }, spaTab('https://www.first.example/a?x=1', 'https://www.first.example/elsewhere', 'First'));
    assert('GET_PAGE of a tab that moved to an address that is not saved reads as unsaved', res.ok === true && res.saved === null);
    res = await ask(spa, { type: 'PAGE_BAR_GET_PAGE' }, spaTab('https://www.first.example/old', 'https://evil.example/a?x=1', 'First'));
    assert('a tab address on another origin is ignored (a navigation is under way)', res.ok === true && res.saved === null);
    res = await ask(spa, { type: 'PAGE_BAR_SAVE_PAGE', url: 'https://evil.example/' }, spaTab('https://shop.example/video?v=1', 'https://shop.example/video?v=2', 'Video two'));
    assert('SAVE_PAGE saves the tab address after a pushState, not the load address', res.ok === true && res.created === true &&
      spa.local.bookmarks.some(b => b.url === 'https://shop.example/video?v=2' && b.name === 'Video two') && !spa.local.bookmarks.some(b => b.url === 'https://shop.example/video?v=1'));

    res = await ask(spa, { type: 'PAGE_BAR_SAVE_PAGE' }, spaTab('https://shop.example/titled', 'https://evil.example/other', 'Evil Title'));
    assert('when the tab address is not used the tab title is not used either', res.ok === true && res.created === true && res.saved.name === 'shop.example' &&
      spa.local.bookmarks.some(b => b.url === 'https://shop.example/titled' && b.name === 'shop.example'));

    // No title: the host is the name
    res = await ask(sv, { type: 'PAGE_BAR_SAVE_PAGE' }, sender({ url: 'https://www.untitled.example/p', tab: { id: 3, index: 4, windowId: 9 } }));
    assert('a page with no title is named by its host', res.ok === true && res.saved.name === 'untitled.example');

    // A missing bookmarks key
    const empty = createContext();
    delete empty.local.bookmarks;
    delete empty.local.bookmarkFolders;
    res = await ask(empty, { type: 'PAGE_BAR_SAVE_PAGE' }, pageTab(shop, 'Item'));
    assert('with no bookmarks key the save stores a list of one', res.ok === true && Array.isArray(empty.local.bookmarks) && empty.local.bookmarks.length === 1 && empty.local.bookmarks[0].url === shop);

    // Not allowed when the bar is off or hidden here
    const off = createContext();
    await ask(off, { type: 'PAGE_BAR_HIDE_SITE' }, sender({ url: 'https://shop.example/home' }));
    const hiddenBefore = JSON.stringify(off.local.bookmarks);
    res = await ask(off, { type: 'PAGE_BAR_SAVE_PAGE' }, pageTab(shop, 'Item'));
    assert('a site where the bar is hidden cannot save', res.ok === false && JSON.stringify(off.local.bookmarks) === hiddenBefore && !('_syncOutboxV1' in off.local));
    res = await ask(off, { type: 'PAGE_BAR_GET_PAGE' }, pageTab(shop, 'Item'));
    assert('a site where the bar is hidden gets no page answer', res.ok === false);
    await ask(off, { type: 'PAGE_BAR_TURN_OFF' }, sender());
    res = await ask(off, { type: 'PAGE_BAR_SAVE_PAGE' }, pageTab('https://other.example/', 'Other'));
    assert('a turned off bar cannot save', res.ok === false && JSON.stringify(off.local.bookmarks) === hiddenBefore);
    res = await ask(off, { type: 'PAGE_BAR_REMOVE_SAVED', id: 'b1' }, pageTab('https://www.first.example/a?x=1', 'First'));
    assert('a turned off bar cannot remove', res.ok === false && off.local.bookmarks.some(b => b.id === 'b1'));

    // UPDATE_SAVED (the folder only: a name is changed in the side panel)
    const up = createContext();
    res = await ask(up, { type: 'PAGE_BAR_UPDATE_SAVED', id: 'b4', folderId: null }, pageTab('https://stranger.example/', 'S', 4));
    assert('UPDATE of an id the tab was not told about, for another address, is refused', res.ok === false && res.reason === 'gone' && up.log.localSets.length === 0);
    res = await ask(up, { type: 'PAGE_BAR_UPDATE_SAVED', id: 'missing', folderId: null }, pageTab('https://stranger.example/', 'S', 4));
    assert('UPDATE of a missing id says gone', res.ok === false && res.reason === 'gone');
    res = await ask(up, { type: 'PAGE_BAR_UPDATE_SAVED', id: 'b4', folderId: null }, pageTab('https://news.example/#section', 'N', 4));
    assert('UPDATE is allowed when the bookmark is for the address of the tab', res.ok === true && up.local.bookmarks.find(b => b.id === 'b4').folderId === null);
    await ask(up, { type: 'PAGE_BAR_GET_PAGE' }, pageTab('https://www.first.example/a?x=1', 'First', 5));
    res = await ask(up, { type: 'PAGE_BAR_UPDATE_SAVED', id: 'b1', folderId: 'f1' }, pageTab('https://www.first.example/next-view', 'Next', 5));
    assert('UPDATE is allowed for an id the tab was told about, even after its address changed', res.ok === true && up.local.bookmarks.find(b => b.id === 'b1').folderId === 'f1');
    res = await ask(up, { type: 'PAGE_BAR_UPDATE_SAVED', id: 'b1', folderId: null }, pageTab('https://www.first.example/next-view', 'Next', 6));
    assert('another tab does not share that permission', res.ok === false && res.reason === 'gone' && up.local.bookmarks.find(b => b.id === 'b1').folderId === 'f1');
    const setsBeforeOrigin = up.log.localSets.length;
    res = await ask(up, { type: 'PAGE_BAR_UPDATE_SAVED', id: 'b1', folderId: null }, pageTab('https://other-origin.example/next-view', 'Next', 5));
    assert('the same tab on another origin cannot UPDATE what it was told about', res.ok === false && res.reason === 'gone' &&
      up.local.bookmarks.find(b => b.id === 'b1').folderId === 'f1' && up.log.localSets.length === setsBeforeOrigin);
    res = await ask(up, { type: 'PAGE_BAR_REMOVE_SAVED', id: 'b1' }, pageTab('https://other-origin.example/next-view', 'Next', 5));
    assert('the same tab on another origin cannot REMOVE what it was told about', res.ok === false && res.reason === 'gone' &&
      up.local.bookmarks.some(b => b.id === 'b1') && up.log.localSets.length === setsBeforeOrigin);
    assert('UPDATE puts a change into the outbox in the same set', up.log.localSets.every(keys => keys.indexOf('bookmarks') !== -1 && keys.indexOf('_syncOutboxV1') !== -1) && outboxOf(up).seq === 2);
    assert('pageBarWrite asks for the mct-local lock, and every bookmark write happens while it is held',
      up.log.locks.length >= 2 && up.log.locks.every(name => name === 'mct-local') &&
      up.log.bookmarkSetsHeld.length === 2 && up.log.bookmarkSetsHeld.every(Boolean));

    // A name is refused: it is changed in the side panel
    const namesBefore = JSON.stringify(up.local.bookmarks);
    const beforeName = up.log.localSets.length;
    const nameTab = pageTab('https://www.first.example/a?x=1', 'F', 5);
    const nameRequests = [
      { name: 'Renamed' },
      { name: 'Renamed', folderId: null },
      { name: 'Renamed', folderId: 'f3' },
      { name: '' },
      { name: 5 },
      { name: null, folderId: null }
    ];
    for (const extra of nameRequests) {
      res = await ask(up, Object.assign({ type: 'PAGE_BAR_UPDATE_SAVED', id: 'b1' }, extra), nameTab);
      if (res.ok !== false) throw new Error('UPDATE accepted a name: ' + JSON.stringify(extra));
    }
    assert('a name in UPDATE is refused, even next to a folder, and nothing changes', up.log.localSets.length === beforeName && JSON.stringify(up.local.bookmarks) === namesBefore);
    res = await ask(up, { type: 'PAGE_BAR_UPDATE_SAVED', id: 'b1' }, nameTab);
    assert('an update with nothing to change is refused', res.ok === false && up.log.localSets.length === beforeName);
    res = await ask(up, { type: 'PAGE_BAR_UPDATE_SAVED', id: 'x'.repeat(101), folderId: null }, nameTab);
    assert('an id over 100 characters is refused', res.ok === false && up.log.localSets.length === beforeName);
    res = await ask(up, { type: 'PAGE_BAR_UPDATE_SAVED', id: 'b1', folderId: 'x'.repeat(101) }, nameTab);
    assert('a folder id over 100 characters is refused', res.ok === false && up.log.localSets.length === beforeName);

    // Folders
    res = await ask(up, { type: 'PAGE_BAR_UPDATE_SAVED', id: 'b1', folderId: 'nope' }, pageTab('https://www.first.example/a?x=1', 'F', 5));
    assert('an unknown folder is refused and nothing changes', res.ok === false && res.reason === 'folder' && up.local.bookmarks.find(b => b.id === 'b1').folderId === 'f1' && up.local.pageBarLastFolderV1 === 'f1');
    res = await ask(up, { type: 'PAGE_BAR_UPDATE_SAVED', id: 'b1', folderId: 'f3' }, pageTab('https://www.first.example/a?x=1', 'F', 5));
    assert('a known folder moves the bookmark and is remembered', res.ok === true && res.saved.folderId === 'f3' &&
      up.local.bookmarks.find(b => b.id === 'b1').folderId === 'f3' && up.local.pageBarLastFolderV1 === 'f3');
    res = await ask(up, { type: 'PAGE_BAR_SAVE_PAGE' }, pageTab('https://fresh.example/page', 'Fresh', 5));
    assert('the next new bookmark goes into the last used folder', res.ok === true && res.saved.folderId === 'f3' && up.local.bookmarks.find(b => b.id === res.saved.id).folderId === 'f3');
    res = await ask(up, { type: 'PAGE_BAR_UPDATE_SAVED', id: 'b1', folderId: null }, pageTab('https://www.first.example/a?x=1', 'F', 5));
    assert('folder null moves the bookmark to the top', res.ok === true && res.saved.folderId === null && up.local.pageBarLastFolderV1 === null);
    up.local.pageBarLastFolderV1 = 'deleted-folder';
    res = await ask(up, { type: 'PAGE_BAR_SAVE_PAGE' }, pageTab('https://fresh2.example/page', 'Fresh2', 5));
    assert('a last folder that no longer exists is not used', res.ok === true && res.saved.folderId === null);

    // REMOVE_SAVED
    const rm = createContext();
    res = await ask(rm, { type: 'PAGE_BAR_REMOVE_SAVED', id: 'b2' }, pageTab('https://stranger.example/', 'S', 4));
    assert('REMOVE of an id for another address is refused', res.ok === false && res.reason === 'gone' && rm.log.localSets.length === 0);
    res = await ask(rm, { type: 'PAGE_BAR_REMOVE_SAVED', id: 'b2' }, pageTab('https://second.example/b', 'Second', 4));
    assert('REMOVE deletes the bookmark', res.ok === true && !rm.local.bookmarks.some(b => b.id === 'b2') && rm.local.bookmarks.length === 7);
    assert('REMOVE writes a tombstone for the id in the outbox', outboxOf(rm).seq === 1 && typeof outboxOf(rm).tombstones.bookmarks.b2 === 'number' && typeof outboxOf(rm).keys.bookmarks === 'number');
    assert('REMOVE drops the local link of that bookmark in the same set', !('b2' in rm.local._bookmarkLocalLinks) &&
      rm.log.localSets.length === 1 && rm.log.localSets[0].indexOf('_bookmarkLocalLinks') !== -1 && rm.log.localSets[0].indexOf('bookmarks') !== -1);
    res = await ask(rm, { type: 'PAGE_BAR_REMOVE_SAVED', id: 'b2' }, pageTab('https://second.example/b', 'Second', 4));
    assert('removing it again says gone', res.ok === false && res.reason === 'gone');
    res = await ask(rm, { type: 'PAGE_BAR_REMOVE_SAVED', id: 5 }, pageTab('https://second.example/b', 'Second', 4));
    assert('REMOVE with an id that is not text is refused', res.ok === false);
    // Save, remove, save again
    res = await ask(rm, { type: 'PAGE_BAR_SAVE_PAGE' }, pageTab(shop, 'Item'));
    const firstId = res.saved.id;
    res = await ask(rm, { type: 'PAGE_BAR_REMOVE_SAVED', id: firstId }, pageTab(shop, 'Item'));
    assert('a page saved just now can be removed by its tab', res.ok === true && !rm.local.bookmarks.some(b => b.id === firstId));
    res = await ask(rm, { type: 'PAGE_BAR_SAVE_PAGE' }, pageTab(shop, 'Item'));
    assert('after a remove the page can be saved again', res.ok === true && res.created === true && res.saved.id !== firstId);

    // Tab closed: the permission goes
    const gone = createContext();
    await ask(gone, { type: 'PAGE_BAR_GET_PAGE' }, pageTab('https://www.first.example/a?x=1', 'First', 8));
    gone.listeners.tabsRemoved[0](8);
    res = await ask(gone, { type: 'PAGE_BAR_UPDATE_SAVED', id: 'b1', folderId: null }, pageTab('https://elsewhere.example/', 'E', 8));
    assert('a closed tab loses what it was told about', res.ok === false && res.reason === 'gone');

    // Write limit
    const wl = createContext();
    let okWrites = 0;
    for (let i = 0; i < 20; i++) {
      const answer = await ask(wl, { type: 'PAGE_BAR_SAVE_PAGE' }, pageTab('https://many.example/p' + i, 'P' + i, 77));
      if (answer.ok === true && answer.created === true) okWrites++;
    }
    assert('20 writes in a minute from one tab are allowed', okWrites === 20 && wl.local.bookmarks.length === 28);
    res = await ask(wl, { type: 'PAGE_BAR_SAVE_PAGE' }, pageTab('https://many.example/p20', 'P20', 77));
    assert('the 21st write is refused with the reason limit', res.ok === false && res.reason === 'limit' && wl.local.bookmarks.length === 28);
    res = await ask(wl, { type: 'PAGE_BAR_UPDATE_SAVED', id: 'b1', folderId: null }, pageTab('https://www.first.example/a?x=1', 'F', 77));
    assert('edits and removes share that limit', res.ok === false && res.reason === 'limit');
    res = await ask(wl, { type: 'PAGE_BAR_SAVE_PAGE' }, pageTab('https://many.example/p20', 'P20', 78));
    assert('another tab has its own write limit', res.ok === true && res.created === true);

    // Writes are one after another
    const queue = createContext();
    const both = await Promise.all([
      ask(queue, { type: 'PAGE_BAR_SAVE_PAGE' }, pageTab('https://q.example/1', 'Q1', 40)),
      ask(queue, { type: 'PAGE_BAR_SAVE_PAGE' }, pageTab('https://q.example/2', 'Q2', 41))
    ]);
    assert('two saves at once both land', both[0].created === true && both[1].created === true && queue.local.bookmarks.length === 10 && outboxOf(queue).seq === 2);
  }

  // ----- The page of a tab changed -----
  {
    const pc = createContext();
    pc.listeners.tabsUpdated[0](3, { url: 'https://spa.example/a' }, { url: 'https://spa.example/a' });
    pc.listeners.tabsUpdated[0](3, { url: 'https://spa.example/b' }, { url: 'https://spa.example/b' });
    assert('nothing is sent before the wait', pc.log.sent.length === 0);
    pc.runTimers();
    assert('quick address changes of one tab send one page changed message to the top frame',
      same(pc.log.sent, [{ tabId: 3, message: { type: 'PAGE_BAR_PAGE_CHANGED' }, options: { frameId: 0 } }]));
    pc.log.sent.length = 0;
    pc.listeners.tabsUpdated[0](4, { url: 'chrome://settings/' }, { url: 'chrome://settings/' });
    pc.listeners.tabsUpdated[0](4, { title: 'New title' }, { url: 'https://spa.example/a' });
    pc.runTimers();
    assert('other addresses and other changes send nothing', pc.log.sent.length === 0);
    pc.listeners.tabsUpdated[0](6, { url: 'https://spa.example/c' }, { url: 'https://spa.example/c' });
    pc.listeners.tabsRemoved[0](6);
    pc.runTimers();
    assert('a closed tab gets no message', pc.log.sent.length === 0);
  }

  // ----- Accounts -----
  {
    const U = (code) => String.fromCharCode(code);
    const PNG_AVATAR = 'data:image/png;base64,AAAAAAAA';
    const accounts = [
      { name: 'Ann Lee', email: 'ann@example.com', image: PNG_AVATAR },
      { name: 'Bob', email: 'bob@example.com', image: 'https://lh3.googleusercontent.com/a' },
      { name: 'Vector', email: 'svg@example.com', image: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' },
      { name: 'No address sign', email: 'broken' },
      { name: 'Spaced', email: 'a b@example.com' },
      { name: 'Bidi', email: 'x' + U(0x202E) + '@example.com' },
      { name: 'Twin', email: 'ann@example.com' },
      null, 5
    ];
    const ac = createContext();
    ac.local.mailShortcuts = JSON.parse(JSON.stringify(accounts));

    // The model has only what the avatar needs
    res = await ask(ac, { type: 'PAGE_BAR_GET_MODEL' }, sender());
    assert('the full model has the first account as initials, colour and picture',
      res.account && res.account.initials === 'AL' && res.account.color === ac.context.stableColorFor('ann@example.com') && res.account.image === PNG_AVATAR &&
      same(Object.keys(res.account).sort(), ['color', 'image', 'initials']));
    assert('the model answer has no account name and no email', !/ann@example|Ann Lee|bob@example/.test(JSON.stringify(res)));
    res = await ask(ac, { type: 'PAGE_BAR_GET_MODEL', lite: true }, sender());
    assert('the lite answer has no account', !('account' in res) && !('model' in res));
    res = await ask(ac, { type: 'PAGE_BAR_GET_MODEL' }, sender({ tab: { id: 3, index: 4, windowId: 9, incognito: true } }));
    assert('an Incognito tab gets no account', res.ok === true && !!res.model && !('account' in res));
    res = await ask(createContext(), { type: 'PAGE_BAR_GET_MODEL' }, sender());
    assert('with no accounts stored the answer has no account', res.ok === true && !('account' in res));

    // GET_ACCOUNTS
    res = await ask(ac, { type: 'PAGE_BAR_GET_ACCOUNTS' }, sender({ tab: { id: 3, index: 4, windowId: 9, incognito: true } }));
    assert('GET_ACCOUNTS in Incognito is refused with a reason and no emails', res.ok === false && res.reason === 'incognito' && !/@/.test(JSON.stringify(res)));
    res = await ask(ac, { type: 'PAGE_BAR_GET_ACCOUNTS' }, sender());
    assert('GET_ACCOUNTS gives the plain accounts only', res.ok === true && res.accounts.length === 3 &&
      same(res.accounts.map(a => a.email), ['ann@example.com', 'bob@example.com', 'svg@example.com']) &&
      same(res.accounts.map(a => a.index), [0, 1, 2]));
    assert('GET_ACCOUNTS accounts have name, initials, colour and a picture or ""',
      res.accounts[0].name === 'Ann Lee' && res.accounts[0].initials === 'AL' && res.accounts[0].color === ac.context.stableColorFor('ann@example.com') &&
      same(Object.keys(res.accounts[0]).sort(), ['color', 'email', 'image', 'index', 'initials', 'name']));
    assert('only a raster data URL picture is passed (https and SVG are not)', res.accounts[0].image === PNG_AVATAR && res.accounts[1].image === '' && res.accounts[2].image === '');
    assert('GET_ACCOUNTS gives the seven services with an icon or ""', res.services.length === 7 &&
      same(res.services.map(s => s.key), ['gmail', 'drive', 'meet', 'docs', 'sheets', 'gemini', 'cloud']) &&
      res.services.every(s => typeof s.title === 'string' && s.title && typeof s.icon === 'string' && (s.icon === '' || /^data:image\/png;base64,/.test(s.icon))) &&
      res.services.find(s => s.key === 'docs').icon.indexOf('data:image/png;base64,') === 0 && !('targetUrl' in res.services[0]) && !('url' in res.services[0]));
    assert('the rev is a hex string of the emails', /^[0-9a-f]+$/.test(res.rev));
    const rev = res.rev;
    const many = createContext();
    many.local.mailShortcuts = Array.from({ length: 30 }, (_, i) => ({ name: 'N' + i, email: 'user' + i + '@example.com' }));
    res = await ask(many, { type: 'PAGE_BAR_GET_ACCOUNTS' }, sender());
    assert('at most 20 accounts are given', res.ok === true && res.accounts.length === 20);
    res = await ask(createContext(), { type: 'PAGE_BAR_GET_ACCOUNTS' }, sender());
    assert('no stored accounts is an empty list', res.ok === true && res.accounts.length === 0 && typeof res.rev === 'string');
    const offAcc = createContext();
    offAcc.local.mailShortcuts = JSON.parse(JSON.stringify(accounts));
    await ask(offAcc, { type: 'PAGE_BAR_TURN_OFF' }, sender());
    res = await ask(offAcc, { type: 'PAGE_BAR_GET_ACCOUNTS' }, sender());
    assert('a turned off bar gets no accounts', res.ok === false && !/@/.test(JSON.stringify(res)));

    // OPEN_ACCOUNT
    const op = createContext();
    op.local.mailShortcuts = JSON.parse(JSON.stringify(accounts));
    const accRes = await ask(op, { type: 'PAGE_BAR_GET_ACCOUNTS' }, sender());
    assert('same accounts, same rev', accRes.rev === rev);
    const chooser = (email, target) => 'https://accounts.google.com/AccountChooser?Email=' + encodeURIComponent(email) + '&continue=' + target;
    res = await ask(op, { type: 'PAGE_BAR_OPEN_ACCOUNT', service: 'gmail', index: 0, rev, where: 'current' }, sender());
    assert('OPEN_ACCOUNT current updates the sender tab with the account chooser link',
      res.ok === true && same(op.log.updated, [{ tabId: 3, url: chooser('ann@example.com', 'https://mail.google.com') }]));
    res = await ask(op, { type: 'PAGE_BAR_OPEN_ACCOUNT', service: 'drive', index: 1, rev, where: 'new-bg' }, sender());
    assert('OPEN_ACCOUNT new-bg opens an inactive tab next to the current one',
      res.ok === true && same(op.log.created[0], { url: chooser('bob@example.com', 'https://drive.google.com/drive/my-drive'), active: false, openerTabId: 3, windowId: 9, index: 5 }));
    res = await ask(op, { type: 'PAGE_BAR_OPEN_ACCOUNT', service: 'cloud', index: 0, rev, where: 'new-fg' }, sender());
    assert('OPEN_ACCOUNT new-fg opens an active tab', res.ok === true && op.log.created[1].active === true);
    res = await ask(op, { type: 'PAGE_BAR_OPEN_ACCOUNT', service: 'gmail', index: 0, rev, where: 'window' }, sender());
    assert('OPEN_ACCOUNT window opens a window', res.ok === true && op.log.windows.length === 1 && op.log.windows[0].incognito === false);
    const opened = op.log.updated.length + op.log.created.length + op.log.windows.length;
    res = await ask(op, { type: 'PAGE_BAR_OPEN_ACCOUNT', service: 'gmail', index: 0, rev: 'abc', where: 'current' }, sender());
    assert('a wrong rev answers changed and opens nothing', res.ok === false && res.reason === 'changed' && op.log.updated.length + op.log.created.length + op.log.windows.length === opened);
    res = await ask(op, { type: 'PAGE_BAR_OPEN_ACCOUNT', service: 'gmail', index: 0, where: 'current' }, sender());
    assert('a missing rev answers changed', res.ok === false && res.reason === 'changed');
    const bad = [
      { service: 'youtube', index: 0, rev, where: 'current' },
      { service: 'constructor', index: 0, rev, where: 'current' },
      { service: 5, index: 0, rev, where: 'current' },
      { service: 'gmail', index: 3, rev, where: 'current' },
      { service: 'gmail', index: -1, rev, where: 'current' },
      { service: 'gmail', index: '0', rev, where: 'current' },
      { service: 'gmail', index: 0.5, rev, where: 'current' },
      { service: 'gmail', index: 0, rev, where: 'sideways' },
      { service: 'gmail', index: 0, rev }
    ];
    for (const request of bad) {
      res = await ask(op, Object.assign({ type: 'PAGE_BAR_OPEN_ACCOUNT' }, request), sender());
      if (res.ok !== false) throw new Error('not refused: ' + JSON.stringify(request));
    }
    assert('a bad service, index or place opens nothing', op.log.updated.length + op.log.created.length + op.log.windows.length === opened);
    res = await ask(op, { type: 'PAGE_BAR_OPEN_ACCOUNT', service: 'gmail', index: 1, rev, where: 'current', url: 'https://evil.example/', email: 'evil@evil.example', targetUrl: 'https://evil.example/' }, sender());
    assert('a url or email in the request is ignored', res.ok === true && op.log.updated[1].url === chooser('bob@example.com', 'https://mail.google.com') && !/evil/.test(JSON.stringify(op.log)));
    res = await ask(op, { type: 'PAGE_BAR_OPEN_ACCOUNT', service: 'add', where: 'new-fg', url: 'https://evil.example/' }, sender());
    assert('add opens the add account page and nothing from the request', res.ok === true && op.log.created[2].url === op.context.ACV_ADD_ACCOUNT_URL && op.log.created[2].active === true);
    res = await ask(op, { type: 'PAGE_BAR_OPEN_ACCOUNT', service: 'gmail', index: 0, rev, where: 'current' }, sender({ tab: { id: 3, index: 4, windowId: 9, incognito: true } }));
    assert('OPEN_ACCOUNT in Incognito is refused', res.ok === false && res.reason === 'incognito');
    res = await ask(op, { type: 'PAGE_BAR_OPEN_ACCOUNT', service: 'add', where: 'new-fg' }, sender({ tab: { id: 3, index: 4, windowId: 9, incognito: true } }));
    assert('add in Incognito is refused too', res.ok === false && res.reason === 'incognito');

    // A change of the stored accounts reaches the tabs and the next answer
    op.log.sent.length = 0;
    op.chrome.storage.local.set({ mailShortcuts: [{ name: 'Cy', email: 'cy@example.com' }] });
    op.runTimers();
    assert('a change of the accounts tells the open tabs', op.log.sent.length === 2 && op.log.sent.every(s => s.message.type === 'PAGE_BAR_CHANGED'));
    res = await ask(op, { type: 'PAGE_BAR_GET_ACCOUNTS' }, sender());
    assert('the next answer has the new accounts and a new rev', res.accounts.length === 1 && res.accounts[0].email === 'cy@example.com' && res.rev !== rev);
    res = await ask(op, { type: 'PAGE_BAR_OPEN_ACCOUNT', service: 'gmail', index: 0, rev, where: 'current' }, sender());
    assert('the old rev no longer opens anything', res.ok === false && res.reason === 'changed');

    // The open limit is shared with the bar's bookmarks
    const lim = createContext();
    lim.local.mailShortcuts = [{ name: 'Cy', email: 'cy@example.com' }];
    const limRes = await ask(lim, { type: 'PAGE_BAR_GET_ACCOUNTS' }, sender());
    let allowed = 0;
    for (let i = 0; i < 121; i++) {
      const answer = await ask(lim, { type: 'PAGE_BAR_OPEN_ACCOUNT', service: 'gmail', index: 0, rev: limRes.rev, where: 'new-bg' }, sender());
      if (answer.ok === true) allowed++;
    }
    assert('account opens count toward the 120 opens in 10 seconds', allowed === 120 && lim.log.created.length === 120);
  }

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
