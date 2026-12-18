// First-paint background cache: when theme-boot.js uses the stored photo, and how theme-core.js builds and saves it.
// Run from the repo root: node tab/tests/theme-boot.test.js
const fs = require('fs');
const vm = require('vm');

function assert(label, condition) {
  if (!condition) throw new Error(label);
  console.log('PASS ' + label);
}

const URL_A = 'https://images.unsplash.com/photo-1506744038136-46273834b3fb?auto=format&fit=crop&w=1920&q=80';
const URL_B = 'https://images.unsplash.com/photo-1519125323398-675f0ddb6308?auto=format&fit=crop&w=1920&q=80';
const PHOTO = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAMCAgMCAgMD';

// ---- theme-boot.js ----

function fakeStorage(initial) {
  const data = Object.assign({}, initial);
  return {
    data,
    getItem: (k) => (k in data ? data[k] : null),
    setItem: (k, v) => { data[k] = String(v); },
    removeItem: (k) => { delete data[k]; }
  };
}

function runBoot(localStorage, bodyPresent) {
  const styles = [];
  const body = {
    attrs: {}, classes: new Set(), vars: {},
    setAttribute(k, v) { this.attrs[k] = v; },
    classList: { add: (c) => body.classes.add(c), remove: (c) => body.classes.delete(c) },
    style: { setProperty: (k, v) => { body.vars[k] = v; } }
  };
  let observerCb = null;
  const document = {
    body: bodyPresent ? body : null,
    head: { appendChild: (el) => styles.push(el) },
    documentElement: { appendChild: (el) => styles.push(el) },
    createElement: () => ({})
  };
  const window = {};
  const context = {
    document, window, localStorage, JSON, RegExp, String, Number, Object,
    MutationObserver: function (cb) { observerCb = cb; this.observe = () => {}; this.disconnect = () => {}; }
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync('tab/scripts/theme-boot.js', 'utf8'), context);
  return { styles, body, window, document, fire: () => { document.body = body; if (observerCb) observerCb(); } };
}

const TONES = { clock: 'dark', search: 'dark', grid: 'light', clockVeil: 0, gridVeil: 0.15, tile: 'light', tileA: 0.65 };
const good = JSON.stringify({ v: 1, url: URL_A, glass: 'light', brightness: 200, dataUrl: PHOTO, tones: TONES });

let r = runBoot(fakeStorage({ themeBoot: good, customBg: JSON.stringify(URL_A) }), false);
assert('matching entry paints the photo', r.styles.length === 1 && r.styles[0].textContent.indexOf(PHOTO) > 0);
assert('style targets the body only', r.styles[0].textContent.indexOf('html>body{') === 0);
assert('boot info is exposed for theme.js', r.window.themeBootApplied.url === URL_A && r.window.themeBootApplied.dataUrl === PHOTO);
assert('body glass waits for the body', r.body.attrs['data-glass'] === undefined);
r.fire();
assert('glass is set once the body exists', r.body.attrs['data-glass'] === 'light');
assert('cached tones set the ink of each area', r.body.attrs['data-clock-ink'] === 'dark' && r.body.attrs['data-search-ink'] === 'dark' && r.body.attrs['data-grid-ink'] === 'light');
assert('cached tones set the veils', r.body.vars['--clock-veil'] === '0' && r.body.vars['--grid-veil'] === '0.15');
assert('cached tones set the tile', r.body.attrs['data-tile'] === 'light' && r.body.vars['--tile-a'] === '0.65');
assert('the old text classes are gone', r.body.classes.size === 0);

r = runBoot(fakeStorage({ themeBoot: JSON.stringify({ v: 1, url: URL_A, glass: 'dark', brightness: 40, dataUrl: PHOTO }), customBg: JSON.stringify(URL_A) }), true);
assert('body already there is handled at once', r.body.attrs['data-glass'] === 'dark');
assert('no cached tones leaves the defaults, tiles in the page tone', r.body.attrs['data-clock-ink'] === undefined && r.body.attrs['data-tile'] === 'dark' && Object.keys(r.body.vars).length === 0);

for (const [label, tones] of [
  ['an unknown ink', Object.assign({}, TONES, { clock: 'blue' })],
  ['a veil over .55', Object.assign({}, TONES, { gridVeil: 0.9 })],
  ['a veil that is text', Object.assign({}, TONES, { clockVeil: '0;color:red' })]
]) {
  r = runBoot(fakeStorage({ themeBoot: JSON.stringify({ v: 1, url: URL_A, glass: 'dark', dataUrl: PHOTO, tones }), customBg: JSON.stringify(URL_A) }), true);
  assert('ignores tones with ' + label, r.body.attrs['data-glass'] === 'dark' && r.body.attrs['data-clock-ink'] === undefined);
}
r = runBoot(fakeStorage({ themeBoot: JSON.stringify({ v: 1, url: URL_A, glass: 'dark', dataUrl: PHOTO, tones: Object.assign({}, TONES, { tileA: 2 }) }), customBg: JSON.stringify(URL_A) }), true);
assert('a bad tile keeps the text tones', r.body.attrs['data-clock-ink'] === 'dark' && r.body.attrs['data-tile'] === 'dark' && r.body.vars['--tile-a'] === undefined);

// One tone for the page, from the photo (entry.glass): the tiles follow it; tile alpha from another tone is dropped.
r = runBoot(fakeStorage({ themeBoot: JSON.stringify({ v: 1, url: URL_A, glass: 'light', dataUrl: PHOTO, tones: Object.assign({}, TONES, { tile: 'dark', tileA: 0.5, barA: 0.7 }) }), customBg: JSON.stringify(URL_A) }), true);
assert('the bar and the tiles take the photo tone', r.body.attrs['data-glass'] === 'light' && r.body.attrs['data-tile'] === 'light');
assert('the page tone is exposed for readability.js', r.window.themeBootApplied.tone === 'light' && r.window.themeBootApplied.glass === 'light');
assert('alphas measured for the other tone are not used', r.body.vars['--tile-a'] === undefined && r.body.vars['--bar-a-dark'] === undefined && r.body.attrs['data-clock-ink'] === 'dark');
r = runBoot(fakeStorage({ themeBoot: JSON.stringify({ v: 1, url: URL_A, glass: 'dark', dataUrl: PHOTO, tones: Object.assign({}, TONES, { tile: 'dark', tileA: 0.5, barA: 0.7 }) }), customBg: JSON.stringify(URL_A) }), true);
assert('a stronger bar alpha for the same tone is painted at once', r.body.vars['--bar-a-dark'] === '0.7' && r.body.vars['--tile-a'] === '0.5');

r = runBoot(fakeStorage({ themeBoot: good, customBg: JSON.stringify(URL_B) }), false);
assert('entry for another theme is ignored', r.styles.length === 0 && !r.window.themeBootApplied);

r = runBoot(fakeStorage({ themeBoot: good, customBg: 'null' }), false);
assert('cleared background ignores the entry', r.styles.length === 0);

r = runBoot(fakeStorage({ themeBoot: good }), false);
assert('no customBg mirror still uses the entry', r.styles.length === 1);

r = runBoot(fakeStorage({}), false);
assert('empty cache does nothing', r.styles.length === 0);

for (const [label, raw] of [
  ['bad json', '{nope'],
  ['wrong version', JSON.stringify({ v: 2, url: URL_A, glass: 'dark', dataUrl: PHOTO })],
  ['bad glass', JSON.stringify({ v: 1, url: URL_A, glass: 'blue', dataUrl: PHOTO })],
  ['non-image data url', JSON.stringify({ v: 1, url: URL_A, glass: 'dark', dataUrl: 'https://evil.example/x.jpg' })],
  ['quote in data url', JSON.stringify({ v: 1, url: URL_A, glass: 'dark', dataUrl: 'data:image/jpeg;base64,AAAA");}body{display:none' })]
]) {
  r = runBoot(fakeStorage({ themeBoot: raw, customBg: JSON.stringify(URL_A) }), false);
  assert('rejects ' + label, r.styles.length === 0);
}

const throwing = { getItem() { throw new Error('denied'); } };
r = runBoot(throwing, false);
assert('unreadable localStorage is quiet', r.styles.length === 0);

// ---- theme-core.js: building and saving the entry ----

function makeCore(opts) {
  const ls = fakeStorage({});
  if (opts.quota) ls.setItem = () => { throw new Error('QuotaExceededError'); };
  const draws = [];
  const document = {
    createElement: () => {
      const canvas = {
        width: 0, height: 0,
        // The 64 x 40 photo analysis (the page tone) is not a first-paint draw.
        getContext: () => ({ drawImage: () => { if (canvas.width !== 64 || canvas.height !== 40) draws.push([canvas.width, canvas.height]); },
          getImageData: opts.pixels ? () => ({ data: opts.pixels }) : undefined }),
        toDataURL: (type, q) => 'data:image/jpeg;base64,' + 'A'.repeat(opts.encoded(canvas.width, q))
      };
      return canvas;
    }
  };
  function Image() {
    const self = this;
    this.naturalWidth = opts.width; this.naturalHeight = opts.height;
    Object.defineProperty(this, 'src', { set() { setTimeout(() => self.onload && self.onload(), 0); } });
  }
  const context = {
    document, Image, localStorage: ls, console, JSON, Math, Object, Promise, Array, Number, String, URL, RegExp, Error,
    setTimeout, clearTimeout
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync('tab/favicon-core.js', 'utf8'), context);
  vm.runInContext(fs.readFileSync('tab/theme-core.js', 'utf8'), context);
  return { context, ls, draws };
}

(async () => {
  const small = 'data:image/jpeg;base64,' + 'A'.repeat(400000);
  let c = makeCore({ width: 1920, height: 1080, encoded: () => 1 });
  vm.runInContext('cachedTheme = { url: ' + JSON.stringify(URL_A) + ', dataUrl: ' + JSON.stringify(small) + ', brightness: 90, glass: "dark" };', c.context);
  assert('small photo is saved', (await c.context.writeThemeBootCache(URL_A)) === true);
  let saved = JSON.parse(c.ls.data.themeBoot);
  assert('small photo is kept as is (no re-encode)', saved.dataUrl === small && c.draws.length === 0);
  assert('entry carries url, glass and brightness', saved.url === URL_A && saved.glass === 'dark' && saved.brightness === 90 && saved.v === 1);

  c.ls.data.themeBoot = JSON.stringify(Object.assign({}, saved, { dataUrl: 'data:image/jpeg;base64,AAAA' }));
  await c.context.writeThemeBootCache(URL_A);
  assert('same theme and glass is not rebuilt', JSON.parse(c.ls.data.themeBoot).dataUrl === 'data:image/jpeg;base64,AAAA');

  assert('theme that is not in themeCache is not saved', (await c.context.writeThemeBootCache(URL_B)) === false);

  const huge = 'data:image/jpeg;base64,' + 'A'.repeat(3000000);
  c = makeCore({ width: 3840, height: 2160, encoded: (w, q) => (w > 2000 ? 2000000 : 900000) });
  vm.runInContext('cachedTheme = { url: ' + JSON.stringify(URL_A) + ', dataUrl: ' + JSON.stringify(huge) + ', glass: "light" };', c.context);
  assert('big photo is saved', (await c.context.writeThemeBootCache(URL_A)) === true);
  saved = JSON.parse(c.ls.data.themeBoot);
  assert('big photo is re-drawn smaller until it fits', saved.dataUrl.length <= 1500000 && saved.dataUrl !== huge);
  assert('first tries are 2560 wide, then smaller', c.draws[0][0] === 2560 && c.draws[c.draws.length - 1][0] < 2560);
  assert('glass is kept', saved.glass === 'light' && saved.brightness === undefined);

  c = makeCore({ width: 3840, height: 2160, encoded: () => 5000000 });
  vm.runInContext('cachedTheme = { url: ' + JSON.stringify(URL_A) + ', dataUrl: ' + JSON.stringify(huge) + ', glass: "dark" };', c.context);
  assert('nothing fits: no entry and no error', (await c.context.writeThemeBootCache(URL_A)) === false && c.ls.data.themeBoot === undefined);

  c = makeCore({ width: 1920, height: 1080, encoded: () => 1, quota: true });
  c.ls.data.themeBoot = good;
  vm.runInContext('cachedTheme = { url: ' + JSON.stringify(URL_B) + ', dataUrl: ' + JSON.stringify(small) + ', glass: "dark" };', c.context);
  assert('quota error is quiet', (await c.context.writeThemeBootCache(URL_B)) === false);
  assert('quota error drops the stale entry', c.ls.data.themeBoot === undefined);

  c = makeCore({ width: 1920, height: 1080, encoded: () => 1 });
  c.ls.data.themeBoot = good;
  c.context.clearThemeBootCache();
  assert('clearThemeBootCache removes the entry', c.ls.data.themeBoot === undefined);

  // Measured tones ride along in the entry.
  c = makeCore({ width: 1920, height: 1080, encoded: () => 1 });
  vm.runInContext('cachedTheme = { url: ' + JSON.stringify(URL_A) + ', dataUrl: ' + JSON.stringify(small) + ', glass: "dark" };', c.context);
  assert('tones before the entry exists are kept in memory', c.context.rememberThemeTones(URL_A, TONES) === false);
  await c.context.writeThemeBootCache(URL_A);
  assert('a new entry carries the measured tones', JSON.stringify(JSON.parse(c.ls.data.themeBoot).tones) === JSON.stringify(TONES));
  const dark = Object.assign({}, TONES, { clock: 'light', clockVeil: 0.35 });
  assert('new tones patch the entry', c.context.rememberThemeTones(URL_A, dark) === true && JSON.parse(c.ls.data.themeBoot).tones.clockVeil === 0.35);
  assert('the photo is untouched by a tone patch', JSON.parse(c.ls.data.themeBoot).dataUrl === small);
  assert('tones for another photo do not touch the entry', c.context.rememberThemeTones(URL_B, TONES) === false && JSON.parse(c.ls.data.themeBoot).tones.clock === 'light');
  assert('bad tones are refused', c.context.rememberThemeTones(URL_A, { clock: 'light' }) === false);
  assert('sanitize drops a bad tile only', JSON.stringify(c.context.sanitizeReadableTones(Object.assign({}, TONES, { tile: 'x' }))) ===
    JSON.stringify({ clock: 'dark', search: 'dark', grid: 'light', clockVeil: 0, gridVeil: 0.15 }));

  // One page tone, from the photo alone, for the new tab and the side panel.
  c = makeCore({ width: 1920, height: 1080, encoded: () => 1 });
  const V = c.context.PHOTO_TONE_VERSION;
  const entryA = { url: URL_A, dataUrl: small, glass: 'light', tone: 'dark', toneV: V };
  assert('no photo is dark', c.context.getThemeTone(null) === 'dark');
  assert('the photo tone wins over the old top-band glass', c.context.getThemeTone(entryA) === 'dark');
  assert('an entry without a tone falls back to its glass for the moment', c.context.getThemeTone({ url: URL_B, glass: 'light' }) === 'light');
  assert('a tone from an older rule is dropped', c.context.sanitizeThemeCacheEntry(Object.assign({}, entryA, { toneV: 1 })).tone === undefined &&
    c.context.sanitizeThemeCacheEntry(entryA).tone === 'dark' && c.context.sanitizeThemeCacheEntry(Object.assign({}, entryA, { tone: 'x' })).tone === undefined);
  assert('measured tiles never change the page tone', (c.context.rememberThemeTones(URL_A, Object.assign({}, TONES, { tile: 'light' })), c.context.getThemeTone(entryA) === 'dark'));
  vm.runInContext('cachedTheme = ' + JSON.stringify(entryA) + ';', c.context);
  await c.context.writeThemeBootCache(URL_A);
  assert('the first-paint glass is the photo tone', JSON.parse(c.ls.data.themeBoot).glass === 'dark');

  // The new tab and the side panel: two pages, the same saved photo, the same function.
  const W = 64, H = 40, px = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) px.set(y < 4 ? [210, 220, 235, 255] : [40 + x, 45, 50 + y, 255], (y * W + x) * 4);
  const pages = ['tab', 'panel'].map(() => makeCore({ width: 1920, height: 1080, encoded: () => 1, pixels: px }));
  const old = { url: URL_B, dataUrl: small, glass: 'light', brightness: 120 };
  const tones = [];
  for (const pg of pages) {
    vm.runInContext('cachedTheme = ' + JSON.stringify(old) + ';', pg.context);
    await pg.context.ensureThemeTone(pg.context.cachedTheme);
    tones.push(pg.context.getThemeTone(old));
  }
  const direct = pages[0].context.photoPageTone(px, W, H).tone;
  assert('the new tab and the panel get the same tone for the same photo', tones[0] === tones[1] && tones[0] === direct);
  assert('that tone is saved with the entry, so later reads agree too', pages[0].context.cachedTheme.tone === direct && pages[0].context.cachedTheme.toneV === V);

  console.log('All theme boot tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
