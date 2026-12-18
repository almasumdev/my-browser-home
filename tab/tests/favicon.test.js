const fs = require('fs');
const vm = require('vm');

function assert(label, condition) {
  if (!condition) throw new Error(label);
  console.log('PASS ' + label);
}

// Real PNG magic bytes, as Chrome's _favicon answers with. Chrome sends no content-type header.
function png() { return [137, 80, 78, 71].concat(Array.prototype.slice.call(arguments)); }
const DEFAULT_BYTES = png(9, 9, 9, 9);

function createTest(opts) {
  opts = opts || {};
  const fetched = [];       // pageUrl of every request to Chrome's _favicon store
  const netFetched = [];    // { url, init } of every request to a site
  const netSites = {};      // url -> { type, body (string or Uint8Array), status, url }
  const netStats = { delivered: 0, cancelled: false, active: 0, maxActive: 0, delay: 0 };
  const parsed = [];        // text handed to DOMParser
  const blobs = {};
  const draws = [];
  let created = 0;
  let revoked = 0;
  let storageSetCalls = 0;
  const storageRemoved = [];
  const store = JSON.parse(JSON.stringify(opts.storage || {}));
  if (!Object.prototype.hasOwnProperty.call(store, '_itemFaviconStoreV2')) store._itemFaviconStoreV2 = { items: {} };
  const iconBytes = {};     // pageUrl -> array of bytes (a real icon); anything else answers the default
  let failAll = false;
  let headerType = null;    // content-type the stub answers with; null like real Chrome
  let chromeDelay = 0;      // ms before Chrome's _favicon store answers
  const images = [];
  const tabListeners = [];

  class FakeURL extends URL {
    static createObjectURL(blob) { created++; const url = 'blob:test/' + created; blobs[url] = blob; return url; }
    static revokeObjectURL() { revoked++; }
  }
  class FakeBlob {
    constructor(parts, opts2) { this.parts = parts; this.type = opts2 && opts2.type; }
  }
  function hasByte(blob, value) {
    return Array.prototype.indexOf.call(blob.parts[0], value) !== -1;
  }
  class FakeDOMParser {
    parseFromString(text) {
      parsed.push(text);
      const links = [];
      const re = /<link\b[^>]*>/gi;
      let m;
      while ((m = re.exec(text))) {
        const attrs = {};
        m[0].replace(/([a-zA-Z-]+)\s*=\s*"([^"]*)"/g, function (all, k, v) { attrs[k.toLowerCase()] = v; return all; });
        if (Object.prototype.hasOwnProperty.call(attrs, 'rel')) {
          links.push({ getAttribute(name) { return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null; } });
        }
      }
      return { querySelectorAll() { return links; } };
    }
  }
  class FakeImage {
    constructor() { this.naturalWidth = 0; this.naturalHeight = 0; this.onload = null; this.onerror = null; }
    set src(value) {
      const blob = blobs[value];
      const self = this;
      setTimeout(function () {
        if (!blob || hasByte(blob, 0xEE) || Buffer.from(blob.parts[0]).toString().indexOf('BAD') !== -1) self.onerror();
        else self.onload();
      }, 0);
    }
  }
  class FakeOffscreenCanvas {
    constructor(w, h) { this.w = w; this.h = h; this.source = null; }
    getContext() {
      const self = this;
      return { drawImage(source, dx, dy, dw, dh) { self.source = source; draws.push([dx, dy, dw, dh]); } };
    }
    async convertToBlob() {
      const out = this.source && this.source.big ? png.apply(null, new Array(30000).fill(1)) : png(5, 4, 3, 2, 1);
      return { arrayBuffer: async function () { return Uint8Array.from(out).buffer; } };
    }
  }

  function makeBody(bytes) {
    let pos = 0;
    let stopped = false;
    return {
      getReader() {
        return {
          read: async function () {
            if (pos >= bytes.length || stopped) return { done: true };
            const chunk = bytes.subarray(pos, pos + 4096);
            pos += chunk.length;
            netStats.delivered += chunk.length;
            return { done: false, value: chunk };
          },
          cancel: async function () { stopped = true; netStats.cancelled = true; }
        };
      },
      cancel: async function () { stopped = true; netStats.cancelled = true; }
    };
  }

  const context = {
    console, Date, JSON, String, Error, Array, Object, Promise, Map, Set, WeakMap, Uint8Array, Math, RegExp,
    setTimeout, clearTimeout, TextDecoder, AbortController, btoa, Buffer,
    URL: FakeURL,
    Blob: FakeBlob,
    DOMParser: FakeDOMParser,
    Image: FakeImage,
    OffscreenCanvas: FakeOffscreenCanvas,
    createImageBitmap: async function (blob) {
      if (hasByte(blob, 0xEE)) throw new Error('cannot decode');
      return { width: 16, height: 16, big: hasByte(blob, 0xDD), close() {} };
    },
    localStorage: { removeItem() {} },
    document: {
      hidden: false,
      visibilityState: 'visible',
      addEventListener() {},
      querySelectorAll() { return images.filter(function (img) { return img.dataset.favUrl !== undefined; }); }
    },
    fetch: async function (url, init) {
      if (String(url).indexOf('chrome-extension://') === 0) {
        const probe = new URL(url);
        const pageUrl = probe.searchParams.get('pageUrl');
        fetched.push(pageUrl);
        if (chromeDelay) await new Promise(function (resolve) { setTimeout(resolve, chromeDelay); });
        if (failAll) throw new Error('network down');
        const bytes = Object.prototype.hasOwnProperty.call(iconBytes, pageUrl) ? iconBytes[pageUrl] : DEFAULT_BYTES;
        return {
          ok: true,
          headers: { get(name) { return name.toLowerCase() === 'content-type' ? headerType : null; } },
          arrayBuffer: async function () { return Uint8Array.from(bytes).buffer; }
        };
      }
      netFetched.push({ url: String(url), init: init });
      netStats.active++;
      netStats.maxActive = Math.max(netStats.maxActive, netStats.active);
      try {
        if (netStats.delay) await new Promise(function (resolve) { setTimeout(resolve, netStats.delay); });
        const site = netSites[url];
        if (!site) throw new Error('unreachable');
        if (site.status && site.status !== 200) return { ok: false, status: site.status, headers: { get() { return null; } } };
        const bytes = typeof site.body === 'string' ? new Uint8Array(Buffer.from(site.body)) : site.body;
        return {
          ok: true,
          status: 200,
          url: site.url || String(url),
          headers: { get(name) { return name.toLowerCase() === 'content-type' ? site.type : null; } },
          body: makeBody(bytes)
        };
      } finally {
        netStats.active--;
      }
    },
    chrome: {
      runtime: { getURL(path) { return 'chrome-extension://test' + path; } },
      storage: {
        local: {
          get(key, cb) {
            const result = {};
            if (Object.prototype.hasOwnProperty.call(store, key)) result[key] = JSON.parse(JSON.stringify(store[key]));
            Promise.resolve().then(function () { cb(result); });
          },
          set(data, cb) {
            storageSetCalls++;
            Object.keys(data).forEach(function (k) { store[k] = JSON.parse(JSON.stringify(data[k])); });
            if (cb) cb();
          },
          remove(key) { storageRemoved.push(key); }
        }
      },
      tabs: { onUpdated: { addListener(fn) { tabListeners.push(fn); } } }
    }
  };
  vm.createContext(context);
  for (const file of ['tab/utils.js', 'tab/favicon-core.js', 'tab/favicon.js']) {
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
        add(name) { classes.add(name); },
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
    context, fetched, makeImg, iconBytes, tabListeners, storageRemoved, netFetched, netSites, netStats, parsed, store, draws,
    counts: function () { return { created: created, revoked: revoked, set: storageSetCalls }; },
    failAll: function (value) { failAll = value; },
    setHeaderType: function (value) { headerType = value; },
    setChromeDelay: function (value) { chromeDelay = value; }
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
  assert('a stale answer is not applied', img.src === t.context.FAVICON_BLANK);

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
  const letterSvg = decodeURIComponent(c.buildLetterFavicon('https://dev.example/', '', 'circle'));
  assert('the letter is centred by its cap height on an alphabetic baseline',
    /<text x="16" y="21\.95" text-anchor="middle"/.test(letterSvg) && letterSvg.indexOf('dominant-baseline') === -1 &&
    letterSvg.indexOf('font-size="17"') !== -1 && letterSvg.indexOf('font-weight="600"') !== -1);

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
  await settle();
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

  // ===== Network fallback =====
  const KEY = '_faviconNetCacheV1';
  const PNG_PREFIX = 'data:image/png;base64,';
  const DAY = 24 * 60 * 60 * 1000;
  const html = function (body) { return '<html><head>' + body + '</head><body></body></html>'; };
  const page = function (t, origin, body, extra) {
    t.netSites[origin + '/'] = Object.assign({ type: 'text/html; charset=utf-8', body: html(body) }, extra || {});
  };
  const image = function (t, url, bytes, type) {
    t.netSites[url] = { type: type || 'image/png', body: Uint8Array.from(bytes) };
  };
  const netUrls = function (t) { return t.netFetched.map(function (f) { return f.url; }); };
  const stored = function (t) { return t.store[KEY] || {}; };

  // 14. A site that declares an icon in its home page. Chrome has only its default.
  t = createTest();
  page(t, 'https://net.example', '<link rel="icon" href="/a.png">');
  image(t, 'https://net.example/a.png', png(1, 2, 3));
  src = await t.context.resolveFaviconSrc('https://net.example/deep/page');
  assert('a site icon comes back as a png data URL', src.indexOf(PNG_PREFIX) === 0);
  assert('the home page is read first, then the declared icon',
    JSON.stringify(netUrls(t)) === JSON.stringify(['https://net.example/', 'https://net.example/a.png']));
  assert('every network request omits credentials, follows redirects and skips the cache and has a timeout signal',
    t.netFetched.every(function (f) { return f.init.credentials === 'omit' && f.init.redirect === 'follow' && f.init.cache === 'no-store' && !!f.init.signal; }));
  assert('the icon is drawn into a 64x64 canvas keeping the aspect', JSON.stringify(t.draws[0]) === JSON.stringify([0, 0, 64, 64]));
  await t.context.flushFaviconNetCache();
  assert('the icon is stored per origin, not synced', stored(t)['https://net.example'].icon === src && stored(t)['https://net.example'].fail === false &&
    stored(t)['https://net.example'].icon.indexOf(PNG_PREFIX) === 0);
  assert('the second look uses the stored icon without the network', (await t.context.resolveFaviconSrc('https://net.example/other')) === src && t.netFetched.length === 2);
  let again = createTest({ storage: t.store });
  img = again.makeImg();
  again.context.setFaviconWithFallback(img, 'https://net.example/', { name: 'Net' });
  await settle();
  assert('the next page load shows the stored icon with no network', img.src === src && again.netFetched.length === 0 && !img.classList.contains('fav-letter'));

  // 15. Only /favicon.ico.
  t = createTest();
  page(t, 'https://ico.example', '<title>x</title>');
  image(t, 'https://ico.example/favicon.ico', [0, 0, 1, 0, 1, 0, 9, 9], 'image/x-icon');
  src = await t.context.resolveFaviconSrc('https://ico.example/');
  assert('a site with only /favicon.ico gives an icon', src.indexOf(PNG_PREFIX) === 0 &&
    JSON.stringify(netUrls(t)) === JSON.stringify(['https://ico.example/', 'https://ico.example/favicon.ico']));

  // 16. An SVG icon goes through an image element and still ends as a png.
  t = createTest();
  page(t, 'https://svg.example', '<link rel="icon" href="/i.svg">');
  t.netSites['https://svg.example/i.svg'] = { type: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>' };
  src = await t.context.resolveFaviconSrc('https://svg.example/');
  assert('an svg icon is stored as a png data URL', src.indexOf(PNG_PREFIX) === 0 && src.indexOf('svg') === -1);
  assert('the svg blob URL is released', t.counts().created === 1 && t.counts().revoked === 1);

  // 17. Candidate order and filtering; the final URL and not <base> decides where links point.
  t = createTest();
  page(t, 'https://order.example',
    '<base href="https://evil.example/">' +
    '<link rel="icon" href="/small.png" sizes="16x16">' +
    '<link rel="apple-touch-icon" href="/apple.png" sizes="180x180">' +
    '<link rel="shortcut icon" href="mid.png" sizes="48x48">' +
    '<link rel="mask-icon" href="/mask.svg">' +
    '<link rel="icon" href="javascript:alert(1)">' +
    '<link rel="icon" href="ftp://files.example/y.ico">' +
    '<link rel="icon" href="data:text/plain,hi">' +
    '<link rel="icon" href="/plain.ico">',
    { url: 'https://www.order.example/dir/' });
  src = await t.context.resolveFaviconSrc('https://order.example/');
  assert('nothing decodes, so the site gets no icon', src === '');
  assert('base tags are removed before parsing', t.parsed.length === 1 && t.parsed[0].indexOf('<base') === -1);
  assert('sized first, then apple, then the rest, then /favicon.ico, resolved against the final URL',
    JSON.stringify(netUrls(t)) === JSON.stringify([
      'https://order.example/',
      'https://www.order.example/dir/mid.png',
      'https://www.order.example/apple.png',
      'https://www.order.example/small.png',
      'https://www.order.example/plain.ico',
      'https://order.example/favicon.ico'
    ]));

  // 18. A site that gives nothing is remembered and not asked again, in this page and on the next load.
  t = createTest();
  src = await t.context.resolveFaviconSrc('https://gone.example/x');
  assert('everything failing gives no icon', src === '' && t.netFetched.length === 2);
  const failedCalls = t.netFetched.length;
  assert('the failure is not retried in the same page', (await t.context.resolveFaviconSrc('https://gone.example/y')) === '' && t.netFetched.length === failedCalls);
  await t.context.flushFaviconNetCache();
  assert('the failure is stored', stored(t)['https://gone.example'].fail === true && stored(t)['https://gone.example'].icon === '' &&
    stored(t)['https://gone.example'].at > 0);
  const failedStore = t.store;
  t = createTest({ storage: failedStore });
  img = t.makeImg();
  t.context.setFaviconWithFallback(img, 'https://gone.example/x', { name: 'Gone' });
  await settle();
  assert('the next page load does not retry and shows a letter', t.netFetched.length === 0 && isLetterSvg(img.src) && img.classList.contains('fav-letter'));

  // 19. Visiting the site clears the failure and the icon is looked for again.
  t.store[KEY]['https://keep.example'] = { icon: '', at: Date.now() - DAY, fail: true };
  const visitor = createTest({ storage: t.store });
  img = visitor.makeImg();
  visitor.context.setFaviconWithFallback(img, 'https://gone.example/x', { name: 'Gone' });
  await settle();
  assert('still failed before the visit', visitor.netFetched.length === 0 && isLetterSvg(img.src));
  page(visitor, 'https://gone.example', '<link rel="icon" href="/now.png">');
  image(visitor, 'https://gone.example/now.png', png(8, 8));
  visitor.tabListeners[0](1, { status: 'complete' }, { url: 'https://keep.example/p', incognito: true });
  visitor.tabListeners[0](2, { status: 'complete' }, { url: 'https://gone.example/p', incognito: false });
  await new Promise(function (resolve) { setTimeout(resolve, 1500); });
  assert('a visit to the origin clears the failure and tries again', visitor.netFetched.length > 0 && img.src.indexOf(PNG_PREFIX) === 0 &&
    !visitor.context.faviconNetCache['https://gone.example'].fail);
  assert('an incognito visit does not clear anything', visitor.context.faviconNetCache['https://keep.example'].fail === true);
  await visitor.context.flushFaviconNetCache();
  assert('the cleared failure is replaced in storage', stored(visitor)['https://gone.example'].fail === false && stored(visitor)['https://keep.example'].fail === true);

  // 20. Chrome's own icon wins, the stored icon is used when Chrome has the default.
  t = createTest({ storage: { [KEY]: { 'https://both.example': { icon: PNG_PREFIX + 'AAAA', at: Date.now(), fail: false } } } });
  t.iconBytes['https://both.example/'] = png(1, 2, 3);
  src = await t.context.resolveFaviconSrc('https://both.example/');
  assert('a real Chrome icon wins over the stored one', src.indexOf('blob:') === 0 && t.netFetched.length === 0);
  t = createTest({ storage: { [KEY]: { 'https://both.example': { icon: PNG_PREFIX + 'AAAA', at: Date.now(), fail: false } } } });
  src = await t.context.resolveFaviconSrc('https://both.example/');
  assert('the stored icon is used when Chrome has the default', src === PNG_PREFIX + 'AAAA' && t.netFetched.length === 0);
  t.iconBytes['https://both.example/'] = png(7, 7);
  await t.context.refreshRenderedFavicons(['https://both.example']);
  assert('Chrome icon wins as soon as the user has visited', (await t.context.resolveFaviconSrc('https://both.example/')).indexOf('blob:') === 0);

  // 21. Failures expire after 14 days. Icons refresh at most once per 7 days, after showing the stored one.
  const seedOne = function (entry) { return { [KEY]: { 'https://age.example': entry } }; };
  t = createTest({ storage: seedOne({ icon: '', at: Date.now() - 15 * DAY, fail: true }) });
  await t.context.resolveFaviconSrc('https://age.example/');
  assert('a failure older than 14 days is tried again', t.netFetched.length > 0);
  t = createTest({ storage: seedOne({ icon: '', at: Date.now() - 13 * DAY, fail: true }) });
  await t.context.resolveFaviconSrc('https://age.example/');
  assert('a failure younger than 14 days is not tried again', t.netFetched.length === 0);
  t = createTest({ storage: seedOne({ icon: PNG_PREFIX + 'AAAA', at: Date.now() - 2 * DAY, fail: false }) });
  assert('a fresh icon is not refreshed', (await t.context.resolveFaviconSrc('https://age.example/')) === PNG_PREFIX + 'AAAA' && t.netFetched.length === 0);
  t = createTest({ storage: seedOne({ icon: PNG_PREFIX + 'AAAA', at: Date.now() - 8 * DAY, fail: false }) });
  page(t, 'https://age.example', '<link rel="icon" href="/n.png">');
  image(t, 'https://age.example/n.png', png(1));
  assert('an old icon is shown at once', (await t.context.resolveFaviconSrc('https://age.example/')) === PNG_PREFIX + 'AAAA');
  await settle();
  assert('and is refreshed in the background', t.netFetched.length === 2 && t.context.faviconNetCache['https://age.example'].icon !== PNG_PREFIX + 'AAAA' &&
    Date.now() - t.context.faviconNetCache['https://age.example'].at < 5000);
  t = createTest({ storage: seedOne({ icon: PNG_PREFIX + 'AAAA', at: Date.now() - 8 * DAY, fail: false }) });
  await t.context.resolveFaviconSrc('https://age.example/');
  await settle();
  assert('a failed refresh keeps the icon and waits another week', t.context.faviconNetCache['https://age.example'].icon === PNG_PREFIX + 'AAAA' &&
    !t.context.faviconNetCache['https://age.example'].fail && Date.now() - t.context.faviconNetCache['https://age.example'].at < 5000);

  // 22. The map is capped at 300 origins, dropping the oldest.
  const seeded = {};
  for (let i = 0; i < 300; i++) seeded['https://seed' + i + '.example'] = { icon: '', at: Date.now() - 100000 + i, fail: true };
  t = createTest({ storage: { [KEY]: seeded } });
  page(t, 'https://newest.example', '<link rel="icon" href="/n.png">');
  image(t, 'https://newest.example/n.png', png(1));
  await t.context.resolveFaviconSrc('https://newest.example/');
  await t.context.flushFaviconNetCache();
  assert('the stored map keeps 300 origins', Object.keys(stored(t)).length === 300);
  assert('the newest is kept and the oldest dropped', !!stored(t)['https://newest.example'] && !stored(t)['https://seed0.example'] && !!stored(t)['https://seed1.example']);

  // 23. Limits and bad data.
  t = createTest();
  image(t, 'https://bad.example/favicon.ico', png(0xEE, 1));
  assert('an icon that does not decode is a failure', (await t.context.resolveFaviconSrc('https://bad.example/')) === '' && t.context.faviconNetCache['https://bad.example'].fail === true);
  t = createTest();
  image(t, 'https://big.example/favicon.ico', png(0xDD, 1));
  assert('a result over 24 KB is rejected', (await t.context.resolveFaviconSrc('https://big.example/')) === '');
  t = createTest();
  image(t, 'https://huge.example/favicon.ico', [137, 80, 78, 71].concat(new Array(300 * 1024).fill(1)));
  assert('an image over 256 KB is rejected', (await t.context.resolveFaviconSrc('https://huge.example/')) === '' && t.netStats.cancelled);
  t = createTest();
  t.netSites['https://json.example/'] = { type: 'application/json', body: '{"a":1}' };
  image(t, 'https://json.example/favicon.ico', png(1));
  src = await t.context.resolveFaviconSrc('https://json.example/');
  assert('a home page that is not html is not parsed, /favicon.ico is still tried', src.indexOf(PNG_PREFIX) === 0 && t.parsed.length === 0 && netUrls(t).length === 2);
  t = createTest();
  t.netSites['https://late.example/'] = { type: 'text/html', body: new Uint8Array(Buffer.concat([Buffer.alloc(600 * 1024, 32), Buffer.from('<link rel="icon" href="/late.png">')])) };
  image(t, 'https://late.example/late.png', png(1));
  src = await t.context.resolveFaviconSrc('https://late.example/');
  assert('the home page is read only up to 512 KB', src === '' && netUrls(t).indexOf('https://late.example/late.png') === -1 &&
    t.netStats.cancelled && t.netStats.delivered <= 512 * 1024 + 4096 && t.parsed[0].length <= 512 * 1024);
  t = createTest();
  page(t, 'https://dataicon.example', '<link rel="icon" href="data:image/png;base64,iVBORw0KGgo=">');
  t.netSites['data:image/png;base64,iVBORw0KGgo='] = { type: 'image/png', body: Uint8Array.from(png(1)) };
  src = await t.context.resolveFaviconSrc('https://dataicon.example/');
  assert('a data:image icon link is accepted', src.indexOf(PNG_PREFIX) === 0);

  // 24. One lookup per origin, at most three origins at once.
  t = createTest();
  t.netStats.delay = 20;
  const burst = [];
  for (let i = 0; i < 5; i++) burst.push(t.context.resolveFaviconSrc('https://same.example/page' + i));
  await Promise.all(burst);
  assert('pages of one origin share one lookup', netUrls(t).filter(function (u) { return u === 'https://same.example/'; }).length === 1);
  t = createTest();
  t.netStats.delay = 20;
  const many = [];
  for (let i = 0; i < 8; i++) many.push(t.context.resolveFaviconSrc('https://host' + i + '.example/'));
  await Promise.all(many);
  assert('at most three origins are looked up at once', t.netStats.maxActive > 1 && t.netStats.maxActive <= 3);

  // 25. Pages that are not http(s) never go to the network; offline is not remembered as a failure.
  t = createTest();
  assert('a file URL makes no network request', (await t.context.resolveFaviconSrc('file:///C:/a.html')) === '' && t.netFetched.length === 0);
  assert('a chrome URL makes no network request', (await t.context.resolveFaviconSrc('chrome://settings/')) === '' && t.netFetched.length === 0);
  t = createTest();
  t.context.navigator = { onLine: false };
  assert('offline gives no icon and no request', (await t.context.resolveFaviconSrc('https://offline.example/')) === '' && t.netFetched.length === 0);
  await t.context.flushFaviconNetCache();
  assert('offline is not stored as a failure', t.counts().set === 0 && !t.context.faviconNetCache['https://offline.example']);

  // ===== Loading state (shimmer) =====
  const sleep = function (ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); };

  // 26. The loading class is on while the answer is pending and off after it. No broken image: blank GIF, empty alt.
  t = createTest();
  t.setChromeDelay(60);
  t.iconBytes['https://load.example/'] = png(1, 2, 3);
  img = t.makeImg();
  t.context.setFaviconWithFallback(img, 'https://load.example/', { name: 'Load', shape: 'circle' });
  assert('loading class is on while pending', img.classList.contains('fav-loading') && !img.classList.contains('fav-letter'));
  assert('a pending image shows the blank GIF and an empty alt', img.src === t.context.FAVICON_BLANK && img.alt === '');
  assert('the shape is exposed for the CSS', img.dataset.favShape === 'circle');
  await sleep(250);
  assert('loading class is off once the icon is shown', !img.classList.contains('fav-loading') && img.src.indexOf('blob:') === 0 && img.classList.contains('fav-in'));

  // 27. A cached answer never shows the shimmer.
  const cachedImg = t.makeImg();
  t.context.setFaviconWithFallback(cachedImg, 'https://load.example/', { name: 'Load' });
  assert('a cached answer is drawn at once without the loading class', !cachedImg.classList.contains('fav-loading') &&
    cachedImg.src.indexOf('blob:') === 0 && !cachedImg.classList.contains('fav-in'));
  const everLoading = [];
  const watched = t.makeImg();
  const origAdd = watched.classList.add;
  watched.classList.add = function (name) { everLoading.push(name); origAdd(name); };
  t.context.setFaviconWithFallback(watched, 'https://load.example/', { name: 'Load' });
  assert('the loading class is never added for a cached answer', everLoading.indexOf('fav-loading') === -1);

  // 28. A letter shows only after Chrome has the default and the network gave nothing.
  t = createTest();
  t.netStats.delay = 150;
  img = t.makeImg();
  t.context.setFaviconWithFallback(img, 'https://noicon.example/', { name: 'No' });
  await sleep(100);
  assert('Chrome default and the site still being asked keeps the shimmer', img.classList.contains('fav-loading') && !isLetterSvg(img.src) &&
    t.netFetched.length > 0);
  await sleep(500);
  assert('after the network failure the letter shows and the shimmer is gone', isLetterSvg(img.src) && img.classList.contains('fav-letter') &&
    !img.classList.contains('fav-loading'));

  // 29. The one second switch to the letter is kept, and the network wait pushes it to 4 seconds in total.
  t = createTest();
  t.context.FAVICON_SHOW_FALLBACK_AFTER_MS = 100;
  t.context.FAVICON_NET_WAIT_MAX_MS = 700;
  t.netStats.delay = 500;
  page(t, 'https://slownet.example', '<link rel="icon" href="/s.png">');
  image(t, 'https://slownet.example/s.png', png(1, 2));
  img = t.makeImg();
  t.context.setFaviconWithFallback(img, 'https://slownet.example/', { name: 'Slow' });
  await sleep(300);
  assert('the shimmer outlasts the short timer while the site is asked', img.classList.contains('fav-loading') && !isLetterSvg(img.src));
  await sleep(600);
  assert('after the network wait ran out the letter shows', isLetterSvg(img.src) && !img.classList.contains('fav-loading'));
  await sleep(1200);
  assert('a network result that comes late is swapped in', img.src.indexOf(PNG_PREFIX) === 0 && !img.classList.contains('fav-letter'));

  // 30. A slow Chrome store: the letter switch still happens at the short timer, then the icon replaces it.
  t = createTest();
  t.context.FAVICON_SHOW_FALLBACK_AFTER_MS = 100;
  t.setChromeDelay(400);
  t.iconBytes['https://slowchrome.example/'] = png(4, 4, 4);
  img = t.makeImg();
  t.context.setFaviconWithFallback(img, 'https://slowchrome.example/', { name: 'Chrome' });
  await sleep(200);
  assert('a slow Chrome store shows the letter after the switch time', isLetterSvg(img.src) && !img.classList.contains('fav-loading'));
  await sleep(700);
  assert('the Chrome icon replaces the letter when it arrives', img.src.indexOf('blob:') === 0 && !img.classList.contains('fav-letter'));

  // 31. An image without a URL never shimmers.
  t = createTest();
  img = t.makeImg();
  t.context.setFaviconWithFallback(img, '', { name: 'Zed' });
  assert('an empty URL shows the fallback without the loading class', !img.classList.contains('fav-loading') && img.src !== '');

  console.log('All favicon tests passed');
})().catch(function (error) {
  console.error('FAIL', error && error.message ? error.message : error);
  process.exit(1);
});
