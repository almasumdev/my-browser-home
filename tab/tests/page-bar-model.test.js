// The model the bar on web pages sees, and the shared page bar logic.
// Run from the repo root: node tab/tests/page-bar-model.test.js
const fs = require('fs');
const vm = require('vm');

function assert(label, condition) {
  if (!condition) throw new Error(label);
  console.log('PASS ' + label);
}

const context = { console, Date, JSON, String, URL, Error, Array, Object, Promise, Math, Number, setTimeout, clearTimeout, btoa: function (v) { return Buffer.from(v, 'binary').toString('base64'); } };
vm.createContext(context);
for (const file of ['tab/utils.js', 'tab/sync-auth.js', 'tab/bookmarks-store.js', 'tab/favicon-core.js', 'tab/page-bar-model.js', 'content/page-bar-core.js']) {
  vm.runInContext(fs.readFileSync(file, 'utf8'), context);
}

// Objects made inside the vm have another Array prototype, so compare through JSON.
function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

function bm(id, name, url, folderId, orderKey) {
  return { id, name, url, folderId: folderId || null, orderKey, updatedAt: 1700000000000 + orderKey };
}
function folder(id, name, parentId, orderKey) {
  return { id, name, parentId: parentId || null, orderKey, updatedAt: 1700000000000 + orderKey };
}

const raw = {
  folders: [folder('f2', 'Work', null, 2000), folder('f1', 'News', null, 1000), folder('f3', 'Deep', 'f1', 1000)],
  bookmarks: [
    bm('b3', 'Third', 'https://third.example/c', null, 3000),
    bm('b1', '  First  ', 'https://www.first.example/a?x=1#top', null, 1000),
    bm('b2', 'Second', 'https://second.example/b', null, 2000),
    bm('b4', 'In news', 'https://news.example/', 'f1', 1000),
    bm('b5', 'In deep', 'https://deep.example/', 'f3', 1000),
    bm('bad', 'Bad', 'javascript:alert(1)', null, 500),
    bm('b6', 'In work', 'https://work.example/', 'f2', 1000)
  ],
  localLinks: { b2: 'https://local.example/override' }
};

const model = context.buildPageBarModel(raw);

assert('folders come out in bar order', same(model.folders.map(f => f.id), ['f1', 'f3', 'f2']));
assert('bookmarks come out in bar order and an unsafe one is dropped', same(model.bookmarks.map(b => b.id), ['b1', 'b4', 'b5', 'b6', 'b2', 'b3']));
assert('the model does not change the stored arrays', raw.bookmarks[0].id === 'b3' && raw.folders[0].id === 'f2');
assert('names are trimmed', model.bookmarks[0].name === 'First');
assert('a bookmark has only id, name, folderId and fallback', model.bookmarks.every(b => same(Object.keys(b).sort(), ['fallback', 'folderId', 'id', 'name'])));
assert('a folder counts its bookmarks and subfolders', model.folders[0].count === 2 && model.folders[1].count === 1 && model.folders[2].count === 1);
assert('folders keep their parent', model.folders[1].parentId === 'f1' && model.folders[0].parentId === null);
assert('a bookmark keeps its folder', model.bookmarks[1].folderId === 'f1' && model.bookmarks[0].folderId === null);
assert('every bookmark has a letter icon', model.bookmarks.every(b => b.fallback.indexOf('data:image/svg+xml,') === 0));

const text = JSON.stringify(model);
function keysOf(value, found) {
  if (Array.isArray(value)) value.forEach(v => keysOf(v, found));
  else if (value && typeof value === 'object') Object.keys(value).forEach(k => { found.push(k); keysOf(value[k], found); });
  return found;
}
const allKeys = keysOf(model, []);
assert('the model has no url key', allKeys.indexOf('url') === -1 && allKeys.indexOf('localUrl') === -1);
assert('the model has no host key', allKeys.indexOf('host') === -1);
assert('no host appears in the model, not even from a local link', text.indexOf('first.example') === -1 && text.indexOf('local.example') === -1 && text.indexOf('news.example') === -1);
assert('the model has no orderKey or updatedAt', allKeys.indexOf('orderKey') === -1 && allKeys.indexOf('updatedAt') === -1);
assert('the model never holds a full link', text.indexOf('https://') === -1 && text.indexOf('/override') === -1 && text.indexOf('x=1') === -1);
assert('javascript: never reaches the model', text.indexOf('javascript') === -1 && text.indexOf('alert') === -1);

const empty = context.buildPageBarModel(null);
assert('no data gives an empty model', same(empty, { folders: [], bookmarks: [] }));
const junk = context.buildPageBarModel({ bookmarks: [null, 5, { id: 'x' }, { url: 'https://a.example/' }], folders: [null, { id: 'f' }, 'x'], localLinks: 'no' });
assert('junk entries are skipped', junk.bookmarks.length === 0 && junk.folders.length === 0);
const named = context.buildPageBarModel({ bookmarks: [bm('n1', '   ', 'https://nameless.example/', null, 1), bm('n2', 'x'.repeat(300), 'https://long.example/', null, 2)] });
assert('an empty name falls back to the host and a long name is cut to 200', named.bookmarks[0].name === 'nameless.example' && named.bookmarks[1].name.length === 200);
const unsafeLocal = context.buildPageBarModel({ bookmarks: [bm('u1', 'U', 'https://ok.example/', null, 1)], localLinks: { u1: 'javascript:alert(1)' } });
assert('an unsafe local link drops the bookmark', unsafeLocal.bookmarks.length === 0);

const many = [];
for (let i = 0; i < 5100; i++) many.push(bm('m' + i, 'M' + i, 'https://m' + (i % 50) + '.example/' + i, null, i));
const manyFolders = [];
for (let i = 0; i < 1100; i++) manyFolders.push(folder('mf' + i, 'F' + i, null, i));
const capped = context.buildPageBarModel({ bookmarks: many, folders: manyFolders });
assert('at most 5000 bookmarks and 1000 folders', capped.bookmarks.length === 5000 && capped.folders.length === 1000);

// Opening
assert('a bookmark url is found by id', context.resolvePageBarBookmarkUrl('b1', raw) === 'https://www.first.example/a?x=1#top');
assert('the local link wins and keeps its hash', context.resolvePageBarBookmarkUrl('b2', raw) === 'https://local.example/override');
assert('an unknown id gives an empty string', context.resolvePageBarBookmarkUrl('nope', raw) === '');
assert('an unsafe link gives an empty string', context.resolvePageBarBookmarkUrl('bad', raw) === '');
// Two bookmarks with the same id: the bar shows the first sorted one with a safe link, and that is the one that opens.
const dupRaw = { bookmarks: [bm('d', 'Later', 'https://later.example/', null, 9000), bm('d', 'Earlier', 'https://earlier.example/', null, 1000), bm('d', 'Unsafe', 'javascript:alert(1)', null, 10)] };
const dupModel = context.buildPageBarModel(dupRaw);
assert('a repeated id shows the first sorted safe bookmark', dupModel.bookmarks.length === 1 && dupModel.bookmarks[0].name === 'Earlier');
assert('a repeated id opens the bookmark the bar shows, not the first one stored', context.resolvePageBarBookmarkUrl('d', dupRaw) === 'https://earlier.example/');
assert('resolving a repeated id does not reorder the stored list', dupRaw.bookmarks[0].name === 'Later');
assert('an id that is not a string gives an empty string', context.resolvePageBarBookmarkUrl(7, raw) === '' && context.resolvePageBarBookmarkUrl('', raw) === '');
assert('a folder opens its bookmarks first, then subfolders', same(context.pageBarFolderOpenList('f1', raw), ['https://news.example/', 'https://deep.example/']));
assert('an unknown folder opens nothing', same(context.pageBarFolderOpenList('nope', raw), []));
assert('a folder opens only safe links', same(context.pageBarFolderOpenList('f2', { folders: raw.folders, bookmarks: raw.bookmarks.concat([bm('bad2', 'B', 'data:text/html,hi', 'f2', 5000)]) }), ['https://work.example/']));
const bigFolder = [];
for (let i = 0; i < 150; i++) bigFolder.push(bm('o' + i, 'O' + i, 'https://o.example/' + i, 'f1', i));
const openList = context.pageBarFolderOpenList('f1', { folders: raw.folders, bookmarks: bigFolder });
assert('Open all is capped at 100 links', openList.length === 100 && openList[0] === 'https://o.example/0');
const loop = { folders: [folder('la', 'A', 'lb', 1), folder('lb', 'B', 'la', 2)], bookmarks: [bm('lx', 'X', 'https://loop.example/', 'lb', 1)] };
assert('a loop in the folder tree does not hang', same(context.pageBarFolderOpenList('la', loop), ['https://loop.example/']));

// Messages
assert('page bar message types are recognised', context.isPageBarMessageType('PAGE_BAR_GET_MODEL') && context.isPageBarMessageType('PAGE_BAR_OPEN') && context.isPageBarMessageType('PAGE_BAR_TURN_OFF'));
assert('push messages and other types are not requests', !context.isPageBarMessageType('PAGE_BAR_CHANGED') && !context.isPageBarMessageType('GET_AUTH_TOKEN') && !context.isPageBarMessageType(undefined));

// Settings
let s = context.pbSanitizeSettings(undefined);
assert('no settings give auto and no hidden sites', s.mode === 'auto' && s.hiddenSites.length === 0);
assert('modes auto, always and off are kept', ['auto', 'always', 'off'].every(m => context.pbSanitizeSettings({ mode: m }).mode === m));
assert('an unknown mode becomes auto', context.pbSanitizeSettings({ mode: 'sticky' }).mode === 'auto' && context.pbSanitizeSettings({ mode: 5 }).mode === 'auto');
s = context.pbSanitizeSettings({ mode: 'off', hiddenSites: ['  WWW.Example.COM ', 'example.com', 'a.org', '', '   ', 7, null, 'www.', { x: 1 }] });
assert('hidden sites are trimmed, lower case, without www. and without duplicates', same(s.hiddenSites, ['example.com', 'a.org']));
assert('hiddenSites that is not a list is ignored', context.pbSanitizeSettings({ hiddenSites: 'a.com' }).hiddenSites.length === 0);
s = context.pbSanitizeSettings({ hiddenSites: ['a'.repeat(253), 'b'.repeat(254)] });
assert('a site over 253 characters is dropped', s.hiddenSites.length === 1 && s.hiddenSites[0].length === 253);
const sites = [];
for (let i = 0; i < 600; i++) sites.push('site' + i + '.example');
s = context.pbSanitizeSettings({ hiddenSites: sites });
assert('at most 500 hidden sites', s.hiddenSites.length === 500 && s.hiddenSites[499] === 'site499.example');
assert('a clean result stays the same when sanitized again', same(context.pbSanitizeSettings(s), s));
s = context.pbSanitizeSettings({ hiddenSites: ['github.com'] });
assert('a hidden site is found', context.pbIsSiteHidden(s, 'github.com') === true);
assert('the site is matched without www. and case', context.pbIsSiteHidden(s, 'WWW.GitHub.com') === true);
assert('another site is not hidden', context.pbIsSiteHidden(s, 'gist.github.com') === false);
assert('an empty site or empty settings is never hidden', context.pbIsSiteHidden(s, '') === false && context.pbIsSiteHidden(null, 'github.com') === false && context.pbIsSiteHidden({}, 'github.com') === false);

// Clicks
function disp(button, ctrl, meta, shift) { return context.pbDisposition({ button, ctrlKey: ctrl, metaKey: meta, shiftKey: shift }); }
assert('a plain click opens in the current tab', disp(0, false, false, false) === 'current');
assert('Ctrl click opens a background tab', disp(0, true, false, false) === 'new-bg');
assert('Cmd click opens a background tab', disp(0, false, true, false) === 'new-bg');
assert('a middle click opens a background tab', disp(1, false, false, false) === 'new-bg');
assert('Ctrl+Shift opens a foreground tab', disp(0, true, false, true) === 'new-fg');
assert('Cmd+Shift opens a foreground tab', disp(0, false, true, true) === 'new-fg');
assert('Ctrl+Shift with the middle button opens a foreground tab', disp(1, true, false, true) === 'new-fg');
assert('Shift opens a new window', disp(0, false, false, true) === 'window');
assert('a right button click without keys is the current tab', disp(2, false, false, false) === 'current');
assert('a missing event is the current tab', context.pbDisposition(undefined) === 'current');

// Colours
function color(str) { const c = context.pbParseCssColor(str); return c && JSON.stringify([c.r, c.g, c.b, c.a]); }
assert('rgb with commas', color('rgb(10, 20, 30)') === '[10,20,30,1]');
assert('rgba with commas', color('rgba(10,20,30,0.5)') === '[10,20,30,0.5]');
assert('rgb with spaces', color('rgb(10 20 30)') === '[10,20,30,1]');
assert('rgb with spaces and a slash alpha', color('rgb(10 20 30 / 0.25)') === '[10,20,30,0.25]');
assert('rgba with a percent alpha', color('rgba(0, 0, 0, 50%)') === '[0,0,0,0.5]');
assert('transparent black', color('rgba(0, 0, 0, 0)') === '[0,0,0,0]');
assert('values are clamped', color('rgb(300, -5, 20)') === '[255,0,20,1]');
assert('decimals are accepted', color('rgb(10.5, 20.25, 30)') === '[10.5,20.25,30,1]');
assert('upper case and padding are accepted', color('  RGB( 1 , 2 , 3 )  ') === '[1,2,3,1]');
assert('names, hex and other functions are not parsed', context.pbParseCssColor('red') === null && context.pbParseCssColor('#fff') === null && context.pbParseCssColor('hsl(0, 0%, 0%)') === null && context.pbParseCssColor('color(srgb 1 1 1)') === null);
assert('bad input gives null', context.pbParseCssColor('') === null && context.pbParseCssColor(null) === null && context.pbParseCssColor('rgb(1, 2)') === null && context.pbParseCssColor('rgb(a, b, c)') === null && context.pbParseCssColor('rgb(1, 2, 3, 4, 5)') === null);
assert('white is light and black is dark', context.pbIsLight({ r: 255, g: 255, b: 255 }) === true && context.pbIsLight({ r: 0, g: 0, b: 0 }) === false);
assert('a dark page colour is dark', context.pbIsLight({ r: 20, g: 24, b: 32 }) === false);
assert('a light grey is light', context.pbIsLight({ r: 245, g: 245, b: 245 }) === true);
assert('green weighs more than blue', context.pbIsLight({ r: 0, g: 255, b: 0 }) === true && context.pbIsLight({ r: 0, g: 0, b: 255 }) === false);
assert('no colour is not light', context.pbIsLight(null) === false);

// Whether the bar may show
function show(overrides) {
  return context.pbShouldShow(Object.assign({ mode: 'auto', siteHidden: false, fullscreen: false, modal: false, width: 1200, height: 800, contentType: 'text/html' }, overrides));
}
assert('a normal page shows the bar', show({}) === true);
assert('always mode shows the bar', show({ mode: 'always' }) === true);
assert('off mode never shows it', show({ mode: 'off' }) === false);
assert('an unknown mode never shows it', show({ mode: 'x' }) === false);
assert('a hidden site never shows it', show({ siteHidden: true }) === false);
assert('fullscreen hides it', show({ fullscreen: true }) === false);
assert('a modal dialog hides it', show({ modal: true }) === false);
assert('480 wide still shows it, 479 does not', show({ width: 480 }) === true && show({ width: 479 }) === false);
assert('320 high still shows it, 319 does not', show({ height: 320 }) === true && show({ height: 319 }) === false);
assert('xhtml is allowed', show({ contentType: 'application/xhtml+xml' }) === true);
assert('a content type with a charset is allowed', show({ contentType: 'Text/HTML; charset=utf-8' }) === true);
assert('pdf, images and plain text are not', show({ contentType: 'application/pdf' }) === false && show({ contentType: 'image/png' }) === false && show({ contentType: 'text/plain' }) === false);
assert('a missing content type or size is not allowed', show({ contentType: undefined }) === false && show({ width: undefined }) === false && context.pbShouldShow(null) === false);
