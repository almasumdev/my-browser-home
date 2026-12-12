// computeBarFit decides how many chips of a bookmarks bar fit. Run from the repo root: node tab/tests/bar-fit.test.js
const fs = require('fs');
const vm = require('vm');

function assert(label, condition) {
  if (!condition) throw new Error(label);
  console.log('PASS ' + label);
}

const context = {};
vm.createContext(context);
vm.runInContext(fs.readFileSync('tab/bar-fit.js', 'utf8'), context);
const fit = context.computeBarFit;

function opts(overrides) {
  return Object.assign({ widths: [], folderCount: 0, hasSep: false, sepOuter: 0, moreW: 60, gap: 4, avail: 1000 }, overrides);
}

// Five chips of 100 with a 4 px gap are 5*100 + 4*4 = 516 wide.
const five = [100, 100, 100, 100, 100];

assert('everything fits, so no "more" chip is counted', fit(opts({ widths: five })) === 5);
assert('an empty bar fits zero chips', fit(opts({ widths: [] })) === 0);
assert('the exact width still fits', fit(opts({ widths: five, avail: 516 })) === 5);
assert('one pixel less pushes the last chip out', fit(opts({ widths: five, avail: 515 })) === 4);

// 4 chips + more = 4*100 + 60 + 4*4 = 476.
assert('with "more" counted, four chips fit in 476', fit(opts({ widths: five, avail: 476 })) === 4);
assert('one pixel less than that fits only three', fit(opts({ widths: five, avail: 475 })) === 3);

// Nothing fits: not even "more" alone (60) fits in 50, so the answer is zero.
assert('nothing fits in a tiny width', fit(opts({ widths: five, avail: 50 })) === 0);
assert('"more" alone fits when no chip does', fit(opts({ widths: five, avail: 60 })) === 0);

// Separator: folders are the first 2 chips, separator is 12 wide including margins.
const withFolders = { widths: [100, 100, 100, 100], folderCount: 2, hasSep: true, sepOuter: 12 };
// All 4 + separator: 400 + 12 + 4 gaps*... items = 4 chips + sep = 5, gaps 4*4 = 16 -> 428.
assert('the separator is counted once the fit passes the folders', fit(opts(Object.assign({}, withFolders, { avail: 428 }))) === 4);
assert('one pixel less drops a chip', fit(opts(Object.assign({}, withFolders, { avail: 427 }))) === 3);
// 2 folders only + more (no separator): 200 + 60 + 2*4 = 268.
assert('no separator is counted when only folders fit', fit(opts(Object.assign({}, withFolders, { avail: 268 }))) === 2);
assert('the separator is not counted at exactly the folder count', fit(opts(Object.assign({}, withFolders, { avail: 267 }))) === 1);
// 3 chips: 2 folders + 1 bookmark + sep + more = 300 + 12 + 60 + 4*4 = 388.
assert('three chips with separator and "more" need 388', fit(opts(Object.assign({}, withFolders, { avail: 388 }))) === 3);
assert('three chips do not fit in 387', fit(opts(Object.assign({}, withFolders, { avail: 387 }))) === 2);

assert('hasSep false skips the separator width', fit(opts({ widths: [100, 100, 100, 100], folderCount: 2, hasSep: false, sepOuter: 12, avail: 416 })) === 4);
assert('folderCount 0 never counts a separator', fit(opts({ widths: [100, 100], folderCount: 0, hasSep: true, sepOuter: 50, avail: 204 })) === 2);

// The gap matters: a single item has no gap.
assert('a single chip needs no gap', fit(opts({ widths: [100], gap: 50, avail: 100 })) === 1);
assert('two chips need one gap (one chip plus "more" fits below that)', fit(opts({ widths: [100, 100], gap: 50, avail: 249 })) === 1 && fit(opts({ widths: [100, 100], gap: 50, avail: 250 })) === 2);
assert('missing options act as zero', fit({ widths: [10, 10], avail: 20 }) === 2);
