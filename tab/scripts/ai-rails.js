/*
 * AI tools on both sides of the new tab. Display only: they are set up in the side panel (AI tab).
 * Needs ai-rails-store.js, favicon.js and glass/glass-ui.js (gEl, gLayer, gZoom) loaded first.
 *
 * Draws the same items twice and CSS (ai-rails.css) shows one set:
 *   #ai-rail-left, #ai-rail-right   fixed columns on the sides, 900px wide and up
 *   #ai-row                         one centred row between the search box and the shortcuts, under 900px
 * A side with no items draws nothing. A click opens the site in this tab, Ctrl, Cmd or middle click in a
 * new one (the link's own behaviour). The name shows in a small glass tip on hover and keyboard focus.
 * Changes made in the panel (or by sync) arrive through chrome.storage.onChanged and redraw at once.
 * readability.js measures the photo under the circles and sets --rail-a and the per-icon plate or ring.
 */

var AI_TIP_DELAY_MS = 300;
var AI_TIP_GAP = 12;          // px between a rail circle and its tip
var AI_TIP_GAP_ROW = 8;       // px under a row circle
var AI_FADE_ZONE = 24;        // px over which a circle fades at the edge of a scrolling rail

var aiRailsView = {
  sig: null,
  tip: null,
  tipFor: null,
  tipTimer: null
};

function aiRailsEls() {
  return {
    left: document.getElementById("ai-rail-left"),
    right: document.getElementById("ai-rail-right"),
    row: document.getElementById("ai-row")
  };
}

/* ===== Drawing ===== */

function aiMakeTile(item, side, where) {
  var a = document.createElement("a");
  a.className = "ai-tile";
  // The store only keeps http and https links (aiRailsCleanUrl); checked once more here.
  a.href = aiRailsCleanUrl(item.url) || "#";
  a.setAttribute("aria-label", item.name);
  a.draggable = false;
  a.dataset.aiSide = side;
  a.dataset.aiWhere = where;
  a.dataset.aiName = item.name;

  var disc = gEl("span", "ai-disc");
  var img = document.createElement("img");
  img.className = "ai-icon";
  img.alt = "";
  img.draggable = false;
  setFaviconWithFallback(img, item.url, { name: item.name, shape: "circle" });
  disc.appendChild(img);
  a.appendChild(disc);

  a.addEventListener("click", function (e) {
    aiTipHide(true);
    if (a.getAttribute("href") === "#") e.preventDefault();
  });
  a.addEventListener("dragstart", function (e) { e.preventDefault(); });
  a.addEventListener("pointerenter", function (e) {
    if (e.pointerType === "mouse" || e.pointerType === "pen") aiTipSoon(a);
  });
  a.addEventListener("pointerleave", function () {
    if (aiRailsView.tipFor === a && a.matches(":focus-visible")) return;
    aiTipHide(false);
  });
  a.addEventListener("focus", function () {
    if (a.matches(":focus-visible")) aiTipShow(a);
  });
  a.addEventListener("blur", function () {
    if (aiRailsView.tipFor === a) aiTipHide(false);
  });
  return a;
}

function aiRenderRails(value) {
  var rails = sanitizeAiRails(value);
  var sig = JSON.stringify(rails);
  if (sig === aiRailsView.sig) return;
  aiRailsView.sig = sig;
  aiTipHide(true);

  var els = aiRailsEls();
  ["left", "right"].forEach(function (side) {
    var rail = els[side];
    if (!rail) return;
    rail.replaceChildren();
    rails[side].forEach(function (item) { rail.appendChild(aiMakeTile(item, side, "rail")); });
    rail.hidden = rails[side].length === 0;
  });

  if (els.row) {
    els.row.replaceChildren();
    rails.left.forEach(function (item) { els.row.appendChild(aiMakeTile(item, "left", "row")); });
    if (rails.left.length && rails.right.length) {
      var div = gEl("span", "ai-row-div");
      div.setAttribute("aria-hidden", "true");
      els.row.appendChild(div);
    }
    rails.right.forEach(function (item) { els.row.appendChild(aiMakeTile(item, "right", "row")); });
    els.row.hidden = aiRailsCount(rails) === 0;
  }

  document.body.classList.toggle("has-ai-rails", aiRailsCount(rails) > 0);
  aiUpdateScroll();
}

/* ===== Short windows: a rail that does not fit scrolls, and its circles fade at the edges =====
   The fade is the circle's own opacity, not a mask on the rail: a mask would cut the circles' glass off
   from the photo behind them. */

function aiUpdateScroll() {
  var els = aiRailsEls();
  [els.left, els.right].forEach(function (rail) {
    if (!rail) return;
    rail.classList.remove("is-scroll");
    var scroll = !rail.hidden && rail.scrollHeight > rail.clientHeight + 1;
    rail.classList.toggle("is-scroll", scroll);
    aiUpdateFade(rail);
  });
}

function aiUpdateFade(rail) {
  var scroll = rail.classList.contains("is-scroll");
  var box = scroll ? rail.getBoundingClientRect() : null;
  Array.prototype.forEach.call(rail.querySelectorAll(".ai-disc"), function (disc) {
    if (!scroll) {
      disc.style.removeProperty("--ai-fade");
      return;
    }
    var r = disc.parentNode.getBoundingClientRect();
    var d = Math.min(r.top - box.top, box.bottom - r.bottom);
    var f = Math.max(0.15, Math.min(1, (d + AI_FADE_ZONE / 2) / AI_FADE_ZONE));
    if (f >= 1) disc.style.removeProperty("--ai-fade");
    else disc.style.setProperty("--ai-fade", String(Math.round(f * 100) / 100));
  });
}

/* ===== Name tip ===== */

function aiTipEl() {
  if (aiRailsView.tip && aiRailsView.tip.isConnected) return aiRailsView.tip;
  var tip = gEl("div", "ai-tip");
  tip.id = "ai-tip";
  tip.setAttribute("aria-hidden", "true");
  gLayer().appendChild(tip);
  aiRailsView.tip = tip;
  return tip;
}

// Waits a moment before the first tip. Moving from one circle to the next keeps it up without a wait.
function aiTipSoon(tile) {
  clearTimeout(aiRailsView.tipTimer);
  if (aiRailsView.tipFor && aiRailsView.tip && aiRailsView.tip.classList.contains("is-on")) {
    aiTipShow(tile);
    return;
  }
  aiRailsView.tipTimer = setTimeout(function () { aiTipShow(tile); }, AI_TIP_DELAY_MS);
}

function aiTipShow(tile) {
  clearTimeout(aiRailsView.tipTimer);
  if (!tile.isConnected || !tile.getClientRects().length) return;
  var tip = aiTipEl();
  var z = typeof gZoom === "function" ? gZoom() : 1;
  var r = tile.getBoundingClientRect();
  var where = tile.dataset.aiWhere === "row" ? "below" : tile.dataset.aiSide === "right" ? "right" : "left";
  var moved = aiRailsView.tipFor !== tile;
  tip.textContent = tile.dataset.aiName || tile.getAttribute("aria-label") || "";
  if (moved && tip.dataset.side !== where) {
    // A new direction starts from its own offset, with no slide across the page.
    tip.classList.remove("is-on");
    tip.classList.add("is-still");
    tip.dataset.side = where;
    void tip.offsetWidth;
    tip.classList.remove("is-still");
  }
  tip.style.left = tip.style.right = tip.style.top = "";
  if (where === "below") {
    tip.style.left = Math.round((r.left + r.right) / 2 / z) + "px";
    tip.style.top = Math.round(r.bottom / z + AI_TIP_GAP_ROW) + "px";
  } else {
    tip.style.top = Math.round((r.top + r.bottom) / 2 / z) + "px";
    if (where === "left") tip.style.left = Math.round(r.right / z + AI_TIP_GAP) + "px";
    else tip.style.right = Math.round((window.innerWidth - r.left) / z + AI_TIP_GAP) + "px";
  }
  aiRailsView.tipFor = tile;
  tip.classList.add("is-on");
}

function aiTipHide(now) {
  clearTimeout(aiRailsView.tipTimer);
  aiRailsView.tipFor = null;
  var tip = aiRailsView.tip;
  if (!tip) return;
  if (now) {
    tip.classList.add("is-still");
    tip.classList.remove("is-on");
    void tip.offsetWidth;
    tip.classList.remove("is-still");
  } else {
    tip.classList.remove("is-on");
  }
}

/* ===== Start ===== */

// The localStorage mirror (storage.js syncSet) draws the rails in the first frame. chrome.storage.local
// is read right after and wins.
function aiReadMirror() {
  try {
    var raw = localStorage.getItem(AI_RAILS_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

(function startAiRails() {
  aiRenderRails(aiReadMirror());
  getAiRails().then(aiRenderRails).catch(function () {});

  if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener(function (changes, area) {
      if (area !== "local" || !changes || !changes[AI_RAILS_KEY]) return;
      aiRenderRails(changes[AI_RAILS_KEY].newValue);
    });
  }

  var resizeTimer = null;
  window.addEventListener("resize", function () {
    aiTipHide(true);
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(aiUpdateScroll, 120);
  });
  var els = aiRailsEls();
  [els.left, els.right].forEach(function (rail) {
    if (!rail) return;
    rail.addEventListener("scroll", function () {
      aiTipHide(true);
      aiUpdateFade(rail);
    }, { passive: true });
  });
  document.addEventListener("visibilitychange", function () {
    if (document.hidden) aiTipHide(true);
  });
})();
