/*
 * How many chips of a bookmarks bar fit in a given width. Pure: no DOM, no globals used.
 * Shared by the new tab bar (scripts/bookmarks-bar.js) and the bar on web pages (content/).
 *
 *   computeBarFit({ widths, folderCount, hasSep, sepOuter, moreW, gap, avail })
 *
 * widths       outer width of every chip, folders first, then bookmarks
 * folderCount  how many of the chips are folders
 * hasSep       true when a separator sits between the folders and the bookmarks
 * sepOuter     separator width including its margins
 * moreW        width of the "N more" chip
 * gap          space between neighbouring items
 * avail        width the chips may use
 *
 * Returns k: the first k chips fit (together with the separator when k is past the folders, and
 * the "N more" chip when k is less than all of them). Returns 0 when nothing fits.
 */
function computeBarFit(opts) {
    var widths = opts.widths || [];
    var n = widths.length;
    var folderCount = opts.folderCount || 0;
    var hasSep = !!opts.hasSep;
    var sepOuter = opts.sepOuter || 0;
    var moreW = opts.moreW || 0;
    var gap = opts.gap || 0;
    var avail = opts.avail;

    var best = 0;
    for (var k = n; k >= 0; k--) {
        var total = 0;
        var count = 0;
        for (var m = 0; m < k; m++) {
            total += widths[m];
            count++;
        }
        if (folderCount > 0 && k > folderCount && hasSep) {
            total += sepOuter;
            count++;
        }
        if (k < n) {
            total += moreW;
            count++;
        }
        if (count > 1) total += (count - 1) * gap;
        if (total <= avail) {
            best = k;
            break;
        }
    }
    return best;
}
