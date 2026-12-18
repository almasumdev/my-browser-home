/*
 * Sync button and sync popup (piece P4, spec sections 5.1 and 5.9).
 * Replaces the old UI that lived in storage.js.
 *
 * Globals used by other files (kept from the old storage.js):
 *   updateSyncUI(user)         sync-auth.js, sync-runtime.js
 *   showSyncBubble(text, cls)  sync-auth.js (now a page toast)
 *
 * The bar button is driven by the 'syncstatechange' event (setSyncIcon in sync-runtime.js) and
 * localStorage._syncState. Every state is built with textContent and DOM calls, never innerHTML.
 *
 * Needs glass/icons.js and glass/glass-ui.js loaded first.
 */

var _syncPop = {
    el: null,           // the popup element while it is open
    body: null,         // its content holder
    subEl: null,        // the "Last synced ..." line, refreshed by the tick
    tick: null,
    live: null,         // 'synced' | 'syncing' | 'error' as seen by this page
    signingIn: false,   // waiting for the Google window
    signInFailed: false,
    errorShown: false,
    justSynced: false,  // Sync now just finished: show "Synced just now"
    manual: false,      // Sync now is running
    attempt: 0,         // bumped by every sign-in start and by Cancel
    mismatch: false,    // the items on this computer belong to another account than the signed-in one
    adopting: false     // "Add them to this account" is running
};

/* ===== State ===== */

function syncPopStored() {
    try { return localStorage.getItem("_syncState") || ""; } catch (e) { return ""; }
}

function syncPopLastAt() {
    try { return Number(localStorage.getItem("_lastSyncedAt")) || 0; } catch (e) { return 0; }
}

function syncPopHasDirty() {
    try { return typeof hasDirtySyncState === "function" && hasDirtySyncState(); } catch (e) { return false; }
}

/* What a freshly loaded page believes. A stored 'syncing' belongs to a sync that no longer runs in this
   page (the tab that started it may be gone), so it never shows as syncing from storage alone. A stored
   'error' only counts while there are still unsent changes. */
function syncPopInitialState() {
    return syncPopStored() === "error" && syncPopHasDirty() ? "error" : "synced";
}

/* 'off' | 'synced' | 'syncing' | 'error' */
function syncPopState() {
    if (!getCurrentUser()) return "off";
    return _syncPop.live || "synced";
}

var SYNC_PHRASES = {
    off: "Sync is off",
    synced: "Sync is on, up to date",
    syncing: "Syncing",
    error: "Couldn't sync"
};

/* ===== Bar button ===== */

function syncPopRenderButton() {
    var btn = document.getElementById("sync-btn");
    if (!btn || typeof gIcon !== "function") return;
    var state = syncPopState();
    btn.dataset.sync = state;
    var parts = [];
    if (state === "off") {
        parts.push(gIcon("cloud-off", 18));
    } else if (state === "syncing") {
        var spin = gIcon("refresh-cw", 18);
        spin.classList.add("g-spin");
        parts.push(spin);
    } else {
        parts.push(gIcon("cloud", 18));
        if (state === "error") {
            var badge = gEl("span", "sync-badge", "!");
            badge.setAttribute("aria-hidden", "true");
            parts.push(badge);
        } else {
            var dot = gEl("span", "sync-dot");
            dot.setAttribute("aria-hidden", "true");
            parts.push(dot);
        }
    }
    btn.replaceChildren.apply(btn, parts);
    btn.setAttribute("aria-label", SYNC_PHRASES[state]);
    btn.title = SYNC_PHRASES[state];
}

/* ===== Popup pieces ===== */

function syncPopGoogleLogo() {
    var ns = "http://www.w3.org/2000/svg";
    var svg = document.createElementNS(ns, "svg");
    svg.setAttribute("width", "18");
    svg.setAttribute("height", "18");
    svg.setAttribute("viewBox", "0 0 48 48");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    var paths = [
        ["#EA4335", "M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"],
        ["#4285F4", "M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"],
        ["#FBBC05", "M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"],
        ["#34A853", "M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"]
    ];
    for (var i = 0; i < paths.length; i++) {
        var p = document.createElementNS(ns, "path");
        p.setAttribute("fill", paths[i][0]);
        p.setAttribute("d", paths[i][1]);
        svg.appendChild(p);
    }
    return svg;
}

function syncPopSpinner() {
    var s = gEl("span", "sync-spinner");
    s.setAttribute("aria-hidden", "true");
    return s;
}

function syncPopKey(el, key, primary) {
    el.dataset.k = key;
    if (primary) el.dataset.syncPrimary = "1";
    return el;
}

function syncPopRow(icon, label, key, onClick) {
    var b = gEl("button", "g-menu-item sync-row");
    b.type = "button";
    var ic = gIcon(icon, 18);
    ic.classList.add("g-menu-ico");
    b.appendChild(ic);
    b.appendChild(gEl("span", "g-menu-label", label));
    b.addEventListener("click", onClick);
    return syncPopKey(b, key, false);
}

/* "Waiting for Google" with Cancel, for a first sign-in and for switching to another account. */
function syncPopAppendWaiting(wrap) {
    var wait = gEl("button", "g-btn g-btn--block sync-lg sync-btn-wait");
    wait.type = "button";
    wait.setAttribute("aria-disabled", "true");
    wait.appendChild(syncPopSpinner());
    wait.appendChild(gEl("span", "g-btn-label", "Waiting for Google"));
    wrap.appendChild(syncPopKey(wait, "primary", true));
    var note = gEl("p", "sync-wait-note", "Finish signing in the window that opened.");
    note.setAttribute("role", "status");
    wrap.appendChild(note);
    var cancel = gEl("button", "g-btn sync-plain", "Cancel");
    cancel.type = "button";
    cancel.addEventListener("click", syncPopCancelSignIn);
    wrap.appendChild(syncPopKey(cancel, "cancel", false));
}

function syncPopAppendAlert(wrap, text) {
    var alertEl = gEl("p", "sync-alert");
    alertEl.setAttribute("role", "alert");
    var aIco = gIcon("circle-alert", 16);
    aIco.classList.add("sync-alert-ico");
    alertEl.appendChild(aIco);
    alertEl.appendChild(gEl("span", "", text));
    wrap.appendChild(alertEl);
}

function syncPopAppendSignInAlert(wrap) {
    _syncPop.errorShown = true;
    syncPopAppendAlert(wrap, "Sign-in didn't finish. Try again.");
}

function syncPopBuildSignedOut() {
    var wrap = gEl("div", "sync-off");
    var ico = gEl("span", "sync-off-ico");
    ico.setAttribute("aria-hidden", "true");
    ico.appendChild(gIcon("cloud", 22));
    wrap.appendChild(ico);
    wrap.appendChild(gEl("h2", "g-title sync-off-title", "Sync is off"));
    wrap.appendChild(gEl("p", "sync-off-text", "Sign in to keep your shortcuts, bookmarks and background the same on every computer."));

    _syncPop.errorShown = false;
    if (_syncPop.signingIn) {
        syncPopAppendWaiting(wrap);
        return [wrap];
    }

    if (_syncPop.signInFailed) syncPopAppendSignInAlert(wrap);
    var signInBtn = gEl("button", "g-btn g-btn--primary g-btn--block sync-lg");
    signInBtn.type = "button";
    signInBtn.appendChild(syncPopGoogleLogo());
    signInBtn.appendChild(gEl("span", "g-btn-label", "Sign in with Google"));
    signInBtn.addEventListener("click", syncPopStartSignIn);
    wrap.appendChild(syncPopKey(signInBtn, "primary", true));
    return [wrap];
}

function syncPopBuildStatus(state) {
    var box = gEl("div", "sync-status");
    box.setAttribute("role", "status");
    var icoHolder = gEl("span", "sync-status-ico");
    var title, sub;
    _syncPop.subEl = null;

    if (state === "syncing") {
        var spin = gIcon("refresh-cw", 18);
        spin.classList.add("g-spin");
        icoHolder.appendChild(spin);
        title = "Syncing";
        sub = "Sending your changes";
    } else if (state === "error") {
        box.classList.add("sync-status--error");
        icoHolder.appendChild(gIcon("circle-alert", 18));
        title = "Couldn't sync";
        sub = "Your changes are safe on this computer. Try again in a moment.";
    } else {
        box.classList.add("sync-status--ok");
        icoHolder.appendChild(gIcon("check", 18));
        if (_syncPop.justSynced) {
            title = "Synced just now";
            sub = "Everything matches on your computers";
        } else {
            title = "Up to date";
            var at = syncPopLastAt();
            sub = at ? "Last synced " + gTimeAgo(at) : "Your changes sync on their own";
        }
    }
    box.appendChild(icoHolder);
    var text = gEl("div", "sync-status-text");
    text.appendChild(gEl("div", "sync-status-title", title));
    var subEl = gEl("div", "g-sub", sub);
    text.appendChild(subEl);
    if (state === "synced" && !_syncPop.justSynced && syncPopLastAt()) _syncPop.subEl = subEl;
    box.appendChild(text);

    if (state === "syncing") {
        var track = gEl("span", "sync-progress");
        track.setAttribute("aria-hidden", "true");
        track.appendChild(gEl("span"));
        box.appendChild(track);
    }
    return box;
}

function syncPopBuildSignedIn(user) {
    var state = syncPopState();
    var email = String(user.email || "");
    var out = [];

    var head = gEl("div", "sync-head");
    var av = gEl("span", "sync-avatar", email.charAt(0).toUpperCase() || "?");
    av.setAttribute("aria-hidden", "true");
    head.appendChild(av);
    var who = gEl("div", "sync-who");
    var em = gEl("div", "sync-email", email);
    em.title = email;
    who.appendChild(em);
    who.appendChild(gEl("div", "g-sub", "Signed in with Google"));
    head.appendChild(who);
    out.push(head);

    if (_syncPop.signingIn) {
        // Switching to another account: this account stays signed in until the new sign-in is done.
        var waiting = gEl("div", "sync-off");
        syncPopAppendWaiting(waiting);
        out.push(waiting);
        return out;
    }

    if (_syncPop.mismatch) {
        // The items on this computer belong to another account: nothing is synced until the person chooses.
        var box = gEl("div", "sync-off");
        syncPopAppendAlert(box, typeof SYNC_OWNER_MISMATCH_TEXT === "string" ? SYNC_OWNER_MISMATCH_TEXT : "This computer's items belong to another account.");
        var add = gEl("button", "g-btn g-btn--primary g-btn--block", _syncPop.adopting ? "Adding" : "Add them to this account");
        add.type = "button";
        if (_syncPop.adopting) add.setAttribute("aria-disabled", "true");
        else add.addEventListener("click", syncPopAdoptItems);
        box.appendChild(syncPopKey(add, "primary", true));
        var leave = gEl("button", "g-btn g-btn--block", "Sign out");
        leave.type = "button";
        leave.addEventListener("click", syncPopSignOut);
        box.appendChild(syncPopKey(leave, "signout", false));
        out.push(box);
        return out;
    }

    if (_syncPop.signInFailed) {
        var failed = gEl("div", "sync-off");
        syncPopAppendSignInAlert(failed);
        out.push(failed);
    }

    out.push(syncPopBuildStatus(state));

    var actions = gEl("div", "sync-actions");
    var main;
    if (state === "syncing") {
        main = gEl("button", "g-btn g-btn--block sync-btn-wait");
        main.setAttribute("aria-disabled", "true");
        main.appendChild(syncPopSpinner());
        main.appendChild(gEl("span", "g-btn-label", "Syncing"));
    } else {
        main = gEl("button", "g-btn g-btn--primary g-btn--block", state === "error" ? "Try again" : "Sync now");
        main.addEventListener("click", syncPopSyncNow);
    }
    main.type = "button";
    actions.appendChild(syncPopKey(main, "primary", true));
    out.push(actions);

    out.push(gEl("div", "sync-line"));
    var rows = gEl("div", "sync-rows");
    rows.appendChild(syncPopRow("arrow-left-right", "Switch account", "switch", syncPopSwitchAccount));
    rows.appendChild(syncPopRow("log-out", "Sign out", "signout", syncPopSignOut));
    out.push(rows);
    return out;
}

/* Rebuild the open popup from the current state. Keeps the keyboard focus on the same control. */
function syncPopRenderBody() {
    var pop = _syncPop.el;
    var body = _syncPop.body;
    if (!pop || !body) return;
    var active = document.activeElement;
    var key = active && body.contains(active) ? active.dataset.k || "" : null;

    var user = getCurrentUser();
    var nodes = user ? syncPopBuildSignedIn(user) : syncPopBuildSignedOut();
    body.replaceChildren.apply(body, nodes);

    if (key !== null) {
        var target = (key && body.querySelector('[data-k="' + key + '"]')) || body.querySelector("[data-sync-primary]");
        if (target) target.focus({ preventScroll: true });
    }
    if (typeof gRefreshSurface === "function") gRefreshSurface();
}

/* ===== Actions ===== */

async function syncPopSyncNow() {
    if (_syncPop.manual) return;
    _syncPop.manual = true;
    _syncPop.justSynced = false;
    try {
        if (typeof commitAllDeferredSyncChanges === "function") commitAllDeferredSyncChanges();
        await fbSaveAll();
    } catch (e) {
        try { setSyncIcon("error"); } catch (e2) {}
    }
    _syncPop.manual = false;

    var st = syncPopStored();
    if (st === "error") {
        _syncPop.live = "error";
    } else if (st !== "syncing") {
        _syncPop.live = "synced";
        _syncPop.justSynced = true;
    }
    syncPopRenderButton();
    syncPopRenderBody();
}

async function syncPopStartSignIn() {
    var attempt = ++_syncPop.attempt;
    _syncPop.signingIn = true;
    _syncPop.signInFailed = false;
    syncPopRenderBody();
    try {
        await signIn();
    } catch (err) {
        if (attempt !== _syncPop.attempt) return;
        _syncPop.signingIn = false;
        _syncPop.signInFailed = true;
        syncPopRenderBody();
        return;
    }
    if (attempt === _syncPop.attempt) _syncPop.signingIn = false;
    syncPopRenderBody();
    syncPopCheckMismatch();
}

/* Cancel only resets this UI. The Google window itself cannot be closed from here, and if it finishes
   later the sign-in simply completes and updateSyncUI shows the signed in state. */
function syncPopCancelSignIn() {
    _syncPop.attempt++;
    _syncPop.signingIn = false;
    _syncPop.signInFailed = false;
    syncPopRenderBody();
}

/* This account stays signed in while the Google window is open: the old account is not touched until the new
   sign-in is done, and nothing on this computer is removed by it. */
function syncPopSwitchAccount() {
    return syncPopStartSignIn();
}

/* Is the signed-in account the owner of the items on this computer? Asked after a sign-in, when the popup opens
   and when the sync state changes. */
async function syncPopCheckMismatch() {
    var next = false;
    try { next = typeof hasSyncOwnerMismatch === "function" ? await hasSyncOwnerMismatch() : false; } catch (e) {}
    if (!getCurrentUser()) next = false;
    if (next === _syncPop.mismatch) return;
    _syncPop.mismatch = next;
    syncPopRenderBody();
}

/* "Add them to this account": a sync that puts this computer's items into the signed-in account. */
async function syncPopAdoptItems() {
    if (_syncPop.adopting) return;
    _syncPop.adopting = true;
    syncPopRenderBody();
    try {
        await adoptLocalSyncDataForSignedInAccount();
    } catch (e) {
        try { setSyncIcon("error"); } catch (e2) {}
    }
    _syncPop.adopting = false;
    await syncPopCheckMismatch();
    var st = syncPopStored();
    _syncPop.live = st === "error" ? "error" : "synced";
    syncPopRenderButton();
    syncPopRenderBody();
}

function syncPopSignOut() {
    if (typeof gCloseSurface === "function" && _syncPop.el) gCloseSurface("select");
    signOut();
}

/* ===== A "Syncing" whose page is gone ===== */

/* The tab that was syncing can close before it says it is done. The browser frees the sync lock, but the
   other tabs still show "Syncing" with the button off. When this page shows "Syncing" and is not syncing
   itself, the lock decides: while "mct-sync" is held or someone waits for it, a sync really runs. Otherwise
   the normal state comes back: "Try again" when changes are still unsent, else up to date. */
async function syncPopReconcileStale() {
    if (_syncPop.live !== "syncing" || _syncPop.manual || _syncPop.signingIn) return;
    if (typeof syncBusy !== "undefined" && syncBusy) return;
    var locks = typeof navigator !== "undefined" && navigator ? navigator.locks : null;
    if (!locks || typeof locks.query !== "function") return;
    var snapshot = null;
    try { snapshot = await locks.query(); } catch (e) { return; }
    if (!snapshot) return;
    var lists = [snapshot.held, snapshot.pending];
    for (var i = 0; i < lists.length; i++) {
        var list = Array.isArray(lists[i]) ? lists[i] : [];
        for (var j = 0; j < list.length; j++) {
            if (list[j] && list[j].name === SYNC_LOCK_NAME) return;
        }
    }
    // Something may have changed while the answer was on its way.
    if (_syncPop.live !== "syncing" || _syncPop.manual || _syncPop.signingIn) return;
    if (typeof syncBusy !== "undefined" && syncBusy) return;
    var next = syncPopHasDirty() ? "error" : "synced";
    // Written here as well, so the other tabs that show the same stale "Syncing" follow (the storage event).
    try { localStorage.setItem("_syncState", next); } catch (e) {}
    _syncPop.live = next;
    syncPopRenderButton();
    syncPopRenderBody();
}

/* ===== Open and close ===== */

function syncPopClosed() {
    clearInterval(_syncPop.tick);
    _syncPop.tick = null;
    _syncPop.el = null;
    _syncPop.body = null;
    _syncPop.subEl = null;
    _syncPop.justSynced = false;
    if (_syncPop.errorShown) _syncPop.signInFailed = false;
    _syncPop.errorShown = false;
}

function openSyncPopup() {
    var btn = document.getElementById("sync-btn");
    if (!btn || typeof gOpenSurface !== "function") return;
    var cur = typeof gCurrentSurface === "function" ? gCurrentSurface() : null;
    if (cur && _syncPop.el && cur.el === _syncPop.el) {
        gCloseSurface("api");
        return;
    }

    syncPopReconcileStale();
    syncPopCheckMismatch();

    var pop = gEl("div", "g-pop sync-pop");
    pop.setAttribute("aria-label", "Sync");
    var close = gButton({ icon: "x", ariaLabel: "Close" });
    close.classList.add("sync-close");
    close.addEventListener("click", function () { gCloseSurface("api"); });
    var body = gEl("div", "sync-body g-scroll");
    pop.appendChild(close);
    pop.appendChild(body);
    _syncPop.el = pop;
    _syncPop.body = body;
    syncPopRenderBody();

    gOpenSurface(pop, {
        trigger: btn,
        kind: "popup",
        align: "end",
        sheet: true,
        initialFocus: body.querySelector("[data-sync-primary]") || undefined,
        onClose: syncPopClosed
    });

    // Keep "Last synced 2 minutes ago" honest while the popup stays open.
    _syncPop.tick = setInterval(function () {
        var sub = _syncPop.subEl;
        if (!sub || !sub.isConnected) return;
        var at = syncPopLastAt();
        if (at) sub.textContent = "Last synced " + gTimeAgo(at);
    }, 30000);
}

/* ===== Public hooks ===== */

function updateSyncUI(user) {
    if (user) {
        _syncPop.signingIn = false;
        _syncPop.signInFailed = false;
    } else {
        _syncPop.justSynced = false;
        _syncPop.mismatch = false;
    }
    syncPopRenderButton();
    syncPopRenderBody();
    if (user) syncPopCheckMismatch();
}

/* A page toast with the same signature the old bubble had. cls 'error' adds an alert icon. */
function showSyncBubble(text, cls) {
    if (typeof gToast !== "function") return;
    var isError = cls === "error";
    var t = gToast({ text: String(text || ""), icon: isError ? undefined : "check" });
    if (isError && t && t.el && typeof gIcon === "function") {
        var ico = gEl("span", "g-toast-ico");
        ico.appendChild(gIcon("circle-alert", 18));
        t.el.insertBefore(ico, t.el.firstChild);
    }
}

/* ===== Wiring ===== */

(function initSyncButton() {
    var btn = document.getElementById("sync-btn");
    if (!btn) return;

    _syncPop.live = syncPopInitialState();

    btn.addEventListener("click", openSyncPopup);

    window.addEventListener("syncstatechange", function (e) {
        var st = e && e.detail && e.detail.state;
        if (st !== "synced" && st !== "syncing" && st !== "error") return;
        _syncPop.live = st;
        if (st === "syncing" || st === "error") _syncPop.justSynced = false;
        syncPopRenderButton();
        syncPopRenderBody();
        if (st === "error") syncPopCheckMismatch();
    });

    // Back on this tab: a "Syncing" left behind by a closed tab is cleared.
    document.addEventListener("visibilitychange", function () {
        if (document.visibilityState === "visible") syncPopReconcileStale();
    });

    // Another tab changed the state.
    window.addEventListener("storage", function (e) {
        if (e.key !== "_syncState" && e.key !== "_lastSyncedAt") return;
        var st = syncPopStored();
        if (st === "synced" || st === "syncing" || st === "error") _syncPop.live = st;
        syncPopRenderButton();
        syncPopRenderBody();
    });

    updateSyncUI(getCurrentUser());
})();
