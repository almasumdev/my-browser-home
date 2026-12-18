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
assert('no settings give always and no hidden sites', s.mode === 'always' && s.hiddenSites.length === 0);
assert('the modes are always and off', same(context.PAGE_BAR_MODES, ['always', 'off']));
assert('modes always and off are kept', ['always', 'off'].every(m => context.pbSanitizeSettings({ mode: m }).mode === m));
assert('the old mode auto (Top edge) becomes always', context.pbSanitizeSettings({ mode: 'auto', hiddenSites: ['a.org'] }).mode === 'always' && same(context.pbSanitizeSettings({ mode: 'auto', hiddenSites: ['a.org'] }).hiddenSites, ['a.org']));
assert('an unknown mode becomes always', context.pbSanitizeSettings({ mode: 'sticky' }).mode === 'always' && context.pbSanitizeSettings({ mode: 5 }).mode === 'always');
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

// Float and push sites
s = context.pbSanitizeSettings({ mode: 'always', hiddenSites: ['a.org'] });
assert('settings from an older version have no float or push sites', same(s.floatSites, []) && same(s.pushSites, []));
assert('no settings give empty float and push sites', same(context.pbSanitizeSettings(undefined), { mode: 'always', hiddenSites: [], floatSites: [], pushSites: [] }));
s = context.pbSanitizeSettings({ floatSites: ['  WWW.Docs.Example.COM ', 'docs.example.com', 'b.org', '', '   ', 7, null, 'www.', { x: 1 }], pushSites: ['c.org', 'C.org'] });
assert('float sites are trimmed, lower case, without www. and without duplicates', same(s.floatSites, ['docs.example.com', 'b.org']));
assert('push sites are cleaned the same way', same(s.pushSites, ['c.org']));
assert('floatSites that is not a list is ignored', context.pbSanitizeSettings({ floatSites: 'a.com', pushSites: { a: 1 } }).floatSites.length === 0 && context.pbSanitizeSettings({ pushSites: 5 }).pushSites.length === 0);
s = context.pbSanitizeSettings({ floatSites: ['a'.repeat(253), 'b'.repeat(254)], pushSites: ['c'.repeat(254)] });
assert('a float site over 253 characters is dropped', s.floatSites.length === 1 && s.floatSites[0].length === 253 && s.pushSites.length === 0);
s = context.pbSanitizeSettings({ floatSites: sites, pushSites: sites });
assert('at most 500 float sites', s.floatSites.length === 500 && s.floatSites[499] === 'site499.example');
assert('a host is never in both lists (float wins)', s.pushSites.length === 100 && s.pushSites[0] === 'site500.example' && s.pushSites.every(h => s.floatSites.indexOf(h) === -1));
s = context.pbSanitizeSettings({ floatSites: ['a.org', 'b.org'], pushSites: ['b.org', 'c.org'] });
assert('a host in both lists stays in floatSites only', same(s.floatSites, ['a.org', 'b.org']) && same(s.pushSites, ['c.org']));
assert('a clean result with float and push sites stays the same when sanitized again', same(context.pbSanitizeSettings(s), s));
s = context.pbSanitizeSettings({ hiddenSites: ['h.org'], floatSites: ['f.org'], pushSites: ['p.org'] });
assert('the hide list is not touched by the float and push lists', same(s.hiddenSites, ['h.org']));
assert('a float site gives float', context.pbSiteMode(s, 'f.org') === 'float' && context.pbSiteMode(s, 'WWW.F.org') === 'float');
assert('a push site gives push', context.pbSiteMode(s, 'p.org') === 'push');
assert('any other site gives auto', context.pbSiteMode(s, 'other.org') === 'auto' && context.pbSiteMode(s, 'sub.f.org') === 'auto');
assert('an empty site or empty settings gives auto', context.pbSiteMode(s, '') === 'auto' && context.pbSiteMode(null, 'f.org') === 'auto' && context.pbSiteMode({}, 'f.org') === 'auto');
assert('the site mode message is a request type', context.isPageBarMessageType('PAGE_BAR_SET_SITE_MODE') && same(context.PAGE_BAR_SITE_MODES, ['float', 'push']));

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
  return context.pbShouldShow(Object.assign({ mode: 'always', siteHidden: false, fullscreen: false, width: 1200, height: 800, contentType: 'text/html' }, overrides));
}
assert('a normal page shows the bar', show({}) === true);
assert('off mode never shows it', show({ mode: 'off' }) === false);
assert('the old mode auto and an unknown mode never show it', show({ mode: 'auto' }) === false && show({ mode: 'x' }) === false);
assert('a hidden site never shows it', show({ siteHidden: true }) === false);
assert('fullscreen hides it', show({ fullscreen: true }) === false);
assert('a modal dialog does not hide it', show({ modal: true }) === true);
assert('480 wide still shows it, 479 does not', show({ width: 480 }) === true && show({ width: 479 }) === false);
assert('320 high still shows it, 319 does not', show({ height: 320 }) === true && show({ height: 319 }) === false);
assert('a bar that is up stays when the window gets smaller', show({ shown: true, width: 300, height: 200 }) === true && show({ shown: true, fullscreen: true }) === false && show({ shown: true, mode: 'off' }) === false);
assert('xhtml is allowed', show({ contentType: 'application/xhtml+xml' }) === true);
assert('a content type with a charset is allowed', show({ contentType: 'Text/HTML; charset=utf-8' }) === true);
assert('pdf, images and plain text are not', show({ contentType: 'application/pdf' }) === false && show({ contentType: 'image/png' }) === false && show({ contentType: 'text/plain' }) === false);
assert('a missing content type or size is not allowed', show({ contentType: undefined }) === false && show({ width: undefined }) === false && context.pbShouldShow(null) === false);

// Messages added for saving the page and the accounts popup
const U = (code) => String.fromCharCode(code);
assert('the new request types are recognised', ['GET_PAGE', 'SAVE_PAGE', 'UPDATE_SAVED', 'REMOVE_SAVED', 'GET_ACCOUNTS', 'OPEN_ACCOUNT'].every(t => context.isPageBarMessageType('PAGE_BAR_' + t)));
assert('page changed is a push message, not a request', !context.isPageBarMessageType('PAGE_BAR_PAGE_CHANGED') && context.PAGE_BAR_PAGE_CHANGED === 'PAGE_BAR_PAGE_CHANGED');
assert('the save limits and keys are defined', context.PAGE_BAR_MAX_SAVE_URL === 4096 && context.PAGE_BAR_LAST_FOLDER_KEY === 'pageBarLastFolderV1');

// pbCleanName
assert('a plain name stays the same', context.pbCleanName('My page') === 'My page');
assert('a name is trimmed and spaces are collapsed', context.pbCleanName('  A   B \t C  ') === 'A B C');
assert('line breaks become one space', context.pbCleanName('Line one' + U(10) + U(13) + U(10) + 'Line two') === 'Line one Line two');
assert('control characters are removed', context.pbCleanName('A' + U(0) + 'B' + U(7) + 'C' + U(0x7F) + 'D' + U(0x85) + 'E') === 'ABCDE');
assert('bidi override and isolate characters are removed', context.pbCleanName('a' + U(0x202A) + 'b' + U(0x202E) + 'c' + U(0x2066) + 'd' + U(0x2069) + 'e') === 'abcde');
assert('a name of only control characters is empty', context.pbCleanName(U(0x202E) + U(1) + '  ' + U(0x2067)) === '');
assert('a name is cut to 300 characters', context.pbCleanName('x'.repeat(500)).length === 300);
assert('a cut name has no trailing space', context.pbCleanName('x'.repeat(299) + ' yyyy') === 'x'.repeat(299));
assert('letters of other scripts are kept', context.pbCleanName('  éè 日本 ') === 'éè 日本');
assert('a value that is not text gives an empty name', context.pbCleanName(undefined) === '' && context.pbCleanName(null) === '' && context.pbCleanName(5) === '' && context.pbCleanName({}) === '');

// pbFolderPickList
function pick(folders) { return JSON.stringify(context.pbFolderPickList(folders)); }
assert('no folders gives only the top level', pick([]) === JSON.stringify([{ id: null, name: 'Bookmarks', depth: 0 }]) && pick(undefined) === pick([]));
const pickModel = context.buildPageBarModel(raw);
assert('folders come depth first in bar order with their depth',
  pick(pickModel.folders) === JSON.stringify([
    { id: null, name: 'Bookmarks', depth: 0 },
    { id: 'f1', name: 'News', depth: 1 },
    { id: 'f3', name: 'Deep', depth: 2 },
    { id: 'f2', name: 'Work', depth: 1 }
  ]));
const deepFolders = [];
for (let i = 0; i < 12; i++) deepFolders.push({ id: 'd' + i, name: 'D' + i, parentId: i === 0 ? null : 'd' + (i - 1) });
const deepList = context.pbFolderPickList(deepFolders);
assert('every folder is listed once and the depth stops at 8', deepList.length === 13 && deepList.every(f => f.depth <= 8) && deepList[12].depth === 8 && deepList[8].depth === 8 && deepList[7].depth === 7);
assert('a loop in the folders does not hang and lists each folder at most once',
  context.pbFolderPickList([{ id: 'la', name: 'A', parentId: 'lb' }, { id: 'lb', name: 'B', parentId: 'la' }, { id: 'ok', name: 'Fine', parentId: null }]).map(f => f.id).join() === ',ok');
assert('a folder that is its own parent is shown at the top', context.pbFolderPickList([{ id: 's', name: 'Self', parentId: 's' }]).map(f => f.id).join() === ',s');
assert('a folder whose parent does not exist is shown at the top', context.pbFolderPickList([{ id: 'o', name: 'Orphan', parentId: 'gone' }])[1].depth === 1);
assert('junk entries are skipped', context.pbFolderPickList([null, 5, { name: 'No id' }, { id: '', name: 'Empty' }, { id: 'ok', name: 'Fine' }]).map(f => f.id).join() === ',ok');
assert('a folder called __proto__ is just a folder', context.pbFolderPickList([{ id: '__proto__', name: 'P', parentId: null }, { id: 'c', name: 'C', parentId: '__proto__' }]).map(f => f.id + ':' + f.depth).join() === 'null:0,__proto__:1,c:2');
assert('the pick list has only id, name and depth', context.pbFolderPickList([{ id: 'a', name: 'A', parentId: null, count: 3 }]).every(f => same(Object.keys(f).sort(), ['depth', 'id', 'name'])));
