// Shortcuts data layer. No DOM access and no UI state in this file.
// Needs: sync.js, sync-auth.js, sync-merge.js, sync-runtime.js, storage.js,
// sync-defer.js and utils.js loaded first.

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

// Read, change and write the shortcuts as one step under the local data lock (mutateSyncData), so another
// page cannot overwrite the change. change(list) edits the list in place and returns false to write nothing;
// any other return value is what this resolves with (undefined when nothing was written). Throws from change
// reach the caller and nothing is written. opts.localOnly skips the dirty flag (a change that commits later).
// Inside change: no await, no syncSet, no mutateSyncData, no getBookmarks, no message, no fetch.
function updateShortcuts(change, opts) {
  var localOnly = !!(opts && opts.localOnly);
  var written = null;
  return mutateSyncData(["shortcuts"], function (got) {
    var list = Array.isArray(got.shortcuts) ? got.shortcuts : [];
    var result = change(list);
    if (result === false) return null;
    written = list;
    return { set: { shortcuts: list }, dirty: localOnly ? [] : ["shortcuts"], result: result };
  }, opts).then(function (result) {
    if (written && !localOnly && typeof logSyncEvent === "function" && typeof summarizeSyncItems === "function") {
      logSyncEvent("local", "shortcuts-updated", {
        shortcuts: summarizeSyncItems(written, null, function (item) { return !!(item && item.url); })
      });
    }
    return result;
  });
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

  if (opts.id) {
    var editedId = await updateShortcuts(function (shortcuts) {
      dropEmptyShortcuts(shortcuts);
      var existingShortcut = null;
      for (var index = 0; index < shortcuts.length; index++) {
        if (shortcuts[index] && shortcuts[index].id === opts.id) {
          existingShortcut = shortcuts[index];
          break;
        }
      }
      if (!existingShortcut) return false;

      existingShortcut.name = name;
      existingShortcut.url = url;
      existingShortcut.updatedAt = Date.now();

      if (typeof assignSyncPositions === "function") assignSyncPositions(shortcuts);
      return existingShortcut.id;
    });
    if (!editedId) return null;
    if (opts.localUrl !== undefined) await setShortcutLocalLink(editedId, localUrl);
    return { id: editedId, created: false, handle: null };
  }

  var id = crypto.randomUUID();
  await updateShortcuts(function (shortcuts) {
    dropEmptyShortcuts(shortcuts);
    var createdShortcut = {
      id: id,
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
  }, { localOnly: true });
  if (localUrl) await setShortcutLocalLink(id, localUrl);

  var handle = beginDeferredSyncChange({
    keys: ["shortcuts"],
    commitNow: function () {},
    commitLater: function () { return Promise.resolve(); },
    revert: async function () {
      // Removed and tombstoned in one locked step. Already deleted elsewhere: it is gone locally,
      // nothing more to write.
      var deletedElsewhere = false;
      await updateShortcuts(function (current) {
        var next = current.filter(function (item) { return !(item && item.id === id); });
        current.splice(0, current.length);
        Array.prototype.push.apply(current, next);
        if (typeof assignSyncPositions === "function") assignSyncPositions(current);
        deletedElsewhere = isSyncIdTombstoned("shortcuts", id);
        if (!deletedElsewhere) {
          if (typeof addDeletedSyncTombstones === "function") addDeletedSyncTombstones("shortcuts", [id], Date.now());
          queueSyncAfterUndo(["shortcuts"]);
        }
      }, { localOnly: true, owner: handle.owner });
      await clearShortcutLocalLink(id);
      return !deletedElsewhere;
    }
  });
  return { id: id, created: true, handle: handle };
}

// Removes the items without a link, in place (a damaged entry is never kept).
function dropEmptyShortcuts(list) {
  var kept = list.filter(function (s) { return s && s.url; });
  if (kept.length !== list.length) {
    list.splice(0, list.length);
    Array.prototype.push.apply(list, kept);
  }
}

// Removes a shortcut locally only. No tombstone and no dirty flag are written
// until the handle commits. Resolves to a handle (handle.label is the name), or
// null when the shortcut does not exist. Undo puts it back at the same place.
async function softDeleteShortcut(shortcutId) {
  if (!shortcutId) return null;

  var removedInfo = await updateShortcuts(function (all) {
    var index = -1;
    for (var i = 0; i < all.length; i++) {
      if (all[i] && all[i].id === shortcutId) {
        index = i;
        break;
      }
    }
    if (index === -1) return false;
    var removed = all.splice(index, 1)[0];
    if (typeof assignSyncPositions === "function") assignSyncPositions(all);
    return { index: index, snapshot: cloneShortcutStoreValue(removed) };
  }, { localOnly: true });
  if (!removedInfo) return null;

  var index = removedInfo.index;
  var snapshot = removedInfo.snapshot;

  var handle = beginDeferredSyncChange({
    keys: ["shortcuts"],
    commitNow: function () {
      if (typeof addDeletedSyncTombstones === "function") addDeletedSyncTombstones("shortcuts", [shortcutId], Date.now());
    },
    commitLater: async function () {
      // A merge may have brought it back before the tombstone existed.
      await updateShortcuts(function (current) {
        var next = current.filter(function (item) { return !(item && item.id === shortcutId); });
        if (next.length === current.length) return false;
        current.splice(0, current.length);
        Array.prototype.push.apply(current, next);
        if (typeof assignSyncPositions === "function") assignSyncPositions(current);
      }, { localOnly: true, owner: handle.owner });
      await clearShortcutLocalLink(shortcutId);
    },
    revert: async function () {
      var answer = true;
      await updateShortcuts(function (current) {
        // Deleted on another page meanwhile: do not bring it back.
        if (isSyncIdTombstoned("shortcuts", shortcutId)) {
          answer = false;
          return false;
        }
        // A pull brought it back already: keep the current one.
        for (var c = 0; c < current.length; c++) {
          if (current[c] && current[c].id === shortcutId) return false;
        }
        var restored = cloneShortcutStoreValue(snapshot);
        restored.updatedAt = Date.now();
        current.splice(Math.min(index, current.length), 0, restored);
        if (typeof assignSyncPositions === "function") assignSyncPositions(current);
        queueSyncAfterUndo(["shortcuts"]);
      }, { localOnly: true, owner: handle.owner });
      return answer;
    }
  });
  handle.label = snapshot.name;
  return handle;
}
