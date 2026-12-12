// Shortcuts data layer. No DOM access and no UI state in this file.
// Needs: sync.js, sync-auth.js, sync-merge.js, sync-runtime.js, storage.js,
// sync-defer.js, utils.js and the favicon files loaded first.

async function getShortcuts() {
  return await syncGet("shortcuts") || [];
}

async function setShortcuts(val) {
  await syncSet({ shortcuts: val });
  if (typeof logSyncEvent === "function" && typeof summarizeSyncItems === "function") {
    logSyncEvent("local", "shortcuts-updated", {
      shortcuts: summarizeSyncItems(val, null, function (item) { return !!(item && item.url); })
    });
  }
  if (typeof markSyncDirty === "function") markSyncDirty("shortcuts");
  if (typeof autoSync === "function") autoSync();
}

async function setShortcutsLocalOnly(val) {
  await syncSet({ shortcuts: val });
}

async function getShortcutLocalLinks() {
  return typeof readLocalLinkMap === "function" ? await readLocalLinkMap("shortcuts") : {};
}

async function setShortcutLocalLink(shortcutId, url) {
  if (!shortcutId || typeof updateLocalLinkValue !== "function") return;
  await updateLocalLinkValue("shortcuts", shortcutId, url);
}

async function clearShortcutLocalLink(shortcutId) {
  if (!shortcutId || typeof updateLocalLinkValue !== "function") return;
  await updateLocalLinkValue("shortcuts", shortcutId, "");
}

async function fetchShortcutFaviconOnSave(shortcutId) {
  if (!shortcutId || typeof captureSavedItemFavicon !== "function") return;

  var all = await getShortcuts();
  if (!Array.isArray(all)) return;
  var localLinks = await getShortcutLocalLinks();

  var shortcut = null;
  for (var i = 0; i < all.length; i++) {
    if (all[i] && all[i].id === shortcutId) {
      shortcut = all[i];
      break;
    }
  }
  if (!shortcut) return;

  var effectiveUrl = typeof getResolvedItemUrl === "function"
    ? getResolvedItemUrl(shortcut, localLinks)
    : shortcut.url;
  if (!effectiveUrl) return;

  await captureSavedItemFavicon({
    itemId: shortcut.id,
    kind: "shortcut",
    effectiveUrl: effectiveUrl
  }, {
    sourceType: "save-probe",
    forceRefresh: true
  });
}

function cloneShortcutStoreValue(value) {
  return value === undefined ? value : JSON.parse(JSON.stringify(value));
}

// Adds or edits a shortcut (today's save logic). opts: { id?, name, url, localUrl }.
// With no id it adds: the shortcut is written locally only and the returned handle
// commits (marks dirty) after the undo window; handle.undo() removes it again and
// writes a tombstone. With an id it edits, marks dirty at once and handle is null.
// Resolves to { id, created, handle }, or null when the id no longer exists.
// Throws on an empty name or link, or an unsafe link.
// For an edit, a localUrl of undefined keeps the current local link.
async function saveShortcut(opts) {
  opts = opts || {};
  var name = String(opts.name || "").trim();
  var url = String(opts.url || "").trim();
  var localUrl = typeof normalizeLocalOverrideUrl === "function"
    ? normalizeLocalOverrideUrl(opts.localUrl || "", url)
    : String(opts.localUrl || "").trim();
  if (!name || !url) throw new Error("A shortcut needs a name and a link.");
  if (typeof isSafeNavigationUrl === "function" && (!isSafeNavigationUrl(url) || (localUrl && !isSafeNavigationUrl(localUrl)))) {
    throw new Error("This link type isn't supported. Use a web link (http or https).");
  }

  var shortcuts = await getShortcuts();
  var localLinks = await getShortcutLocalLinks();
  if (!Array.isArray(shortcuts)) shortcuts = [];
  shortcuts = shortcuts.filter(function (s) { return s && s.url; });

  if (opts.id) {
    var existingShortcut = null;
    for (var index = 0; index < shortcuts.length; index++) {
      if (shortcuts[index] && shortcuts[index].id === opts.id) {
        existingShortcut = shortcuts[index];
        break;
      }
    }
    if (!existingShortcut) return null;

    var currentLocalUrl = typeof getLocalLinkValue === "function" ? getLocalLinkValue(localLinks, existingShortcut.id) : "";
    var nextLocalUrl = opts.localUrl === undefined ? currentLocalUrl : localUrl;
    var previousEffectiveUrl = currentLocalUrl || existingShortcut.url;
    var nextEffectiveUrl = nextLocalUrl || url;
    existingShortcut.name = name;
    existingShortcut.url = url;
    existingShortcut.updatedAt = Date.now();
    var shouldFetchFavicon = previousEffectiveUrl !== nextEffectiveUrl
      || (typeof hasRenderableSavedItemFavicon === "function" && !hasRenderableSavedItemFavicon(existingShortcut.id, nextEffectiveUrl));

    if (typeof assignSyncPositions === "function") assignSyncPositions(shortcuts);
    await setShortcuts(shortcuts);
    if (opts.localUrl !== undefined) await setShortcutLocalLink(existingShortcut.id, localUrl);
    if (shouldFetchFavicon) await fetchShortcutFaviconOnSave(existingShortcut.id);
    return { id: existingShortcut.id, created: false, handle: null };
  }

  var createdShortcut = {
    id: crypto.randomUUID(),
    name: name,
    url: url,
    orderKey: typeof getNextSyncOrderKey === "function" ? getNextSyncOrderKey(shortcuts) : undefined,
    position: shortcuts.length,
    updatedAt: Date.now()
  };
  shortcuts.push({
    id: createdShortcut.id,
    name: createdShortcut.name,
    url: createdShortcut.url,
    position: createdShortcut.position,
    updatedAt: createdShortcut.updatedAt
  });
  if (typeof assignSyncPositions === "function") assignSyncPositions(shortcuts);

  await setShortcutsLocalOnly(shortcuts);
  if (localUrl) await setShortcutLocalLink(createdShortcut.id, localUrl);
  fetchShortcutFaviconOnSave(createdShortcut.id).catch(function () {});

  var id = createdShortcut.id;
  var handle = beginDeferredSyncChange({
    keys: ["shortcuts"],
    commitNow: function () {},
    commitLater: function () { return Promise.resolve(); },
    revert: async function () {
      var current = await getShortcuts();
      if (!Array.isArray(current)) current = [];
      var next = current.filter(function (item) { return !(item && item.id === id); });
      if (typeof assignSyncPositions === "function") assignSyncPositions(next);
      await setShortcutsLocalOnly(next);
      // Already deleted elsewhere: it is gone locally, nothing more to write.
      var deletedElsewhere = isSyncIdTombstoned("shortcuts", id);
      if (!deletedElsewhere) {
        if (typeof addDeletedSyncTombstones === "function") addDeletedSyncTombstones("shortcuts", [id], Date.now());
        queueSyncAfterUndo(["shortcuts"]);
      }
      await clearShortcutLocalLink(id);
      if (typeof removeSavedItemFaviconRecord === "function") await removeSavedItemFaviconRecord(id);
      return !deletedElsewhere;
    }
  });
  return { id: id, created: true, handle: handle };
}

// Removes a shortcut locally only. No tombstone and no dirty flag are written
// until the handle commits. Resolves to a handle (handle.label is the name), or
// null when the shortcut does not exist. Undo puts it back at the same place.
async function softDeleteShortcut(shortcutId) {
  if (!shortcutId) return null;
  var all = await getShortcuts();
  if (!Array.isArray(all)) all = [];

  var index = -1;
  for (var i = 0; i < all.length; i++) {
    if (all[i] && all[i].id === shortcutId) {
      index = i;
      break;
    }
  }
  if (index === -1) return null;

  var removed = all.splice(index, 1)[0];
  var snapshot = cloneShortcutStoreValue(removed);
  if (typeof assignSyncPositions === "function") assignSyncPositions(all);
  await setShortcutsLocalOnly(all);

  var handle = beginDeferredSyncChange({
    keys: ["shortcuts"],
    commitNow: function () {
      if (typeof addDeletedSyncTombstones === "function") addDeletedSyncTombstones("shortcuts", [shortcutId], Date.now());
    },
    commitLater: async function () {
      // A merge may have brought it back before the tombstone existed.
      var current = await getShortcuts();
      if (Array.isArray(current)) {
        var next = current.filter(function (item) { return !(item && item.id === shortcutId); });
        if (next.length !== current.length) {
          if (typeof assignSyncPositions === "function") assignSyncPositions(next);
          await setShortcutsLocalOnly(next);
        }
      }
      await clearShortcutLocalLink(shortcutId);
      if (typeof removeSavedItemFaviconRecord === "function") await removeSavedItemFaviconRecord(shortcutId);
    },
    revert: async function () {
      var current = await getShortcuts();
      if (!Array.isArray(current)) current = [];
      // Deleted on another page meanwhile: do not bring it back.
      if (isSyncIdTombstoned("shortcuts", shortcutId)) return false;
      // A pull brought it back already: keep the current one.
      for (var c = 0; c < current.length; c++) {
        if (current[c] && current[c].id === shortcutId) return true;
      }
      var restored = cloneShortcutStoreValue(snapshot);
      restored.updatedAt = Date.now();
      current.splice(Math.min(index, current.length), 0, restored);
      if (typeof assignSyncPositions === "function") assignSyncPositions(current);
      await setShortcutsLocalOnly(current);
      queueSyncAfterUndo(["shortcuts"]);
      return true;
    }
  });
  handle.label = snapshot.name;
  return handle;
}
