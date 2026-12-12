/*
 * Side panel, Accounts tab. Needs glass-ui.js, icons.js, accounts-core.js and glass/accounts-view.js.
 * Builds #panel-accounts the first time the tab is shown: the Google accounts view inside one card.
 * When the tab is shown again it looks for accounts again, unless a look just finished. If the
 * saved list changed while the tab was hidden (the new tab page rescanned), the view is drawn again.
 * panel.js loads after this file and fires 'paneltabchange'.
 */

var PANEL_ACC_RECENT_MS = 30000;

var panelAcc = {
  built: false,
  card: null,
  view: null,
  touched: 0,
  stale: false
};

document.addEventListener("paneltabchange", function (e) {
  if (!e.detail || e.detail.tab !== "accounts") return;
  if (!panelAcc.built) buildPanelAccounts();
  else panelAccShown();
});

function panelAccMount() {
  panelAcc.card.textContent = "";
  panelAcc.view = renderAccountsView(panelAcc.card, {});
  panelAcc.touched = Date.now();
  panelAcc.stale = false;
}

function buildPanelAccounts() {
  panelAcc.built = true;
  var pane = document.getElementById("panel-accounts");
  pane.textContent = "";
  panelAcc.card = gEl("section", "glass pacc-card");
  panelAcc.card.setAttribute("aria-label", "Google accounts");
  pane.appendChild(panelAcc.card);
  panelAccMount();

  // A look or a reorder finished (here or on another page of this browser).
  window.addEventListener("accountschange", function () { panelAcc.touched = Date.now(); });
  chrome.storage.onChanged.addListener(function (changes, areaName) {
    if (areaName !== "local" || !changes[MAIL_STORAGE_KEY]) return;
    var pane = document.getElementById("panel-accounts");
    if (pane && pane.hidden) panelAcc.stale = true;
  });
}

function panelAccShown() {
  if (panelAcc.stale) {
    if (panelAcc.view) panelAcc.view.destroy();
    panelAccMount();
    return;
  }
  if (Date.now() - panelAcc.touched < PANEL_ACC_RECENT_MS) return;
  if (panelAcc.view) panelAcc.view.refresh();
}
