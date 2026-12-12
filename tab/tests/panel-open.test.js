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
  const listeners = { runtimeMessage: [] };
  const updates = [];
  const creates = [];
  const panelBehaviorCalls = [];

  const chrome = {
    storage: {
      local: {
        get(keys, cb) { cb({}); },
        set(obj, cb) { if (typeof cb === 'function') cb(); }
      },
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
    webNavigation: { onCompleted: { addListener() {} } },
    runtime: {
      lastError: null,
      id: 'test',
      getURL(path) { return 'chrome-extension://test/' + path; },
      onMessage: { addListener(listener) { listeners.runtimeMessage.push(listener); } }
    },
    identity: {}
  };
  if (options.sidePanel) chrome.sidePanel = options.sidePanel(panelBehaviorCalls);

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
        const filePath = relativePath.replace(/^\.\.\/tab\//, 'tab/');
        vm.runInContext(fs.readFileSync(filePath, 'utf8'), context);
      }
    }
  };

  vm.createContext(context);
  vm.runInContext(fs.readFileSync('background/background.js', 'utf8'), context);
  return { context, listeners, updates, creates, panelBehaviorCalls };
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
  for (const file of ['tab/utils.js', 'tab/favicon-core.js', 'tab/favicon-page.js']) {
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

(async function run() {
  const test = createContext();

  let response = await send(test, openRequest(), PANEL_SENDER);
  assert('a panel sender with a tabId updates that tab', response && response.ok === true && test.updates.length === 1 && test.updates[0].tabId === 7 && test.updates[0].url === 'https://almasum.dev/');
  assert('the tab is bound to the saved item for favicon capture', test.context.getFaviconTabBinding(7).itemId === 'b1');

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
  response = await send(test, { type: 'ITEM_FAVICON_OPEN_CURRENT_TAB', kind: 'shortcut', itemId: 's1', url: 'https://almasum.dev/' }, { id: 'test', tab: { id: 12 } });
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
})().catch(function (err) {
  console.error('FAIL', err.message);
  process.exit(1);
});
