/*
 * Side panel, AI tab. Needs glass-ui.js, icons.js, ai-rails-store.js, favicon.js and utils.js.
 * The AI tools set up here show as round icons on the left and right of the new tab (tab/scripts/ai-rails.js).
 * Builds #panel-ai the first time the tab is shown:
 *   - "On your new tab": the left and the right list (icon, name, site, at most 6 each). Each row has a menu:
 *     move up or down, move to the other side, edit (name and link), remove (with Undo).
 *   - "Add to": a Left / Right choice, eight popular AI tools, and a link field for any other site.
 * Changes made anywhere (another panel, sync) arrive through chrome.storage.onChanged and redraw the lists.
 * panel.js loads after this file and fires 'paneltabchange'.
 */

var PANEL_AI_EMPTY = "Add AI tools here. They show as round icons on the sides of your new tab.";
var PANEL_AI_SIDE_EMPTY = "Nothing on this side yet.";
var PANEL_AI_HINT_OTHER = "Uses the site's own icon.";
var PANEL_AI_MSG_NO_UNDO = "Couldn't undo. The site is back already.";
var PANEL_AI_MSG_SAVE_FAILED = "Couldn't save. Try again.";
// Letter circle colours for the suggestions (white letter on each, so all are dark enough to read).
var PANEL_AI_MONO_COLORS = {
  chatgpt: "#0b7a60", claude: "#b4532f", gemini: "#1a5fd0", perplexity: "#14747f",
  copilot: "#5b50d6", grok: "#374151", mistral: "#c2410c", deepseek: "#3050c8"
};
var PANEL_AI_SIDE_LABEL ={ left: "Left side", right: "Right side" };

// Two more icons from the same Lucide set as tab/glass/icons.js, added here so the shared file stays as it is.
if (typeof G_ICON_DATA !== "undefined") {
  if (!G_ICON_DATA["chevron-up"]) G_ICON_DATA["chevron-up"] = [["path", { d: "m18 15-6-6-6 6" }]];
  if (!G_ICON_DATA.sparkles) {
    G_ICON_DATA.sparkles = [
      ["path", { d: "M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594z" }],
      ["path", { d: "M20 2v4" }], ["path", { d: "M22 4h-4" }], ["circle", { cx: "4", cy: "20", r: "2" }]
    ];
  }
}

var panelAi = {
  built: false,
  pane: null,
  listCard: null,
  listBody: null,
  addCard: null,
  grid: null,
  fullHint: null,
  seg: null,
  side: "left",
  rails: aiRailsEmpty(),
  // Everything that is stored (hidden items too). rails is only the shown part. Duplicate checks and the
  // limit for adding use all.
  all: aiRailsEmpty(),
  sig: null,
  editingId: null,
  editRow: null,
  focusId: null,
  input: null,
  addBtn: null,
  hint: null,
  error: null
};

document.addEventListener("paneltabchange", function (e) {
  if (!e.detail || e.detail.tab !== "ai") return;
  if (!panelAi.built) buildPanelAi();
  else panelAiLoad();
});

function panelAiToast(text, icon, handle) {
  gToast({ text: text, icon: icon, handle: handle || null, container: panelToastContainer() });
}

/* ===== Build ===== */

function buildPanelAi() {
  panelAi.built = true;
  var pane = document.getElementById("panel-ai");
  panelAi.pane = pane;
  pane.textContent = "";

  var list = gEl("section", "glass pai-card pai-lists");
  list.setAttribute("aria-labelledby", "pai-lists-title");
  var title = gEl("h2", "g-title pai-title", "On your new tab");
  title.id = "pai-lists-title";
  list.appendChild(title);
  panelAi.listBody = gEl("div", "pai-lists-body");
  list.appendChild(panelAi.listBody);
  panelAi.listCard = list;
  pane.appendChild(list);

  pane.appendChild(panelAiBuildAdd());

  chrome.storage.onChanged.addListener(function (changes, area) {
    if (area !== "local" || !changes || !changes[AI_RAILS_KEY]) return;
    panelAiRender(changes[AI_RAILS_KEY].newValue);
  });
  // The localStorage mirror (storage.js syncSet) draws the lists at once; chrome.storage.local follows.
  panelAiRender(panelAiReadMirror());
  panelAiLoad();
}

function panelAiReadMirror() {
  try {
    var raw = localStorage.getItem(AI_RAILS_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

function panelAiLoad() {
  return getAiRailsAll().then(panelAiRender).catch(function () { panelAiRender(null); });
}

/* ===== The two lists ===== */

function panelAiRender(value) {
  if (!panelAi.built) return;
  var all = sanitizeAiRailsAll(value);
  var rails = aiRailsDisplay(all);
  var sig = JSON.stringify(all);
  panelAi.rails = rails;
  panelAi.all = all;
  panelAiRenderGrid();
  if (sig === panelAi.sig) return;
  panelAi.sig = sig;

  if (panelAi.editingId && !aiRailsFind(rails, panelAi.editingId)) {
    panelAi.editingId = null;
    panelAi.editRow = null;
  }
  var active = document.activeElement;
  var hadFocus = !!(active && active !== document.body && panelAi.listBody.contains(active));
  var holder = hadFocus ? active.closest("[data-ai-id]") : null;
  var focusId = panelAi.focusId || (holder ? holder.dataset.aiId : null);

  var body = panelAi.listBody;
  body.replaceChildren();
  if (aiRailsCount(rails) === 0) {
    var empty = gEl("div", "pai-empty");
    var ico = gEl("span", "pai-empty-ico");
    ico.appendChild(gIcon("sparkles", 20));
    empty.appendChild(ico);
    empty.appendChild(gEl("p", "pai-empty-text", PANEL_AI_EMPTY));
    body.appendChild(empty);
  } else {
    ["left", "right"].forEach(function (side) { body.appendChild(panelAiGroup(side, rails[side], all[side].length - rails[side].length)); });
  }

  // The focus stays where it was (the edit form is moved, not rebuilt), else it goes to the same row.
  if (!hadFocus) return;
  if (active.isConnected) {
    active.focus({ preventScroll: true });
    return;
  }
  panelAi.focusId = focusId;
  panelAiRestoreFocus(true);
}

function panelAiGroup(side, items, hidden) {
  var group = gEl("div", "pai-group");
  var head = gEl("div", "pai-group-head");
  var label = gEl("h3", "g-section-label pai-group-label", PANEL_AI_SIDE_LABEL[side]);
  label.id = "pai-group-" + side;
  head.appendChild(label);
  // "6 of 6", and " · 1 hidden" when more are stored than shown (two computers each added a sixth one).
  var countText = items.length + " of " + AI_RAILS_MAX_PER_SIDE;
  var countLabel = items.length + " of " + AI_RAILS_MAX_PER_SIDE + " used";
  if (hidden > 0) {
    countText += " \u00b7 " + hidden + " hidden";
    countLabel += ", " + hidden + " hidden";
  }
  var count = gEl("span", "pai-count", countText);
  count.setAttribute("aria-label", countLabel);
  head.appendChild(count);
  group.appendChild(head);

  if (!items.length) {
    group.appendChild(gEl("p", "g-hint pai-side-empty", PANEL_AI_SIDE_EMPTY));
    return group;
  }
  var list = gEl("ul", "pai-list");
  list.setAttribute("aria-labelledby", label.id);
  items.forEach(function (item, index) {
    if (panelAi.editingId === item.id && panelAi.editRow) {
      list.appendChild(panelAi.editRow);
      return;
    }
    list.appendChild(panelAiRow(item, side, index, items.length));
  });
  group.appendChild(list);
  return group;
}

function panelAiIcon(url, name) {
  var box = gEl("span", "pai-ico");
  var img = document.createElement("img");
  img.className = "pai-fav";
  img.alt = "";
  img.draggable = false;
  setFaviconWithFallback(img, url, { name: name, shape: "circle" });
  box.appendChild(img);
  return box;
}

function panelAiRow(item, side, index, total) {
  var row = gEl("li", "pai-row");
  row.dataset.aiId = item.id;
  row.appendChild(panelAiIcon(item.url, item.name));
  var text = gEl("span", "pai-text");
  text.appendChild(gEl("span", "pai-name", item.name));
  var host = aiRailsHostKey(item.url);
  text.appendChild(gEl("span", "pai-host", host));
  row.appendChild(text);

  var more = gButton({ icon: "more-horizontal", ariaLabel: "Options for " + item.name });
  more.classList.add("pai-more");
  more.setAttribute("aria-haspopup", "menu");
  more.setAttribute("aria-expanded", "false");
  more.addEventListener("click", function () { panelAiOpenMenu(more, row, item, side, index, total); });
  row.appendChild(more);
  return row;
}

function panelAiOpenMenu(trigger, row, item, side, index, total) {
  var other = aiRailsOtherSide(side);
  var items = [];
  if (index > 0) items.push({ icon: "chevron-up", label: "Move up", run: function () { return moveAiRail(item.id, -1); } });
  if (index < total - 1) items.push({ icon: "chevron-down", label: "Move down", run: function () { return moveAiRail(item.id, 1); } });
  items.push({
    icon: "arrow-left-right",
    label: "Move to the " + other + " side",
    run: function () { return switchAiRailSide(item.id); }
  });
  items.push({ icon: "pencil", label: "Edit", run: function () { panelAiStartEdit(item.id); } });
  items.push({ icon: "trash-2", label: "Remove", danger: true, separatorBefore: true, run: function () { return panelAiRemove(item); } });

  trigger.setAttribute("aria-expanded", "true");
  gMenu({
    trigger: trigger,
    anchorRect: trigger.getBoundingClientRect(),
    align: "end",
    width: 240,
    sheetTitle: item.name,
    sheetSubtitle: aiRailsHostKey(item.url),
    onClose: function () { trigger.setAttribute("aria-expanded", "false"); },
    items: items.map(function (it) {
      return {
        icon: it.icon, label: it.label, danger: it.danger, separatorBefore: it.separatorBefore,
        onSelect: function () {
          panelAi.focusId = item.id;
          Promise.resolve(it.run()).catch(function (err) {
            panelAiToast(err && err.message ? err.message : PANEL_AI_MSG_SAVE_FAILED);
          }).then(panelAiLoad).then(function () { panelAiRestoreFocus(true); });
        }
      };
    })
  });
}

// Puts the focus back on the row the person was working on (its menu button), or on the list title.
function panelAiRestoreFocus(wanted) {
  var id = panelAi.focusId;
  if (!wanted || !id) return;
  var active = document.activeElement;
  if (active && active !== document.body && panelAi.listBody.contains(active) && active.isConnected) {
    var holder = active.closest("[data-ai-id]");
    if (holder && holder.dataset.aiId === id) { panelAi.focusId = null; return; }
  }
  var row = panelAi.listBody.querySelector('[data-ai-id="' + (window.CSS && CSS.escape ? CSS.escape(id) : id) + '"]');
  var target = row ? row.querySelector(".pai-more, input") : null;
  if (target) target.focus({ preventScroll: false });
  else if (panelAi.listCard) {
    var t = panelAi.listCard.querySelector(".pai-title");
    t.tabIndex = -1;
    t.focus({ preventScroll: true });
  }
  panelAi.focusId = null;
}

/* ===== Remove, with Undo ===== */

async function panelAiRemove(item) {
  var handle = await softDeleteAiRail(item.id);
  if (!handle) return;
  panelAiToast("Removed " + (handle.label || item.name), "trash", {
    commit: function () { return handle.commit(); },
    isDone: function () { return handle.isDone(); },
    undo: function () {
      return Promise.resolve(handle.undo()).then(function (ok) {
        if (!ok) panelAiToast(PANEL_AI_MSG_NO_UNDO);
        return ok;
      }, function () {
        panelAiToast(PANEL_AI_MSG_NO_UNDO);
        return false;
      });
    }
  });
}

/* ===== Edit (inline, in place of the row) ===== */

function panelAiStartEdit(id) {
  var found = aiRailsFind(panelAi.rails, id);
  if (!found) return;
  panelAi.editingId = id;
  panelAi.editRow = panelAiEditRow(found.item);
  panelAi.sig = null;
  panelAiRender(panelAi.all);
  var name = panelAi.editRow.querySelector("input");
  if (name) { name.focus(); name.select(); }
}

function panelAiEndEdit(id) {
  panelAi.editingId = null;
  panelAi.editRow = null;
  panelAi.focusId = id;
  panelAi.sig = null;
  panelAiRender(panelAi.all);
  panelAiRestoreFocus(true);
}

function panelAiField(labelText, value, type, id) {
  var row = gEl("div", "g-form-row");
  var label = gEl("label", "g-label", labelText);
  label.htmlFor = id;
  var input = gEl("input", "g-field");
  input.id = id;
  input.type = type;
  input.value = value;
  input.autocomplete = "off";
  input.spellcheck = false;
  row.appendChild(label);
  row.appendChild(input);
  return { row: row, input: input };
}

function panelAiEditRow(item) {
  var li = gEl("li", "pai-row pai-row--edit");
  li.dataset.aiId = item.id;
  var form = gEl("form", "pai-edit");
  form.noValidate = true;
  form.setAttribute("aria-label", "Edit " + item.name);
  var name = panelAiField("Name", item.name, "text", "pai-edit-name");
  name.input.maxLength = AI_RAILS_NAME_MAX;
  var link = panelAiField("Link", item.url, "url", "pai-edit-url");
  var error = gEl("p", "g-error");
  error.id = "pai-edit-error";
  error.setAttribute("role", "alert");
  error.hidden = true;
  link.input.setAttribute("aria-describedby", error.id);
  form.appendChild(name.row);
  form.appendChild(link.row);
  form.appendChild(error);

  var foot = gEl("div", "pai-edit-foot");
  var cancel = gButton({ kind: "quiet", label: "Cancel", small: true });
  var save = gButton({ kind: "primary", label: "Save", small: true });
  save.type = "submit";
  foot.appendChild(cancel);
  foot.appendChild(save);
  form.appendChild(foot);
  li.appendChild(form);

  function showError(input, message) {
    error.replaceChildren(gIcon("circle-alert", 14), gEl("span", "", message));
    error.hidden = false;
    name.input.removeAttribute("aria-invalid");
    link.input.removeAttribute("aria-invalid");
    input.setAttribute("aria-invalid", "true");
    input.focus();
  }
  [name.input, link.input].forEach(function (input) {
    input.addEventListener("input", function () {
      error.hidden = true;
      input.removeAttribute("aria-invalid");
    });
  });
  form.addEventListener("keydown", function (e) {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); panelAiEndEdit(item.id); }
  });
  cancel.addEventListener("click", function () { panelAiEndEdit(item.id); });
  form.addEventListener("submit", function (e) {
    e.preventDefault();
    if (!aiRailsCleanName(name.input.value)) { showError(name.input, AI_RAILS_MSG_EMPTY_NAME); return; }
    var check = panelAiCheckLink(link.input.value);
    if (!check.ok) { showError(link.input, check.message); return; }
    save.disabled = true;
    updateAiRail(item.id, { name: name.input.value, url: check.url }).then(function (ok) {
      save.disabled = false;
      if (!ok) panelAiToast("That one was already removed.");
      panelAiEndEdit(item.id);
    }, function (err) {
      save.disabled = false;
      var msg = err && err.message ? err.message : PANEL_AI_MSG_SAVE_FAILED;
      showError(msg === AI_RAILS_MSG_EMPTY_NAME ? name.input : link.input, msg);
    });
  });
  return li;
}

// Returns { ok, url, message }. A link typed without http needs a dot in its host (or be localhost), so a
// lone word like "claude" is caught.
function panelAiCheckLink(raw) {
  var v = String(raw || "").trim();
  if (!v) return { ok: false, message: AI_RAILS_MSG_EMPTY_LINK };
  var withScheme = aiRailsNormalizeInput(v);
  var url = aiRailsCleanUrl(withScheme);
  if (!url) return { ok: false, message: AI_RAILS_MSG_BAD_LINK };
  if (withScheme !== v) {
    var host = aiRailsHostKey(url);
    if (host !== "localhost" && host.indexOf(".") === -1) return { ok: false, message: AI_RAILS_MSG_BAD_LINK };
  }
  return { ok: true, url: url };
}

/* ===== Add ===== */

function panelAiBuildAdd() {
  var card = gEl("section", "glass pai-card pai-add");
  card.setAttribute("aria-labelledby", "pai-add-title");

  var head = gEl("div", "pai-add-head");
  var title = gEl("h2", "g-title pai-title", "Add to");
  title.id = "pai-add-title";
  head.appendChild(title);
  panelAi.seg = gSeg({
    role: "radiogroup",
    label: "Side to add to",
    items: [{ value: "left", text: "Left" }, { value: "right", text: "Right" }],
    value: panelAi.side,
    onChange: function (side) {
      panelAi.side = side;
      panelAiRenderGrid();
    }
  });
  panelAi.seg.el.classList.add("pai-seg");
  head.appendChild(panelAi.seg.el);
  card.appendChild(head);

  panelAi.grid = gEl("div", "pai-grid");
  panelAi.grid.setAttribute("role", "group");
  panelAi.grid.setAttribute("aria-label", "Popular AI tools");
  AI_RAILS_PROVIDERS.forEach(function (p) { panelAi.grid.appendChild(panelAiPick(p)); });
  card.appendChild(panelAi.grid);

  panelAi.fullHint = gEl("p", "g-hint pai-full");
  panelAi.fullHint.hidden = true;
  card.appendChild(panelAi.fullHint);

  var sep = gEl("div", "g-sep pai-sep");
  sep.setAttribute("role", "separator");
  card.appendChild(sep);

  var other = gEl("form", "pai-other");
  other.noValidate = true;
  var label = gEl("label", "g-label", "Other site");
  label.htmlFor = "pai-other-url";
  other.appendChild(label);
  var line = gEl("div", "pai-other-row");
  var input = gEl("input", "g-field");
  input.id = "pai-other-url";
  input.type = "url";
  input.placeholder = "https://";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.setAttribute("aria-describedby", "pai-other-hint pai-other-error");
  line.appendChild(input);
  var add = gButton({ kind: "primary", label: "Add" });
  add.type = "submit";
  line.appendChild(add);
  other.appendChild(line);
  var hint = gEl("p", "g-hint", PANEL_AI_HINT_OTHER);
  hint.id = "pai-other-hint";
  other.appendChild(hint);
  var error = gEl("p", "g-error");
  error.id = "pai-other-error";
  error.setAttribute("role", "alert");
  error.hidden = true;
  other.appendChild(error);
  card.appendChild(other);

  panelAi.input = input;
  panelAi.addBtn = add;
  panelAi.hint = hint;
  panelAi.error = error;
  input.addEventListener("input", panelAiClearOtherError);
  other.addEventListener("submit", function (e) {
    e.preventDefault();
    panelAiAddOther();
  });

  panelAi.addCard = card;
  return card;
}

function panelAiPick(p) {
  var b = gEl("button", "pai-pick");
  b.type = "button";
  b.dataset.key = p.key;
  var circle = gEl("span", "pai-pc");
  // A suggestion is only a letter circle: it never asks the provider's site for an icon. The real icon
  // loads (like a shortcut's) only after the person adds it.
  var mono = gEl("span", "pai-pick-fav", p.name.charAt(0).toUpperCase());
  mono.setAttribute("aria-hidden", "true");
  mono.style.cssText = "display:flex;align-items:center;justify-content:center;width:32px;height:32px;" +
    "border-radius:50%;color:#fff;font:600 16px/1 var(--font);background:" + (PANEL_AI_MONO_COLORS[p.key] || "#475569");
  circle.appendChild(mono);
  var check = gEl("span", "pai-chk");
  check.appendChild(gIcon("check", 11));
  check.hidden = true;
  circle.appendChild(check);
  b.appendChild(circle);
  b.appendChild(gEl("span", "pai-pick-name", p.name));
  b.addEventListener("click", function () {
    if (b.getAttribute("aria-disabled") === "true") return;
    panelAiAdd(p.url, p.name);
  });
  return b;
}

// Marks the providers that are already added (a check) and greys all of them when the side is full.
function panelAiRenderGrid() {
  if (!panelAi.grid) return;
  var rails = panelAi.all;
  var full = rails[panelAi.side].length >= AI_RAILS_MAX_PER_SIDE;
  Array.prototype.forEach.call(panelAi.grid.children, function (b) {
    var p = null;
    for (var i = 0; i < AI_RAILS_PROVIDERS.length; i++) if (AI_RAILS_PROVIDERS[i].key === b.dataset.key) p = AI_RAILS_PROVIDERS[i];
    if (!p) return;
    var added = !!aiRailsFindHost(rails, p.url, null);
    var off = added || full;
    b.setAttribute("aria-disabled", off ? "true" : "false");
    b.classList.toggle("is-added", added);
    b.querySelector(".pai-chk").hidden = !added;
    b.title = added ? "Already added" : "";
    b.setAttribute("aria-label", added ? p.name + ", already added" : "Add " + p.name + " to the " + panelAi.side + " side");
  });
  panelAi.fullHint.hidden = !full;
  if (full) panelAi.fullHint.textContent = aiRailsFullMessage(panelAi.side, rails[panelAi.side].length);
  if (panelAi.addBtn) panelAi.addBtn.disabled = full;
}

function panelAiAdd(url, name) {
  var side = panelAi.side;
  return addAiRail({ url: url, name: name, side: side }).then(function (item) {
    panelAiToast("Added " + item.name + " to the " + side + " side", "check");
    return item;
  }, function (err) {
    panelAiToast(err && err.message ? err.message : PANEL_AI_MSG_SAVE_FAILED);
    return null;
  });
}

function panelAiClearOtherError() {
  panelAi.error.hidden = true;
  panelAi.error.replaceChildren();
  panelAi.hint.hidden = false;
  panelAi.input.removeAttribute("aria-invalid");
}

function panelAiShowOtherError(message) {
  panelAi.error.replaceChildren(gIcon("circle-alert", 14), gEl("span", "", message));
  panelAi.error.hidden = false;
  panelAi.hint.hidden = true;
  panelAi.input.setAttribute("aria-invalid", "true");
  panelAi.input.focus();
}

function panelAiAddOther() {
  var check = panelAiCheckLink(panelAi.input.value);
  if (!check.ok) { panelAiShowOtherError(check.message); return; }
  if (aiRailsFindHost(panelAi.all, check.url, null)) { panelAiShowOtherError(AI_RAILS_MSG_DUPLICATE); return; }
  panelAi.addBtn.disabled = true;
  addAiRail({ url: check.url, name: aiRailsDefaultName(check.url), side: panelAi.side }).then(function (item) {
    panelAi.addBtn.disabled = false;
    panelAi.input.value = "";
    panelAiClearOtherError();
    panelAiToast("Added " + item.name + " to the " + panelAi.side + " side", "check");
  }, function (err) {
    panelAi.addBtn.disabled = false;
    panelAiShowOtherError(err && err.message ? err.message : PANEL_AI_MSG_SAVE_FAILED);
  });
}
