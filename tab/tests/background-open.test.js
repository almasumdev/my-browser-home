const fs = require('fs');
const vm = require('vm');

function assert(label, condition) {
  if (!condition) throw new Error(label);
  console.log('PASS ' + label);
}

function createContext() {
  const listeners = { runtimeMessage: [] };
  const createdUrls = [];

  const context = {
    console,
    Date,
    JSON,
    String,
    URL,
    Error,
    Array,
    Object,
    Promise,
    setTimeout,
    clearTimeout,
    chrome: {
      tabs: {
        update(tabId, info, cb) {
          if (typeof cb === 'function') cb({ id: tabId, url: info.url });
        },
        create(info, cb) {
          createdUrls.push(info.url);
          if (typeof cb === 'function') cb({ id: 91, url: info.url });
        }
      },
      runtime: {
        lastError: null,
        id: 'test',
        getURL(path) {
          return 'chrome-extension://test/' + path;
        },
        onMessage: {
          addListener(listener) {
            listeners.runtimeMessage.push(listener);
          }
        }
      },
      identity: {}
    },
    importScripts(...paths) {
      for (const relativePath of paths) {
        const filePath = relativePath.replace(/^\.\.\/tab\//, 'tab/');
        vm.runInContext(fs.readFileSync(filePath, 'utf8'), context);
      }
    }
  };

  vm.createContext(context);
  vm.runInContext(fs.readFileSync('background/background.js', 'utf8'), context);

  return { context, listeners, createdUrls };
}

(async function run() {
  const test = createContext();
  const listener = test.listeners.runtimeMessage[0];
  assert('the service worker registers one message listener', !!listener && test.listeners.runtimeMessage.length === 1);

  const openResponse = await new Promise(function (resolve) {
    listener({
      type: test.context.ITEM_FAVICON_OPEN_NEW_TAB_MESSAGE,
      itemId: 'shortcut-a',
      kind: 'shortcut',
      url: 'https://almasum.dev/'
    }, { id: 'test' }, resolve);
  });
  assert('opening a saved item in a new tab works', openResponse && openResponse.ok === true && openResponse.tabId === 91);
  assert('the new tab gets the requested URL', test.createdUrls.length === 1 && test.createdUrls[0] === 'https://almasum.dev/');

  const unsafeResponse = await new Promise(function (resolve) {
    listener({
      type: test.context.ITEM_FAVICON_OPEN_NEW_TAB_MESSAGE,
      itemId: 'shortcut-a',
      kind: 'shortcut',
      url: 'javascript:alert(1)'
    }, { id: 'test' }, resolve);
  });
  assert('unsafe navigation URLs are rejected', unsafeResponse && unsafeResponse.ok === false && test.createdUrls.length === 1);

  const foreignResult = listener({
    type: test.context.ITEM_FAVICON_OPEN_NEW_TAB_MESSAGE,
    itemId: 'shortcut-a',
    kind: 'shortcut',
    url: 'https://almasum.dev/'
  }, { id: 'other' }, function () { throw new Error('should not respond'); });
  assert('messages from other senders are ignored', foreignResult === undefined && test.createdUrls.length === 1);

  assert('the service worker does not load favicon.js', typeof test.context.setFaviconWithFallback === 'undefined');
})().catch(function (error) {
  console.error('FAIL', error && error.message ? error.message : error);
  process.exit(1);
});
