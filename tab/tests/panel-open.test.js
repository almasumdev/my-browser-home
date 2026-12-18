// The side panel can ask the service worker to open a saved item in a tab it names.
// Only the panel page may do that. Run from the repo root: node tab/tests/panel-open.test.js
const fs = require('fs');
const vm = require('vm');

function assert(label, condition) {
  if (!condition) throw new Error(label);
  console.log('PASS ' + label);
}

function createContext(options) {
  options = options || {};
  const listeners = { runtimeMessage: [], connect: [], closed: [] };
  const sessionSets = [];
  const updates = [];
  const creates = [];
  const panelBehaviorCalls = [];

  const chrome = {
    storage: {
      local: {
        get(keys, cb) { cb({}); },
        set(obj, cb) { if (typeof cb === 'function') cb(); },
        setAccessLevel() { return Promise.resolve(); }
      },
      session: { set(obj) { sessionSets.push(JSON.parse(JSON.stringify(obj))); return Promise.resolve(); } },
      onChanged: { addListener() {} }
    },
    tabs: {
      onUpdated: { addListener() {} },
      onRemoved: { addListener() {} },
      update(tabId, info, cb) {
        updates.push({ tabId, url: info.url });
        if (typeof cb === 'function') cb({ id: tabId, url: info.url });
      },
      create(info, cb) {
        creates.push(info.url);
        if (typeof cb === 'function') cb({ id: 91, url: info.url });
      },
      get(tabId, cb) { if (typeof cb === 'function') cb({ id: tabId, url: 'https://almasum.dev/' }); }
    },
    runtime: {
      lastError: null,
      id: 'test',
      getURL(path) { return 'chrome-extension://test/' + path; },
      onMessage: { addListener(listener) { listeners.runtimeMessage.push(listener); } },
      onConnect: { addListener(listener) { listeners.connect.push(listener); } }
    },
    identity: {}
  };
  if (options.sidePanel) chrome.sidePanel = options.sidePanel(panelBehaviorCalls);
  if (chrome.sidePanel) chrome.sidePanel.onClosed = { addListener(listener) { listeners.closed.push(listener); } };

  const context = {
    console, Date, JSON, String, URL, Error, Array, Object, Promise, Buffer, setTimeout, clearTimeout,
    SHORTCUT_LOCAL_LINKS_STORAGE_KEY: '_shortcutLocalLinks',
    BOOKMARK_LOCAL_LINKS_STORAGE_KEY: '_bookmarkLocalLinks',
    localStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
    btoa(value) { return Buffer.from(value, 'binary').toString('base64'); },
    fetch: async function () { throw new Error('no network in tests'); },
    reportHandledIssue() {},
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
  return { context, listeners, updates, creates, panelBehaviorCalls, sessionSets };
}

function send(test, request, sender) {
  return new Promise(function (resolve) {
    const result = test.listeners.runtimeMessage[0](request, sender, resolve);
    if (result !== true) resolve(undefined);
  });
}

const PANEL_SENDER = { id: 'test', url: 'chrome-extension://test/panel/index.html' };

function openRequest(overrides) {
  return Object.assign({
    type: 'ITEM_FAVICON_OPEN_IN_TAB',
    tabId: 7,
    kind: 'bookmark',
    itemId: 'b1',
    url: 'https://almasum.dev/'
  }, overrides || {});
}

// The page side: openSavedItemInTab asks the service worker, and falls back to chrome.tabs.update.
async function testPageHelper() {
  const sent = [];
  const updated = [];
  let reply = { ok: true };
  const window = { location: { href: 'chrome-extension://test/panel/index.html' } };
  const context = {
    console, Date, JSON, String, URL, Error, Array, Object, Promise, setTimeout, clearTimeout, window,
    localStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
    chrome: {
      runtime: {
        lastError: null,
        sendMessage(message, cb) { sent.push(message); cb(reply); }
      },
      tabs: { update(tabId, info, cb) { updated.push({ tabId, url: info.url }); cb({}); } },
      storage: { local: { get(keys, cb) { cb({}); } }, onChanged: { addListener() {} } }
    }
  };
  vm.createContext(context);
  for (const file of ['tab/utils.js', 'tab/favicon-page.js']) {
    vm.runInContext(fs.readFileSync(file, 'utf8'), context);
  }

  let ok = await context.openSavedItemInTab(5, 'bookmark', 'b1', 'https://almasum.dev/');
  assert('openSavedItemInTab sends the in-tab message with the tab id', ok === true && sent.length === 1 && sent[0].type === 'ITEM_FAVICON_OPEN_IN_TAB' && sent[0].tabId === 5 && updated.length === 0);

  reply = { ok: false, unreachable: true };
  ok = await context.openSavedItemInTab(5, 'bookmark', 'b1', 'https://almasum.dev/');
  assert('when the service worker is unreachable, it falls back to chrome.tabs.update', ok === true && updated.length === 1 && updated[0].tabId === 5 && updated[0].url === 'https://almasum.dev/');
  assert('the fallback never touches window.location', window.location.href === 'chrome-extension://test/panel/index.html');

  sent.length = 0; updated.length = 0;
  reply = { ok: false };
  ok = await context.openSavedItemInTab(5, 'bookmark', 'b1', 'https://almasum.dev/');
  assert('when the service worker refuses, the refusal is final and tabs.update is not called', ok === false && sent.length === 1 && updated.length === 0);

  sent.length = 0; updated.length = 0;
  ok = await context.openSavedItemInTab(5, 'bookmark', 'b1', 'javascript:alert(1)');
  assert('openSavedItemInTab refuses an unsafe url without sending anything', ok === false && sent.length === 0 && updated.length === 0);

  ok = await context.openSavedItemInTab('5', 'bookmark', 'b1', 'https://almasum.dev/');
  assert('openSavedItemInTab refuses a tab id that is not a number', ok === false && sent.length === 0 && updated.length === 0);
}

function fakePort(name, sender) {
  const handlers = { message: [], disconnect: [] };
  return {
    name, sender, posted: [],
    onMessage: { addListener(fn) { handlers.message.push(fn); } },
    onDisconnect: { addListener(fn) { handlers.disconnect.push(fn); } },
    postMessage(m) { this.posted.push(m); },
    say(m) { handlers.message.forEach(function (fn) { fn(m); }); },
    drop() { handlers.disconnect.forEach(function (fn) { fn(); }); }
  };
}

function lastOpenState(test) {
  const sets = test.sessionSets.filter(function (x) { return 'panelOpenWindows' in x; });
  return sets.length ? sets[sets.length - 1].panelOpenWindows : undefined;
}

// The service worker keeps which windows have the panel open, from the panel's port.
async function testPortTracking() {
  const test = createContext({ sidePanel: function () { return { setPanelBehavior() { return Promise.resolve(); } }; } });
  assert('a restarted worker clears the open-windows mirror', JSON.stringify(lastOpenState(test)) === '{}');
  const connect = test.listeners.connect[0];

  const web = fakePort('panel', { id: 'test', tab: { id: 3 }, url: 'chrome-extension://test/panel/index.html' });
  connect(web); web.say({ type: 'PANEL_STATE', windowId: 5, tab: 'backgrounds' });
  const page = fakePort('panel', { id: 'test', url: 'chrome-extension://test/tab/index.html' });
  connect(page); page.say({ type: 'PANEL_STATE', windowId: 5, tab: 'backgrounds' });
  const other = fakePort('other', { id: 'test', url: 'chrome-extension://test/panel/index.html' });
  connect(other); other.say({ type: 'PANEL_STATE', windowId: 5, tab: 'backgrounds' });
  assert('only a port named panel from the panel page counts', JSON.stringify(lastOpenState(test)) === '{}');

  const port = fakePort('panel', { id: 'test', url: 'chrome-extension://test/panel/index.html' });
  connect(port);
  port.say({ type: 'PANEL_STATE', windowId: '5', tab: 'backgrounds' });
  port.say({ type: 'PANEL_STATE', windowId: 5, tab: 'nope' });
  port.say({ type: 'SOMETHING' });
  port.say(null);
  assert('a bad window id, tab name or message is ignored', JSON.stringify(lastOpenState(test)) === '{}');

  port.say({ type: 'PANEL_STATE', windowId: 5, tab: 'bookmarks' });
  assert('a state message marks the window open on that tab', JSON.stringify(lastOpenState(test)) === '{"5":"bookmarks"}');
  port.say({ type: 'PANEL_STATE', windowId: 5, tab: 'backgrounds' });
  assert('a tab change updates the mirror', JSON.stringify(lastOpenState(test)) === '{"5":"backgrounds"}');
  const writes = test.sessionSets.length;
  port.say({ type: 'PANEL_STATE', windowId: 5, tab: 'backgrounds' });
  assert('a repeated heartbeat writes nothing', test.sessionSets.length === writes);

  const second = fakePort('panel', { id: 'test', url: 'chrome-extension://test/panel/index.html' });
  connect(second); second.say({ type: 'PANEL_STATE', windowId: 8, tab: 'accounts' });
  assert('two windows are tracked apart', JSON.stringify(lastOpenState(test)) === '{"5":"backgrounds","8":"accounts"}');

  // The panel reconnects after the worker stopped: the new port takes over, the old one's drop is harmless.
  const again = fakePort('panel', { id: 'test', url: 'chrome-extension://test/panel/index.html' });
  connect(again); again.say({ type: 'PANEL_STATE', windowId: 5, tab: 'backgrounds' });
  port.drop();
  assert('the old port dropping does not close a window the new port holds', JSON.stringify(lastOpenState(test)) === '{"5":"backgrounds","8":"accounts"}');

  second.drop();
  assert('a port disconnect clears its window', JSON.stringify(lastOpenState(test)) === '{"5":"backgrounds"}');
  test.listeners.closed[0]({ windowId: 5 });
  assert('sidePanel.onClosed clears the window too', JSON.stringify(lastOpenState(test)) === '{}');

  // PANEL_CLOSE: the fallback for Chrome without sidePanel.close.
  again.say({ type: 'PANEL_STATE', windowId: 5, tab: 'backgrounds' });
  const PAGE = { id: 'test', tab: { id: 3 }, origin: 'chrome-extension://test', url: 'chrome-extension://test/tab/index.html' };
  let res = await send(test, { type: 'PANEL_CLOSE', windowId: 5 }, PAGE);
  assert('an extension page can ask an open panel to close', res && res.ok === true && again.posted.length === 1 && again.posted[0].type === 'PANEL_CLOSE');
  res = await send(test, { type: 'PANEL_CLOSE', windowId: 5 }, { id: 'test', tab: { id: 4 }, origin: 'https://example.com', url: 'https://example.com/' });
  assert('a content script cannot close the panel', res && res.ok === false && again.posted.length === 1);
  res = await send(test, { type: 'PANEL_CLOSE', windowId: 6 }, PAGE);
  assert('closing a window with no open panel answers not ok', res && res.ok === false && again.posted.length === 1);
  res = await send(test, { type: 'PANEL_CLOSE', windowId: '5' }, PAGE);
  assert('a window id that is not a number is refused', res && res.ok === false && again.posted.length === 1);
}

// The panel side: it connects, posts window and tab, reconnects, and closes itself when told.
async function testPanelSide() {
  const src = fs.readFileSync('panel/panel.js', 'utf8');
  const start = src.indexOf('/* ===== Open state');
  const end = src.indexOf('/* ===== Backdrop and glass');
  assert('panel.js has the open state section', start !== -1 && end > start);
  const ports = [];
  const listeners = {};
  let closed = 0;
  const timers = [];
  const context = {
    console, Number, Error, void0: undefined, panelCurrentTab: null,
    setTimeout(fn) { timers.push(fn); return timers.length; },
    setInterval() { return 1; },
    window: { close() { closed++; } },
    document: { addEventListener(type, fn) { listeners[type] = fn; } },
    chrome: {
      runtime: {
        lastError: null,
        connect(info) {
          const handlers = { message: [], disconnect: [] };
          const port = { info, posted: [], postMessage(m) { this.posted.push(m); }, onMessage: { addListener(fn) { handlers.message.push(fn); } }, onDisconnect: { addListener(fn) { handlers.disconnect.push(fn); } }, handlers };
          ports.push(port);
          return port;
        }
      },
      windows: { getCurrent(cb) { cb({ id: 12 }); } }
    }
  };
  vm.createContext(context);
  vm.runInContext(src.slice(start, end) + '\npanelStartOpenState();', context);
  assert('the panel connects a port named panel', ports.length === 1 && ports[0].info.name === 'panel');
  assert('nothing is posted before a tab is shown', ports[0].posted.length === 0);
  context.panelCurrentTab = 'backgrounds';
  listeners.paneltabchange();
  assert('a tab change posts the window id and tab', ports[0].posted.length === 1 && ports[0].posted[0].type === 'PANEL_STATE' && ports[0].posted[0].windowId === 12 && ports[0].posted[0].tab === 'backgrounds');
  ports[0].handlers.message[0]({ type: 'PANEL_CLOSE' });
  assert('a close message closes the panel window', closed === 1);
  ports[0].handlers.message[0]({ type: 'OTHER' });
  assert('another message does not', closed === 1);
  ports[0].handlers.disconnect[0]();
  timers.shift()();
  assert('after a disconnect it connects again and posts its state', ports.length === 2 && ports[1].posted.length === 1 && ports[1].posted[0].tab === 'backgrounds');
}

// The new tab page: a plain toggle. Closed opens, open on any tab closes, never switches tabs.
async function testNewTabButton() {
  const src = fs.readFileSync('tab/scripts/theme.js', 'utf8');
  function build(options) {
    options = options || {};
    const calls = { open: [], close: [], sessionSet: [], messages: [] };
    const attrs = {};
    const button = {
      title: '', firstChild: {}, listeners: {},
      addEventListener(type, fn) { this.listeners[type] = fn; },
      setAttribute(k, v) { attrs[k] = v; },
      click() { this.listeners.click(); }
    };
    let changed = null;
    let stored = options.stored || {};
    const sidePanel = { open(arg) { calls.open.push(arg); return options.openFails ? Promise.reject(new Error('no')) : Promise.resolve(); } };
    if (!options.noClose) sidePanel.close = function (arg) { calls.close.push(arg); return options.closeFails ? Promise.reject(new Error('none open')) : Promise.resolve(); };
    const context = {
      console, Promise, Number, Object, JSON, setTimeout, clearTimeout, THEME_CACHE_KEY: 'themeCache',
      window: { addEventListener() {} },
      document: { addEventListener() {}, getElementById(id) { return id === 'open-backgrounds' ? button : null; } },
      chrome: {
        runtime: {
          lastError: null,
          sendMessage(m, cb) { calls.messages.push(m); cb({ ok: options.messageOk !== false }); }
        },
        windows: { getCurrent(cb) { cb({ id: 5 }); } },
        sidePanel,
        storage: {
          session: {
            get(key, cb) { const r = {}; if (key in stored) r[key] = stored[key]; cb(r); },
            set(obj) { calls.sessionSet.push(obj); return Promise.resolve(); },
            remove() { return Promise.resolve(); }
          },
          onChanged: { addListener(fn) { changed = fn; } }
        }
      }
    };
    vm.createContext(context);
    vm.runInContext(src, context);
    context.setupBackgroundsButton();
    return { context, button, attrs, calls, change(map) { changed({ panelOpenWindows: { newValue: map } }, 'session'); } };
  }
  const tick = function () { return new Promise(function (resolve) { setTimeout(resolve, 5); }); };

  let t = build();
  assert('closed: the button reads Settings, not pressed', t.attrs['aria-label'] === 'Settings' && t.attrs['aria-pressed'] === 'false');
  t.button.click();
  assert('closed: a click opens the panel in window 5 without asking for a tab', t.calls.open.length === 1 && t.calls.open[0].windowId === 5 && t.calls.sessionSet.length === 0 && t.calls.close.length === 0);

  t.change({ 5: 'backgrounds' });
  assert('open on Backgrounds: pressed, Close settings', t.attrs['aria-pressed'] === 'true' && t.attrs['aria-label'] === 'Close settings');
  t.button.click(); await tick();
  assert('open on Backgrounds: a click closes the panel and does not open it', t.calls.close.length === 1 && t.calls.close[0].windowId === 5 && t.calls.open.length === 1);
  assert('after closing the button reads Settings again', t.attrs['aria-pressed'] === 'false' && t.attrs['aria-label'] === 'Settings');

  t = build();
  t.change({ 5: 'bookmarks' });
  assert('open on Bookmarks: pressed, Close settings', t.attrs['aria-pressed'] === 'true' && t.attrs['aria-label'] === 'Close settings' && t.button.title === 'Close settings');
  t.button.click(); await tick();
  assert('open on Bookmarks: a click closes the panel, never switches tabs', t.calls.close.length === 1 && t.calls.close[0].windowId === 5 && t.calls.open.length === 0 && t.calls.sessionSet.length === 0);

  for (const name of ['accounts', 'ai']) {
    t = build({ stored: { panelOpenWindows: { 5: name } } });
    t.button.click(); await tick();
    assert('open on ' + name + ': a click closes the panel and does not open', t.calls.close.length === 1 && t.calls.open.length === 0 && t.attrs['aria-pressed'] === 'false' && t.button.title === 'Settings (opens the side panel)');
  }

  t = build();
  t.change({ 5: 'ai' });
  t.change({});
  assert('closed with the panel X: the button reads Settings again', t.attrs['aria-pressed'] === 'false' && t.attrs['aria-label'] === 'Settings');
  t.button.click();
  assert('after the X, a click opens the panel again', t.calls.open.length === 1 && t.calls.close.length === 0);

  t = build();
  t.change({ 9: 'backgrounds' });
  assert('open in another window: this window counts as closed', t.attrs['aria-pressed'] === 'false');
  t.button.click();
  assert('open in another window: a click opens here', t.calls.open.length === 1 && t.calls.close.length === 0 && t.calls.sessionSet.length === 0);
  t.change({});
  assert('a cleared map is closed', t.attrs['aria-pressed'] === 'false');

  t = build({ stored: { panelOpenWindows: { 5: 'backgrounds' } } });
  assert('the state is read when the page loads', t.attrs['aria-pressed'] === 'true');

  t = build({ stored: { panelOpenWindows: { 5: 'backgrounds' } }, closeFails: true });
  t.button.click(); await tick();
  assert('a stale open state: close fails, so the click opens the panel instead', t.calls.close.length === 1 && t.calls.open.length === 1 && t.attrs['aria-pressed'] === 'false');

  t = build({ stored: { panelOpenWindows: { 5: 'backgrounds' } }, noClose: true });
  t.button.click(); await tick();
  assert('no sidePanel.close: the service worker is asked to close the panel', t.calls.messages.length === 1 && t.calls.messages[0].type === 'PANEL_CLOSE' && t.calls.messages[0].windowId === 5 && t.calls.open.length === 0);

  t = build({ stored: { panelOpenWindows: { 5: 'backgrounds' } }, noClose: true, messageOk: false });
  t.button.click(); await tick();
  assert('no sidePanel.close and nothing to close: the click opens the panel', t.calls.open.length === 1);
}

(async function run() {
  const test = createContext();

  let response = await send(test, openRequest(), PANEL_SENDER);
  assert('a panel sender with a tabId updates that tab', response && response.ok === true && test.updates.length === 1 && test.updates[0].tabId === 7 && test.updates[0].url === 'https://almasum.dev/');

  test.updates.length = 0;
  response = await send(test, openRequest(), Object.assign({ tab: { id: 3 } }, PANEL_SENDER));
  assert('a sender with sender.tab is rejected, even with a panel url', response && response.ok === false && test.updates.length === 0);

  response = await send(test, openRequest(), { id: 'test', tab: { id: 3 }, url: 'chrome-extension://test/tab/index.html' });
  assert('the new tab page (it has sender.tab) is rejected', response && response.ok === false && test.updates.length === 0);

  response = await send(test, openRequest(), { id: 'test', url: 'chrome-extension://test/tab/index.html' });
  assert('an extension page outside panel/ is rejected', response && response.ok === false && test.updates.length === 0);

  response = await send(test, openRequest(), { id: 'test', url: 'chrome-extension://test/panelx/index.html' });
  assert('a url that only starts with the word panel is rejected', response && response.ok === false && test.updates.length === 0);

  response = await send(test, openRequest(), { id: 'test', url: 'https://example.com/panel/index.html' });
  assert('a web page claiming a panel path is rejected', response && response.ok === false && test.updates.length === 0);

  response = await send(test, openRequest(), { id: 'test' });
  assert('a sender with no url is rejected', response && response.ok === false && test.updates.length === 0);

  const foreign = test.listeners.runtimeMessage[0](openRequest(), { id: 'other', url: PANEL_SENDER.url }, function () { throw new Error('should not respond'); });
  assert('a sender from another extension is ignored', foreign === undefined && test.updates.length === 0);

  response = await send(test, openRequest({ url: 'javascript:alert(1)' }), PANEL_SENDER);
  assert('javascript: is rejected', response && response.ok === false && test.updates.length === 0);

  response = await send(test, openRequest({ url: 'data:text/html,hi' }), PANEL_SENDER);
  assert('data: is rejected', response && response.ok === false && test.updates.length === 0);

  response = await send(test, openRequest({ tabId: '7' }), PANEL_SENDER);
  assert('a tabId that is not a number is rejected', response && response.ok === false && test.updates.length === 0);

  response = await send(test, openRequest({ tabId: undefined }), PANEL_SENDER);
  assert('a missing tabId is rejected', response && response.ok === false && test.updates.length === 0);

  response = await send(test, openRequest({ itemId: '' }), PANEL_SENDER);
  assert('a missing item id is rejected', response && response.ok === false && test.updates.length === 0);

  // The existing current-tab message still works for the page it comes from.
  response = await send(test, { type: 'ITEM_FAVICON_OPEN_CURRENT_TAB', kind: 'shortcut', itemId: 's1', url: 'https://almasum.dev/' }, { id: 'test', tab: { id: 12 }, url: 'chrome-extension://test/tab/index.html' });
  assert('the current-tab message still navigates its own sender tab', response && response.ok === true && test.updates.length === 1 && test.updates[0].tabId === 12);

  test.updates.length = 0;
  response = await send(test, { type: 'ITEM_FAVICON_OPEN_CURRENT_TAB', kind: 'shortcut', itemId: 's1', url: 'https://almasum.dev/', tabId: 99 }, PANEL_SENDER);
  assert('the current-tab message ignores a tabId and has no tab from the panel', response && response.ok === false && test.updates.length === 0);

  assert('no chrome.sidePanel does not break the service worker', test.listeners.runtimeMessage.length === 1);

  const withPanel = createContext({
    sidePanel: function (calls) {
      return { setPanelBehavior(arg) { calls.push(arg); return Promise.reject(new Error('not supported')); } };
    }
  });
  assert('the panel opens on the toolbar button', withPanel.panelBehaviorCalls.length === 1 && withPanel.panelBehaviorCalls[0].openPanelOnActionClick === true);
  await new Promise(function (resolve) { setTimeout(resolve, 10); });
  assert('a rejected setPanelBehavior is caught', true);

  await testPageHelper();
  await testPortTracking();
  await testPanelSide();
  await testNewTabButton();
})().catch(function (err) {
  console.error('FAIL', err.message);
  process.exit(1);
});
