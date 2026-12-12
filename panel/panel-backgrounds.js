/*
 * Side panel, Backgrounds tab. Needs theme-core.js, glass-ui.js, icons.js and storage.js.
 * Builds #panel-backgrounds the first time the tab is shown: a card with the photo in
 * use, then a grid of every theme. Picking a tile shows "Loading" on it, gets the photo
 * into themeCache (resolveThemeImage), and only then saves the choice (persistThemeChoice),
 * so the new tab page finds the photo ready when it hears about the change.
 * panel.js loads after this file and calls refreshPanelBackgrounds() when the data changes.
 */

var PANEL_BG_TIMEOUT_MS = 30000;
var PANEL_BG_SUBTITLE = "Fills the new tab page on every computer you sync";
var PANEL_BG_EMPTY_SUBTITLE = "Pick a photo below to change it";

var panelBg = {
  built: false,
  currentUrl: null,
  loadingUrl: null,
  tiles: [],
  previewCard: null,
  live: null
};

document.addEventListener("paneltabchange", function (e) {
  if (e.detail && e.detail.tab === "backgrounds" && !panelBg.built) buildPanelBackgrounds();
});

function panelBgLive(text) {
  if (panelBg.live) panelBg.live.textContent = text;
}

function panelBgThemeName(url) {
  var theme = getThemeByUrl(url);
  return theme ? theme.name : "";
}

/* ===== Build ===== */

function buildPanelBackgrounds() {
  panelBg.built = true;
  var pane = document.getElementById("panel-backgrounds");
  pane.textContent = "";
  pane.setAttribute("aria-busy", "true");
  pane.appendChild(panelBgSkeleton());

  var ready = typeof panelThemeReady !== "undefined" && panelThemeReady ? panelThemeReady : Promise.resolve();
  ready.then(function () {
    return syncGet("customBg");
  }).then(function (saved) {
    panelBg.currentUrl = typeof saved === "string" && getThemeByUrl(saved) ? saved : null;
    pane.textContent = "";

    panelBg.live = gEl("div", "panel-sr");
    panelBg.live.setAttribute("role", "status");
    pane.appendChild(panelBg.live);

    panelBg.previewCard = gEl("section", "glass bg-card bg-preview");
    panelBg.previewCard.setAttribute("aria-label", "Background in use");
    pane.appendChild(panelBg.previewCard);

    pane.appendChild(panelBgGridCard());
    pane.removeAttribute("aria-busy");
    renderPanelBgPreview();
    updatePanelBgTiles();
  });
}

function panelBgSkeleton() {
  var wrap = gEl("div", "bg-skeleton");
  var preview = gEl("div", "glass bg-card");
  preview.appendChild(gEl("span", "g-skel bg-skel-media"));
  preview.appendChild(gEl("span", "g-skel bg-skel-line"));
  wrap.appendChild(preview);
  var grid = gEl("div", "glass bg-card");
  var cells = gEl("div", "bg-grid");
  for (var i = 0; i < 8; i++) cells.appendChild(gEl("span", "g-skel bg-skel-tile"));
  grid.appendChild(cells);
  wrap.appendChild(grid);
  return wrap;
}

function panelBgGridCard() {
  var card = gEl("section", "glass bg-card bg-grid-card");
  card.appendChild(gEl("h2", "bg-card-title", "Backgrounds"));
  var grid = gEl("div", "bg-grid");
  grid.setAttribute("role", "group");
  grid.setAttribute("aria-label", "Backgrounds");
  panelBg.tiles = themes.map(function (theme) {
    var tile = panelBgTile(theme);
    grid.appendChild(tile);
    return tile;
  });
  card.appendChild(grid);
  return card;
}

function panelBgTile(theme) {
  var tile = gEl("button", "bg-tile");
  tile.type = "button";
  tile.dataset.url = theme.url;
  tile.setAttribute("aria-label", theme.name);
  tile.setAttribute("aria-pressed", "false");

  var img = gEl("img", "bg-tile-img");
  img.alt = "";
  img.decoding = "async";
  img.dataset.themeUrl = theme.url;
  img.src = getThemePreviewUrl(theme.url);
  ensureThemePreview(theme.url, img);
  tile.appendChild(img);

  tile.appendChild(gEl("span", "bg-tile-name", theme.name));

  var check = gEl("span", "bg-tile-check");
  check.appendChild(gIcon("check", 14));
  tile.appendChild(check);

  var loading = gEl("span", "bg-tile-loading");
  var spin = gIcon("loader", 14);
  spin.classList.add("g-spin");
  loading.appendChild(spin);
  loading.appendChild(gEl("span", "", "Loading"));
  tile.appendChild(loading);

  tile.addEventListener("click", function () { pickPanelBackground(theme); });
  return tile;
}

/* ===== Render ===== */

function renderPanelBgPreview() {
  var card = panelBg.previewCard;
  if (!card) return;
  card.textContent = "";

  var url = panelBg.currentUrl;
  var media = gEl("div", "bg-preview-media");
  if (url) {
    var img = gEl("img", "bg-preview-img");
    img.alt = "";
    img.dataset.themeUrl = url;
    img.src = cachedTheme && cachedTheme.url === url && cachedTheme.dataUrl ? cachedTheme.dataUrl : getThemePreviewUrl(url);
    ensureThemePreview(url, img);
    media.appendChild(img);
  } else {
    media.classList.add("bg-preview-media--plain");
  }
  var pill = gEl("span", "bg-pill");
  pill.appendChild(gEl("span", "bg-pill-dot"));
  pill.appendChild(gEl("span", "", "In use"));
  media.appendChild(pill);
  card.appendChild(media);

  var text = gEl("div", "bg-preview-text");
  text.appendChild(gEl("h2", "bg-preview-name", url ? panelBgThemeName(url) : "Default background"));
  text.appendChild(gEl("p", "g-sub", url ? PANEL_BG_SUBTITLE : PANEL_BG_EMPTY_SUBTITLE));
  card.appendChild(text);
}

function updatePanelBgTiles() {
  panelBg.tiles.forEach(function (tile) {
    var url = tile.dataset.url;
    var current = url === panelBg.currentUrl;
    var loading = url === panelBg.loadingUrl;
    var name = panelBgThemeName(url);
    tile.classList.toggle("is-current", current);
    tile.classList.toggle("is-loading", loading);
    tile.setAttribute("aria-pressed", current ? "true" : "false");
    tile.setAttribute("aria-label", loading ? name + ", loading" : name);
    if (loading) tile.setAttribute("aria-busy", "true");
    else tile.removeAttribute("aria-busy");
  });
}

// Called by panel.js when customBg or themeCache changed somewhere.
function refreshPanelBackgrounds() {
  if (!panelBg.built || !panelBg.previewCard) return;
  syncGet("customBg").then(function (saved) {
    if (panelBg.loadingUrl) return;
    panelBg.currentUrl = typeof saved === "string" && getThemeByUrl(saved) ? saved : null;
    renderPanelBgPreview();
    updatePanelBgTiles();
  });
}

/* ===== Pick ===== */

function panelBgTimeout(promise, ms) {
  return new Promise(function (resolve, reject) {
    var timer = setTimeout(function () { reject(new Error("timeout")); }, ms);
    promise.then(function (value) {
      clearTimeout(timer);
      resolve(value);
    }, function (error) {
      clearTimeout(timer);
      reject(error);
    });
  });
}

// One pick at a time, so the photo in themeCache always matches the saved choice.
async function pickPanelBackground(theme) {
  if (panelBg.loadingUrl || theme.url === panelBg.currentUrl) return;
  panelBg.loadingUrl = theme.url;
  updatePanelBgTiles();
  panelBgLive("Loading " + theme.name);

  try {
    var result = await panelBgTimeout(resolveThemeImage(theme.url), PANEL_BG_TIMEOUT_MS);
    await persistThemeChoice(theme.url);
    panelBg.currentUrl = theme.url;
    applyPanelBackdrop({ dataUrl: result.dataUrl, brightness: result.brightness, glass: result.glass });
    panelBgLive(theme.name + " is now your background");
  } catch (e) {
    panelBgLive("");
    gToast({ text: "Couldn't load that background. Try again.", container: panelToastContainer() });
  }

  panelBg.loadingUrl = null;
  renderPanelBgPreview();
  updatePanelBgTiles();
}
