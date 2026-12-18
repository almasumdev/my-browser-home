// AI rails data layer: the AI tools shown as round icons on both sides of the new tab.
// No DOM access and no UI state in this file.
//
// Stored under one key, aiRails: { left: [Item], right: [Item] }. AI_RAILS_MAX_PER_SIDE (6) is a limit for
// adding an item and for showing items, never for storing or syncing: two computers that each add a sixth
// item must not lose one. sanitizeAiRails gives the shown part (the first six per side),
// sanitizeAiRailsAll gives everything and is what every write and the sync merge use.
//   Item = { id, url, name, orderKey, addedAt, updatedAt }
// The site's hostname (without "www.") is its identity: one site shows once, on one side.
// Everything read from storage or from sync goes through sanitizeAiRails first.
//
// Sync: each item is one Firestore doc in users/{uid}/aiRails/{id} with a side field, merged like the
// shortcuts (newest updatedAt wins, tombstones for removals). sync-runtime.js calls aiRailsToSyncItems and
// aiRailsFromSyncItems around the shared merge. The pure helpers at the top need nothing else loaded
// (the unit test runs them alone). The read and write functions below need storage.js, sync.js,
// sync-auth.js, sync-defer.js and utils.js loaded first.

var AI_RAILS_KEY = "aiRails";
var AI_RAILS_SIDES = ["left", "right"];
var AI_RAILS_MAX_PER_SIDE = 6;
var AI_RAILS_NAME_MAX = 40;
var AI_RAILS_URL_MAX = 2048;
var AI_RAILS_ID_MAX = 100;
var AI_RAILS_ORDER_GAP = 1024;

var AI_RAILS_MSG_BAD_LINK = "This link type isn't supported. Use a web link (http or https).";
var AI_RAILS_MSG_EMPTY_LINK = "Add a link, like https://example.com.";
var AI_RAILS_MSG_EMPTY_NAME = "Add a name.";
var AI_RAILS_MSG_DUPLICATE = "This site is already added.";

// The providers the panel offers in its Add grid.
var AI_RAILS_PROVIDERS = [
  { key: "chatgpt", name: "ChatGPT", url: "https://chatgpt.com/" },
  { key: "claude", name: "Claude", url: "https://claude.ai/" },
  { key: "gemini", name: "Gemini", url: "https://gemini.google.com/" },
  { key: "perplexity", name: "Perplexity", url: "https://www.perplexity.ai/" },
  { key: "copilot", name: "Copilot", url: "https://copilot.microsoft.com/" },
  { key: "grok", name: "Grok", url: "https://grok.com/" },
  { key: "mistral", name: "Mistral", url: "https://chat.mistral.ai/" },
  { key: "deepseek", name: "DeepSeek", url: "https://chat.deepseek.com/" }
];

/* ===== Pure helpers ===== */

function aiRailsEmpty() {
  return { left: [], right: [] };
}

function aiRailsIsSide(side) {
  return side === "left" || side === "right";
}

function aiRailsOtherSide(side) {
  return side === "left" ? "right" : "left";
}

// A web link (http or https only), parsed and normalised, or "" when it is not one.
function aiRailsCleanUrl(raw) {
  if (typeof raw !== "string") return "";
  var value = raw.trim();
  if (!value || value.length > AI_RAILS_URL_MAX) return "";
  var parsed;
  try { parsed = new URL(value); } catch (e) { return ""; }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
  if (!parsed.hostname) return "";
  if (typeof isSafeNavigationUrl === "function" && !isSafeNavigationUrl(parsed.href)) return "";
  parsed.hash = "";
  var href = parsed.href;
  return href.length > AI_RAILS_URL_MAX ? "" : href;
}

// "youtube.com" becomes "https://youtube.com". Anything that already has a scheme is left alone, so
// "javascript:..." or "ftp:..." still fails the http or https check.
function aiRailsNormalizeInput(raw) {
  var v = String(raw || "").trim();
  if (!v) return "";
  var hasScheme = /^[a-z][a-z0-9+.\-]*:/i.test(v) && !/^[^\s\/?#:@]+:\d+(?:[\/?#]|$)/.test(v);
  return hasScheme ? v : "https://" + v;
}

// The identity of a site: its hostname, lower case, without "www.".
function aiRailsHostKey(url) {
  try {
    return new URL(String(url)).hostname.toLowerCase().replace(/^www\./, "");
  } catch (e) {
    return "";
  }
}

// One line of plain text, no control characters, at most AI_RAILS_NAME_MAX characters.
function aiRailsCleanName(raw) {
  if (typeof raw !== "string") return "";
  var v = raw.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, " ")
    .replace(/\s+/g, " ").trim();
  if (v.length > AI_RAILS_NAME_MAX) v = v.slice(0, AI_RAILS_NAME_MAX).trim();
  return v;
}

// "Figma" for https://www.figma.com, "Chat" for https://chat.mistral.ai.
function aiRailsNameFromUrl(url) {
  var host = aiRailsHostKey(url);
  if (!host) return "";
  var first = host.split(".")[0] || host;
  return aiRailsCleanName(first.charAt(0).toUpperCase() + first.slice(1));
}

// The name of a known provider for this link, else one made from the link.
function aiRailsDefaultName(url) {
  var host = aiRailsHostKey(url);
  for (var i = 0; i < AI_RAILS_PROVIDERS.length; i++) {
    if (aiRailsHostKey(AI_RAILS_PROVIDERS[i].url) === host) return AI_RAILS_PROVIDERS[i].name;
  }
  return aiRailsNameFromUrl(url);
}

function aiRailsCleanId(raw) {
  if (typeof raw !== "string") return "";
  // Used as a Firestore document id: no slash, no dots, nothing that could reach another path, and not the
  // reserved __name__ form (Firestore refuses it).
  if (raw.length === 0 || raw.length > AI_RAILS_ID_MAX || !/^[A-Za-z0-9_-]+$/.test(raw)) return "";
  return /^__.*__$/.test(raw) ? "" : raw;
}

function aiRailsCleanStamp(raw) {
  return typeof raw === "number" && isFinite(raw) && raw > 0 && raw < 1e14 ? Math.round(raw) : 0;
}

function aiRailsOrderValue(item, fallbackIndex) {
  var n = item ? Number(item.orderKey) : NaN;
  if (isFinite(n) && n > 0 && n < 1e15) return Math.round(n);
  return (fallbackIndex + 1) * AI_RAILS_ORDER_GAP;
}

// A clean copy of one item, or null when it cannot be used. Key order is fixed so equal items
// serialise the same (the sync merge compares JSON).
function sanitizeAiRailItem(raw, fallbackIndex, now) {
  if (!raw || typeof raw !== "object") return null;
  var id = aiRailsCleanId(raw.id);
  var url = aiRailsCleanUrl(raw.url);
  if (!id || !url) return null;
  var name = aiRailsCleanName(raw.name) || aiRailsDefaultName(url) || aiRailsHostKey(url).slice(0, AI_RAILS_NAME_MAX);
  if (!name) return null;
  var stamp = typeof now === "number" ? now : Date.now();
  var updatedAt = aiRailsCleanStamp(raw.updatedAt) || stamp;
  var addedAt = aiRailsCleanStamp(raw.addedAt) || updatedAt;
  return {
    id: id,
    url: url,
    name: name,
    orderKey: String(aiRailsOrderValue(raw, fallbackIndex || 0)),
    addedAt: addedAt,
    updatedAt: updatedAt
  };
}

function aiRailsCompare(a, b) {
  var ao = Number(a.orderKey), bo = Number(b.orderKey);
  if (ao !== bo) return ao - bo;
  if (a.addedAt !== b.addedAt) return a.addedAt - b.addedAt;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

// Of two items for the same site, the one every computer keeps: added first, then the smaller id.
function aiRailsKeeps(a, b) {
  if (a.addedAt !== b.addedAt) return a.addedAt < b.addedAt;
  return a.id < b.id;
}

// Cleans a stored or synced value. Returns { rails: {left, right}, dropped: [ids] }. dropped lists the ids
// that lost to another item for the same site or the same id (sync tombstones them). Keeps every item, also
// past the per-side limit (see the top of the file).
function sanitizeAiRailsDetailed(value, now) {
  var stamp = typeof now === "number" ? now : Date.now();
  var src = value && typeof value === "object" ? value : {};
  var cands = [];
  AI_RAILS_SIDES.forEach(function (side) {
    var list = Array.isArray(src[side]) ? src[side] : [];
    for (var i = 0; i < list.length && i < 200; i++) {
      var item = sanitizeAiRailItem(list[i], i, stamp);
      if (item) cands.push({ side: side, item: item });
    }
  });

  // Maps, not plain objects: a host or id like "constructor" must not find an inherited property.
  var byHost = new Map();
  var byId = new Map();
  var dropped = [];
  cands.forEach(function (c) {
    var host = aiRailsHostKey(c.item.url);
    var hostHit = byHost.get(host);
    var idHit = byId.get(c.item.id);
    var prev = (hostHit && !hostHit.lost ? hostHit : null) || (idHit && !idHit.lost ? idHit : null);
    if (prev) {
      if (aiRailsKeeps(c.item, prev.item)) {
        prev.lost = true;
        if (prev.item.id !== c.item.id) dropped.push(prev.item.id);
      } else {
        c.lost = true;
        if (prev.item.id !== c.item.id) dropped.push(c.item.id);
        return;
      }
    }
    byHost.set(host, c);
    byId.set(c.item.id, c);
  });

  var rails = aiRailsEmpty();
  cands.forEach(function (c) {
    if (!c.lost) rails[c.side].push(c.item);
  });
  AI_RAILS_SIDES.forEach(function (side) {
    rails[side].sort(aiRailsCompare);
  });
  return { rails: rails, dropped: dropped };
}

// Everything, in order. What storage and sync work with.
function sanitizeAiRailsAll(value, now) {
  return sanitizeAiRailsDetailed(value, now).rails;
}

// The part that is shown: the first AI_RAILS_MAX_PER_SIDE per side. The rest stays stored and syncs on.
function aiRailsDisplay(rails) {
  var out = aiRailsEmpty();
  AI_RAILS_SIDES.forEach(function (side) {
    out[side] = (rails && Array.isArray(rails[side]) ? rails[side] : []).slice(0, AI_RAILS_MAX_PER_SIDE);
  });
  return out;
}

function sanitizeAiRails(value, now) {
  return aiRailsDisplay(sanitizeAiRailsAll(value, now));
}

function aiRailsCount(rails) {
  return (rails && rails.left ? rails.left.length : 0) + (rails && rails.right ? rails.right.length : 0);
}

function aiRailsFind(rails, id) {
  for (var s = 0; s < AI_RAILS_SIDES.length; s++) {
    var side = AI_RAILS_SIDES[s];
    var list = rails[side] || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === id) return { side: side, index: i, item: list[i] };
    }
  }
  return null;
}

// The item that already uses this site, or null. exceptId skips one item (the one being edited).
function aiRailsFindHost(rails, url, exceptId) {
  var host = aiRailsHostKey(url);
  if (!host) return null;
  for (var s = 0; s < AI_RAILS_SIDES.length; s++) {
    var list = rails[AI_RAILS_SIDES[s]] || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i].id !== exceptId && aiRailsHostKey(list[i].url) === host) return list[i];
    }
  }
  return null;
}

// Gives one side fresh order keys (1024, 2048, ...) in its current order. Items whose key changes get
// updatedAt = now, so the new order wins the next merge.
function aiRailsRenumber(list, now) {
  for (var i = 0; i < list.length; i++) {
    var key = String((i + 1) * AI_RAILS_ORDER_GAP);
    if (list[i].orderKey !== key) {
      list[i].orderKey = key;
      list[i].updatedAt = now;
    }
  }
  return list;
}

// Flat sync items (one per item, with its side) for the shared merge in sync-merge.js.
function aiRailsToSyncItems(rails) {
  var clean = sanitizeAiRailsAll(rails);
  var out = [];
  AI_RAILS_SIDES.forEach(function (side) {
    clean[side].forEach(function (item, i) {
      out.push({
        id: item.id,
        url: item.url,
        name: item.name,
        side: side,
        orderKey: item.orderKey,
        addedAt: item.addedAt,
        updatedAt: item.updatedAt,
        position: i
      });
    });
  });
  return out;
}

// Back from merged sync items to { left, right }. Returns { rails, dropped }.
function aiRailsFromSyncItems(items) {
  var grouped = aiRailsEmpty();
  (Array.isArray(items) ? items : []).forEach(function (item) {
    if (item && typeof item === "object" && aiRailsIsSide(item.side)) grouped[item.side].push(item);
  });
  return sanitizeAiRailsDetailed(grouped);
}

/* ===== Pure edits (return a new value, throw an Error with a message for the person) ===== */

function aiRailsCloneValue(rails) {
  return sanitizeAiRailsAll(JSON.parse(JSON.stringify(rails || aiRailsEmpty())));
}

// opts: { url, name, side }. Returns { rails, item }.
function aiRailsWithAdded(rails, opts, now, id) {
  var next = aiRailsCloneValue(rails);
  var side = aiRailsIsSide(opts && opts.side) ? opts.side : "left";
  var url = aiRailsCleanUrl(aiRailsNormalizeInput(opts && opts.url));
  if (!url) throw new Error(String(opts && opts.url || "").trim() ? AI_RAILS_MSG_BAD_LINK : AI_RAILS_MSG_EMPTY_LINK);
  if (aiRailsFindHost(next, url, null)) throw new Error(AI_RAILS_MSG_DUPLICATE);
  if (next[side].length >= AI_RAILS_MAX_PER_SIDE) throw new Error(aiRailsFullMessage(side, next[side].length));
  var name = aiRailsCleanName(opts && opts.name) || aiRailsDefaultName(url);
  var last = next[side].length ? Number(next[side][next[side].length - 1].orderKey) : 0;
  var item = {
    id: aiRailsCleanId(id) || ("ai" + now.toString(36) + Math.random().toString(36).slice(2, 10)),
    url: url,
    name: name || aiRailsHostKey(url).slice(0, AI_RAILS_NAME_MAX),
    orderKey: String(last + AI_RAILS_ORDER_GAP),
    addedAt: now,
    updatedAt: now
  };
  next[side].push(item);
  return { rails: next, item: item };
}

// storedCount is what is stored on that side (hidden items included): with seven stored, two must go before
// one can be added. Without it, one.
function aiRailsRemoveToAdd(storedCount) {
  var n = typeof storedCount === "number" ? storedCount - AI_RAILS_MAX_PER_SIDE + 1 : 1;
  if (n < 1) n = 1;
  return n === 1 ? "one" : n === 2 ? "two" : String(n);
}

function aiRailsFullMessage(side, storedCount) {
  return "The " + side + " side is full. Remove " + aiRailsRemoveToAdd(storedCount) + " first, or add to the " + aiRailsOtherSide(side) + " side.";
}

// changes: { name, url }. Returns the new value, or null when the id is gone.
function aiRailsWithEdited(rails, id, changes, now) {
  var next = aiRailsCloneValue(rails);
  var found = aiRailsFind(next, id);
  if (!found) return null;
  var url = aiRailsCleanUrl(aiRailsNormalizeInput(changes && changes.url));
  if (!url) throw new Error(String(changes && changes.url || "").trim() ? AI_RAILS_MSG_BAD_LINK : AI_RAILS_MSG_EMPTY_LINK);
  var name = aiRailsCleanName(changes && changes.name);
  if (!name) throw new Error(AI_RAILS_MSG_EMPTY_NAME);
  if (aiRailsFindHost(next, url, id)) throw new Error(AI_RAILS_MSG_DUPLICATE);
  found.item.url = url;
  found.item.name = name;
  found.item.updatedAt = now;
  return next;
}

// Moves an item up (-1) or down (+1) on its side. Returns the new value, or null when nothing moves.
function aiRailsWithMoved(rails, id, delta, now) {
  var next = aiRailsCloneValue(rails);
  var found = aiRailsFind(next, id);
  if (!found) return null;
  var list = next[found.side];
  var to = found.index + delta;
  if (to < 0 || to >= list.length) return null;
  var moved = list.splice(found.index, 1)[0];
  list.splice(to, 0, moved);
  aiRailsRenumber(list, now);
  return next;
}

// Moves an item to the end of the other side. Throws when that side is full.
function aiRailsWithSwitchedSide(rails, id, now) {
  var next = aiRailsCloneValue(rails);
  var found = aiRailsFind(next, id);
  if (!found) return null;
  var target = aiRailsOtherSide(found.side);
  if (next[target].length >= AI_RAILS_MAX_PER_SIDE) throw new Error(aiRailsFullMessage(target, next[target].length));
  var moved = next[found.side].splice(found.index, 1)[0];
  var last = next[target].length ? Number(next[target][next[target].length - 1].orderKey) : 0;
  moved.orderKey = String(last + AI_RAILS_ORDER_GAP);
  moved.updatedAt = now;
  next[target].push(moved);
  return next;
}

/* ===== Storage ===== */

// What to show: the first six per side.
async function getAiRails() {
  return sanitizeAiRails(await syncGet(AI_RAILS_KEY));
}

// Everything that is stored. Every change reads this, so an edit never writes back a cut list.
async function getAiRailsAll() {
  return sanitizeAiRailsAll(await syncGet(AI_RAILS_KEY));
}

async function setAiRails(val) {
  var clean = sanitizeAiRailsAll(val);
  var obj = {};
  obj[AI_RAILS_KEY] = clean;
  await syncSet(obj);
  if (typeof markSyncDirty === "function") markSyncDirty(AI_RAILS_KEY);
  if (typeof autoSync === "function") autoSync();
  return clean;
}

async function setAiRailsLocalOnly(val) {
  var obj = {};
  obj[AI_RAILS_KEY] = sanitizeAiRailsAll(val);
  await syncSet(obj);
}

// One write at a time, so quick clicks in the panel never overwrite each other.
var aiRailsWriteQueue = Promise.resolve();

function aiRailsQueue(work) {
  var run = aiRailsWriteQueue.then(work, work);
  aiRailsWriteQueue = run.catch(function () {});
  return run;
}

// Read, change and write the rails as one step under the local data lock (mutateSyncData), so another page
// cannot overwrite the change. change(current) gets everything stored (hidden items included) and returns
// { rails, result } to write rails, or null to write nothing. A throw reaches the caller, nothing is written.
// opts.localOnly skips the dirty flag. Inside change: no await, no syncSet, no mutateSyncData, no message,
// no fetch. Call it inside aiRailsQueue so quick clicks from this page stay in order.
function aiRailsMutate(change, opts) {
  var localOnly = !!(opts && opts.localOnly);
  return mutateSyncData([AI_RAILS_KEY], function (got) {
    var out = change(sanitizeAiRailsAll(got[AI_RAILS_KEY]));
    if (!out) return null;
    var set = {};
    set[AI_RAILS_KEY] = sanitizeAiRailsAll(out.rails);
    return { set: set, dirty: localOnly ? [] : [AI_RAILS_KEY], result: out.result };
  }, opts);
}

// opts: { url, name, side }. Resolves to the new item. Rejects with a message for the person.
function addAiRail(opts) {
  return aiRailsQueue(async function () {
    var now = Date.now();
    var id = typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : "";
    return await aiRailsMutate(function (current) {
      var result = aiRailsWithAdded(current, opts, now, id);
      return { rails: result.rails, result: result.item };
    });
  });
}

// Resolves to true, or false when the item was removed meanwhile.
function updateAiRail(id, changes) {
  return aiRailsQueue(async function () {
    var done = await aiRailsMutate(function (current) {
      var next = aiRailsWithEdited(current, id, changes, Date.now());
      return next ? { rails: next, result: true } : null;
    });
    return !!done;
  });
}

function moveAiRail(id, delta) {
  return aiRailsQueue(async function () {
    var done = await aiRailsMutate(function (current) {
      var next = aiRailsWithMoved(current, id, delta, Date.now());
      return next ? { rails: next, result: true } : null;
    });
    return !!done;
  });
}

function switchAiRailSide(id) {
  return aiRailsQueue(async function () {
    var done = await aiRailsMutate(function (current) {
      var next = aiRailsWithSwitchedSide(current, id, Date.now());
      return next ? { rails: next, result: true } : null;
    });
    return !!done;
  });
}

// Removes an item locally only, like softDeleteShortcut. No tombstone and no dirty flag until the
// handle commits (after the undo window). Resolves to a handle (handle.label is the name), or null.
function softDeleteAiRail(id) {
  return aiRailsQueue(async function () {
    var removed = await aiRailsMutate(function (current) {
      var found = aiRailsFind(current, id);
      if (!found) return null;
      var snapshot = JSON.parse(JSON.stringify(found.item));
      current[found.side].splice(found.index, 1);
      return { rails: current, result: { side: found.side, index: found.index, snapshot: snapshot } };
    }, { localOnly: true });
    if (!removed) return null;
    var side = removed.side;
    var index = removed.index;
    var snapshot = removed.snapshot;

    var handle = beginDeferredSyncChange({
      keys: [AI_RAILS_KEY],
      commitNow: function () {
        if (typeof addDeletedSyncTombstones === "function") addDeletedSyncTombstones(AI_RAILS_KEY, [id], Date.now());
      },
      commitLater: async function () {
        // A merge may have brought it back before the tombstone existed.
        await aiRailsMutate(function (now) {
          var f = aiRailsFind(now, id);
          if (!f) return null;
          now[f.side].splice(f.index, 1);
          return { rails: now };
        }, { localOnly: true, owner: handle.owner });
      },
      revert: async function () {
        return aiRailsQueue(async function () {
          var answer = true;
          await aiRailsMutate(function (now) {
            if (isSyncIdTombstoned(AI_RAILS_KEY, id)) {
              answer = false;
              return null;
            }
            if (aiRailsFind(now, id)) return null;
            // The site was added again meanwhile: it cannot come back (one site shows once). The six per side
            // limit is for adding, not for this: the item was stored before, and may sit beside hidden ones.
            if (aiRailsFindHost(now, snapshot.url, null)) {
              answer = false;
              return null;
            }
            var restored = JSON.parse(JSON.stringify(snapshot));
            restored.updatedAt = Date.now();
            now[side].splice(Math.min(index, now[side].length), 0, restored);
            aiRailsRenumber(now[side], restored.updatedAt);
            queueSyncAfterUndo([AI_RAILS_KEY]);
            return { rails: now };
          }, { localOnly: true, owner: handle.owner });
          return answer;
        });
      }
    });
    handle.label = snapshot.name;
    return handle;
  });
}
