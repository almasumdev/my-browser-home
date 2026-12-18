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


// ---- own background on the icon's own box (padded icons, round icons, photos) ----
const inCircle = (x, y, cx, cy, r) => (x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 <= r * r;
const inRoundRect = (x, y, a, b, rad) => {
  if (!inSquare(x, y, a, b)) return false;
  const cx = Math.min(Math.max(x + 0.5, a + rad), b - rad), cy = Math.min(Math.max(y + 0.5, a + rad), b - rad);
  return (x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 <= rad * rad;
};
// A face photo cropped to a circle, 18px across, with 7px of transparent padding (like a personal site's avatar).
const photoPx = (x, y) => (y < 12 ? [44 + (x * 7) % 30, 32 + (y * 5) % 20, 26 + (x + y) % 12]          // hair
  : [176 + (x * 37 + y * 11) % 60, 120 + (x * 13 + y * 29) % 60, 96 + (x * 23 + y * 7) % 50]);         // skin and light
const PHOTO = c.analyzeFaviconPixels(icon((x, y) => (inCircle(x, y, 16, 16, 9) ? photoPx(x, y).concat(255) : null)));
// A small dark plus sign in the middle of the canvas, lots of padding around it.
const PADDED_GLYPH = c.analyzeFaviconPixels(icon((x, y) => (inSquare(x, y, 10, 22) && (Math.abs(x - 15.5) < 2 || Math.abs(y - 15.5) < 2) ? [30, 30, 34, 255] : null)));
// An app icon: a dark rounded square 18px wide (7px padding) with a white mark on it.
const APP_ICON = c.analyzeFaviconPixels(icon((x, y) => (inRoundRect(x, y, 7, 25, 5) ? (inSquare(x, y, 13, 19) ? [255, 255, 255, 255] : [28, 30, 40, 255]) : null)));
// A thin glyph like GitHub's mark: a dark disc with a big see-through cut-out.
const GITHUB = c.analyzeFaviconPixels(icon((x, y) => (inCircle(x, y, 16, 16, 13) && !inCircle(x, y, 16, 15, 8) && !(inSquare(x, y, 12, 20) && y > 20) ? [24, 23, 23, 255] : null)));
// A white X: two diagonal strokes.
const WHITE_X = c.analyzeFaviconPixels(icon((x, y) => (inSquare(x, y, 6, 26) && (Math.abs(x - y) < 2 || Math.abs(x + y - 31) < 2) ? [255, 255, 255, 255] : null)));

assert('the old inner 20x20 rule missed the padded photo and app icon (the cause of their plates)', PHOTO.innerCov < 0.9 && APP_ICON.innerCov < 0.9);
assert('a circular photo brings its own background', PHOTO.ownBg === true && PHOTO.box.w === 18);
assert('the photo is round and colourful', PHOTO.shape === 'round' && PHOTO.colours >= 24 && PHOTO.lumSd >= 0.06);
assert('a circular photo never gets a plate, on either tile', c.decideIconLayer(PHOTO, [DARK_TILE]).layer !== 'plate' && c.decideIconLayer(PHOTO, [LIGHT_TILE]).layer !== 'plate');
assert('a padded small glyph is still a glyph', PADDED_GLYPH.ownBg === false && PADDED_GLYPH.shape === 'glyph');
assert('a padded dark glyph on a dark tile gets a plate', c.decideIconLayer(PADDED_GLYPH, [DARK_TILE]).layer === 'plate');
assert('a padded rounded-square app icon brings its own background', APP_ICON.ownBg === true && APP_ICON.shape === 'rounded');
const appOnDark = c.decideIconLayer(APP_ICON, [DARK_TILE]);
assert('a dark app icon on a dark tile gets a ring, never a plate', appOnDark.layer === 'ring' && appOnDark.ringColor === 'rgba(255,255,255,.75)');
assert('a thin glyph like GitHub has no background of its own', GITHUB.ownBg === false && GITHUB.core < 0.96);
assert('GitHub on a dark tile gets a plate', c.decideIconLayer(GITHUB, [DARK_TILE]).layer === 'plate');
assert('a white X has no background of its own', WHITE_X.ownBg === false && WHITE_X.boxCov < 0.5);
assert('a white X on a light tile gets a dark plate', c.decideIconLayer(WHITE_X, [LIGHT_TILE]).layer === 'plate');
assert('a red square counts as a sharp square', RED_SQUARE.shape === 'square-sharp');
// A photo of any shape: many colours over half its box, here a cut-out person (head and shoulders).
const CUTOUT_PHOTO = c.analyzeFaviconPixels(icon((x, y) => (inCircle(x, y, 16, 10, 7) || inRoundRect(x, y, 4, 28, 6) && y >= 18 ? photoPx(x, y).concat(255) : null)));
assert('a cut-out photo that is not round still brings its own background', CUTOUT_PHOTO.ownBg === true && CUTOUT_PHOTO.shape === 'photo');

// ---- corner shape: only sharp squares get the soft corner ----
// A full square with 90 degree corners and a white logo (like ayanbazar-admin).
const SHARP = c.analyzeFaviconPixels(icon((x, y) => (inSquare(x, y, 0, 32) ? (inSquare(x, y, 10, 22) ? [255, 255, 255, 255] : [24, 26, 32, 255]) : null)));
// The same square drawn with 6px of padding.
const SHARP_PADDED = c.analyzeFaviconPixels(icon((x, y) => (inSquare(x, y, 6, 26) ? [24, 26, 32, 255] : null)));
// A square that already has rounded corners, 22% of its side (like cipher).
const ROUNDED = c.analyzeFaviconPixels(icon((x, y) => (inRoundRect(x, y, 0, 32, 7) ? [24, 26, 32, 255] : null)));
const CIRCLE = c.analyzeFaviconPixels(icon((x, y) => (inCircle(x, y, 16, 16, 16) ? [24, 26, 32, 255] : null)));
assert('a sharp square is square-sharp', SHARP.shape === 'square-sharp' && SHARP.ownBg === true);
assert('a padded sharp square is square-sharp too', SHARP_PADDED.shape === 'square-sharp' && SHARP_PADDED.box.w === 20);
assert('a square with rounded corners is rounded', ROUNDED.shape === 'rounded' && ROUNDED.ownBg === true);
assert('a circle is round', CIRCLE.shape === 'round');
assert('a glyph is a glyph', DARK_GLYPH.shape === 'glyph' && WHITE_X.shape === 'glyph' && GITHUB.shape === 'glyph');
assert('a sharp square gets a 22% corner on its own box', c.softCornerClip(SHARP, 32) === 'inset(0% 0% 0% 0% round 22%)');
assert('a padded square is clipped at its own corners', c.softCornerClip(SHARP_PADDED, 32) === 'inset(18.75% 18.75% 18.75% 18.75% round 13.75%)');
assert('rounded icons, circles, photos and glyphs are never clipped', [ROUNDED, CIRCLE, PHOTO, APP_ICON, DARK_GLYPH, WHITE_X, EMPTY].every((a) => c.softCornerClip(a, 32) === ''));

// ---- the bar glass ----
const band = (rgb) => fill(rgb, 40);
let b = c.barCandidate(band([255, 255, 255]), 'dark');
assert('dark bar glass over a white sky already reads at its own alpha', c.luminanceContrast(c.rgbLuminance([214, 221, 232]), c.rgbLuminance(c.barGlassColor([255, 255, 255], 'dark'))) >= 4.5);
assert('dark bar glass over a white sky gets stronger until it is clearly dark', b.valid && b.alpha > 0.58 && b.alpha <= 0.9 && b.lum <= 0.06 && b.contrast >= 4.5);
b = c.barCandidate(band([0, 0, 0]), 'light');
assert('light bar glass over black gets stronger until it is clearly light', b.valid && b.alpha > 0.72 && b.lum >= 0.65 && b.contrast >= 4.5);
b = c.barCandidate(band([120, 130, 140]), 'dark');
assert('over a mid tone the bar keeps its token alpha', b.valid && b.alpha === 0.58);
assert('the bar colour follows tokens.css', c.barGlassColor([100, 100, 100], 'dark').map(Math.round).join() === '40,44,51');

// ---- pickPageTone: one tone for the bar and the tiles ----
const SKY = band([214, 224, 236]);      // bright top band (valley at dawn)
const FOREST = row([28, 36, 30]);       // dark forest behind the row
let pt = c.pickPageTone({ under: FOREST, rowLum: 0.02, tileIcons: [], barPixels: SKY, barIcons: [] });
assert('bright top and dark row: one tone for both, from the row', pt.tone === 'dark' && pt.tile.tone === 'dark' && pt.bar.tone === 'dark');
assert('the dark bar over the bright sky is valid', pt.bar.valid && pt.valid);
pt = c.pickPageTone({ under: row([180, 180, 180]), rowLum: 0.02, tileIcons: [], barPixels: SKY, barIcons: [DARK_GLYPH, DARK_GLYPH] });
assert('bar chip icons count toward the plates', pt.tone === 'light' && pt.plates === 0);
pt = c.pickPageTone({ under: row([180, 180, 180]), rowLum: 0.5, tileIcons: [WHITE_GLYPH], barPixels: SKY, barIcons: [] });
assert('row icons count too', pt.tone === 'dark');
pt = c.pickPageTone({ under: row([180, 180, 180]), rowLum: 0.5, tileIcons: [], barPixels: SKY, barIcons: [] });
assert('a tie goes to the row photo luminance', pt.tone === 'light');
pt = c.pickPageTone({ under: row([22, 32, 50]), rowLum: 0.5, tileIcons: [DARK_GLYPH], barPixels: band([15, 23, 42]), barIcons: [], tone: 'dark' });
assert('no photo: one dark tone, whatever the icons', pt.tone === 'dark' && pt.bar.tone === 'dark' && pt.tile.tone === 'dark');
assert('pickPrimaryTile still agrees with the row half', c.pickPrimaryTile(FOREST, 0.02, []).tone === c.pickPageTone({ under: FOREST, rowLum: 0.02, barPixels: band([20, 20, 20]) }).tile.tone);
assert('the cache keeps a stronger bar alpha', c.sanitizeReadableTones({ clock: 'light', search: 'light', grid: 'light', clockVeil: 0, gridVeil: 0, tile: 'dark', tileA: 0.5, barA: 0.7 }).barA === 0.7);

// ---- the page tone estimated from the photo alone (side panel, before the new tab measured it) ----
function photo(fn) {
  const w = 64, h = 40, d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d.set(fn(x, y).concat(255), (y * w + x) * 4);
  return d;
}
assert('bright sky over a dark row is estimated dark, from the row', c.estimatePageTone(photo((x, y) => (y < 12 ? [214, 224, 236] : [28, 36, 30])), 64, 40) === 'dark');
assert('a bright photo is estimated light', c.estimatePageTone(photo(() => [235, 232, 228]), 64, 40) === 'light');
assert('a dark top over a bright row is estimated light', c.estimatePageTone(photo((x, y) => (y < 12 ? [20, 20, 24] : [235, 232, 228])), 64, 40) === 'light');

// ---- labels: the worst label decides, not the pooled row ----
const LIGHT_BG = [236, 230, 226], DARK_PATCH = [52, 34, 28];
// Nine labels on a light row, one short label ("x") on a dark brush.
const rowLabels = Array.from({ length: 9 }, () => fill(LIGHT_BG, 60)).concat([fill(DARK_PATCH, 20)]);
const pooled = c.pickRegionInk([].concat(...rowLabels));
const pooledWorst = Math.min(...rowLabels.map((g) => c.inkContrastWithVeil(g, pooled.ink, pooled.veil)));
assert('pooled, the dark patch is outvoted and its label fails', pooled.ink === 'dark' && pooled.veil === 0 && pooledWorst < 2);
let lab = c.pickLabelsInk(rowLabels);
assert('per label, one ink and one row veil get every label to 4.5:1', lab.worst >= 4.5 && lab.veil > 0 && lab.veil <= 0.55 && lab.halos.every((h) => h === 0));
assert('the lightest fix: the row veil is the lowest that works', Math.min(...rowLabels.map((g) => c.inkContrastWithVeil(g, lab.ink, Math.round((lab.veil - 0.05) * 100) / 100))) < 4.5);
// The row veil only half reaches the labels (they sit at the blurred edge): the row cannot do it, so
// just the label on the dark patch gets its own pill.
lab = c.pickLabelsInk(rowLabels, rowLabels.map(() => 0.3));
assert('when the row veil cannot do it, only the label that needs it gets a halo', lab.veil === 0 && lab.worst >= 4.5 &&
  lab.halos.slice(0, 9).every((h) => h === 0) && lab.halos[9] > 0 && lab.halos[9] <= 0.85);
assert('the row keeps one ink', lab.ink === 'dark' || lab.ink === 'light');
assert('one plain label needs nothing', c.pickLabelsInk([fill([10, 12, 20])]).veil === 0 && c.pickLabelsInk([fill([10, 12, 20])]).ink === 'light');
assert('no labels is quiet', c.pickLabelsInk([]).worst === 21);
assert('empty pieces keep their place in the halo list', c.pickLabelsInk([[], fill([10, 12, 20])]).halos.length === 2);

console.log('All readability tests passed');
