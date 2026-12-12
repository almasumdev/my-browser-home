const shortcutList = document.getElementById("shortcut-grid");
const shortcutScrim = document.getElementById("shortcut-scrim");
const shortcutDialog = document.getElementById("shortcut-dialog");
const shortcutForm = document.getElementById("shortcut-form");
const shortcutNameInput = document.getElementById("shortcut-name");
const shortcutUrlInput = document.getElementById("shortcut-url");
const shortcutLocalUrlInput = document.getElementById("shortcut-local-url");
const shortcutTitle = document.getElementById("shortcut-dialog-title");
const closeShortcutDialog = document.getElementById("close-shortcut-dialog");
const shortcutCancelBtn = document.getElementById("shortcut-cancel");
const shortcutSaveBtn = document.getElementById("shortcut-save");
const syncNameBtn = document.getElementById("sync-name-btn");
const shortcutUrlError = document.getElementById("shortcut-url-error");
const shortcutNameError = document.getElementById("shortcut-name-error");
const shortcutLocalError = document.getElementById("shortcut-local-error");
const shortcutUrlHint = document.getElementById("shortcut-url-hint");
const shortcutLocalHint = document.getElementById("shortcut-local-hint");

let editingShortcut = null;
let shortcutSaving = false;

var SHORTCUT_MSG_LINK_EMPTY = "Add a link, like https://example.com.";
var SHORTCUT_MSG_LINK_SCHEME = "Start the link with https:// so it opens.";
var SHORTCUT_MSG_NAME_EMPTY = "Add a name, or press Use name from link.";
var SHORTCUT_MSG_LOCAL_SCHEME = "This link type isn't supported. Use a link that starts with http or https.";
var SHORTCUT_MSG_NO_UNDO = "Couldn't undo. It was already removed.";

/* ===== Opening a shortcut ===== */

function openShortcutInNewTab(shortcut, url) {
  if (typeof openSavedItemInNewTab === "function") {
    openSavedItemInNewTab("shortcut", shortcut.id, url);
  } else if (isSafeNavigationUrl(url)) {
    window.open(url, "_blank");
  }
}

/* ===== Undo handles ===== */

// Wraps a store handle for gToast. When Undo is not possible (already committed, or the item was
// deleted on another computer meanwhile) it says so in a new toast. The grid is redrawn either way.
function wrapShortcutUndoHandle(handle) {
  return {
    commit: function () { return handle.commit(); },
    isDone: function () { return handle.isDone(); },
    undo: async function () {
      var ok = false;
      try { ok = (await handle.undo()) === true; } catch (e) { ok = false; }
      await renderShortcuts();
      refreshShortcutFavicons();
      if (!ok) gToast({ text: SHORTCUT_MSG_NO_UNDO });
      return ok;
    }
  };
}

async function deleteShortcutWithUndo(shortcut) {
  var handle = await softDeleteShortcut(shortcut.id);
  await renderShortcuts();
  refreshShortcutFavicons();
  if (!handle) return;
  gToast({
    text: "Deleted " + (handle.label || shortcut.name),
    icon: "trash",
    handle: wrapShortcutUndoHandle(handle)
  });
}

/* ===== The tiles ===== */

async function renderShortcuts() {
  var shortcuts = await getShortcuts();
  var localLinks = await getShortcutLocalLinks();
  if (!Array.isArray(shortcuts)) shortcuts = [];
  shortcuts = shortcuts.filter(function (s) { return s && s.url; });
  if (typeof assignSyncPositions === "function") assignSyncPositions(shortcuts);

  shortcutList.innerHTML = "";
  for (const [index, shortcut] of shortcuts.entries()) {
    const effectiveUrl = typeof getResolvedItemUrl === "function"
      ? getResolvedItemUrl(shortcut, localLinks)
      : shortcut.url;

    const div = document.createElement("div");
    div.className = "shortcut-item";
    div.draggable = true;

    const link = document.createElement("a");
    var linkHref = effectiveUrl || shortcut.url;
    link.href = (typeof isSafeNavigationUrl === "function" && !isSafeNavigationUrl(linkHref)) ? "#" : linkHref;
    link.dataset.shortcutId = shortcut.id;
    link.draggable = false;

    const iconWrap = document.createElement("div");
    iconWrap.className = "shortcut-icon-wrapper";

    const img = document.createElement("img");
    img.className = "shortcut-icon";
    img.alt = "";
    img.draggable = false;
    img.dataset.shortcutId = shortcut.id;
    img.dataset.faviconKind = "shortcut";
    setFaviconWithFallback(img, effectiveUrl || shortcut.url, shortcut.favicon);
    iconWrap.appendChild(img);

    const label = document.createElement("div");
    label.className = "shortcut-label";
    label.textContent = shortcut.name;

    link.appendChild(iconWrap);
    link.appendChild(label);

    link.addEventListener("mousedown", function (e) {
      if (e.button === 1) e.preventDefault();
    });
    link.addEventListener("click", function (e) {
      e.preventDefault();
      if (e.metaKey || e.ctrlKey) {
        openShortcutInNewTab(shortcut, effectiveUrl || shortcut.url);
        return;
      }
      if (typeof openSavedItemInCurrentTab === "function") {
        openSavedItemInCurrentTab("shortcut", shortcut.id, effectiveUrl || shortcut.url);
      } else if (isSafeNavigationUrl(effectiveUrl || shortcut.url)) {
        window.location.href = effectiveUrl || shortcut.url;
      }
    });
    link.addEventListener("auxclick", function (e) {
      if (e.button !== 1) return;
      e.preventDefault();
      e.stopPropagation();
      openShortcutInNewTab(shortcut, effectiveUrl || shortcut.url);
    });

    const menuBtn = document.createElement("button");
    menuBtn.type = "button";
    menuBtn.className = "shortcut-menu-btn";
    menuBtn.setAttribute("aria-label", "Shortcut options");
    menuBtn.setAttribute("aria-haspopup", "menu");
    menuBtn.setAttribute("aria-expanded", "false");
    menuBtn.draggable = false;
    menuBtn.appendChild(gIcon("more-vertical", 16));

    menuBtn.addEventListener("click", function (e) {
      e.stopPropagation();
      openShortcutMenu(menuBtn, div, shortcut, effectiveUrl || shortcut.url);
    });

    var dragCounter = 0;

    div.addEventListener("dragstart", (e) => {
      gDisarmAll();
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", String(index));
      div.classList.add("dragging");
    });

    div.addEventListener("dragend", () => {
      div.classList.remove("dragging");
      document.querySelectorAll(".shortcut-item").forEach(item => {
        item.classList.remove("drag-over", "drag-insert-before", "drag-insert-after");
        item._dragCounter = 0;
      });
    });

    function computeDropZone(e) {
      var rect = div.getBoundingClientRect();
      var pct = (e.clientX - rect.left) / rect.width;
      if (pct < 0.25) return "before";
      if (pct > 0.75) return "after";
      return "swap";
    }

    div.addEventListener("dragover", (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      if (div.classList.contains("add-shortcut-btn") || div.classList.contains("dragging")) return;
      var zone = computeDropZone(e);
      div.classList.remove("drag-over", "drag-insert-before", "drag-insert-after");
      if (zone === "before") div.classList.add("drag-insert-before");
      else if (zone === "after") div.classList.add("drag-insert-after");
      else div.classList.add("drag-over");
    });

    div.addEventListener("dragenter", (e) => {
      e.preventDefault();
      div._dragCounter = (div._dragCounter || 0) + 1;
    });

    div.addEventListener("dragleave", () => {
      div._dragCounter = (div._dragCounter || 0) - 1;
      if (div._dragCounter <= 0) {
        div.classList.remove("drag-over", "drag-insert-before", "drag-insert-after");
      }
    });

    div.addEventListener("drop", async (e) => {
      e.preventDefault();
      e.stopPropagation();
      div._dragCounter = 0;
      div.classList.remove("drag-over", "drag-insert-before", "drag-insert-after");
      const fromIndex = parseInt(e.dataTransfer.getData("text/plain"), 10);
      if (isNaN(fromIndex) || fromIndex === index) return;

      var zone = computeDropZone(e);

      var all = await getShortcuts();
      if (!Array.isArray(all)) all = [];
      if (fromIndex < 0 || fromIndex >= all.length || index < 0 || index >= all.length) return;

      if (zone === "swap") {
        if (typeof swapSyncOrderItems === "function") swapSyncOrderItems(all, fromIndex, index);
      } else {
        var insertAt;
        if (zone === "before") {
          insertAt = fromIndex < index ? index - 1 : index;
        } else { // after
          insertAt = fromIndex < index ? index : index + 1;
        }
        if (typeof moveSyncOrderItem === "function") moveSyncOrderItem(all, fromIndex, insertAt);
      }

      if (typeof assignSyncPositions === "function") assignSyncPositions(all);
      await setShortcuts(all);
      // Re-render so indices captured in closures stay consistent with state
      await renderShortcuts();
      refreshShortcutFavicons();
    });

    div.appendChild(link);
    div.appendChild(menuBtn);
    shortcutList.appendChild(div);
  }

  addAddShortcutButton();
}

function addAddShortcutButton() {
  const addShortcutButton = document.createElement("button");
  addShortcutButton.type = "button";
  addShortcutButton.classList.add("shortcut-item", "add-shortcut-btn");

  const iconDiv = document.createElement("div");
  iconDiv.className = "add-icon";
  iconDiv.textContent = "+";

  const textDiv = document.createElement("div");
  textDiv.className = "add-text";
  textDiv.textContent = "Add shortcut";

  addShortcutButton.appendChild(iconDiv);
  addShortcutButton.appendChild(textDiv);

  addShortcutButton.addEventListener("dragover", (e) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
  });

  addShortcutButton.addEventListener("drop", async (e) => {
    e.preventDefault();
    e.stopPropagation();
    const fromIndex = parseInt(e.dataTransfer.getData("text/plain"), 10);
    if (isNaN(fromIndex)) return;

    var all = await getShortcuts();
    if (!Array.isArray(all)) all = [];
    if (fromIndex >= 0 && fromIndex < all.length) {
      if (typeof moveSyncOrderItem === "function") moveSyncOrderItem(all, fromIndex, all.length - 1);
      if (typeof assignSyncPositions === "function") assignSyncPositions(all);
      await setShortcuts(all);
      await renderShortcuts();
      refreshShortcutFavicons();
    }
  });

  addShortcutButton.addEventListener("click", () => {
    openShortcutDialog({ shortcut: null, localLink: "", trigger: addShortcutButton });
  });

  shortcutList.appendChild(addShortcutButton);
}

/* ===== The tile menu ===== */

function openShortcutMenu(menuBtn, tile, shortcut, url) {
  var site = "";
  try { site = new URL(url).hostname.replace(/^www\./, ""); } catch (e) { site = ""; }

  var el = gMenu({
    trigger: menuBtn,
    anchorRect: tile.getBoundingClientRect(),
    align: "beside",
    width: 220,
    sheetTitle: shortcut.name,
    sheetSubtitle: site,
    items: [
      {
        icon: "external-link",
        label: "Open in new tab",
        onSelect: function () { openShortcutInNewTab(shortcut, url); }
      },
      {
        icon: "pencil",
        label: "Edit",
        onSelect: function () { startEditShortcut(shortcut.id, menuBtn); }
      },
      {
        icon: "trash-2",
        label: "Delete",
        danger: true,
        separatorBefore: true,
        onSelect: function () { deleteShortcutWithUndo(shortcut); }
      }
    ]
  });
  el.classList.add("shortcut-menu");
}

async function startEditShortcut(shortcutId, trigger) {
  var all = await getShortcuts();
  if (!Array.isArray(all)) all = [];
  var found = null;
  for (var i = 0; i < all.length; i++) {
    if (all[i] && all[i].id === shortcutId) { found = all[i]; break; }
  }
  if (!found) {
    await renderShortcuts();
    return;
  }
  var localLinks = await getShortcutLocalLinks();
  openShortcutDialog({
    shortcut: found,
    localLink: typeof getLocalLinkValue === "function" ? getLocalLinkValue(localLinks, found.id) : "",
    trigger: trigger
  });
}

/* ===== Link checks ===== */

// "youtube.com" becomes "https://youtube.com". Anything that already has a scheme is left alone.
// "localhost:3000" is a host and a port, not a scheme.
function normalizeShortcutLink(raw) {
  var v = String(raw || "").trim();
  if (!v) return { value: "", added: false };
  var hasScheme = /^[a-z][a-z0-9+.\-]*:/i.test(v) && !/^[^\s\/?#:@]+:\d+(?:[\/?#]|$)/.test(v);
  if (hasScheme) return { value: v, added: false };
  return { value: "https://" + v, added: true };
}

// Returns {ok, url, empty}. strictBare (the synced link only): a link typed without a scheme needs a dot
// in its host, or be localhost, so a lone word like "github" is caught.
function checkShortcutLink(raw, strictBare) {
  var n = normalizeShortcutLink(raw);
  if (!n.value) return { ok: false, url: "", empty: true };
  var parsed;
  try { parsed = new URL(n.value); } catch (e) { return { ok: false, url: n.value, empty: false }; }
  if (!isSafeNavigationUrl(n.value)) return { ok: false, url: n.value, empty: false };
  if (n.added && strictBare) {
    var host = parsed.hostname;
    if (host !== "localhost" && host.indexOf(".") === -1 && host.charAt(0) !== "[") {
      return { ok: false, url: n.value, empty: false };
    }
  }
  return { ok: true, url: n.value, empty: false };
}

// The name that "Use name from link" and the auto fill give, like "Figma" for https://www.figma.com.
function deriveShortcutName(raw) {
  var check = checkShortcutLink(raw, true);
  if (!check.ok) return "";
  try {
    var host = new URL(check.url).hostname.replace(/^www\./, "");
    var first = host.split(".")[0];
    return first ? first.charAt(0).toUpperCase() + first.slice(1) : "";
  } catch (e) {
    return "";
  }
}

/* ===== The dialog ===== */

function showShortcutError(input, slot, hint, message) {
  slot.replaceChildren(gIcon("circle-alert", 14), gEl("span", "", message));
  slot.hidden = false;
  input.setAttribute("aria-invalid", "true");
  if (hint) hint.hidden = true;
}

function clearShortcutError(input, slot, hint) {
  slot.hidden = true;
  slot.replaceChildren();
  input.removeAttribute("aria-invalid");
  if (hint) hint.hidden = false;
}

function clearAllShortcutErrors() {
  clearShortcutError(shortcutUrlInput, shortcutUrlError, shortcutUrlHint);
  clearShortcutError(shortcutNameInput, shortcutNameError, null);
  clearShortcutError(shortcutLocalUrlInput, shortcutLocalError, shortcutLocalHint);
}

function setShortcutSaving(on) {
  shortcutSaving = on;
  shortcutSaveBtn.disabled = on;
  if (on) {
    var spin = gIcon("loader", 16);
    spin.classList.add("g-spin");
    shortcutSaveBtn.replaceChildren(spin, gEl("span", "g-btn-label", "Saving"));
  } else {
    shortcutSaveBtn.textContent = "Save";
  }
}

function openShortcutDialog(opts) {
  var shortcut = opts.shortcut || null;
  var trigger = opts.trigger || null;

  editingShortcut = shortcut ? shortcut.id : null;
  shortcutForm.reset();
  clearAllShortcutErrors();
  setShortcutSaving(false);
  shortcutTitle.textContent = shortcut ? "Edit shortcut" : "Add shortcut";
  shortcutNameInput.dataset.manualEdit = "";
  if (shortcut) {
    shortcutNameInput.value = shortcut.name;
    shortcutUrlInput.value = shortcut.url;
  }
  if (typeof primeLocalUrlInput === "function") {
    primeLocalUrlInput(shortcutLocalUrlInput, shortcut ? shortcut.url : shortcutUrlInput.value, shortcut ? opts.localLink : "");
  }

  shortcutScrim.hidden = false;
  shortcutDialog.hidden = false;
  gOpenSurface(shortcutDialog, {
    kind: "dialog",
    trigger: trigger,
    sheet: true,
    initialFocus: shortcutUrlInput,
    onClose: function (reason) {
      shortcutScrim.hidden = true;
      shortcutDialog.hidden = true;
      editingShortcut = null;
      shortcutForm.reset();
      clearAllShortcutErrors();
      setShortcutSaving(false);
      if (typeof primeLocalUrlInput === "function") primeLocalUrlInput(shortcutLocalUrlInput, "", "");
      // gCloseSurface does not move focus back after an outside click
      if (reason === "outside" && trigger && trigger.isConnected) trigger.focus({ preventScroll: true });
    }
  });
  shortcutDialog.classList.add("g-in");
}

function closeShortcutDialogNow() {
  var s = gCurrentSurface();
  if (s && s.el === shortcutDialog) gCloseSurface("api");
}

// Returns {name, url, localUrl}, or null after showing every problem inline and focusing the first one.
function validateShortcutForm() {
  clearAllShortcutErrors();
  var first = null;

  var rawUrl = shortcutUrlInput.value.trim();
  var link = checkShortcutLink(rawUrl, true);
  if (!link.ok) {
    showShortcutError(shortcutUrlInput, shortcutUrlError, shortcutUrlHint, link.empty ? SHORTCUT_MSG_LINK_EMPTY : SHORTCUT_MSG_LINK_SCHEME);
    first = shortcutUrlInput;
  }

  var name = shortcutNameInput.value.trim();
  if (!name) {
    showShortcutError(shortcutNameInput, shortcutNameError, null, SHORTCUT_MSG_NAME_EMPTY);
    if (!first) first = shortcutNameInput;
  }

  var localUrl = "";
  var rawLocal = shortcutLocalUrlInput.value.trim();
  // A local link that only mirrors the link field is not an override
  if (rawLocal && rawLocal !== rawUrl) {
    var local = checkShortcutLink(rawLocal, false);
    if (!local.ok) {
      showShortcutError(shortcutLocalUrlInput, shortcutLocalError, shortcutLocalHint, SHORTCUT_MSG_LOCAL_SCHEME);
      if (!first) first = shortcutLocalUrlInput;
    } else {
      localUrl = normalizeLocalOverrideUrl(local.url, link.ok ? link.url : "");
    }
  }

  if (first) {
    first.focus();
    return null;
  }
  return { name: name, url: link.url, localUrl: localUrl };
}

shortcutForm.addEventListener("submit", async function (e) {
  e.preventDefault();
  if (shortcutSaving) return;
  var values = validateShortcutForm();
  if (!values) return;

  var editId = editingShortcut;
  setShortcutSaving(true);
  var result;
  try {
    result = await saveShortcut({
      id: editId || undefined,
      name: values.name,
      url: values.url,
      localUrl: values.localUrl
    });
  } catch (err) {
    var s = gCurrentSurface();
    if (s && s.el === shortcutDialog) {
      setShortcutSaving(false);
      showShortcutError(shortcutUrlInput, shortcutUrlError, shortcutUrlHint, SHORTCUT_MSG_LINK_SCHEME);
      shortcutUrlInput.focus();
    }
    return;
  }

  closeShortcutDialogNow();
  await renderShortcuts();
  refreshShortcutFavicons();
  if (!result) {
    // Edited a shortcut that was deleted on another computer meanwhile
    gToast({ text: "That shortcut was already removed." });
    return;
  }
  if (result.created && result.handle) {
    gToast({
      text: "Added " + values.name,
      icon: "check",
      handle: wrapShortcutUndoHandle(result.handle)
    });
  }
});

closeShortcutDialog.addEventListener("click", closeShortcutDialogNow);
shortcutCancelBtn.addEventListener("click", closeShortcutDialogNow);
shortcutScrim.addEventListener("click", function () { gCloseSurface("outside"); });

shortcutUrlInput.addEventListener("input", () => {
  clearShortcutError(shortcutUrlInput, shortcutUrlError, shortcutUrlHint);
  if (editingShortcut === null && !shortcutNameInput.dataset.manualEdit) {
    var derived = deriveShortcutName(shortcutUrlInput.value);
    if (derived) shortcutNameInput.value = derived;
  }
  if (shortcutLocalUrlInput && typeof syncLocalUrlInputWithRemote === "function") {
    syncLocalUrlInputWithRemote(shortcutUrlInput, shortcutLocalUrlInput);
  }
});

if (shortcutLocalUrlInput) {
  shortcutLocalUrlInput.addEventListener("input", () => {
    clearShortcutError(shortcutLocalUrlInput, shortcutLocalError, shortcutLocalHint);
    if (typeof updateLocalUrlInputManualState === "function") {
      updateLocalUrlInputManualState(shortcutLocalUrlInput, shortcutUrlInput.value);
    }
  });
}

shortcutNameInput.addEventListener("input", () => {
  shortcutNameInput.dataset.manualEdit = "true";
  clearShortcutError(shortcutNameInput, shortcutNameError, null);
});

syncNameBtn.addEventListener("click", () => {
  var derived = deriveShortcutName(shortcutUrlInput.value);
  if (!derived) {
    var link = checkShortcutLink(shortcutUrlInput.value, true);
    showShortcutError(shortcutUrlInput, shortcutUrlError, shortcutUrlHint, link.empty ? SHORTCUT_MSG_LINK_EMPTY : SHORTCUT_MSG_LINK_SCHEME);
    shortcutUrlInput.focus();
    return;
  }
  shortcutNameInput.value = derived;
  shortcutNameInput.dataset.manualEdit = "";
  clearShortcutError(shortcutNameInput, shortcutNameError, null);
  shortcutNameInput.focus();
});
