/*
 * Side panel, Backgrounds tab. Needs theme-core.js, glass-ui.js, icons.js and storage.js.
 * Builds #panel-backgrounds the first time the tab is shown: a card with the photo in
 * use, then a scrolling list of every theme in groups. Picking a tile shows "Loading" on it,
 * gets the photo into themeCache (resolveThemeImage), and only then saves the choice
 * (persistThemeChoice), so the new tab page finds the photo ready when it hears about the change.
 * panel.js loads after this file and calls refreshPanelBackgrounds() when the data changes.
 */

var PANEL_BG_TIMEOUT_MS = 30000;
var PANEL_BG_SUBTITLE = "Fills the new tab page on every computer you sync";
var PANEL_BG_EMPTY_SUBTITLE = "Pick a photo below to change it";
var PANEL_BG_LOADING_SUBTITLE = "Getting the photo ready";

var panelBg = {
  built: false,
  currentUrl: null,
  loadingUrl: null,
  tiles: [],
  previewCard: null,
  list: null,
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

    pane.appendChild(panelBgList());
    pane.removeAttribute("aria-busy");
    renderPanelBgPreview();
    updatePanelBgTiles();
    panelBgScrollToCurrent();
  });
}

function panelBgSkeleton() {
  var wrap = gEl("div", "bg-skeleton");
  var preview = gEl("div", "glass bg-card");
  preview.appendChild(gEl("span", "g-skel bg-skel-media"));
  preview.appendChild(gEl("span", "g-skel bg-skel-title"));
  wrap.appendChild(preview);

  var list = gEl("div", "glass bg-list bg-skel-list");
  list.appendChild(gEl("span", "g-skel bg-skel-label"));
  var grid = gEl("div", "bg-grid");
  for (var i = 0; i < 6; i++) {
    var tile = gEl("div", "bg-skel-tile");
    tile.appendChild(gEl("span", "g-skel bg-skel-tile-media"));
    var line = gEl("span", "g-skel bg-skel-line");
    line.style.width = i % 2 ? "52%" : "68%";
    tile.appendChild(line);
    grid.appendChild(tile);
  }
  list.appendChild(grid);
  wrap.appendChild(list);
  return wrap;
}

// Themes of one group, in themes array order. A theme with no (or an unknown) group goes in the last group.
function panelBgGroupThemes(group, index) {
  var last = index === THEME_GROUPS.length - 1;
  return themes.filter(function (theme) {
    var known = THEME_GROUPS.some(function (g) { return g.id === theme.group; });
    return theme.group === group.id || (last && !known);
  });
}

function panelBgList() {
  var list = gEl("section", "glass bg-list");
  list.setAttribute("aria-label", "All backgrounds");
  panelBg.list = list;
  panelBg.tiles = [];

  THEME_GROUPS.forEach(function (group, index) {
    var members = panelBgGroupThemes(group, index);
    if (!members.length) return;
    var section = gEl("section", "bg-group");
    var label = gEl("h3", "g-section-label bg-group-label", group.name);
    label.id = "bg-group-" + group.id;
    section.appendChild(label);

    var grid = gEl("div", "bg-grid");
    grid.setAttribute("role", "group");
    grid.setAttribute("aria-labelledby", label.id);
    members.forEach(function (theme) {
      var tile = panelBgTile(theme);
      grid.appendChild(tile);
      panelBg.tiles.push(tile);
    });
    section.appendChild(grid);
    list.appendChild(section);
  });

  list.addEventListener("keydown", panelBgKeydown);
  return list;
}

function panelBgTile(theme) {
  var tile = gEl("button", "bg-tile");
  tile.type = "button";
  tile.tabIndex = -1;
  tile.dataset.url = theme.url;
  tile.setAttribute("aria-label", theme.name);
  tile.setAttribute("aria-pressed", "false");

  var media = gEl("span", "bg-tile-media");
  var img = gEl("img", "bg-tile-img");
  img.alt = "";
  img.decoding = "async";
  img.dataset.themeUrl = theme.url;
  img.onload = function () { media.classList.add("is-ready"); };
  img.onerror = function () { media.classList.add("is-failed"); };
  media.appendChild(img);

  var fail = gEl("span", "bg-tile-fail");
  fail.appendChild(gIcon("image", 20));
  media.appendChild(fail);

  var check = gEl("span", "bg-tile-check");
  check.appendChild(gIcon("check", 14));
  media.appendChild(check);

  var loading = gEl("span", "bg-tile-loading");
  var spin = gIcon("loader", 14);
  spin.classList.add("g-spin");
  loading.appendChild(spin);
  loading.appendChild(gEl("span", "", "Loading"));
  media.appendChild(loading);

  tile.appendChild(media);
  tile.appendChild(gEl("span", "bg-tile-name", theme.name));

  // Not getThemePreviewUrl: its placeholder prints the name on a gradient. Show the shimmer until the photo is here.
  var known = cachedThemePreviews[theme.url] || (cachedTheme && cachedTheme.url === theme.url && cachedTheme.dataUrl);
  if (known) {
    img.src = known;
  } else {
    downloadThemePreview(theme.url).then(function (dataUrl) {
      if (dataUrl) img.src = dataUrl;
      else media.classList.add("is-failed");
    });
  }

  tile.addEventListener("click", function () {
    panelBgSetTabStop(tile);
    pickPanelBackground(theme);
  });
  return tile;
}

// First build only: if the photo in use is below the visible part of the list, bring it into view.
function panelBgScrollToCurrent() {
  var list = panelBg.list;
  var tile = panelBgCurrentTile();
  if (!list || !tile) return;
  var listRect = list.getBoundingClientRect();
  var tileRect = tile.getBoundingClientRect();
  if (tileRect.bottom <= listRect.bottom) return;
  list.scrollTop += (tileRect.top + tileRect.height / 2) - (listRect.top + listRect.height / 2);
}

function panelBgCurrentTile() {
  for (var i = 0; i < panelBg.tiles.length; i++) {
    if (panelBg.tiles[i].dataset.url === panelBg.currentUrl) return panelBg.tiles[i];
  }
  return null;
}

/* ===== Keyboard ===== */

// Roving tabindex: one tile is in the tab order. Left and right go to the next tile in reading
// order, up and down to the tile above or below (closest left edge), across group labels.
function panelBgKeydown(e) {
  var cur = e.target.closest && e.target.closest(".bg-tile");
  if (!cur) return;
  var tiles = panelBg.tiles;
  var i = tiles.indexOf(cur);
  var next = null;
  if (e.key === "ArrowRight") next = tiles[i + 1];
  else if (e.key === "ArrowLeft") next = tiles[i - 1];
  else if (e.key === "Home") next = tiles[0];
  else if (e.key === "End") next = tiles[tiles.length - 1];
  else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    var r = cur.getBoundingClientRect();
    var bestScore = Infinity;
    tiles.forEach(function (tile) {
      var q = tile.getBoundingClientRect();
      var dy = e.key === "ArrowDown" ? q.top - r.top : r.top - q.top;
      if (dy < 4) return;
      var score = dy * 1000 + Math.abs(q.left - r.left);
      if (score < bestScore) { bestScore = score; next = tile; }
    });
  } else return;

  e.preventDefault();
  if (!next) return;
  panelBgSetTabStop(next);
  next.focus();
  next.scrollIntoView({ block: "nearest" });
}

function panelBgSetTabStop(tile) {
  panelBg.tiles.forEach(function (t) { t.tabIndex = t === tile ? 0 : -1; });
}

/* ===== Render ===== */

function renderPanelBgPreview() {
  var card = panelBg.previewCard;
  if (!card) return;
  card.textContent = "";
  var loading = !!panelBg.loadingUrl;
  card.classList.toggle("is-loading", loading);

  var url = panelBg.loadingUrl || panelBg.currentUrl;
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
  if (loading) {
    var spin = gIcon("loader", 14);
    spin.classList.add("g-spin");
    pill.appendChild(spin);
    pill.appendChild(gEl("span", "", "Loading"));
  } else {
    pill.appendChild(gEl("span", "bg-pill-dot"));
    pill.appendChild(gEl("span", "", "In use"));
  }
  media.appendChild(pill);
  card.appendChild(media);

  var text = gEl("div", "bg-preview-text");
  text.appendChild(gEl("h2", "bg-preview-name", url ? panelBgThemeName(url) : "Default background"));
  var sub = loading ? PANEL_BG_LOADING_SUBTITLE : (url ? PANEL_BG_SUBTITLE : PANEL_BG_EMPTY_SUBTITLE);
  text.appendChild(gEl("p", "g-sub", sub));
  card.appendChild(text);
}

function updatePanelBgTiles() {
  if (panelBg.list) panelBg.list.classList.toggle("is-busy", !!panelBg.loadingUrl);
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
  if (!panelBg.tiles.some(function (t) { return t.tabIndex === 0; }) && panelBg.tiles.length) {
    panelBgSetTabStop(panelBgCurrentTile() || panelBg.tiles[0]);
  }
}

// Called by panel.js when customBg or themeCache changed somewhere.
function refreshPanelBackgrounds() {
  if (!panelBg.built || !panelBg.previewCard) return;
  syncGet("customBg").then(function (saved) {
    if (panelBg.loadingUrl) return;
    panelBg.currentUrl = typeof saved === "string" && getThemeByUrl(saved) ? saved : null;
    renderPanelBgPreview();
    updatePanelBgTiles();
    var focusInside = panelBg.list && panelBg.list.contains(document.activeElement);
    if (!focusInside && panelBg.tiles.length) panelBgSetTabStop(panelBgCurrentTile() || panelBg.tiles[0]);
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
  renderPanelBgPreview();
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
    gToast({ text: "Couldn't load that background. Check your connection and try again.", container: panelToastContainer() });
  }

  panelBg.loadingUrl = null;
  renderPanelBgPreview();
  updatePanelBgTiles();
}
