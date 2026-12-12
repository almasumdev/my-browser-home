/*
 * New tab controller for the Google accounts button (#account-btn) and its popup.
 * The list itself is glass/accounts-view.js, the data is accounts-core.js.
 */
(function () {
    var btn = document.getElementById("account-btn");
    if (!btn) return;

    var popupEl = null;
    btn.title = "Google accounts";

    // The button shows the first account's picture, initials if it has no picture, or a user icon.
    function paintButton(list) {
        var accounts = acvValidAccounts(list);
        btn.replaceChildren(accounts.length ? gAccountAvatar(accounts[0]) : gIcon("user", 18));
    }

    function refreshButton() {
        return getMailShortcuts().then(paintButton, function () { paintButton([]); });
    }

    function openPopup() {
        var cur = gCurrentSurface();
        if (cur && popupEl && cur.el === popupEl) {
            gCloseSurface("api");
            return;
        }
        var el = gEl("div", "g-pop acv-pop");
        el.setAttribute("aria-label", "Google accounts");
        var view = renderAccountsView(el, {
            onClose: function () { gCloseSurface("select"); },
            // The pop animation scales the popup, so placing it mid-animation would measure the wrong size.
            onResize: function () {
                var s = gCurrentSurface();
                if (!s || s.el !== el) return;
                var place = function () {
                    var cur = gCurrentSurface();
                    if (cur && cur.el === el) gRefreshSurface();
                };
                var running = typeof el.getAnimations === "function" ? el.getAnimations() : [];
                if (running.length) {
                    Promise.all(running.map(function (a) { return a.finished.catch(function () {}); })).then(place);
                } else {
                    place();
                }
            }
        });
        popupEl = el;
        gOpenSurface(el, {
            trigger: btn,
            kind: "popup",
            align: "end",
            sheet: true,
            onClose: function () {
                view.destroy();
                if (popupEl === el) popupEl = null;
                refreshButton();
            }
        });
    }

    btn.addEventListener("click", function (e) {
        e.stopPropagation();
        openPopup();
    });

    window.addEventListener("accountschange", refreshButton);
    // Another tab rescanned or reordered the accounts.
    if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.onChanged) {
        chrome.storage.onChanged.addListener(function (changes, area) {
            if (area === "local" && changes && changes[MAIL_STORAGE_KEY]) refreshButton();
        });
    }

    refreshButton();

    // Scan once per browser session (sessionStorage resets when the browser closes).
    var scanned = false;
    try { scanned = !!sessionStorage.getItem("_mail_scanned"); } catch (e) {}
    if (!scanned) {
        try { sessionStorage.setItem("_mail_scanned", "1"); } catch (e) {}
        accountsRunScan();
    }
})();
