// Readable text and tiles on the new tab: the pure rules in theme-core.js and favicon-core.js.
// Run from the repo root: node tab/tests/readability.test.js
const fs = require('fs');
const vm = require('vm');

function assert(label, condition) {
  if (!condition) throw new Error(label);
  console.log('PASS ' + label);
}

const context = { console, Math, JSON, Object, Array, Number, String, WeakMap, isFinite };
vm.createContext(context);
vm.runInContext(fs.readFileSync('tab/favicon-core.js', 'utf8'), context);
vm.runInContext(fs.readFileSync('tab/theme-core.js', 'utf8'), context);
const c = context;

// A 32x32 RGBA icon from fn(x, y) -> [r, g, b, a].
function icon(fn) {
  const d = new Uint8ClampedArray(32 * 32 * 4);
  for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
    const p = fn(x, y) || [0, 0, 0, 0];
    d.set(p, (y * 32 + x) * 4);
  }
  return d;
}
const inSquare = (x, y, a, b) => x >= a && x < b && y >= a && y < b;
// See-through glyphs: diagonal strokes over the middle, about half the inner area.
const stripes = (rgb) => icon((x, y) => (inSquare(x, y, 4, 28) && (x + y) % 6 < 3 ? rgb.concat(255) : null));
const DARK_GLYPH = c.analyzeFaviconPixels(stripes([24, 23, 23]));       // like GitHub
const WHITE_GLYPH = c.analyzeFaviconPixels(stripes([255, 255, 255]));   // like X
const WHITE_SQUARE = c.analyzeFaviconPixels(icon((x, y) => (inSquare(x, y, 1, 31) ? (inSquare(x, y, 10, 22) ? [234, 67, 53, 255] : [255, 255, 255, 255]) : null))); // like Gmail
const DARK_SQUARE = c.analyzeFaviconPixels(icon((x, y) => (inSquare(x, y, 1, 31) ? (inSquare(x, y, 12, 20) ? [229, 9, 20, 255] : [20, 20, 20, 255]) : null)));     // like Netflix
const RED_SQUARE = c.analyzeFaviconPixels(icon((x, y) => (inSquare(x, y, 2, 30) ? [255, 0, 0, 255] : null)));   // like YouTube
const EMPTY = c.analyzeFaviconPixels(icon(() => null));

const DARK_TILE = [16, 22, 35];
const LIGHT_TILE = [247, 249, 252];

// ---- colour maths ----
assert('white has luminance 1 and black 0', c.rgbLuminance([255, 255, 255]) === 1 && c.rgbLuminance([0, 0, 0]) === 0);
assert('white on black is 21:1', Math.abs(c.luminanceContrast(1, 0) - 21) < 1e-9);
assert('WCAG luminance, not the 299/587/114 formula', Math.abs(c.rgbLuminance([0, 128, 0]) - 0.1543) < 0.001);

// ---- analyzeFaviconPixels ----
assert('a full square brings its own background', WHITE_SQUARE.ownBg === true && WHITE_SQUARE.innerCov === 1);
assert('the edge of a white square is white', WHITE_SQUARE.edge.join() === '255,255,255');
assert('the edge of a dark square is dark', DARK_SQUARE.edge.join() === '20,20,20');
assert('a see-through glyph has no background of its own', DARK_GLYPH.ownBg === false && DARK_GLYPH.innerCov < 0.9);
assert('an empty icon is marked empty', EMPTY.empty === true && EMPTY.px.length === 0);
assert('half transparent pixels do not count', c.analyzeFaviconPixels(icon(() => [0, 0, 0, 127])).empty === true);

// ---- fadedShare ----
assert('a dark glyph fades on a dark tile', c.fadedShare(DARK_GLYPH.px, DARK_TILE) === 1);
assert('a dark glyph is clear on a light tile', c.fadedShare(DARK_GLYPH.px, LIGHT_TILE) === 0);
assert('a white glyph fades on a light tile', c.fadedShare(WHITE_GLYPH.px, LIGHT_TILE) === 1);
// Pure red against a mid grey: about 1.3:1. Under 3:1, but strongly coloured pixels only fade under 1.5:1.
assert('a strongly coloured pixel fades only under 1.5:1', c.fadedShare([[255, 0, 0]], [118, 118, 118]) === 1 && c.fadedShare([[255, 0, 0]], [160, 160, 160]) === 0);
assert('a grey pixel fades under 3:1', c.fadedShare([[140, 140, 140]], [160, 160, 160]) === 1);

// ---- decideIconLayer ----
let d = c.decideIconLayer(DARK_GLYPH, [DARK_TILE]);
assert('a dark glyph on a dark tile gets a plate', d.layer === 'plate');
assert('the plate moves toward white and reaches 7:1', c.rgbLuminance(d.plate) > c.rgbLuminance(DARK_TILE) && d.onPlate >= 7);
assert('a light plate gets a dark edge', d.plateEdge === '15,23,42');
d = c.decideIconLayer(WHITE_GLYPH, [LIGHT_TILE]);
assert('a white glyph on a light tile gets a dark plate', d.layer === 'plate' && c.rgbLuminance(d.plate) < 0.2 && d.plateEdge === '255,255,255');
assert('a dark glyph on a light tile needs nothing', c.decideIconLayer(DARK_GLYPH, [LIGHT_TILE]).layer === 'none');
d = c.decideIconLayer(WHITE_SQUARE, [LIGHT_TILE]);
assert('a white square on a light tile gets a dark ring', d.layer === 'ring' && d.ringColor === 'rgba(14,20,32,.55)');
d = c.decideIconLayer(DARK_SQUARE, [DARK_TILE]);
assert('a dark square on a dark tile gets a white ring', d.layer === 'ring' && d.ringColor === 'rgba(255,255,255,.75)');
assert('a red square stands out on both tiles', c.decideIconLayer(RED_SQUARE, [DARK_TILE]).layer === 'none' && c.decideIconLayer(RED_SQUARE, [LIGHT_TILE]).layer === 'none');
assert('the worst place in the row decides', c.decideIconLayer(DARK_GLYPH, [LIGHT_TILE, LIGHT_TILE, DARK_TILE]).layer === 'plate');
assert('an empty icon gets nothing', c.decideIconLayer(EMPTY, [DARK_TILE]).layer === 'none' && c.decideIconLayer(null, [DARK_TILE]).layer === 'none');

// ---- veilFor and pickRegionInk ----
const fill = (rgb, n) => Array.from({ length: n || 50 }, () => rgb.slice());
const grey = fill([128, 128, 128]);
const veil = c.veilFor(grey, 'light');
assert('mid grey needs a light veil for white text', veil > 0 && veil <= 0.3);
assert('the veil is the lightest that works', c.inkContrastWithVeil(grey, 'light', veil) >= 4.5 && c.inkContrastWithVeil(grey, 'light', Math.round((veil - 0.05) * 100) / 100) < 4.5);
assert('black needs no veil for white text', c.veilFor(fill([0, 0, 0]), 'light') === 0);
assert('a veil never goes past .55', c.veilFor(fill([255, 255, 255]), 'light') === 0.55);

let r = c.pickRegionInk(fill([10, 12, 20]));
assert('a dark area gets white text and no veil', r.ink === 'light' && r.veil === 0);
r = c.pickRegionInk(fill([235, 238, 242]));
assert('a bright area gets dark text and no veil', r.ink === 'dark' && r.veil === 0);
r = c.pickRegionInk(fill([118, 118, 118]));
assert('white wins when it reads with no veil', r.ink === 'light' && r.veil === 0);
r = c.pickRegionInk(fill([122, 122, 122]));
assert('neither ink reads: white stays when a light veil is enough', r.ink === 'light' && r.veil > 0 && r.veil <= 0.3);
r = c.pickRegionInk(fill([60, 60, 60], 50).concat(fill([200, 200, 200], 50)));
assert('a busy area where white needs over .30 takes the lighter veil', r.ink === 'dark' && r.veil === 0.35 && c.veilFor(fill([60, 60, 60], 50).concat(fill([200, 200, 200], 50)), 'light') === 0.45);
r = c.pickRegionInk(fill([0, 0, 0], 50).concat(fill([255, 255, 255], 50)));
assert('when nothing reaches 4.5:1 it is white with the strongest veil', r.ink === 'light' && r.veil === 0.55);
assert('the search glass follows the photo', c.pickGlassInk([20, 30, 40]) === 'light' && c.pickGlassInk([230, 230, 230]) === 'dark');

// ---- pickPrimaryTile ----
const row = (rgb) => fill(rgb, 11);
let t = c.pickPrimaryTile(row([22, 32, 50]), 0.015, []);
assert('no photo (navy) gives dark glass at 50%', t.tone === 'dark' && t.alpha === 0.5);
assert('one tile colour per place in the row', t.cols.length === 11 && t.valid === true);
t = c.pickPrimaryTile(row([240, 240, 240]), 0.85, []);
assert('a bright row with no logos gets light glass at 55%', t.tone === 'light' && t.alpha === 0.55);
t = c.pickPrimaryTile(row([240, 240, 240]), 0.85, [WHITE_GLYPH, WHITE_GLYPH, DARK_GLYPH]);
assert('fewest plates wins over the photo', t.tone === 'dark' && t.plates === 1);
t = c.pickPrimaryTile(row([240, 240, 240]), 0.85, [WHITE_SQUARE, DARK_SQUARE]);
assert('a tie on plates and rings goes to the glass that matches the photo', t.tone === 'light' && t.plates === 0 && t.rings === 1);
t = c.pickPrimaryTile(row([60, 60, 60]), 0.04, [WHITE_GLYPH]);
assert('a dark row with white logos stays dark', t.tone === 'dark' && t.plates === 0);
const uneven = fill([0, 0, 0], 6).concat(fill([255, 255, 255], 5));
t = c.pickPrimaryTile(uneven, 0.4, []);
assert('an uneven row raises the alpha until the tiles look alike', t.alpha > c.TILE_GLASS[t.tone].amin && c.tileRowFits(t.cols, t.tone));
assert('the alpha never passes .90', t.alpha <= 0.9);
t = c.pickPrimaryTile([], 0, []);
assert('an empty row still gives a tile', t.tone === 'dark' && t.cols.length === 1);

console.log('All readability tests passed');
