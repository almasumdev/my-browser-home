/*
 * Google accounts view. Shared by the new tab popup (scripts/mail.js) and the side panel.
 * Globals only. No DOM access when this file loads.
 * Needs glass/icons.js, glass/glass-ui.js, accounts-services.js and accounts-core.js loaded first.
 * Styles are in styles/mail.css.
 *
 *   renderAccountsView(container, {onClose, onResize, openLink}) -> {refresh(), destroy()}
 *     Builds the header (Look again, Add account) and the list into container. The container may be a
 *     popup, a sheet or the side panel body, the view never touches anything outside it.
 *       onClose()   called after a plain click on a service link, so a popup can close itself
 *       onResize()  called after the content changed size, so a popup can re-place itself
 *       openLink(url)  opens a plain click on a service link. Default: this page navigates to it
 *     destroy() stops late scan results from rendering into a view that is gone.
 *   gAccountAvatar(account)       the round avatar: the picture, or initials on a colour
 *   acvValidAccounts(list)        keeps only entries that have an email
 *   accountsRunScan()             one scan at a time, shared by everyone who asks
 *   accountsScanPending()         true while a scan is running
 *
 * window event 'accountschange' fires after a scan finishes or the order changes, so the account
 * button can repaint.
 *
 * Service links are hardcoded Google URLs behind the account chooser, with only the email added
 * (encoded). Account names, emails and pictures reach the page through textContent or img.src only.
 */

var _acvScan = null;
var _acvLastStatus = null;

/* ===== Data helpers ===== */

function acvValidAccounts(list) {
  return (Array.isArray(list) ? list : []).filter(function (a) {
    return a && typeof a === "object" && typeof a.email === "string" && a.email;
  });
}

function accountsScanPending() {
  return !!_acvScan;
}

function accountsRunScan() {
  if (_acvScan) return _acvScan;
  _acvScan = scanAccounts().catch(function () {
    return { status: "error", accounts: [] };
  }).then(function (r) {
    _acvScan = null;
    _acvLastStatus = r.status;
    window.dispatchEvent(new CustomEvent("accountschange"));
    return r;
  });
  return _acvScan;
}

async function acvLoadStored() {
  var raw = await getMailShortcuts();
  var list = Array.isArray(raw) ? raw : [];
  var valid = acvValidAccounts(list);
  var norm = await normalizeMailShortcuts(valid);
  if (norm.changed || valid.length !== list.length) await setMailShortcuts(norm.items);
  return norm.items;
}

/* ===== Avatar ===== */

function acvColorFor(key) {
  return stableColorFor(key);
}

/* The size comes from the --av variable on the element or a parent (36px in the list). */
function gAccountAvatar(account) {
  var name = account && typeof account.name === "string" ? account.name : "";
  var email = account && typeof account.email === "string" ? account.email : "";
  var wrap = gEl("span", "acv-av");
  wrap.setAttribute("aria-hidden", "true");
  wrap.style.setProperty("--av-bg", acvColorFor(email || name || "?"));
  var showInitials = function () {
    wrap.replaceChildren(document.createTextNode(acvInitials(name, email)));
  };
  var image = account && typeof account.image === "string" ? account.image.trim() : "";
  if (isRenderableMailImageUrl(image)) {
    var img = document.createElement("img");
    img.alt = "";
    img.draggable = false;
    img.addEventListener("error", showInitials);
    img.src = image;
    wrap.appendChild(img);
  } else {
    showInitials();
  }
  return wrap;
}

/* ===== Pieces ===== */

/* openLink(url) opens a plain click in the current tab. The new tab page navigates itself, the side
   panel passes its own that targets the active tab. Ctrl, Cmd, middle and Shift clicks keep the
   native new tab or window behaviour of the link (target _blank). */
function acvServiceLink(account, svc, onPlainClick, openLink) {
  var href = acvServiceUrl(account.email, svc);
  if (typeof isSafeNavigationUrl === "function" && !isSafeNavigationUrl(href)) return null;

  var a = document.createElement("a");
  a.className = "acv-svc";
  a.href = href;
  a.target = "_blank";
  a.rel = "noreferrer noopener";
  a.title = svc.title;
  a.setAttribute("aria-label", svc.title + ", " + account.email);

  var tile = gEl("span", "acv-tile");
  var img = document.createElement("img");
  img.className = "acv-ico";
  img.alt = "";
  img.loading = "lazy";
  img.decoding = "async";
  img.draggable = false;
  if (ACV_SERVICE_ICON_OVERRIDES[svc.key]) {
    img.addEventListener("error", function () {
      tile.replaceChildren(gEl("span", "acv-ico-letter", svc.title.charAt(0)));
    });
    img.src = ACV_SERVICE_ICON_OVERRIDES[svc.key];
  } else {
    setFaviconWithFallback(img, svc.targetUrl, { name: svc.title });
  }
  tile.appendChild(img);
  a.appendChild(tile);
  a.appendChild(gEl("span", "acv-label", svc.title));

  a.addEventListener("click", function (e) {
    if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    if (typeof openLink === "function") openLink(href);
    else window.location.href = href;
    onPlainClick();
  });
  return a;
}

function acvStatusLine(text) {
  var el = gEl("div", "acv-status");
  el.setAttribute("role", "status");
  var spin = gIcon("loader", 16);
  spin.classList.add("g-spin");
  el.appendChild(spin);
  el.appendChild(gEl("span", "", text));
  return el;
}

function acvSkeleton(count) {
  var wrap = gEl("div", "acv-skel");
  wrap.setAttribute("aria-hidden", "true");
  for (var i = 0; i < count; i++) {
    var row = gEl("div", "acv-skel-row");
    var top = gEl("div", "acv-top");
    var av = gEl("span", "g-skel acv-skel-av");
    var info = gEl("div", "acv-info");
    info.appendChild(gEl("span", "g-skel acv-skel-bar acv-skel-bar--a"));
    info.appendChild(gEl("span", "g-skel acv-skel-bar acv-skel-bar--b"));
    top.appendChild(av);
    top.appendChild(info);
    row.appendChild(top);
    var grid = gEl("div", "acv-svcs");
    for (var j = 0; j < ACV_SERVICES.length; j++) {
      var cell = gEl("span", "acv-svc");
      cell.appendChild(gEl("span", "g-skel acv-skel-tile"));
      cell.appendChild(gEl("span", "g-skel acv-skel-label acv-label"));
      grid.appendChild(cell);
    }
    row.appendChild(grid);
    wrap.appendChild(row);
  }
  return wrap;
}

/* Centered message for the none-found and error states. buttons: [{label, icon, kind, onClick}] */
function acvPanel(o) {
  var el = gEl("div", "acv-panel");
  el.setAttribute("role", "status");
  var ico = gEl("span", "acv-panel-ico" + (o.error ? " acv-panel-ico--err" : ""));
  ico.appendChild(gIcon(o.icon, 20));
  el.appendChild(ico);
  el.appendChild(gEl("p", "g-title", o.title));
  el.appendChild(gEl("p", "acv-panel-text", o.text));
  var row = gEl("div", "acv-panel-btns");
  o.buttons.forEach(function (b) {
    var btn = gButton({ kind: b.kind, label: b.label, icon: b.icon });
    btn.addEventListener("click", b.onClick);
    row.appendChild(btn);
  });
  el.appendChild(row);
  return el;
}

function acvOpenAddAccount() {
  window.open(ACV_ADD_ACCOUNT_URL, "_blank", "noopener,noreferrer");
}

/* ===== The view ===== */

function renderAccountsView(container, opts) {
  opts = opts || {};
  var onClose = typeof opts.onClose === "function" ? opts.onClose : function () {};
  var onResize = typeof opts.onResize === "function" ? opts.onResize : function () {};
  var openLink = typeof opts.openLink === "function" ? opts.openLink : null;

  var accounts = null;   /* null until storage has been read */
  var checking = false;
  var result = null;     /* last scan status: 'ok', 'none', 'error' or null */
  var destroyed = false;
  var dragFrom = null;

  var root = gEl("div", "acv");
  var head = gEl("div", "acv-head");
  var titles = gEl("div", "acv-titles");
  titles.appendChild(gEl("h2", "g-title", "Google accounts"));
  var sub = gEl("p", "g-sub");
  titles.appendChild(sub);
  var actions = gEl("div", "acv-actions");
  var lookBtn = gButton({ kind: "quiet", icon: "refresh-cw", ariaLabel: "Look again" });
  var addBtn = gButton({ kind: "quiet", icon: "plus", ariaLabel: "Add account" });
  actions.appendChild(lookBtn);
  actions.appendChild(addBtn);
  head.appendChild(titles);
  head.appendChild(actions);
  var body = gEl("div", "acv-body g-scroll");
  body.tabIndex = -1; /* a click in the list makes PageUp, PageDown and the arrows scroll it */
  root.appendChild(head);
  root.appendChild(body);
  container.appendChild(root);

  lookBtn.addEventListener("click", function () { runScan(); });
  addBtn.addEventListener("click", acvOpenAddAccount);

  function subtitle() {
    if (checking) return "Checking this browser";
    if (accounts && accounts.length) {
      return accounts.length + (accounts.length === 1 ? " account" : " accounts") + " in this browser";
    }
    if (accounts) return result === "error" ? "Something went wrong" : "None found";
    return "";
  }

  function buildRow(acct, idx) {
    var li = gEl("li", "acv-row");
    li.draggable = true;

    var top = gEl("div", "acv-top");
    var info = gEl("div", "acv-info");
    var nameEl = gEl("div", "acv-name", acct.name || acct.email);
    var emailEl = gEl("div", "acv-email", acct.email);
    nameEl.title = acct.name || acct.email;
    emailEl.title = acct.email;
    info.appendChild(nameEl);
    info.appendChild(emailEl);
    var grip = gEl("span", "acv-grip");
    grip.setAttribute("aria-hidden", "true");
    grip.appendChild(gIcon("grip-vertical", 16));
    top.appendChild(gAccountAvatar(acct));
    top.appendChild(info);
    top.appendChild(grip);
    li.appendChild(top);

    var svcs = gEl("div", "acv-svcs");
    ACV_SERVICES.forEach(function (svc) {
      var link = acvServiceLink(acct, svc, function () { setTimeout(onClose, 0); }, openLink);
      if (link) svcs.appendChild(link);
    });
    li.appendChild(svcs);

    wireDrag(li, idx);
    return li;
  }

  /* Drag to reorder. The order is saved with the accounts, so it survives a rescan. */
  function clearOver(li) { li.classList.remove("acv-over-top", "acv-over-bottom"); }

  function wireDrag(li, idx) {
    li.addEventListener("dragstart", function (e) {
      /* Links are draggable on their own. Dragging one must not start a row drag. */
      if (e.target && e.target.closest && e.target.closest("a,button")) {
        e.preventDefault();
        return;
      }
      dragFrom = idx;
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", "mail:" + idx);
      li.classList.add("acv-dragging");
    });
    li.addEventListener("dragend", function () {
      dragFrom = null;
      li.classList.remove("acv-dragging");
      Array.prototype.forEach.call(body.querySelectorAll(".acv-row"), clearOver);
    });
    li.addEventListener("dragover", function (e) {
      if (dragFrom === null) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      if (li.classList.contains("acv-dragging")) return;
      var rect = li.getBoundingClientRect();
      var before = e.clientY < rect.top + rect.height / 2;
      li.classList.toggle("acv-over-top", before);
      li.classList.toggle("acv-over-bottom", !before);
    });
    li.addEventListener("dragleave", function (e) {
      if (!li.contains(e.relatedTarget)) clearOver(li);
    });
    li.addEventListener("drop", async function (e) {
      e.preventDefault();
      e.stopPropagation();
      var data = e.dataTransfer.getData("text/plain") || "";
      clearOver(li);
      if (data.indexOf("mail:") !== 0) return;
      var fromIdx = parseInt(data.split(":")[1], 10);
      if (isNaN(fromIdx) || fromIdx === idx) return;
      var rect = li.getBoundingClientRect();
      var dropAfter = e.clientY >= rect.top + rect.height / 2;
      var toIdx = dropAfter ? idx + 1 : idx;
      if (fromIdx < toIdx) toIdx--;

      var mails = await getMailShortcuts();
      if (!Array.isArray(mails) || fromIdx < 0 || fromIdx >= mails.length) return;
      var moved = mails.splice(fromIdx, 1)[0];
      mails.splice(toIdx, 0, moved);
      await setMailShortcuts(mails);
      window.dispatchEvent(new CustomEvent("accountschange"));
      if (destroyed) return;
      accounts = acvValidAccounts(mails);
      render();
    });
  }

  function render() {
    if (destroyed) return;
    var hadFocus = body.contains(document.activeElement);
    var spin = lookBtn.querySelector(".g-ico");
    if (spin) spin.classList.toggle("g-spin", checking);
    if (checking) lookBtn.setAttribute("aria-disabled", "true");
    else lookBtn.removeAttribute("aria-disabled");
    sub.textContent = subtitle();
    body.replaceChildren();
    body.setAttribute("aria-busy", checking || accounts === null ? "true" : "false");

    if (accounts === null) {
      if (checking) body.appendChild(acvStatusLine("Looking for accounts signed in to this browser"));
      body.appendChild(acvSkeleton(2));
    } else if (!accounts.length) {
      if (checking) {
        body.appendChild(acvStatusLine("Looking for accounts signed in to this browser"));
        body.appendChild(acvSkeleton(2));
      } else if (result === "error") {
        body.appendChild(acvPanel({
          icon: "circle-alert", error: true,
          title: "Couldn't check your accounts",
          text: "Google didn't answer. Check your connection, then try again.",
          buttons: [{ kind: "primary", label: "Try again", icon: "refresh-cw", onClick: runScan }]
        }));
      } else {
        body.appendChild(acvPanel({
          icon: "user",
          title: "No Google accounts found",
          text: "Sign in to Google in this browser, then come back and press Look again.",
          buttons: [
            { kind: "primary", label: "Sign in to Google", onClick: acvOpenAddAccount },
            { kind: "quiet", label: "Look again", onClick: runScan }
          ]
        }));
      }
    } else {
      if (!checking && (result === "none" || result === "error")) {
        var note = gEl("p", "acv-note" + (result === "error" ? " acv-note--err" : ""),
          result === "error"
            ? "Couldn't check your accounts. Showing the ones saved earlier."
            : "Google didn't list any accounts. Showing the ones saved earlier.");
        note.setAttribute("role", "status");
        body.appendChild(note);
      }
      var list = gEl("ul", "acv-list");
      accounts.forEach(function (acct, idx) { list.appendChild(buildRow(acct, idx)); });
      body.appendChild(list);
    }

    /* The element that had focus is gone after a rebuild. Keep focus inside the view. */
    if (hadFocus && !root.contains(document.activeElement)) lookBtn.focus({ preventScroll: true });
    onResize();
  }

  function runScan() {
    if (checking || destroyed) return;
    checking = true;
    render();
    accountsRunScan().then(function (r) {
      checking = false;
      if (destroyed) return;
      result = r.status;
      accounts = acvValidAccounts(r.accounts);
      render();
    });
  }

  render();
  if (accountsScanPending()) runScan();

  acvLoadStored().then(function (list) {
    if (destroyed) return;
    if (accounts === null) accounts = list;
    if (result === null) result = _acvLastStatus;
    render();
    /* Nothing saved and nothing has been tried yet in this page: look now. */
    if (!accounts.length && _acvLastStatus === null && !checking) runScan();
  }, function () {
    if (destroyed) return;
    if (accounts === null) accounts = [];
    render();
  });

  return {
    refresh: runScan,
    destroy: function () { destroyed = true; }
  };
}
