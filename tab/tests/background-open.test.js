const fs = require('fs');
const vm = require('vm');

function assert(label, condition) {
  if (!condition) throw new Error(label);
  console.log('PASS ' + label);
}

function createContext() {
  const listeners = { runtimeMessage: [] };
  const createdUrls = [];
  const updated = [];
  const accessLevels = [];
  const syncAccessLevels = [];
  const authFlows = [];

  const context = {
    console,
    Date,
    JSON,
    String,
    URL,
    URLSearchParams,
    Error,
    Array,
    Object,
    Promise,
    setTimeout,
    clearTimeout,
    crypto: require('crypto').webcrypto,
    chrome: {
      storage: {
        local: {
          setAccessLevel(info) {
            accessLevels.push(info.accessLevel);
            return Promise.resolve();
          }
        },
        sync: {
          setAccessLevel(info) {
            syncAccessLevels.push(info.accessLevel);
            return Promise.resolve();
          }
        }
      },
      tabs: {
        update(tabId, info, cb) {
          updated.push({ tabId, url: info.url });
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
      identity: {
        launchWebAuthFlow(details, cb) {
          authFlows.push(details);
          cb('https://test.chromiumapp.org/#id_token=abc');
        }
      }
    },
    importScripts(...paths) {
      for (const relativePath of paths) {
        const filePath = relativePath.replace(/^\.\.\//, '');
        vm.runInContext(fs.readFileSync(filePath, 'utf8'), context);
      }
    }
  };

  vm.createContext(context);
  vm.runInContext(fs.readFileSync('background/background.js', 'utf8'), context);

  return { context, listeners, createdUrls, updated, accessLevels, syncAccessLevels, authFlows };
}

// The new tab page: it has a tab and an extension url.
const PAGE_SENDER = { id: 'test', tab: { id: 2 }, url: 'chrome-extension://test/tab/index.html' };
// A content script has the extension id, a tab and the web page's url.
const CONTENT_SENDER = { id: 'test', tab: { id: 3 }, frameId: 0, url: 'https://x.com/' };

function ask(test, request, sender) {
  return new Promise(function (resolve) {
    const result = test.listeners.runtimeMessage[0](request, sender, resolve);
    if (result !== true) resolve(undefined);
  });
}

(async function run() {
  const test = createContext();
  const listener = test.listeners.runtimeMessage[0];
  assert('storage.local is limited to trusted contexts at startup', test.accessLevels.length === 1 && test.accessLevels[0] === 'TRUSTED_CONTEXTS');
  assert('storage.sync is limited to trusted contexts at startup', test.syncAccessLevels.length === 1 && test.syncAccessLevels[0] === 'TRUSTED_CONTEXTS');
  assert('the service worker registers one message listener', !!listener && test.listeners.runtimeMessage.length === 1);

  const openResponse = await new Promise(function (resolve) {
    listener({
      type: test.context.ITEM_FAVICON_OPEN_NEW_TAB_MESSAGE,
      itemId: 'shortcut-a',
      kind: 'shortcut',
      url: 'https://almasum.dev/'
    }, PAGE_SENDER, resolve);
  });
  assert('opening a saved item in a new tab works', openResponse && openResponse.ok === true && openResponse.tabId === 91);
  assert('the new tab gets the requested URL', test.createdUrls.length === 1 && test.createdUrls[0] === 'https://almasum.dev/');

  const unsafeResponse = await new Promise(function (resolve) {
    listener({
      type: test.context.ITEM_FAVICON_OPEN_NEW_TAB_MESSAGE,
      itemId: 'shortcut-a',
      kind: 'shortcut',
      url: 'javascript:alert(1)'
    }, PAGE_SENDER, resolve);
  });
  assert('unsafe navigation URLs are rejected', unsafeResponse && unsafeResponse.ok === false && test.createdUrls.length === 1);

  const foreignResult = listener({
    type: test.context.ITEM_FAVICON_OPEN_NEW_TAB_MESSAGE,
    itemId: 'shortcut-a',
    kind: 'shortcut',
    url: 'https://almasum.dev/'
  }, { id: 'other' }, function () { throw new Error('should not respond'); });
  assert('messages from other senders are ignored', foreignResult === undefined && test.createdUrls.length === 1);

  // A content script (or any sender with a web page url) cannot use the extension-page handlers.
  const sharedBefore = test.createdUrls.length;
  const itemRequest = { itemId: 'shortcut-a', kind: 'shortcut', url: 'https://almasum.dev/' };
  let refused = await ask(test, Object.assign({ type: test.context.ITEM_FAVICON_OPEN_CURRENT_TAB_MESSAGE }, itemRequest), CONTENT_SENDER);
  assert('a content script cannot open a saved item in its own tab', refused && refused.ok === false && test.updated.length === 0);
  refused = await ask(test, Object.assign({ type: test.context.ITEM_FAVICON_OPEN_NEW_TAB_MESSAGE }, itemRequest), CONTENT_SENDER);
  assert('a content script cannot open a saved item in a new tab', refused && refused.ok === false && test.createdUrls.length === sharedBefore);
  refused = await ask(test, { type: 'GET_AUTH_TOKEN', interactive: true }, CONTENT_SENDER);
  assert('a content script cannot start the sign-in flow', refused && refused.error === 'Not allowed' && test.authFlows.length === 0);
  refused = await ask(test, { type: 'CLEAR_AUTH_TOKEN' }, CONTENT_SENDER);
  assert('a content script cannot clear the sign-in', refused && refused.error === 'Not allowed');
  refused = await ask(test, { type: 'GET_AUTH_TOKEN', interactive: true }, { id: 'test', tab: { id: 3 } });
  assert('a sender with no url and no origin is refused', refused && refused.error === 'Not allowed' && test.authFlows.length === 0);
  refused = await ask(test, { type: 'GET_AUTH_TOKEN', interactive: true }, { id: 'test', url: 'https://chrome-extension-test.example/tab/index.html' });
  assert('a web page whose url only looks like the extension is refused', refused && refused.error === 'Not allowed' && test.authFlows.length === 0);

  // The origin alone is enough (a sender url can be missing), and the real pages still work.
  let signedIn = await ask(test, { type: 'GET_AUTH_TOKEN', interactive: true }, { id: 'test', origin: 'chrome-extension://test' });
  assert('an extension origin may sign in', signedIn && signedIn.idToken === 'abc' && test.authFlows.length === 1);
  // When the browser gives an origin, it decides: a wrong origin is refused even if the url looks right.
  const flowsBeforeOrigin = test.authFlows.length;
  refused = await ask(test, { type: 'GET_AUTH_TOKEN', interactive: true }, { id: 'test', origin: 'https://x.com', url: 'chrome-extension://test/tab/index.html' });
  assert('a wrong origin is refused even when the url looks like the extension', refused && refused.error === 'Not allowed' && test.authFlows.length === flowsBeforeOrigin);
  refused = await ask(test, Object.assign({ type: test.context.ITEM_FAVICON_OPEN_NEW_TAB_MESSAGE }, itemRequest), { id: 'test', tab: { id: 3 }, origin: 'https://x.com', url: 'chrome-extension://test/tab/index.html' });
  assert('a wrong origin cannot open a saved item either', refused && refused.ok === false && test.createdUrls.length === sharedBefore);
  refused = await ask(test, { type: 'GET_AUTH_TOKEN', interactive: true }, { id: 'test', origin: 'null', url: 'chrome-extension://test/tab/index.html' });
  assert('an opaque origin is refused too', refused && refused.error === 'Not allowed' && test.authFlows.length === flowsBeforeOrigin);
  // With no origin the url decides.
  signedIn = await ask(test, { type: 'GET_AUTH_TOKEN', interactive: true }, { id: 'test', url: 'chrome-extension://test/tab/index.html' });
  assert('with no origin the extension url is enough', signedIn && signedIn.idToken === 'abc' && test.authFlows.length === flowsBeforeOrigin + 1);
  refused = await ask(test, { type: 'GET_AUTH_TOKEN', interactive: true }, { id: 'test', url: 'https://x.com/chrome-extension://test/' });
  assert('with no origin a web url is still refused', refused && refused.error === 'Not allowed' && test.authFlows.length === flowsBeforeOrigin + 1);
  signedIn = await ask(test, { type: 'GET_AUTH_TOKEN', interactive: true }, PAGE_SENDER);
  assert('the new tab page may sign in', signedIn && signedIn.idToken === 'abc' && test.authFlows.length === 3);
  signedIn = await ask(test, { type: 'GET_AUTH_TOKEN', interactive: true }, { id: 'test', url: 'chrome-extension://test/panel/index.html' });
  assert('the side panel may sign in', signedIn && signedIn.idToken === 'abc' && test.authFlows.length === 4);
  const cleared = await ask(test, { type: 'CLEAR_AUTH_TOKEN' }, PAGE_SENDER);
  assert('the new tab page may clear the sign-in', cleared && cleared.done === true);
  const current = await ask(test, Object.assign({ type: test.context.ITEM_FAVICON_OPEN_CURRENT_TAB_MESSAGE }, itemRequest), PAGE_SENDER);
  assert('the new tab page opens a saved item in its own tab', current && current.ok === true && test.updated.length === 1 && test.updated[0].tabId === 2);
  const authBefore = test.authFlows.length;
  await ask(test, { type: 'GET_AUTH_TOKEN' }, CONTENT_SENDER);
  assert('launchWebAuthFlow is never called for a content script', test.authFlows.length === authBefore);

  assert('the service worker does not load favicon.js', typeof test.context.setFaviconWithFallback === 'undefined');
})().catch(function (error) {
  console.error('FAIL', error && error.message ? error.message : error);
  process.exit(1);
});
