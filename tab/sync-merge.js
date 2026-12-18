// Plain-object lookups must not see inherited properties: an id like "constructor" or "hasOwnProperty" is
// just an id. Maps built here have no prototype, and every other lookup goes through syncHasOwn.
function syncHasOwn(obj, key) {
    return obj !== null && obj !== undefined && Object.prototype.hasOwnProperty.call(obj, key);
}

function newSyncMap() {
    return Object.create(null);
}

function getMergedDeleteMap(localDeleted, remoteDeleted) {
    var tombstones = newSyncMap();
    if (localDeleted) {
        for (var k in localDeleted) {
            if (syncHasOwn(localDeleted, k)) tombstones[k] = localDeleted[k];
        }
    }
    if (remoteDeleted) {
        for (var key in remoteDeleted) {
            if (syncHasOwn(remoteDeleted, key)) {
                if (!tombstones[key] || remoteDeleted[key] > tombstones[key]) {
                    tombstones[key] = remoteDeleted[key];
                }
            }
        }
    }
    return tombstones;
}

function mergeLatestItems(local, remote, tombstones, isValidItem) {
    if (!Array.isArray(local)) local = [];
    if (!Array.isArray(remote)) remote = [];
    if (typeof isValidItem !== "function") isValidItem = isUrlSyncItem;

    var byId = newSyncMap();
    for (var i = 0; i < local.length; i++) {
        var localItem = ensureSyncItem(local[i], i);
        if (!localItem || !isValidItem(localItem)) continue;
        if (tombstones[localItem.id] !== undefined) continue;
        byId[localItem.id] = localItem;
    }

    for (var j = 0; j < remote.length; j++) {
        var remoteItem = ensureSyncItem(remote[j]);
        if (!remoteItem || !isValidItem(remoteItem)) continue;
        if (tombstones[remoteItem.id] !== undefined) continue;
        var existing = byId[remoteItem.id];
        if (!existing || (remoteItem.updatedAt || 0) > (existing.updatedAt || 0)) {
            byId[remoteItem.id] = remoteItem;
        }
    }

    var merged = [];
    for (var id in byId) {
        merged.push(byId[id]);
    }
    return merged;
}

function normalizeFlatPositions(items, isValidItem) {
    if (!Array.isArray(items)) items = [];
    if (typeof isValidItem !== "function") isValidItem = isUrlSyncItem;
    items.sort(compareSyncItems);
    var clean = [];
    for (var i = 0; i < items.length; i++) {
        if (!isValidItem(items[i])) continue;
        ensureSyncItem(items[i], clean.length);
        items[i].position = clean.length;
        clean.push(items[i]);
    }
    return clean;
}

function normalizeScopedPositions(items, scopeKeyFn, isValidItem) {
    if (!Array.isArray(items)) items = [];
    if (typeof isValidItem !== "function") isValidItem = isUrlSyncItem;
    if (typeof scopeKeyFn !== "function") scopeKeyFn = function () { return "__root__"; };

    // A map without a prototype: a folder id like "constructor" must not find an inherited property.
    var groups = newSyncMap();
    var groupKeys = [];
    for (var i = 0; i < items.length; i++) {
        if (!isValidItem(items[i])) continue;
        var scopeKey = getScopeKey(scopeKeyFn(items[i]));
        if (!syncHasOwn(groups, scopeKey)) {
            groups[scopeKey] = [];
            groupKeys.push(scopeKey);
        }
        groups[scopeKey].push(items[i]);
    }

    groupKeys.sort(function (a, b) {
        if (a === b) return 0;
        if (a === "__root__") return -1;
        if (b === "__root__") return 1;
        return a < b ? -1 : 1;
    });

    var clean = [];
    for (var g = 0; g < groupKeys.length; g++) {
        var group = groups[groupKeys[g]];
        group.sort(compareSyncItems);
        for (var j = 0; j < group.length; j++) {
            ensureSyncItem(group[j], j);
            group[j].position = j;
            clean.push(group[j]);
        }
    }
    return clean;
}

function mergeFlatItems(local, remote, localDeleted, remoteDeleted, isValidItem) {
    var tombstones = getMergedDeleteMap(localDeleted, remoteDeleted);
    return normalizeFlatPositions(mergeLatestItems(local, remote, tombstones, isValidItem), isValidItem);
}

function mergeScopedItems(local, remote, localDeleted, remoteDeleted, isValidItem, scopeKeyFn) {
    var tombstones = getMergedDeleteMap(localDeleted, remoteDeleted);
    return normalizeScopedPositions(mergeLatestItems(local, remote, tombstones, isValidItem), scopeKeyFn, isValidItem);
}

// Get merged tombstones (local + remote, keep latest, prune old).
// A local tombstone that no successful remote write has confirmed yet (the remote has no tombstone for it,
// or an older one) never expires, however old: an offline delete must still win when the computer is back
// online. Only a confirmed one is pruned after the age limit.
var TOMBSTONE_TTL = 7 * 24 * 60 * 60 * 1000; // 7 days

// NOTE: syncId/docPath are declared once above near ensureSyncItem; the
// duplicate `var` declarations that used to sit here were removed in 1.3.0.

function getMergedTombstones(localDeleted, remoteDeleted) {
    var merged = newSyncMap();
    var cutoff = Date.now() - TOMBSTONE_TTL;
    if (localDeleted) {
        for (var k in localDeleted) {
            if (!syncHasOwn(localDeleted, k)) continue;
            var confirmed = syncHasOwn(remoteDeleted, k) && remoteDeleted[k] >= localDeleted[k];
            if (localDeleted[k] > cutoff || !confirmed) merged[k] = localDeleted[k];
        }
    }
    if (remoteDeleted) {
        for (var key in remoteDeleted) {
            if (syncHasOwn(remoteDeleted, key) && remoteDeleted[key] > cutoff) {
                if (!merged[key] || remoteDeleted[key] > merged[key]) merged[key] = remoteDeleted[key];
            }
        }
    }
    return merged;
}

var SYNC_SCHEMA_VERSION = 2;
var SYNC_COLLECTION_KEYS = ["shortcuts", "bookmarks", "bookmarkFolders", "aiRails"];
var LOCAL_ONLY_URL_ITEM_FIELDS = ["favicon"];

function stripLocalOnlyUrlItemFields(item) {
    if (!item || typeof item !== "object") return item;
    for (var i = 0; i < LOCAL_ONLY_URL_ITEM_FIELDS.length; i++) {
        delete item[LOCAL_ONLY_URL_ITEM_FIELDS[i]];
    }
    return item;
}

function applyLocalOnlySyncFields(collectionKey, localItems, mergedItems) {
    if ((collectionKey !== "shortcuts" && collectionKey !== "bookmarks") || !Array.isArray(mergedItems)) {
        return mergedItems;
    }

    var localOnlyFieldsById = newSyncMap();
    if (Array.isArray(localItems)) {
        for (var i = 0; i < localItems.length; i++) {
            var localItem = localItems[i];
            if (!localItem || !localItem.id) continue;

            var localOnlyFields = {};
            for (var j = 0; j < LOCAL_ONLY_URL_ITEM_FIELDS.length; j++) {
                var fieldName = LOCAL_ONLY_URL_ITEM_FIELDS[j];
                if (localItem[fieldName] !== undefined) localOnlyFields[fieldName] = localItem[fieldName];
            }
            if (Object.keys(localOnlyFields).length > 0) {
                localOnlyFieldsById[localItem.id] = localOnlyFields;
            }
        }
    }

    for (var k = 0; k < mergedItems.length; k++) {
        var mergedItem = mergedItems[k];
        if (!mergedItem || !mergedItem.id || !syncHasOwn(localOnlyFieldsById, mergedItem.id)) continue;

        var localOnly = localOnlyFieldsById[mergedItem.id];
        for (var key in localOnly) {
            if (!syncHasOwn(localOnly, key)) continue;
            mergedItem[key] = localOnly[key];
        }
    }

    return mergedItems;
}

function getSyncCollectionConfig(collectionKey) {
    if (collectionKey === "shortcuts") {
        return {
            isValidItem: isUrlSyncItem,
            scopeKeyFn: null
        };
    }
    if (collectionKey === "bookmarks") {
        return {
            isValidItem: isUrlSyncItem,
            scopeKeyFn: function (item) {
                return item && item.folderId;
            }
        };
    }
    if (collectionKey === "bookmarkFolders") {
        return {
            isValidItem: isFolderSyncItem,
            scopeKeyFn: function (item) {
                return item && item.parentId;
            }
        };
    }
    if (collectionKey === "aiRails") {
        // Light check here. ai-rails-store.js cleans every field (aiRailsFromSyncItems) after the merge.
        return {
            isValidItem: isAiRailSyncItem,
            scopeKeyFn: function (item) {
                return item && item.side;
            }
        };
    }
    throw new Error("Unknown sync collection: " + collectionKey);
}

// One AI tool on a side of the new tab: a web link and a side.
// A record that ai-rails-store.js would discard later (a link like "https://", a bad id) must not take part in
// the merge at all: it could win on updatedAt and erase a good link. So when the store is loaded it decides.
function isAiRailSyncItem(item) {
    if (!(item && typeof item.url === "string" && /^https?:\/\//i.test(item.url) &&
        (item.side === "left" || item.side === "right"))) return false;
    if (typeof sanitizeAiRailItem === "function") return !!sanitizeAiRailItem(item, 0, 1);
    return true;
}

// Ids become the last part of a Firestore path (users/{uid}/{collection}/{id}). Anything that could point
// elsewhere is refused: no slash, no "." or "..", nothing like the reserved __name__ form. The AI tools
// keep the stricter rule of ai-rails-store.js (letters, digits, "_" and "-").
function isSafeSyncDocId(collectionKey, id) {
    if (typeof id !== "string" || id.length === 0 || id.length > 100) return false;
    if (/^__.*__$/.test(id) || id === "." || id === "..") return false;
    return collectionKey === "aiRails" ? /^[A-Za-z0-9_-]+$/.test(id) : /^[A-Za-z0-9._-]+$/.test(id);
}

function getSyncUserRoot(uid) {
    return "users/" + uid;
}

function getLegacySyncDocPath(uid) {
    return getSyncUserRoot(uid) + "/data/main";
}

function getSyncCollectionPath(uid, collectionKey) {
    return getSyncUserRoot(uid) + "/" + collectionKey;
}

// Every caller is covered here: an id that could point elsewhere in Firestore never becomes a path.
function getSyncItemDocPath(uid, collectionKey, itemId) {
    if (!isSafeSyncDocId(collectionKey, itemId)) throw new Error("Unsafe sync id for " + collectionKey);
    return getSyncCollectionPath(uid, collectionKey) + "/" + itemId;
}

function getSyncSettingsDocPath(uid) {
    return getSyncUserRoot(uid) + "/settings/main";
}

function getSyncMetaDocPath(uid) {
    return getSyncUserRoot(uid) + "/meta/sync";
}

function stableStringifySyncValue(value) {
    if (value === null || value === undefined) return JSON.stringify(value);
    if (typeof value !== "object") return JSON.stringify(value);
    if (Array.isArray(value)) {
        var items = [];
        for (var i = 0; i < value.length; i++) items.push(stableStringifySyncValue(value[i]));
        return "[" + items.join(",") + "]";
    }
    var keys = Object.keys(value).sort();
    var parts = [];
    for (var j = 0; j < keys.length; j++) {
        var key = keys[j];
        if (value[key] === undefined) continue;
        parts.push(JSON.stringify(key) + ":" + stableStringifySyncValue(value[key]));
    }
    return "{" + parts.join(",") + "}";
}

function cloneSyncDocForCollection(collectionKey, item) {
    var copy = cloneSyncValue(item) || {};
    if (!copy.id) copy.id = crypto.randomUUID();
    if (collectionKey === "shortcuts" || collectionKey === "bookmarks") {
        stripLocalOnlyUrlItemFields(copy);
    }
    ensureSyncItemOrderKey(copy);
    if (collectionKey === "shortcuts" || collectionKey === "bookmarks") {
        if (copy.position === undefined) copy.position = 0;
        if (!copy.updatedAt) copy.updatedAt = Date.now();
    }
    if (collectionKey === "bookmarkFolders" || collectionKey === "aiRails") {
        if (copy.position === undefined) copy.position = 0;
        if (!copy.updatedAt) copy.updatedAt = Date.now();
    }
    return copy;
}

function buildActiveSyncItemDocument(collectionKey, item) {
    var doc = cloneSyncDocForCollection(collectionKey, item);
    delete doc.position;
    doc.deletedAt = null;
    doc.rev = doc.updatedAt || Date.now();
    return doc;
}

function buildDeletedSyncItemDocument(itemId, deletedAt) {
    return {
        id: itemId,
        deletedAt: deletedAt,
        rev: deletedAt
    };
}

function buildSyncSettingsDocument(customBg, updatedAt) {
    var revision = updatedAt || Date.now();
    return {
        customBg: customBg === undefined ? null : customBg,
        updatedAt: revision,
        rev: revision
    };
}

function projectSyncDocLike(source, template) {
    var projected = {};
    for (var key in template) {
        if (!syncHasOwn(template, key)) continue;
        if (source && Object.prototype.hasOwnProperty.call(source, key)) {
            projected[key] = cloneSyncValue(source[key]);
        } else {
            projected[key] = template[key];
        }
    }
    return projected;
}

function syncDocMatches(source, expected) {
    if (!source) return false;
    return stableStringifySyncValue(projectSyncDocLike(source, expected)) === stableStringifySyncValue(expected);
}

// times (optional): a map this fills with the updateTime of every document it lists (by the id in its path,
// also for documents that are skipped as not ours). A later write of that document can then say "only if it
// still has this updateTime" (see fbSet).
async function fbListCollection(path, retry, pageToken, times) {
    if (retry === undefined) retry = true;
    var suffix = "?pageSize=500";
    if (pageToken) suffix += "&pageToken=" + encodeURIComponent(pageToken);
    try {
        var r = await syncFetch(FB_BASE + "/" + path + suffix, {
            headers: { Authorization: "Bearer " + (await fbToken()) }
        });
        if (r.status === 404) {
            return {
                documents: [],
                nextPageToken: null
            };
        }
        if ((r.status === 401 || r.status === 403) && retry) {
            await refreshToken();
            return fbListCollection(path, false, pageToken, times);
        }
        if (!r.ok) throw new Error(((await r.json()).error || {}).message || "Read failed");
        var payload = await r.json();
        var documents = [];
        if (Array.isArray(payload.documents)) {
            for (var i = 0; i < payload.documents.length; i++) {
                var doc = payload.documents[i];
                var value = doc && doc.fields ? unmap(doc) : {};
                var pathId = doc && doc.name ? String(doc.name).split("/").pop() : "";
                if (times && pathId) times[pathId] = typeof doc.updateTime === "string" && doc.updateTime ? doc.updateTime : null;
                // The id inside the document must be the id in its path, or it is not a record of ours.
                if (value.id && pathId && value.id !== pathId) continue;
                if (!value.id && pathId) value.id = pathId;
                documents.push(value);
            }
        }
        return {
            documents: documents,
            nextPageToken: payload.nextPageToken || null
        };
    } catch (e) {
        if (retry) return fbListCollection(path, false, pageToken, times);
        throw e;
    }
}

// meta (optional): meta.updateTimes is set to the map of document id -> updateTime of everything listed. A
// replacement of this function that does not touch meta leaves it unset, and nothing is then written
// conditionally (getSyncWritePrecondition).
async function fbListCollectionAll(path, meta) {
    var documents = [];
    var pageToken = null;
    var times = null;
    if (meta) {
        times = newSyncMap();
        meta.updateTimes = times;
    }
    do {
        var page = await fbListCollection(path, true, pageToken, times);
        if (Array.isArray(page.documents)) documents = documents.concat(page.documents);
        pageToken = page.nextPageToken || null;
    } while (pageToken);
    return documents;
}

// An id-less record of the legacy document gets an id made from its own fields and place, never a random one: a
// migration that is tried again (after a failed write, or on another computer) makes the same id, so the record
// is not there twice.
function legacyMigrationId(collectionKey, item, ordinal) {
    var text = JSON.stringify([collectionKey, item.url || "", item.name || "", item.folderId || item.parentId || null, ordinal]);
    var h1 = 5381;
    var h2 = 52711;
    for (var i = 0; i < text.length; i++) {
        var code = text.charCodeAt(i);
        h1 = ((h1 * 33) ^ code) >>> 0;
        h2 = ((h2 * 31) + code) >>> 0;
    }
    return "legacy-" + h1.toString(36) + h2.toString(36) + "-" + ordinal;
}

// A migration write only creates: when the document exists already (another computer migrated first, and may
// have edited it since) the existing one stays. Only a verified ALREADY_EXISTS counts, or a read that shows the
// document is there. Any other refusal (a 409 ABORTED, a 404) is an error: the migration must not go on to
// write its marker with this document missing.
async function fbCreateOnly(path, obj, session) {
    try {
        await fbSet(path, obj, true, { session: session, precondition: { exists: false } });
    } catch (e) {
        if (!(e && e.syncConflict)) throw e;
        if (e.syncErrorStatus === "ALREADY_EXISTS") return;
        var there = await fbGet(path);
        if (there) return;
        throw e;
    }
}

// session (optional): the sign-in the migration runs for; its writes stop when it changed.
// The caller has checked that the local data belongs to this account (checkSyncOwner) before anything is written.
async function ensureSyncSchemaMigrated(uid, session) {
    var metaPath = getSyncMetaDocPath(uid);
    // A failed read (timeout, server error) must stop the migration: read as "no document" it would mark the
    // account as migrated without its old data.
    var metaInfo = {};
    var meta = await fbGet(metaPath, true, metaInfo);
    if (meta && meta.schemaVersion >= SYNC_SCHEMA_VERSION) return meta;

    var legacyDoc = await fbGet(getLegacySyncDocPath(uid));

    var now = Date.now();
    var writes = [];
    if (legacyDoc) {
        for (var i = 0; i < SYNC_COLLECTION_KEYS.length; i++) {
            var collectionKey = SYNC_COLLECTION_KEYS[i];
            var config = getSyncCollectionConfig(collectionKey);
            var items = Array.isArray(legacyDoc[collectionKey]) ? legacyDoc[collectionKey] : [];
            for (var j = 0; j < items.length; j++) {
                var source = items[j];
                if (source && typeof source === "object" && !source.id) {
                    source = Object.assign({}, source, { id: legacyMigrationId(collectionKey, source, j) });
                }
                var item = cloneSyncDocForCollection(collectionKey, source);
                if (!config.isValidItem(item)) continue;
                // A legacy record with an id that cannot be a document id stays local only.
                if (!isSafeSyncDocId(collectionKey, item.id)) continue;
                writes.push(fbCreateOnly(getSyncItemDocPath(uid, collectionKey, item.id), buildActiveSyncItemDocument(collectionKey, item), session));
            }
        }
        if (Object.prototype.hasOwnProperty.call(legacyDoc, "customBg")) {
            var legacyRevision = legacyDoc && legacyDoc._syncMeta && legacyDoc._syncMeta.rev ? legacyDoc._syncMeta.rev : now;
            writes.push(fbCreateOnly(getSyncSettingsDocPath(uid), buildSyncSettingsDocument(legacyDoc.customBg, legacyRevision), session));
        }
    }

    // Every data write settles first (the lock must not be released with one still on its way), and the
    // "migrated" mark goes last: it is only written when all the data is there. It is conditional too: when
    // another computer wrote it meanwhile, that one stays.
    await syncSettleAll(writes);
    var marker = {
        schemaVersion: SYNC_SCHEMA_VERSION,
        migratedFromLegacyAt: legacyDoc ? now : null
    };
    try {
        await fbSet(metaPath, marker, true, { session: session, precondition: getSyncDocPrecondition(metaInfo) });
    } catch (e) {
        if (!(e && e.syncConflict)) throw e;
        var again = await fbGet(metaPath);
        if (!(again && again.schemaVersion >= SYNC_SCHEMA_VERSION)) throw e;
        return again;
    }
    return marker;
}

// What is on the remote, plus updateTimes: for every collection the updateTime of each document (null when the
// reader did not report it), and for settings { exists, updateTime }. The writes of the push use them as
// preconditions, so a document another computer changed after this read is never overwritten.
async function loadRemoteSyncSnapshot(uid, session) {
    await ensureSyncSchemaMigrated(uid, session);
    var metas = { shortcuts: {}, bookmarks: {}, bookmarkFolders: {}, aiRails: {}, settings: {} };
    var results = await syncSettleAll([
        fbListCollectionAll(getSyncCollectionPath(uid, "shortcuts"), metas.shortcuts),
        fbListCollectionAll(getSyncCollectionPath(uid, "bookmarks"), metas.bookmarks),
        fbListCollectionAll(getSyncCollectionPath(uid, "bookmarkFolders"), metas.bookmarkFolders),
        fbGet(getSyncSettingsDocPath(uid), true, metas.settings),
        fbGet(getSyncMetaDocPath(uid)),
        fbListCollectionAll(getSyncCollectionPath(uid, "aiRails"), metas.aiRails)
    ]);
    return {
        updateTimes: {
            shortcuts: metas.shortcuts.updateTimes || null,
            bookmarks: metas.bookmarks.updateTimes || null,
            bookmarkFolders: metas.bookmarkFolders.updateTimes || null,
            aiRails: metas.aiRails.updateTimes || null,
            settings: metas.settings
        },
        shortcuts: results[0] || [],
        bookmarks: results[1] || [],
        bookmarkFolders: results[2] || [],
        settings: results[3] || null,
        meta: results[4] || null,
        aiRails: results[5] || []
    };
}

// A remote timestamp that may take part in conflict resolution: a whole number above zero, not more than a
// day ahead of this computer's clock. Anything else (a string, 1e15, a missing value) is not trusted: the
// record is ignored, and no stand-in such as Date.now() is made up for it.
var SYNC_FUTURE_STAMP_SLACK_MS = 24 * 60 * 60 * 1000;

function isValidRemoteSyncStamp(value, now) {
    return typeof value === "number" && isFinite(value) && Math.floor(value) === value &&
        value > 0 && value <= now + SYNC_FUTURE_STAMP_SLACK_MS;
}

function hasValidRemoteSyncStamps(doc, collectionKey, now) {
    if (!isValidRemoteSyncStamp(doc.updatedAt, now)) return false;
    // addedAt only exists on AI tools; when it is there it must be valid too.
    if (collectionKey === "aiRails" && doc.addedAt !== undefined && doc.addedAt !== null &&
        !isValidRemoteSyncStamp(doc.addedAt, now)) return false;
    return true;
}

// now: one clock reading for the whole merge, so the three readers below agree on every record.
function getRemoteVisibleSyncItems(remoteDocs, collectionKey, now) {
    var config = getSyncCollectionConfig(collectionKey);
    var items = [];
    if (!Array.isArray(remoteDocs)) return items;
    if (now === undefined) now = Date.now();
    for (var i = 0; i < remoteDocs.length; i++) {
        var doc = cloneSyncValue(remoteDocs[i]);
        if (!doc || !doc.id || doc.deletedAt) continue;
        if (!isSafeSyncDocId(collectionKey, doc.id)) continue;
        if (!hasValidRemoteSyncStamps(doc, collectionKey, now)) continue;
        var normalized = cloneSyncDocForCollection(collectionKey, doc);
        if (!config.isValidItem(normalized)) continue;
        items.push(normalized);
    }
    return items;
}

function getRemoteDeletedSyncItems(remoteDocs, collectionKey, now) {
    var deleted = newSyncMap();
    if (!Array.isArray(remoteDocs)) return deleted;
    if (now === undefined) now = Date.now();
    for (var i = 0; i < remoteDocs.length; i++) {
        var doc = remoteDocs[i];
        if (!doc || !doc.id || !doc.deletedAt) continue;
        if (!isSafeSyncDocId(collectionKey, doc.id)) continue;
        // The same rule as for any remote timestamp: -1, 1.5, a far future date or a string must not delete anything.
        if (!isValidRemoteSyncStamp(doc.deletedAt, now)) continue;
        deleted[doc.id] = doc.deletedAt;
    }
    return deleted;
}

// The ids of remote records the stamp check refused (a bad deletedAt, or a bad updatedAt such as a clock more
// than a day ahead). They are not merged, and they must not be replaced or deleted by this computer either:
// the write step leaves them alone and the sync is reported as incomplete.
function getRemoteRejectedSyncIds(remoteDocs, collectionKey, now) {
    var rejected = newSyncMap();
    if (!Array.isArray(remoteDocs)) return rejected;
    if (now === undefined) now = Date.now();
    for (var i = 0; i < remoteDocs.length; i++) {
        var doc = remoteDocs[i];
        if (!doc || !doc.id || !isSafeSyncDocId(collectionKey, doc.id)) continue;
        var ok = doc.deletedAt ? isValidRemoteSyncStamp(doc.deletedAt, now) : hasValidRemoteSyncStamps(doc, collectionKey, now);
        if (!ok) rejected[doc.id] = true;
    }
    return rejected;
}

function mergeRemoteSyncCollection(collectionKey, localItems, remoteDocs, localDeleted) {
    var config = getSyncCollectionConfig(collectionKey);
    var now = Date.now();
    var remoteItems = getRemoteVisibleSyncItems(remoteDocs, collectionKey, now);
    var remoteDeleted = getRemoteDeletedSyncItems(remoteDocs, collectionKey, now);
    var rejectedIds = getRemoteRejectedSyncIds(remoteDocs, collectionKey, now);
    var mergedItems = config.scopeKeyFn
        ? mergeScopedItems(localItems, remoteItems, localDeleted, remoteDeleted, config.isValidItem, config.scopeKeyFn)
        : mergeFlatItems(localItems, remoteItems, localDeleted, remoteDeleted, config.isValidItem);
    applyLocalOnlySyncFields(collectionKey, localItems, mergedItems);
    // A refused remote record only makes the sync incomplete when this computer has the same id (an item or a
    // tombstone): then its own change cannot be settled against it. A refused record this computer knows nothing
    // about is left alone (never written over or deleted) and does not hold the sync back.
    var rejectedLocal = false;
    var localIds = newSyncMap();
    for (var li = 0; li < (Array.isArray(localItems) ? localItems.length : 0); li++) {
        if (localItems[li] && localItems[li].id) localIds[localItems[li].id] = true;
    }
    for (var rid in rejectedIds) {
        if (syncHasOwn(rejectedIds, rid) && (syncHasOwn(localIds, rid) || (localDeleted && syncHasOwn(localDeleted, rid)))) rejectedLocal = true;
    }
    return {
        remoteItems: remoteItems,
        remoteDeleted: remoteDeleted,
        rejectedIds: rejectedIds,
        rejectedLocal: rejectedLocal,
        mergedItems: mergedItems,
        mergedDeleted: getMergedTombstones(localDeleted, remoteDeleted)
    };
}

// rejectedIds (optional): remote records that were refused by the stamp check. Nothing is written for them.
function getCollectionRemoteWrites(collectionKey, mergedItems, mergedDeleted, remoteDocs, rejectedIds) {
    var remoteById = newSyncMap();
    var writes = {
        upserts: [],
        tombstones: []
    };

    if (Array.isArray(remoteDocs)) {
        for (var i = 0; i < remoteDocs.length; i++) {
            if (remoteDocs[i] && remoteDocs[i].id) remoteById[remoteDocs[i].id] = cloneSyncValue(remoteDocs[i]);
        }
    }

    var mergedById = newSyncMap();
    if (Array.isArray(mergedItems)) {
        for (var j = 0; j < mergedItems.length; j++) {
            var activeDoc = buildActiveSyncItemDocument(collectionKey, mergedItems[j]);
            if (!isSafeSyncDocId(collectionKey, activeDoc.id)) continue;
            mergedById[activeDoc.id] = true;
            if (syncHasOwn(rejectedIds, activeDoc.id)) continue;
            if (!syncDocMatches(remoteById[activeDoc.id], activeDoc)) writes.upserts.push(activeDoc);
        }
    }

    for (var id in mergedDeleted) {
        if (!syncHasOwn(mergedDeleted, id) || mergedById[id] || !isSafeSyncDocId(collectionKey, id)) continue;
        if (syncHasOwn(rejectedIds, id)) continue;
        var deletedDoc = buildDeletedSyncItemDocument(id, mergedDeleted[id]);
        if (!syncDocMatches(remoteById[id], deletedDoc)) writes.tombstones.push(deletedDoc);
    }

    return writes;
}

// meta (optional): set to { exists, updateTime } of the document that was read.
async function fbGet(path, retry, meta) {
    if (retry === undefined) retry = true;
    try {
        var r = await syncFetch(FB_BASE + "/" + path, {
            headers: { Authorization: "Bearer " + (await fbToken()) }
        });
        if (r.status === 404) {
            if (meta) { meta.exists = false; meta.updateTime = null; }
            return null;
        }
        if ((r.status === 401 || r.status === 403) && retry) {
            await refreshToken();
            return fbGet(path, false, meta);
        }
        if (!r.ok) throw new Error("Read failed");
        var d = await r.json();
        if (meta) { meta.exists = true; meta.updateTime = d && typeof d.updateTime === "string" && d.updateTime ? d.updateTime : null; }
        return d.fields ? unmap(d) : null;
    } catch (e) {
        if (retry) return fbGet(path, false, meta);
        throw e;
    }
}

async function fbGetMasked(path, fieldPaths, retry) {
    if (retry === undefined) retry = true;
    var suffix = "";
    if (Array.isArray(fieldPaths) && fieldPaths.length > 0) {
        var parts = [];
        for (var i = 0; i < fieldPaths.length; i++) {
            parts.push("mask.fieldPaths=" + encodeURIComponent(fieldPaths[i]));
        }
        suffix = "?" + parts.join("&");
    }
    try {
        var r = await syncFetch(FB_BASE + "/" + path + suffix, {
            headers: { Authorization: "Bearer " + (await fbToken()) }
        });
        if (r.status === 404) return null;
        if ((r.status === 401 || r.status === 403) && retry) {
            await refreshToken();
            return fbGetMasked(path, fieldPaths, false);
        }
        if (!r.ok) throw new Error(((await r.json()).error || {}).message || "Read failed");
        return await r.json();
    } catch (e) {
        if (retry) return fbGetMasked(path, fieldPaths, false);
        throw e;
    }
}

function getRemoteRevisionFromDoc(doc) {
    return doc && doc._syncMeta && doc._syncMeta.rev ? doc._syncMeta.rev : null;
}

function hasDirtySyncState() {
    return getDirtySyncKeys().length > 0;
}

async function probeRemoteRevision() {
    if (!getSyncId()) return { changed: false, revision: null, exists: false, reason: "signed-out" };
    syncId = getSyncId();
    docPath = "users/" + syncId + "/data/main";
    var rawDoc = await fbGetMasked(docPath, ["_syncMeta"]);
    if (!rawDoc) {
        return { changed: lastSeenRemoteRevision !== null, revision: null, exists: false, reason: "missing" };
    }
    var revision = rawDoc.fields && rawDoc.fields._syncMeta ? um(rawDoc.fields._syncMeta).rev : (rawDoc.updateTime || rawDoc.createTime || null);
    if (!revision) {
        return { changed: true, revision: null, exists: true, reason: "unknown-revision" };
    }
    return {
        changed: revision !== lastSeenRemoteRevision,
        revision: revision,
        exists: true,
        reason: revision !== lastSeenRemoteRevision ? "revision-changed" : "revision-unchanged"
    };
}

// The condition a write of one document of a collection carries, from the updateTimes of the listing:
//   no map (the reader did not report times)   null   an unconditional write
//   the document was listed                     { updateTime }   only if it is unchanged since
//   the document was not listed                 { exists: false } only if it still does not exist
// A listed document without an updateTime also gets null.
function getSyncWritePrecondition(updateTimes, id) {
    if (!updateTimes) return null;
    if (syncHasOwn(updateTimes, id)) return updateTimes[id] ? { updateTime: updateTimes[id] } : null;
    return { exists: false };
}

// The same for a single document read with fbGet(path, retry, meta): its meta.
function getSyncDocPrecondition(meta) {
    if (!meta || typeof meta.exists !== "boolean") return null;
    if (!meta.exists) return { exists: false };
    return meta.updateTime ? { updateTime: meta.updateTime } : null;
}

// Adds query parameters to a URL, with "?" or "&" as the URL needs (an updateMask may already be there).
function appendSyncQuery(url, params) {
    if (!params.length) return url;
    return url + (url.indexOf("?") === -1 ? "?" : "&") + params.join("&");
}

// A conditional write the server refused because the document is not as it was read:
//   updateTime that no longer matches      400 with error.status FAILED_PRECONDITION
//   exists=false but it exists now         409 ALREADY_EXISTS
//   the document was deleted meanwhile     404 NOT_FOUND
function isSyncPreconditionFailure(status, payload) {
    if (status === 409 || status === 404) return true;
    var error = payload && typeof payload === "object" ? payload.error : null;
    return status === 400 && !!error && error.status === "FAILED_PRECONDITION";
}

// Writes one document (replaces it). opts:
//   session       the sign-in the write is for: checked before every attempt, and the write is dropped (an error
//                 with syncAccountChanged) when it is not the current one any more
//   precondition  { updateTime } or { exists: false }: the write only goes through when the document is still as
//                 it was read. Otherwise it throws an error with syncConflict (never retried: the caller reads
//                 the remote again and merges).
// Other failures get one retry.
async function fbSet(path, obj, retry, opts) {
    if (retry === undefined) retry = true;
    opts = opts || {};
    var precondition = opts.precondition || null;
    if (typeof assertSyncAccount === "function") assertSyncAccount(path);
    if (typeof assertSyncSession === "function") assertSyncSession(opts.session);
    try {
        var query = [];
        if (precondition && precondition.updateTime) query.push("currentDocument.updateTime=" + encodeURIComponent(precondition.updateTime));
        else if (precondition && precondition.exists === false) query.push("currentDocument.exists=false");
        var r = await syncFetch(appendSyncQuery(FB_BASE + "/" + path, query), {
            method: "PATCH",
            headers: { Authorization: "Bearer " + (await fbToken()), "Content-Type": "application/json" },
            body: JSON.stringify({ fields: map(obj) })
        });
        if ((r.status === 401 || r.status === 403) && retry) {
            await refreshToken();
            return fbSet(path, obj, false, opts);
        }
        if (!r.ok) {
            var payload = null;
            try { payload = await r.json(); } catch (e) {}
            if (precondition && isSyncPreconditionFailure(r.status, payload)) {
                var conflict = new Error("The document changed on another computer.");
                conflict.syncConflict = true;
                conflict.syncHttpStatus = r.status;
                conflict.syncErrorStatus = payload && payload.error && payload.error.status ? payload.error.status : "";
                throw conflict;
            }
            throw new Error(((payload && payload.error) || {}).message || "Write failed");
        }
    } catch (e) {
        if (retry && !(e && (e.syncConflict || e.syncAccountChanged))) return fbSet(path, obj, false, opts);
        throw e;
    }
}
