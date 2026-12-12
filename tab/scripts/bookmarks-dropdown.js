// === Bookmarks popup ===
// The popup is a glass surface under #bookmark-btn (a bottom sheet at 600px and below). Its content comes from
// glass/bookmark-views.js, which the side panel uses too.
//
//   openBookmarkPopup({mode:'root'|'folder'|'add'|'edit', id, prefill, trigger})  resolves to the browser
//   refreshBookmarkPopup()  redraws the open popup (no-op when closed)
//   closeBookmarkPopup()

var _bmPop = null;

function isBookmarkPopupOpen() {
    var s = typeof gCurrentSurface === "function" ? gCurrentSurface() : null;
    return !!(_bmPop && s && s.el === _bmPop.el);
}

function closeBookmarkPopup() {
    if (isBookmarkPopupOpen()) gCloseSurface("api");
}

function refreshBookmarkPopup() {
    if (isBookmarkPopupOpen()) return _bmPop.browser.refresh();
    return Promise.resolve();
}

function openBookmarkPopup(o) {
    o = o || {};
    if (typeof createBookmarkBrowser !== "function" || typeof gOpenSurface !== "function") return Promise.resolve(null);
    var trigger = o.trigger || document.getElementById("bookmark-btn");

    var el = gEl("div", "g-pop bv-pop");
    el.setAttribute("aria-label", "Bookmarks");
    var mine = { el: el, browser: null };
    var browser = createBookmarkBrowser(el, {
        host: "popup",
        rootHeader: true,
        onAfterOpen: closeBookmarkPopup,
        onClose: closeBookmarkPopup,
        moreMenu: bookmarkPopupMore
    });
    mine.browser = browser;

    var mode = o.mode || "root";
    if (mode === "edit" && o.id) browser.showEdit(o.id);
    else if (mode === "add") browser.showAdd(o.prefill || {});
    else if (mode === "folder" && o.id) browser.showFolder(o.id);
    else browser.showRoot();

    _bmPop = mine;
    gOpenSurface(el, {
        trigger: trigger,
        kind: "popup",
        align: "start",
        sheet: true,
        onClose: function () {
            browser.destroy();
            if (_bmPop === mine) _bmPop = null;
        }
    });
    if (mode === "edit" || mode === "add") browser.focusFirst();
    return browser.ready.then(function () { return browser; });
}

// The "..." button on touch screens opens an action menu. Only one surface can be open, so the popup closes
// while the menu is open and comes back (in the same folder) when the menu is dismissed, or after Edit or Delete.
function bookmarkPopupMore(spec, anchor) {
    if (!_bmPop) return;
    var folderId = _bmPop.browser.getState().folderId;
    var rect = anchor.getBoundingClientRect();
    var picked = false;

    function reopen() {
        return openBookmarkPopup(folderId ? { mode: "folder", id: folderId } : { mode: "root" });
    }

    var items = spec.items.map(function (it) {
        return {
            icon: it.icon, label: it.label, danger: it.danger, separatorBefore: it.separatorBefore,
            onSelect: function () {
                picked = true;
                if (it.key === "edit" || it.key === "delete") {
                    reopen().then(function (b) { if (b) b.act(spec.kind, spec.id, it.key); });
                } else {
                    spec.run(it.key);
                }
            }
        };
    });

    gMenu({
        anchorRect: rect,
        align: "end",
        width: 240,
        sheetTitle: spec.title,
        sheetSubtitle: spec.subtitle,
        items: items,
        onClose: function (reason) {
            if (picked || reason === "replaced") return;
            reopen();
        }
    });
}

(function wireBookmarkButton() {
    var btn = document.getElementById("bookmark-btn");
    if (!btn) return;
    btn.addEventListener("click", function (e) {
        e.preventDefault();
        if (isBookmarkPopupOpen()) closeBookmarkPopup();
        else openBookmarkPopup({ mode: "root", trigger: btn });
    });
})();
