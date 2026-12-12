const fs = require('fs');
const vm = require('vm');

function assert(label, condition) {
  if (!condition) throw new Error(label);
  console.log('PASS ' + label);
}

// Real PNG magic bytes, as Chrome's _favicon answers with. Chrome sends no content-type header.
function png() { return [137, 80, 78, 71].concat(Array.prototype.slice.call(arguments)); }
const DEFAULT_BYTES = png(9, 9, 9, 9);

function createTest() {
  const fetched = [];
  let created = 0;
  let revoked = 0;
  let storageSetCalls = 0;
  const storageRemoved = [];
  const iconBytes = {};     // pageUrl -> array of bytes (a real icon); anything else answers the default
  let failAll = false;
  let headerType = null;    // content-type the stub answers with; null like real Chrome
  const images = [];
  const tabListeners = [];

  class FakeURL extends URL {
    static createObjectURL() { created++; return 'blob:test/' + created; }
    static revokeObjectURL() { revoked++; }
  }
  class FakeBlob {
    constructor(parts, opts) { this.parts = parts; this.type = opts && opts.type; }
  }

  const context = {
    console, Date, JSON, String, Error, Array, Object, Promise, Map, Set, WeakMap, Uint8Array, Math, RegExp,
    setTimeout, clearTimeout,
    URL: FakeURL,
    Blob: FakeBlob,
    localStorage: { removeItem() {} },
    document: {
      hidden: false,
      visibilityState: 'visible',
      addEventListener() {},
      querySelectorAll() { return images.filter(function (img) { return img.dataset.favUrl !== undefined; }); }
    },
    fetch: async function (probeUrl) {
      const probe = new URL(probeUrl);
      const pageUrl = probe.searchParams.get('pageUrl');
      fetched.push(pageUrl);
      if (failAll) throw new Error('network down');
      const bytes = Object.prototype.hasOwnProperty.call(iconBytes, pageUrl) ? iconBytes[pageUrl] : DEFAULT_BYTES;
      return {
        ok: true,
        headers: { get(name) { return name.toLowerCase() === 'content-type' ? headerType : null; } },
        arrayBuffer: async function () { return Uint8Array.from(bytes).buffer; }
      };
    },
    chrome: {
      runtime: { getURL(path) { return 'chrome-extension://test' + path; } },
      storage: {
        local: {
          get(key, cb) { cb({ _itemFaviconStoreV2: { items: {} } }); },
          set() { storageSetCalls++; },
          remove(key) { storageRemoved.push(key); }
        }
      },
      tabs: { onUpdated: { addListener(fn) { tabListeners.push(fn); } } }
    }
  };
  vm.createContext(context);
  for (const file of ['tab/utils.js', 'tab/favicon.js']) {
    vm.runInContext(fs.readFileSync(file, 'utf8'), context);
  }

  function makeImg() {
    const classes = new Set();
    const img = {
      dataset: {},
      src: '',
      attrs: {},
      classList: {
        toggle(name, on) { if (on) classes.add(name); else classes.delete(name); },
        remove(name) { classes.delete(name); },
        contains(name) { return classes.has(name); }
      },
      removeAttribute(name) { if (name === 'src') img.src = ''; },
      onerror: null
    };
    images.push(img);
    return img;
  }

  return {
    context, fetched, makeImg, iconBytes, tabListeners, storageRemoved,
    counts: function () { return { created: created, revoked: revoked, set: storageSetCalls }; },
    failAll: function (value) { failAll = value; },
    setHeaderType: function (value) { headerType = value; }
  };
}

function settle() {
  return new Promise(function (resolve) { setTimeout(resolve, 30); });
}

function isLetterSvg(src) {
  return typeof src === 'string' && src.indexOf('data:image/svg+xml,') === 0 && decodeURIComponent(src).indexOf('<text') !== -1;
}

(async function run() {
  // 1. Two concurrent calls for the same URL make one page fetch and one reference fetch.
  let t = createTest();
  t.iconBytes['https://github.com/a'] = png(1, 2, 3);
  const [p1, p2] = [t.context.resolveFaviconSrc('https://github.com/a'), t.context.resolveFaviconSrc('https://github.com/a')];
  const [s1, s2] = await Promise.all([p1, p2]);
  assert('same blob for concurrent calls', s1 === s2 && s1.indexOf('blob:') === 0);
  assert('one page fetch and one reference fetch', t.fetched.filter(function (u) { return u === 'https://github.com/a'; }).length === 1 &&
    t.fetched.filter(function (u) { return u === 'https://favicon-missing.invalid/'; }).length === 1 && t.fetched.length === 2);
  assert('the reference is fetched once, not per URL', (await t.context.resolveFaviconSrc('https://github.com/b'), t.fetched.filter(function (u) { return u === 'https://favicon-missing.invalid/'; }).length === 1));

  // 2. Two bookmarks with the same URL fetch once.
  t = createTest();
  t.iconBytes['https://example.org/x'] = png(4, 5, 6);
  const imgA = t.makeImg();
  const imgB = t.makeImg();
  t.context.setFaviconWithFallback(imgA, 'https://example.org/x#one', { name: 'One' });
  t.context.setFaviconWithFallback(imgB, 'https://example.org/x#two', { name: 'Two' });
  await settle();
  assert('both images show the same blob', imgA.src.indexOf('blob:') === 0 && imgA.src === imgB.src);
  assert('the same URL is fetched once', t.fetched.filter(function (u) { return u === 'https://example.org/x'; }).length === 1);

  // 3. Default bytes go to the root probe; default on both gives a letter avatar.
  t = createTest();
  t.iconBytes['https://site.example/'] = png(7, 7);
  let src = await t.context.resolveFaviconSrc('https://site.example/deep/page');
  assert('a default answer for the page falls back to the site root icon', src.indexOf('blob:') === 0 &&
    t.fetched.indexOf('https://site.example/deep/page') !== -1 && t.fetched.indexOf('https://site.example/') !== -1);
  t = createTest();
  src = await t.context.resolveFaviconSrc('https://nothing.example/p');
  assert('default on page and root resolves to empty', src === '' && t.fetched.indexOf('https://nothing.example/') !== -1);
  let img = t.makeImg();
  t.context.setFaviconWithFallback(img, 'https://nothing.example/p', { name: 'Nothing' });
  await settle();
  assert('no icon shows a letter avatar', isLetterSvg(img.src) && decodeURIComponent(img.src).indexOf('>N<') !== -1 && img.classList.contains('fav-letter'));

  // 4. A real icon shows as a blob and does not carry the letter class.
  t = createTest();
  t.iconBytes['https://real.example/'] = png(1, 1, 2, 3);
  img = t.makeImg();
  t.context.setFaviconWithFallback(img, 'https://real.example/', { name: 'Real', shape: 'circle' });
  await settle();
  assert('a real icon is a blob URL', img.src.indexOf('blob:') === 0 && !img.classList.contains('fav-letter'));

  // 5. Changing the image's URL before the answer arrives drops the old answer.
  t = createTest();
  t.iconBytes['https://slow.example/'] = png(3, 3, 3);
  img = t.makeImg();
  t.context.setFaviconWithFallback(img, 'https://slow.example/', { name: 'Slow' });
  img.dataset.favUrl = 'https://other.example/';
  await settle();
  assert('a stale answer is not applied', img.src === '');

  // 6. Letters and colours.
  t = createTest();
  const c = t.context;
  assert('www is skipped for the letter', c.faviconLetter('https://www.github.com/x', '') === 'G');
  const mail = decodeURIComponent(c.buildLetterFavicon('https://mail.google.com/', '', 'square'));
  const docs = decodeURIComponent(c.buildLetterFavicon('https://docs.google.com/', '', 'square'));
  assert('mail and docs on one domain share a colour', /fill="(#[0-9a-f]{6})"/.exec(mail)[1] === /fill="(#[0-9a-f]{6})"/.exec(docs)[1]);
  assert('a file URL uses the name', c.faviconLetter('file:///C:/a', 'Notes') === 'N');
  assert('a name starting with a symbol uses the first letter', c.faviconLetter('file:///C:/a', '<b') === 'B');
  assert('an IP address uses the name', c.faviconLetter('http://192.168.1.2/', 'Router') === 'R');
  assert('localhost uses the name', c.faviconLetter('http://localhost:3000/', 'dev') === 'D');
  assert('no letter and no name gives the globe', c.buildLetterFavicon('file:///C:/a', '', 'square') === c.FAVICON_GLOBE);
  assert('svg text is escaped', c.escapeFaviconSvgText('&<>"\'') === '&amp;&lt;&gt;&quot;&apos;');
  assert('a circle avatar is a circle', decodeURIComponent(c.buildLetterFavicon('https://a.com/', '', 'circle')).indexOf('<circle') !== -1);
  assert('a square avatar is a rect', decodeURIComponent(c.buildLetterFavicon('https://a.com/', '', 'square')).indexOf('<rect') !== -1);

  // 7. A refresh keeps the blob when the bytes are the same and makes a new one when they changed.
  t = createTest();
  t.iconBytes['https://github.com/'] = png(1, 2, 3);
  img = t.makeImg();
  t.context.setFaviconWithFallback(img, 'https://github.com/', { name: 'GitHub' });
  await settle();
  const first = img.src;
  assert('first load makes one blob', first.indexOf('blob:') === 0 && t.counts().created === 1);
  await t.context.refreshRenderedFavicons(['https://github.com']);
  assert('same bytes reuse the blob', img.src === first && t.counts().created === 1 && t.counts().revoked === 0);
  t.iconBytes['https://github.com/'] = png(9, 8, 7, 6);
  await t.context.refreshRenderedFavicons(['https://github.com']);
  assert('changed bytes make a new blob and free the old one', img.src !== first && img.src.indexOf('blob:') === 0 && t.counts().created === 2 && t.counts().revoked === 1);
  await t.context.refreshRenderedFavicons(['https://unrelated.example']);
  assert('another origin is left alone', t.counts().created === 2);

  // 8. A failing fetch loads the probe URL itself (the safety net), not a letter. The letter only
  // shows when that image fails to load too.
  t = createTest();
  t.failAll(true);
  img = t.makeImg();
  t.context.setFaviconWithFallback(img, 'https://down.example/', { name: 'Down' });
  await settle();
  assert('a network error loads the probe URL directly',
    img.src === t.context.buildFaviconProbeUrl('https://down.example/') && !isLetterSvg(img.src) && !img.classList.contains('fav-letter'));
  img.onerror();
  assert('the letter shows when the direct probe URL fails to load', isLetterSvg(img.src) && img.classList.contains('fav-letter'));

  // 11. Chrome sends no content-type: PNG bytes are recognised by sniffing.
  t = createTest();
  t.iconBytes['https://nohdr.example/'] = png(1, 2, 3);
  let got = await t.context.runFaviconFetch(t.context.buildFaviconProbeUrl('https://nohdr.example/'));
  assert('a null content-type with PNG bytes is a png', got && got.type === 'image/png' && got.bytes.length === 7);
  src = await t.context.resolveFaviconSrc('https://nohdr.example/');
  assert('a null content-type still gives a blob URL', src.indexOf('blob:') === 0);
  t.setHeaderType('text/html');
  got = await t.context.runFaviconFetch(t.context.buildFaviconProbeUrl('https://nohdr.example/'));
  assert('a non-image content-type falls back to the sniffed type', got && got.type === 'image/png');
  t.setHeaderType('image/webp; charset=x');
  got = await t.context.runFaviconFetch(t.context.buildFaviconProbeUrl('https://nohdr.example/'));
  assert('an image content-type header is used as given', got && got.type === 'image/webp');

  // 12. No content-type and unknown bytes is a failed fetch, which takes the safety net.
  t = createTest();
  t.iconBytes['https://unknown.example/'] = [1, 2, 3, 4, 5];
  got = await t.context.runFaviconFetch(t.context.buildFaviconProbeUrl('https://unknown.example/'));
  assert('unknown bytes without a content-type are rejected', got === null);
  img = t.makeImg();
  t.context.setFaviconWithFallback(img, 'https://unknown.example/', { name: 'Unknown' });
  await settle();
  assert('a rejected answer loads the probe URL directly', img.src === t.context.buildFaviconProbeUrl('https://unknown.example/'));
  assert('a rejected answer makes no blob', t.counts().created === 0 && t.counts().revoked === 0);

  // 13. The byte sniffer.
  t = createTest();
  const sniff = function (arr) { return t.context.sniffFaviconType(Uint8Array.from(arr)); };
  const text = function (str) { return Array.from(Buffer.from(str, 'utf8')); };
  assert('sniff png', sniff([0x89, 0x50, 0x4E, 0x47, 0, 0]) === 'image/png');
  assert('sniff jpeg', sniff([0xFF, 0xD8, 0xFF, 0xE0]) === 'image/jpeg');
  assert('sniff gif', sniff(text('GIF89a')) === 'image/gif');
  assert('sniff webp', sniff(text('RIFF').concat([1, 2, 3, 4], text('WEBPVP8 '))) === 'image/webp');
  assert('riff that is not webp is rejected', sniff(text('RIFF').concat([1, 2, 3, 4], text('WAVEfmt '))) === '');
  assert('sniff ico', sniff([0, 0, 1, 0, 1, 0]) === 'image/x-icon');
  assert('sniff svg', sniff(text('<svg xmlns="x"></svg>')) === 'image/svg+xml');
  assert('sniff xml with a BOM and spaces', sniff([0xEF, 0xBB, 0xBF].concat(text('  \n<?xml version="1.0"?>'))) === 'image/svg+xml');
  assert('sniff rejects html and empty', sniff(text('<html><body>')) === '' && sniff([]) === '' && sniff([1, 2, 3]) === '');

  // 9. Nothing is written to storage, and the old store is cleaned up.
  assert('chrome.storage.local.set is never called', t.counts().set === 0);
  assert('the legacy store is removed', t.storageRemoved.indexOf('_itemFaviconStoreV2') !== -1);

  // 10. A tab update refreshes the matching icons after the debounce.
  t = createTest();
  t.iconBytes['https://tabs.example/'] = png(5, 5, 5);
  img = t.makeImg();
  t.context.setFaviconWithFallback(img, 'https://tabs.example/', { name: 'Tabs' });
  await settle();
  const before = t.fetched.length;
  t.tabListeners[0](1, { favIconUrl: 'https://tabs.example/f.ico' }, { url: 'https://tabs.example/page', incognito: false });
  t.tabListeners[0](2, { favIconUrl: 'x' }, { url: 'https://tabs.example/page', incognito: true });
  t.tabListeners[0](3, { favIconUrl: 'x' }, { url: 'chrome://settings', incognito: false });
  await new Promise(function (resolve) { setTimeout(resolve, 1500); });
  assert('a tab event refreshes the icons of that origin once', t.fetched.length > before && t.fetched.filter(function (u) { return u === 'https://tabs.example/'; }).length === 2);

  console.log('All favicon tests passed');
})().catch(function (error) {
  console.error('FAIL', error && error.message ? error.message : error);
  process.exit(1);
});
