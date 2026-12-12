/*
 * Bookmark rows, folder rows, the folder browser and the add/edit form.
 * Shared by the bookmarks popup (scripts/bookmarks-dropdown.js) and the side panel (panel/panel-bookmarks.js),
 * so nothing here depends on the new tab page: no top-level DOM access, no #ids, no bar code.
 *
 * Needs: glass/icons.js, glass/glass-ui.js, bookmarks-store.js, sync-defer.js, utils.js, favicon.js and
 * favicon-page.js loaded first.
 *
 *   createBookmarkBrowser(container, {host:'popup'|'panel', rootHeader, toastContainer, onOpen(bm,{newTab,url}),
 *                                     onAfterOpen(), onNavigate(state), onClose(), moreMenu(spec, anchor),
 *                                     showAddButton, emptyText})
 *     -> {showRoot(), showFolder(id), showAdd(prefill), showEdit(id), refresh(), getState(), focusFirst(),
 *         act(kind, id, key), destroy(), ready}
 *   createBookmarkRow(bm, opts), createFolderRow(folder, count, opts)
 *   createBookmarkForm(container, {mode:'add'|'edit'|'folder', id, prefill, pickerDirection:'auto'|'down',
 *                                  toastContainer, onHeader({title,subtitle}), onDone(result), onCancel()})
 *
 * A row click goes through onOpen (or openSavedItemInCurrentTab / openSavedItemInNewTab when onOpen is missing)
 * and then onAfterOpen. Every favicon img carries data-bm-id, data-favicon-kind="bookmark" and data-bm-url.
 * User data goes in through textContent only.
 */

var _bvUid = 0;
var _bvDrag = null;

var BV_MSG_LINK_EMPTY = 'Add a link, like https://example.com.';
var BV_MSG_LINK_SCHEME = "This link type isn't supported. Use a link that starts with http or https.";
var BV_MSG_LINK_INVALID = 'Start the link with https:// so it opens.';
var BV_MSG_NAME_EMPTY = 'Add a name, or press Use name from link.';
var BV_MSG_UNDO_FAILED = "Couldn't undo. It was already removed.";

/* ===== Small helpers ===== */

function bvPlural(n, one, many) {
  return n + ' ' + (n === 1 ? one : many);
}

function bvHostOf(url) {
  try { return new URL(String(url)).hostname.replace(/^www\./, ''); } catch (e) { return ''; }
}

/* Name from a link: the first label of the domain, capitalised ("github.com" gives "Github"). */
function bvNameFromUrl(url) {
  var host = bvHostOf(url);
  var first = host.split('.')[0] || '';
  return first ? first.charAt(0).toUpperCase() + first.slice(1) : '';
}

/* Turns what the user typed into a link that can be opened.
   A bare domain (youtube.com, github.com/x) gets https:// added. localhost and IP addresses get http://.
   Returns {url} or {error:'empty'|'scheme'|'invalid'}. */
function bvNormalizeLink(raw) {
  var s = String(raw === undefined || raw === null ? '' : raw).trim();
  if (!s) return { error: 'empty' };
  /* "localhost:3000" is a host and a port, not a scheme */
  var hasScheme = /^[a-z][a-z0-9+.\-]*:(?!\d+(?:[\/?#]|$))/i.test(s);
  if (hasScheme) {
    if (typeof isSafeNavigationUrl === 'function' && !isSafeNavigationUrl(s)) {
      return { error: /^https?:/i.test(s) ? 'invalid' : 'scheme' };
    }
    return { url: s };
  }
  if (/\s/.test(s)) return { error: 'invalid' };
  var host;
  try { host = new URL('https://' + s).hostname; } catch (e) { return { error: 'invalid' }; }
  var local = host === 'localhost' || /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.charAt(0) === '[';
  if (!local && !(host.indexOf('.') > 0 && host.charAt(host.length - 1) !== '.')) return { error: 'invalid' };
  return { url: (local ? 'http://' : 'https://') + s };
}

function bvLinkMessage(code) {
  if (code === 'empty') return BV_MSG_LINK_EMPTY;
  if (code === 'scheme') return BV_MSG_LINK_SCHEME;
  return BV_MSG_LINK_INVALID;
}

/* Puts text in an element, wrapping every match of query in a <mark> (text nodes only, no innerHTML). */
function bvSetMarkedText(el, text, query) {
  var q = String(query || '').trim().toLowerCase();
  text = String(text === undefined || text === null ? '' : text);
  if (!q) { el.textContent = text; return; }
  var lower = text.toLowerCase();
  var at = 0;
  var parts = [];
  while (true) {
    var i = lower.indexOf(q, at);
    if (i === -1) break;
    if (i > at) parts.push(document.createTextNode(text.slice(at, i)));
    parts.push(gEl('mark', 'bv-mark', text.slice(i, i + q.length)));
    at = i + q.length;
  }
  if (!parts.length) { el.textContent = text; return; }
  if (at < text.length) parts.push(document.createTextNode(text.slice(at)));
  el.textContent = '';
  for (var p = 0; p < parts.length; p++) el.appendChild(parts[p]);
}

/* The bar shows the same data, so redraw it after a change made here (the panel has no bar). */
function bvAfterChange() {
  if (typeof renderBookmarkBar !== 'function') return;
  try {
    var r = renderBookmarkBar();
    if (r && typeof r.catch === 'function') r.catch(function () {});
  } catch (e) {}
}

/* Wraps a store handle for gToast: handles undo() that resolves false (or fails), and redraws after an undo. */
function bvToastHandle(handle, container, afterUndo) {
  return {
    commit: function () { return handle.commit(); },
    isDone: function () { return handle.isDone(); },
    undo: function () {
      var failed = function () {
        gToast({ text: BV_MSG_UNDO_FAILED, container: container });
        if (typeof afterUndo === 'function') afterUndo();
        return false;
      };
      return Promise.resolve(handle.undo()).then(function (ok) {
        if (!ok) return failed();
        if (typeof afterUndo === 'function') afterUndo();
        return true;
      }, failed);
    }
  };
}

function bvSortFolders(list) {
  list.sort(typeof compareBookmarkSyncItems === 'function' ? compareBookmarkSyncItems : function () { return 0; });
  return list;
}

function bvOnlyItems(list) {
  var out = [];
  if (!Array.isArray(list)) return out;
  for (var i = 0; i < list.length; i++) if (list[i]) out.push(list[i]);
  return out;
}

/* Chain from the root down to folderId, as [{id,name}], or null when the folder does not exist. */
function bvFolderChain(folderId, folders) {
  if (!folderId) return [];
  var byId = {};
  for (var i = 0; i < folders.length; i++) byId[folders[i].id] = folders[i];
  if (!byId[folderId]) return null;
  var chain = [];
  var seen = {};
  var cur = byId[folderId];
  while (cur && !seen[cur.id]) {
    seen[cur.id] = true;
    chain.unshift({ id: cur.id, name: cur.name });
    cur = cur.parentId ? byId[cur.parentId] : null;
  }
  return chain;
}

/* ===== Drag to reorder rows ===== */

/* o: {type:'folder'|'bookmark', index, onReorder(type, fromIdx, toIdx, mode)}
   mode 'swap' (middle half of the row) or 'insert' (top or bottom quarter). Same thresholds as the bar. */
function wireRowDragReorder(row, o) {
  var CLS = ['drag-over', 'drag-insert-before', 'drag-insert-after'];
  function clear(el) { CLS.forEach(function (c) { el.classList.remove(c); }); }
  row.draggable = true;
  row.addEventListener('dragstart', function (e) {
    _bvDrag = { type: o.type, idx: o.index };
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', 'bv:' + o.type + ':' + o.index);
    row.classList.add('dragging');
    gDisarmAll();
  });
  row.addEventListener('dragend', function () {
    _bvDrag = null;
    row.classList.remove('dragging');
    var all = row.parentNode ? row.parentNode.querySelectorAll('.bv-row') : [];
    for (var i = 0; i < all.length; i++) clear(all[i]);
  });
  row.addEventListener('dragover', function (e) {
    if (!_bvDrag || _bvDrag.type !== o.type || row.classList.contains('dragging')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    var rect = row.getBoundingClientRect();
    var pct = (e.clientY - rect.top) / rect.height;
    clear(row);
    row.classList.add(pct < 0.25 ? 'drag-insert-before' : pct > 0.75 ? 'drag-insert-after' : 'drag-over');
  });
  row.addEventListener('dragleave', function (e) {
    if (e.relatedTarget && row.contains(e.relatedTarget)) return;
    clear(row);
  });
  row.addEventListener('drop', function (e) {
    if (!_bvDrag || _bvDrag.type !== o.type) return;
    e.preventDefault();
    e.stopPropagation();
    var rect = row.getBoundingClientRect();
    var pct = (e.clientY - rect.top) / rect.height;
    var from = _bvDrag.idx;
    var to = o.index;
    var mode = 'swap';
    if (pct < 0.25) mode = 'insert';
    else if (pct > 0.75) { mode = 'insert'; to += 1; }
    clear(row);
    _bvDrag = null;
    if (mode === 'swap' ? from === to : (to === from || to === from + 1)) return;
    if (typeof o.onReorder === 'function') o.onReorder(o.type, from, to, mode);
  });
}

/* ===== Rows ===== */

function bvActionButton(icon, label, handler) {
  var b = gButton({ icon: icon, ariaLabel: label, small: true });
  b.addEventListener('click', function (e) {
    e.stopPropagation();
    handler(e);
  });
  return b;
}

/* The "..." menu used on touch screens. spec: {title, subtitle, items:[{key,icon,label,danger,separatorBefore}], run(key)} */
function bvDefaultMore(spec, anchor) {
  gMenu({
    trigger: anchor,
    anchorRect: anchor.getBoundingClientRect(),
    align: 'end',
    width: 240,
    sheetTitle: spec.title,
    sheetSubtitle: spec.subtitle,
    items: spec.items.map(function (it) {
      return {
        icon: it.icon, label: it.label, danger: it.danger, separatorBefore: it.separatorBefore,
        onSelect: function () { spec.run(it.key); }
      };
    })
  });
}

function bvMoreButton(name, spec, onMore) {
  var more = gButton({ icon: 'more-horizontal', ariaLabel: 'More actions for ' + name });
  more.classList.add('bv-more');
  more.setAttribute('aria-haspopup', 'menu');
  more.addEventListener('click', function (e) {
    e.stopPropagation();
    (typeof onMore === 'function' ? onMore : bvDefaultMore)(spec, more);
  });
  return more;
}

/* createBookmarkRow(bm, opts)
   opts: {localLinks, onOpen(bm,{newTab}), onEdit(bm), onDelete(bm), onMore(spec, anchor), subtitle, highlight,
          index, onReorder}  (index and onReorder turn drag reorder on) */
function createBookmarkRow(bm, opts) {
  opts = opts || {};
  var url = typeof getResolvedItemUrl === 'function' ? getResolvedItemUrl(bm, opts.localLinks) : bm.url;
  url = url || bm.url;
  var row = gEl('div', 'g-row bv-row bv-row--bookmark');
  row.dataset.key = 'b:' + bm.id;

  var main = gEl('button', 'bv-row-main');
  main.type = 'button';
  var ico = gEl('span', 'bv-ico');
  var img = document.createElement('img');
  img.className = 'bv-fav';
  img.alt = '';
  img.width = 18;
  img.height = 18;
  img.draggable = false;
  img.dataset.bmId = bm.id;
  img.dataset.faviconKind = 'bookmark';
  img.dataset.bmUrl = url;
  if (typeof setFaviconWithFallback === 'function') setFaviconWithFallback(img, url, { name: bm.name });
  ico.appendChild(img);
  var text = gEl('span', 'bv-text');
  var name = gEl('span', 'bv-name');
  bvSetMarkedText(name, bm.name, opts.highlight);
  text.appendChild(name);
  if (opts.subtitle) text.appendChild(gEl('span', 'bv-sub', opts.subtitle));
  main.appendChild(ico);
  main.appendChild(text);
  row.appendChild(main);

  main.addEventListener('mousedown', function (e) { if (e.button === 1) e.preventDefault(); });
  main.addEventListener('click', function (e) {
    if (typeof opts.onOpen === 'function') opts.onOpen(bm, { newTab: e.ctrlKey || e.metaKey });
  });
  main.addEventListener('auxclick', function (e) {
    if (e.button !== 1) return;
    e.preventDefault();
    e.stopPropagation();
    if (typeof opts.onOpen === 'function') opts.onOpen(bm, { newTab: true });
  });

  var actions = gEl('div', 'bv-actions');
  actions.appendChild(bvActionButton('external-link', 'Open in new tab', function () {
    if (typeof opts.onOpen === 'function') opts.onOpen(bm, { newTab: true });
  }));
  actions.appendChild(bvActionButton('pencil', 'Edit', function () {
    if (typeof opts.onEdit === 'function') opts.onEdit(bm);
  }));
  var del = gButton({ icon: 'trash-2', ariaLabel: 'Delete', small: true });
  del.classList.add('bv-del');
  gArm(del, { variant: 'pill', host: row, onConfirm: function () {
    if (typeof opts.onDelete === 'function') opts.onDelete(bm);
  } });
  actions.appendChild(del);
  row.appendChild(actions);

  var spec = {
    kind: 'bookmark', id: bm.id, title: bm.name, subtitle: bvHostOf(url),
    items: [
      { key: 'open', icon: 'external-link', label: 'Open in new tab' },
      { key: 'edit', icon: 'pencil', label: 'Edit' },
      { key: 'delete', icon: 'trash-2', label: 'Delete', danger: true, separatorBefore: true }
    ],
    run: function (key) {
      if (key === 'open' && typeof opts.onOpen === 'function') opts.onOpen(bm, { newTab: true });
      else if (key === 'edit' && typeof opts.onEdit === 'function') opts.onEdit(bm);
      else if (key === 'delete' && typeof opts.onDelete === 'function') opts.onDelete(bm);
    }
  };
  row.appendChild(bvMoreButton(bm.name, spec, opts.onMore));

  if (typeof opts.onReorder === 'function' && typeof opts.index === 'number') {
    wireRowDragReorder(row, { type: 'bookmark', index: opts.index, onReorder: opts.onReorder });
  }
  return row;
}

/* createFolderRow(folder, count, opts)
   count: items directly inside the folder. opts: {bookmarkCount, onOpen(folder), onOpenAll(folder),
   onDelete(folder), onMore(spec, anchor), index, onReorder} */
function createFolderRow(folder, count, opts) {
  opts = opts || {};
  var row = gEl('div', 'g-row bv-row bv-row--folder');
  row.dataset.key = 'f:' + folder.id;

  var main = gEl('button', 'bv-row-main');
  main.type = 'button';
  var ico = gEl('span', 'bv-ico bv-fold');
  ico.appendChild(gIcon('folder', 20));
  main.appendChild(ico);
  main.appendChild(gEl('span', 'bv-name', folder.name));
  main.appendChild(gEl('span', 'bv-count', String(count || 0)));
  var chev = gIcon('chevron-right', 16);
  chev.classList.add('bv-chev');
  main.appendChild(chev);
  row.appendChild(main);

  var canOpenAll = opts.bookmarkCount === undefined || opts.bookmarkCount > 0;
  main.addEventListener('mousedown', function (e) { if (e.button === 1) e.preventDefault(); });
  main.addEventListener('click', function () {
    if (typeof opts.onOpen === 'function') opts.onOpen(folder);
  });
  main.addEventListener('auxclick', function (e) {
    if (e.button !== 1) return;
    e.preventDefault();
    e.stopPropagation();
    if (canOpenAll && typeof opts.onOpenAll === 'function') opts.onOpenAll(folder);
  });

  var actions = gEl('div', 'bv-actions');
  if (canOpenAll) {
    actions.appendChild(bvActionButton('external-link', 'Open all in new tabs', function () {
      if (typeof opts.onOpenAll === 'function') opts.onOpenAll(folder);
    }));
  }
  var del = gButton({ icon: 'trash-2', ariaLabel: 'Delete folder', small: true });
  del.classList.add('bv-del');
  gArm(del, { variant: 'pill', host: row, onConfirm: function () {
    if (typeof opts.onDelete === 'function') opts.onDelete(folder);
  } });
  actions.appendChild(del);
  row.appendChild(actions);

  var items = [];
  if (canOpenAll) items.push({ key: 'openAll', icon: 'external-link', label: 'Open all in new tabs' });
  items.push({ key: 'delete', icon: 'trash-2', label: 'Delete folder', danger: true, separatorBefore: items.length > 0 });
  var spec = {
    kind: 'folder', id: folder.id, title: folder.name,
    subtitle: bvPlural(count || 0, 'item', 'items'),
    items: items,
    run: function (key) {
      if (key === 'openAll' && typeof opts.onOpenAll === 'function') opts.onOpenAll(folder);
      else if (key === 'delete' && typeof opts.onDelete === 'function') opts.onDelete(folder);
    }
  };
  row.appendChild(bvMoreButton(folder.name, spec, opts.onMore));

  if (typeof opts.onReorder === 'function' && typeof opts.index === 'number') {
    wireRowDragReorder(row, { type: 'folder', index: opts.index, onReorder: opts.onReorder });
  }
  return row;
}

/* ===== Folder picker ===== */

/* Options in tree order: {id, name, depth}. A folder whose parent is missing is treated as a top level one. */
function bvFolderOptions(folders) {
  var ids = {};
  folders.forEach(function (f) { ids[f.id] = true; });
  var kids = {};
  folders.forEach(function (f) {
    var key = f.parentId && ids[f.parentId] ? f.parentId : '';
    (kids[key] = kids[key] || []).push(f);
  });
  var out = [];
  var seen = {};
  (function walk(key, depth) {
    var list = kids[key];
    if (!list) return;
    bvSortFolders(list.slice()).forEach(function (f) {
      if (seen[f.id]) return;
      seen[f.id] = true;
      out.push({ id: f.id, name: f.name, depth: depth });
      walk(f.id, depth + 1);
    });
  })('', 0);
  return out;
}

/* o: {id, direction:'auto'|'down', value, onChange(id|null, name|null)}  Returns {el, btn, setValue, getValue,
   setFolders(folders), close, destroy}. */
function bvCreateFolderPicker(o) {
  var uid = ++_bvUid;
  var value = o.value || null;
  var names = {};
  var options = [];
  var active = 0;
  var open = false;
  var listbox = null;

  var wrap = gEl('div', 'bv-picker');
  var btn = gEl('button', 'bv-picker-btn');
  btn.type = 'button';
  btn.id = o.id;
  btn.setAttribute('role', 'combobox');
  btn.setAttribute('aria-haspopup', 'listbox');
  btn.setAttribute('aria-expanded', 'false');
  var ico = gEl('span', 'bv-fold');
  ico.appendChild(gIcon('folder', 18));
  var label = gEl('span', 'bv-picker-label');
  var chev = gIcon('chevron-down', 16);
  chev.classList.add('bv-chev');
  btn.appendChild(ico);
  btn.appendChild(label);
  btn.appendChild(chev);
  wrap.appendChild(btn);

  function nameOf(id) { return id && names[id] !== undefined ? names[id] : null; }
  function paint() {
    var n = nameOf(value);
    label.textContent = n === null ? 'No folder' : n;
  }
  paint();

  function setFolders(folders) {
    names = {};
    folders.forEach(function (f) { names[f.id] = f.name; });
    if (value && names[value] === undefined) {
      value = null;
      if (typeof o.onChange === 'function') o.onChange(null, null);
    }
    paint();
  }

  function onDocDown(e) {
    if (!wrap.contains(e.target)) close(false);
  }

  function close(refocus) {
    if (!open) return;
    open = false;
    document.removeEventListener('mousedown', onDocDown, true);
    btn.setAttribute('aria-expanded', 'false');
    btn.removeAttribute('aria-controls');
    if (listbox) { listbox.remove(); listbox = null; }
    if (refocus) btn.focus({ preventScroll: true });
  }

  function choose(id) {
    value = id || null;
    paint();
    close(true);
    if (typeof o.onChange === 'function') o.onChange(value, nameOf(value));
  }

  function setActive(i, scroll) {
    if (!listbox) return;
    active = Math.max(0, Math.min(options.length - 1, i));
    var nodes = listbox.querySelectorAll('.bv-opt');
    for (var n = 0; n < nodes.length; n++) nodes[n].classList.toggle('is-active', n === active);
    listbox.setAttribute('aria-activedescendant', nodes[active].id);
    if (scroll) nodes[active].scrollIntoView({ block: 'nearest' });
  }

  function place() {
    var scroller = btn.closest('.g-scroll') || btn.closest('form') || wrap.parentNode;
    var sr = scroller.getBoundingClientRect();
    var br = btn.getBoundingClientRect();
    var below = sr.bottom - br.bottom - 8;
    var above = br.top - sr.top - 8;
    var h = listbox.getBoundingClientRect().height;
    var dir = 'down';
    if (o.direction !== 'down' && h > below) {
      dir = above > below ? 'up' : 'down';
      var room = dir === 'up' ? above : below;
      if (h > room) listbox.style.maxHeight = Math.max(112, room) + 'px';
    }
    listbox.classList.add(dir === 'up' ? 'bv-listbox--up' : 'bv-listbox--down');
    if (dir === 'down') listbox.scrollIntoView({ block: 'nearest' });
  }

  async function openList() {
    if (open) return;
    open = true;
    btn.setAttribute('aria-expanded', 'true');
    var folders = [];
    try { folders = bvOnlyItems(await getFolders()); } catch (e) {}
    if (!open) return;
    setFolders(folders);
    options = [{ id: null, name: 'No folder', depth: 0, none: true }].concat(bvFolderOptions(folders));
    listbox = gEl('div', 'bv-listbox');
    listbox.id = 'bv-lb-' + uid;
    listbox.setAttribute('role', 'listbox');
    listbox.setAttribute('aria-label', 'Folder');
    listbox.tabIndex = -1;
    var selected = 0;
    options.forEach(function (opt, i) {
      var li = gEl('div', 'bv-opt');
      li.id = 'bv-opt-' + uid + '-' + i;
      li.setAttribute('role', 'option');
      li.style.setProperty('--depth', String(opt.depth));
      var isSel = (opt.id || null) === (value || null);
      li.setAttribute('aria-selected', isSel ? 'true' : 'false');
      if (isSel) selected = i;
      var g = gEl('span', opt.none ? 'bv-opt-ico' : 'bv-opt-ico bv-fold');
      g.appendChild(gIcon(opt.none ? 'x' : 'folder', 16));
      li.appendChild(g);
      li.appendChild(gEl('span', 'bv-opt-name', opt.name));
      if (isSel) {
        var ck = gIcon('check', 16);
        ck.classList.add('bv-opt-check');
        li.appendChild(ck);
      }
      li.addEventListener('mousedown', function (e) { e.preventDefault(); });
      li.addEventListener('click', function () { choose(opt.id); });
      listbox.appendChild(li);
    });
    btn.setAttribute('aria-controls', listbox.id);
    wrap.appendChild(listbox);
    place();
    setActive(selected, true);
    listbox.focus({ preventScroll: true });
    document.addEventListener('mousedown', onDocDown, true);
    listbox.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        close(true);
      } else if (e.key === 'ArrowDown') { e.preventDefault(); e.stopPropagation(); setActive(active + 1, true); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); setActive(active - 1, true); }
      else if (e.key === 'Home') { e.preventDefault(); e.stopPropagation(); setActive(0, true); }
      else if (e.key === 'End') { e.preventDefault(); e.stopPropagation(); setActive(options.length - 1, true); }
      else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); choose(options[active].id); }
      else if (e.key === 'Tab') { close(true); }
    });
  }

  btn.addEventListener('click', function () { if (open) close(true); else openList(); });
  btn.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      if (!open) openList();
    }
  });

  return {
    el: wrap, btn: btn, setFolders: setFolders, close: close,
    setValue: function (id) { value = id || null; paint(); },
    getValue: function () { return value; },
    getName: function () { return nameOf(value); },
    destroy: function () { close(false); }
  };
}

/* ===== Add / edit form ===== */

function bvFieldRow(uid, key, labelText, o) {
  o = o || {};
  var id = 'bv-' + key + '-' + uid;
  var row = gEl('div', 'g-form-row');
  var labelRow = gEl('div', 'g-label-row');
  var lab = gEl('label', 'g-label', labelText);
  lab.htmlFor = id;
  if (o.optional) lab.appendChild(gEl('span', 'bv-optional', ' (optional)'));
  labelRow.appendChild(lab);
  var input = gEl('input', 'g-field');
  input.type = o.type || 'text';
  input.id = id;
  input.autocomplete = 'off';
  input.spellcheck = false;
  if (o.placeholder) input.placeholder = o.placeholder;
  if (o.maxLength) input.maxLength = o.maxLength;
  if (o.type === 'url') input.setAttribute('inputmode', 'url');
  var hint = o.hint ? gEl('p', 'g-hint', o.hint) : null;
  var err = gEl('p', 'g-error');
  err.id = id + '-error';
  err.setAttribute('role', 'alert');
  err.hidden = true;
  var described = [];
  if (hint) { hint.id = id + '-hint'; described.push(hint.id); }
  described.push(err.id);
  input.setAttribute('aria-describedby', described.join(' '));
  row.appendChild(labelRow);
  row.appendChild(input);
  if (hint) row.appendChild(hint);
  row.appendChild(err);
  var f = { row: row, labelRow: labelRow, input: input, error: err };
  input.addEventListener('input', function () { bvClearError(f); });
  return f;
}

function bvShowError(f, msg) {
  f.error.textContent = msg;
  f.error.hidden = false;
  f.input.setAttribute('aria-invalid', 'true');
}

function bvClearError(f) {
  f.error.textContent = '';
  f.error.hidden = true;
  f.input.removeAttribute('aria-invalid');
}

/* createBookmarkForm(container, opts)
   mode 'add' (Bookmark and Folder switch), 'folder' (add, with Folder selected) or 'edit' (needs id).
   prefill: {kind, url, name, folderId, localUrl}. onDone(result): {id, kind:'bookmark'|'folder', created, deleted,
   name, label, folderId, folderName, handle}. Returns {destroy(), focusFirst(), syncFolders()}. */
function createBookmarkForm(container, o) {
  o = o || {};
  var uid = ++_bvUid;
  var mode = o.mode === 'edit' ? 'edit' : 'add';
  var prefill = o.prefill || {};
  var kind = mode === 'add' && (o.mode === 'folder' || prefill.kind === 'folder') ? 'folder' : 'bookmark';
  /* undefined means inside the form's container, null means the page toast */
  var toastBox = o.toastContainer !== undefined ? o.toastContainer : container;
  var editId = o.id || null;
  var originalFolderId = null;
  var saving = false;
  var destroyed = false;

  var form = gEl('form', 'bv-form');
  form.noValidate = true;
  form.autocomplete = 'off';
  var body = gEl('div', 'bv-form-body g-scroll');
  form.appendChild(body);

  /* Bookmark / Folder switch (add only) */
  var segBm, segFolder;
  if (mode === 'add') {
    var seg = gEl('div', 'bv-seg');
    seg.setAttribute('role', 'radiogroup');
    seg.setAttribute('aria-label', 'What to add');
    var mk = function (text, k) {
      var b = gEl('button', 'bv-seg-btn', text);
      b.type = 'button';
      b.setAttribute('role', 'radio');
      b.addEventListener('click', function () { setKind(k, true); });
      b.addEventListener('keydown', function (e) {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          e.stopPropagation();
          setKind(k === 'bookmark' ? 'folder' : 'bookmark', true);
        }
      });
      seg.appendChild(b);
      return b;
    };
    segBm = mk('Bookmark', 'bookmark');
    segFolder = mk('Folder', 'folder');
    body.appendChild(seg);
  }

  /* Bookmark fields */
  var bmFields = gEl('div', 'bv-fields');
  var linkF = bvFieldRow(uid, 'link', 'Link', { type: 'url', placeholder: 'https://example.com', hint: 'Synced to all your computers' });
  var nameF = bvFieldRow(uid, 'name', 'Name', { placeholder: 'Name' });
  var useName = gEl('button', 'g-link-btn bv-use-name');
  useName.type = 'button';
  useName.appendChild(gIcon('link', 14));
  useName.appendChild(document.createTextNode('Use name from link'));
  nameF.labelRow.appendChild(useName);
  var folderRow = gEl('div', 'g-form-row');
  var folderLabel = gEl('label', 'g-label', 'Folder');
  var picker = bvCreateFolderPicker({
    id: 'bv-folder-' + uid,
    direction: o.pickerDirection === 'down' ? 'down' : 'auto',
    value: prefill.folderId || null,
    onChange: function () { sendHeader(); }
  });
  folderLabel.htmlFor = picker.btn.id;
  folderRow.appendChild(folderLabel);
  folderRow.appendChild(picker.el);
  var localF = bvFieldRow(uid, 'local', 'Local link', {
    type: 'url', optional: true, placeholder: 'http://localhost:3000', hint: 'Opens instead of the link on this computer only'
  });
  bmFields.appendChild(linkF.row);
  bmFields.appendChild(nameF.row);
  bmFields.appendChild(folderRow);
  bmFields.appendChild(localF.row);
  body.appendChild(bmFields);

  /* Folder fields */
  var folFields = gEl('div', 'bv-fields');
  var folderNameF = bvFieldRow(uid, 'fname', 'Folder name', { placeholder: 'Folder name', maxLength: 30, hint: 'Up to 30 characters' });
  folFields.appendChild(folderNameF.row);
  body.appendChild(folFields);

  /* Footer, outside the scroll area */
  var foot = gEl('div', 'bv-form-foot');
  var delBtn = null;
  if (mode === 'edit') {
    delBtn = gEl('button', 'g-btn bv-foot-del');
    delBtn.type = 'button';
    delBtn.appendChild(gIcon('trash-2', 16));
    delBtn.appendChild(gEl('span', 'g-btn-label', 'Delete'));
    gArm(delBtn, { variant: 'pill', host: delBtn, onConfirm: doDelete });
    foot.appendChild(delBtn);
  }
  foot.appendChild(gEl('span', 'bv-spacer'));
  var cancelBtn = gEl('button', 'g-btn bv-cancel', 'Cancel');
  cancelBtn.type = 'button';
  var saveBtn = gEl('button', 'g-btn g-btn--primary');
  saveBtn.type = 'submit';
  foot.appendChild(cancelBtn);
  foot.appendChild(saveBtn);
  form.appendChild(foot);
  container.replaceChildren(form);

  /* ---- header and switch ---- */
  function saveLabel() {
    if (mode === 'edit') return 'Save';
    return kind === 'folder' ? 'Create folder' : 'Add bookmark';
  }

  function paintSave() {
    saveBtn.textContent = '';
    if (saving) {
      var sp = gIcon('loader', 16);
      sp.classList.add('g-spin');
      saveBtn.appendChild(sp);
      saveBtn.appendChild(gEl('span', 'g-btn-label', 'Saving'));
    } else {
      saveBtn.appendChild(gEl('span', 'g-btn-label', saveLabel()));
    }
  }

  function contextFolderName() {
    var n = kind === 'folder' ? null : picker.getName();
    return n === null || n === undefined ? 'Bookmarks' : n;
  }

  function headerMeta() {
    if (mode === 'edit') return { title: 'Edit bookmark', subtitle: 'Changes sync to all your computers' };
    var parentName = kind === 'folder' ? (parentFolderName() || 'Bookmarks') : contextFolderName();
    return { title: kind === 'folder' ? 'New folder' : 'New bookmark', subtitle: 'Goes into ' + parentName };
  }

  var parentFolderId = prefill.folderId || null;
  var folderNames = {};
  function parentFolderName() {
    return parentFolderId && folderNames[parentFolderId] !== undefined ? folderNames[parentFolderId] : null;
  }

  function sendHeader() {
    if (typeof o.onHeader === 'function') o.onHeader(headerMeta());
  }

  function setKind(k, focus) {
    kind = k;
    if (mode === 'add') {
      [[segBm, 'bookmark'], [segFolder, 'folder']].forEach(function (p) {
        var on = p[1] === kind;
        p[0].setAttribute('aria-checked', on ? 'true' : 'false');
        p[0].tabIndex = on ? 0 : -1;
      });
    }
    bmFields.hidden = kind !== 'bookmark';
    folFields.hidden = kind !== 'folder';
    paintSave();
    sendHeader();
    if (focus) {
      if (mode === 'add') (kind === 'folder' ? segFolder : segBm).focus();
    }
  }

  /* ---- data ---- */
  function applyFolders(folders) {
    folderNames = {};
    folders.forEach(function (f) { folderNames[f.id] = f.name; });
    if (parentFolderId && folderNames[parentFolderId] === undefined) parentFolderId = null;
    picker.setFolders(folders);
    sendHeader();
  }

  async function syncFolders() {
    try { applyFolders(bvOnlyItems(await getFolders())); } catch (e) {}
  }

  function setBusy(busy) {
    [linkF, nameF, localF, folderNameF].forEach(function (f) { f.input.disabled = busy; });
    picker.btn.disabled = busy;
    useName.disabled = busy;
    saveBtn.disabled = busy || saving;
  }

  async function loadExisting() {
    setBusy(true);
    var all, links;
    try {
      all = bvOnlyItems(await getBookmarks());
      links = await getBookmarkLocalLinks();
    } catch (e) {
      all = [];
      links = {};
    }
    if (destroyed) return;
    var found = null;
    for (var i = 0; i < all.length; i++) if (all[i].id === editId) { found = all[i]; break; }
    if (!found) {
      gToast({ text: 'This bookmark was already removed.', container: toastBox });
      if (typeof o.onCancel === 'function') o.onCancel();
      return;
    }
    originalFolderId = found.folderId || null;
    linkF.input.value = found.url || '';
    nameF.input.value = found.name || '';
    var stored = typeof getLocalLinkValue === 'function' ? getLocalLinkValue(links, found.id) : '';
    var override = typeof normalizeLocalOverrideUrl === 'function' ? normalizeLocalOverrideUrl(stored, found.url) : stored;
    localF.input.value = override || '';
    picker.setValue(originalFolderId);
    await syncFolders();
    if (destroyed) return;
    setBusy(false);
    var ae = document.activeElement;
    var scope = container.closest('.bv-browser') || container;
    if (!ae || ae === document.body || scope.contains(ae)) linkF.input.focus({ preventScroll: true });
  }

  /* ---- actions ---- */
  function setSaving(on) {
    saving = on;
    saveBtn.disabled = on;
    cancelBtn.disabled = on;
    if (delBtn) delBtn.disabled = on;
    paintSave();
  }

  useName.addEventListener('click', function () {
    var r = bvNormalizeLink(linkF.input.value);
    if (r.error) {
      bvShowError(linkF, bvLinkMessage(r.error));
      linkF.input.focus();
      return;
    }
    var n = bvNameFromUrl(r.url);
    if (n) {
      nameF.input.value = n;
      bvClearError(nameF);
    }
    nameF.input.focus();
  });

  cancelBtn.addEventListener('click', function () {
    if (typeof o.onCancel === 'function') o.onCancel();
  });

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    save();
  });

  async function validFolderId(id) {
    if (!id) return null;
    var folders = bvOnlyItems(await getFolders());
    for (var i = 0; i < folders.length; i++) if (folders[i].id === id) return id;
    return null;
  }

  async function save() {
    if (saving || destroyed) return;
    [linkF, nameF, localF, folderNameF].forEach(bvClearError);

    if (kind === 'folder') {
      var folderName = folderNameF.input.value.trim();
      if (!folderName) {
        bvShowError(folderNameF, 'Add a folder name.');
        folderNameF.input.focus();
        return;
      }
      setSaving(true);
      try {
        var parentId = await validFolderId(parentFolderId);
        var made = await addFolder({ name: folderName, parentId: parentId });
        bvAfterChange();
        setSaving(false);
        if (destroyed) return;
        var pf = await syncParentName(parentId);
        if (typeof o.onDone === 'function') {
          o.onDone({ id: made.id, kind: 'folder', created: true, name: folderName.slice(0, 30), folderId: parentId, folderName: pf, handle: made.handle });
        }
      } catch (err) {
        setSaving(false);
        bvShowError(folderNameF, err && err.message ? err.message : "Couldn't save. Try again.");
        folderNameF.input.focus();
      }
      return;
    }

    var linkR = bvNormalizeLink(linkF.input.value);
    var name = nameF.input.value.trim();
    var localRaw = localF.input.value.trim();
    var localR = localRaw ? bvNormalizeLink(localRaw) : null;
    var first = null;
    if (linkR.error) { bvShowError(linkF, bvLinkMessage(linkR.error)); first = first || linkF.input; }
    if (!name) { bvShowError(nameF, BV_MSG_NAME_EMPTY); first = first || nameF.input; }
    if (localR && localR.error) { bvShowError(localF, bvLinkMessage(localR.error)); first = first || localF.input; }
    if (first) { first.focus(); return; }
    linkF.input.value = linkR.url;
    if (localR) localF.input.value = localR.url;

    setSaving(true);
    try {
      var fid = await validFolderId(picker.getValue());
      var localUrl = localR ? localR.url : '';
      if (mode === 'edit') {
        var ok = await updateBookmark(editId, { url: linkR.url, name: name, folderId: fid, localUrl: localUrl });
        bvAfterChange();
        setSaving(false);
        if (destroyed) return;
        if (!ok) {
          gToast({ text: 'This bookmark was already removed.', container: toastBox });
          if (typeof o.onCancel === 'function') o.onCancel();
          return;
        }
        if (typeof o.onDone === 'function') o.onDone({ id: editId, kind: 'bookmark', created: false, name: name, folderId: fid });
      } else {
        var added = await addBookmark({ url: linkR.url, name: name, folderId: fid, localUrl: localUrl });
        bvAfterChange();
        setSaving(false);
        if (destroyed) return;
        var fname = await syncParentName(fid);
        if (typeof o.onDone === 'function') {
          o.onDone({ id: added.id, kind: 'bookmark', created: true, name: name, folderId: fid, folderName: fname, handle: added.handle });
        }
      }
    } catch (err) {
      setSaving(false);
      bvShowError(linkF, err && err.message ? err.message : "Couldn't save. Try again.");
      linkF.input.focus();
    }
  }

  async function syncParentName(id) {
    if (!id) return 'Bookmarks';
    var folders = bvOnlyItems(await getFolders());
    for (var i = 0; i < folders.length; i++) if (folders[i].id === id) return folders[i].name;
    return 'Bookmarks';
  }

  async function doDelete() {
    if (saving || destroyed) return;
    var handle = await softDeleteBookmark(editId);
    bvAfterChange();
    if (destroyed) return;
    if (!handle) {
      gToast({ text: 'This bookmark was already removed.', container: toastBox });
      if (typeof o.onCancel === 'function') o.onCancel();
      return;
    }
    if (typeof o.onDone === 'function') {
      o.onDone({ id: editId, kind: 'bookmark', deleted: true, label: handle.label, folderId: originalFolderId, handle: handle });
    }
  }

  /* ---- start ---- */
  if (mode === 'add') {
    linkF.input.value = prefill.url || '';
    nameF.input.value = prefill.name || '';
    localF.input.value = prefill.localUrl || '';
  }
  setKind(kind, false);
  if (mode === 'edit') loadExisting();
  else syncFolders();

  return {
    destroy: function () { destroyed = true; picker.destroy(); },
    syncFolders: syncFolders,
    focusFirst: function () {
      if (saving || (mode === 'edit' && linkF.input.disabled)) return;
      (kind === 'folder' ? folderNameF.input : linkF.input).focus({ preventScroll: true });
    }
  };
}

/* ===== Browser ===== */

/* Lists one level of the bookmark tree at a time, with folder navigation, row actions, delete with Undo,
   drag reorder, and the add/edit form in place of the list. */
function createBookmarkBrowser(container, opts) {
  opts = opts || {};
  var host = opts.host === 'panel' ? 'panel' : 'popup';
  var rootHeader = opts.rootHeader !== false;
  var showPlus = opts.showAddButton !== undefined ? !!opts.showAddButton : host === 'popup';
  /* The panel keeps its toasts inside the panel. A popup uses the page toast (null), so Undo still shows after the
     popup closes. */
  var toastBox = opts.toastContainer || (host === 'panel' ? container : null);

  container.classList.add('bv-browser', 'bv-browser--' + host);
  var headSlot = gEl('div', 'bv-headslot');
  var viewSlot = gEl('div', 'bv-viewslot');
  container.appendChild(headSlot);
  container.appendChild(viewSlot);

  var state = { view: null, folderId: null, path: [], mode: null, id: null, fromList: true };
  var seq = 0;
  var formCtl = null;
  var formHead = null;
  var destroyed = false;
  var readyResolve;
  var ready = new Promise(function (r) { readyResolve = r; });

  /* ---- helpers ---- */
  function getState() {
    return { view: state.view, folderId: state.folderId, path: state.path.slice(), mode: state.mode, id: state.id };
  }

  function notify() {
    if (typeof opts.onNavigate === 'function') opts.onNavigate(getState());
  }

  function relayout() {
    if (host !== 'popup' || typeof gCurrentSurface !== 'function') return;
    var s = gCurrentSurface();
    if (s && s.el === container) gRefreshSurface();
  }

  function destroyForm() {
    if (formCtl) { formCtl.destroy(); formCtl = null; }
    formHead = null;
  }

  function currentScroll() {
    var s = viewSlot.querySelector('.bv-list');
    return s ? s.scrollTop : 0;
  }

  function captureFocus() {
    var ae = document.activeElement;
    if (!ae || ae === document.body) return { inside: container === ae || container.contains(ae), key: null, inActions: false };
    if (!container.contains(ae) && ae !== container) return { inside: false, key: null, inActions: false };
    var rowEl = ae.closest ? ae.closest('[data-key]') : null;
    return { inside: true, key: rowEl ? rowEl.dataset.key : null, inActions: !!(ae.closest && ae.closest('.bv-actions, .bv-more')) };
  }

  function restoreFocus(f, hintKey) {
    var key = hintKey || (f && f.key);
    var target = null;
    if (key) {
      var rowEl = viewSlot.querySelector('[data-key="' + String(key).replace(/"/g, '') + '"]');
      if (rowEl) target = rowEl.querySelector('.bv-row-main');
    }
    if (!target) target = viewSlot.querySelector('.bv-row-main') || container.querySelector('.bv-head .g-icon-btn') || null;
    if (target) target.focus({ preventScroll: true });
  }

  function buildHead(h) {
    var head = gEl('div', 'bv-head' + (h.onBack ? ' bv-head--back' : ''));
    if (h.onBack) {
      var back = gButton({ icon: 'chevron-left', ariaLabel: 'Back' });
      back.classList.add('bv-back');
      back.addEventListener('click', h.onBack);
      head.appendChild(back);
    }
    var text = gEl('div', 'bv-head-text');
    var title = gEl('h2', 'bv-head-title', h.title);
    var sub = gEl('p', 'bv-head-sub', h.subtitle || '');
    text.appendChild(title);
    text.appendChild(sub);
    head.appendChild(text);
    var acts = gEl('div', 'bv-head-actions');
    (h.actions || []).forEach(function (a) { acts.appendChild(a); });
    if (typeof opts.onClose === 'function') {
      var close = gButton({ icon: 'x', ariaLabel: 'Close' });
      close.classList.add('bv-close');
      close.addEventListener('click', function () { opts.onClose(); });
      acts.appendChild(close);
    }
    head.appendChild(acts);
    return { el: head, title: title, sub: sub };
  }

  async function loadData() {
    var folders = bvOnlyItems(await getFolders());
    var bookmarks = bvOnlyItems(await getBookmarks());
    var localLinks = {};
    try { localLinks = await getBookmarkLocalLinks(); } catch (e) {}
    return { folders: folders, bookmarks: bookmarks, localLinks: localLinks || {} };
  }

  /* Where to show when the viewed folder may be gone: the nearest ancestor that still exists. */
  function resolveFolder(folderId, storedPath, folders) {
    if (!folderId) return { id: null, chain: [] };
    var chain = bvFolderChain(folderId, folders);
    if (chain) return { id: folderId, chain: chain };
    for (var i = storedPath.length - 1; i >= 0; i--) {
      var c = bvFolderChain(storedPath[i].id, folders);
      if (c) return { id: storedPath[i].id, chain: c };
    }
    return { id: null, chain: [] };
  }

  function countsText(isRoot, folderCount, bookmarkCount) {
    if (isRoot) {
      var parts = [];
      if (folderCount > 0) parts.push(bvPlural(folderCount, 'folder', 'folders'));
      if (bookmarkCount > 0) parts.push(bvPlural(bookmarkCount, 'bookmark', 'bookmarks'));
      return parts.length ? parts.join(' and ') : 'Nothing saved yet';
    }
    var p = [];
    if (bookmarkCount > 0) p.push(bvPlural(bookmarkCount, 'bookmark', 'bookmarks'));
    if (folderCount > 0) p.push(bvPlural(folderCount, 'folder', 'folders'));
    return p.length ? p.join(', ') : 'Empty';
  }

  /* ---- opening ---- */
  function openBookmark(bm, o, localLinks, skipAfter) {
    var url = typeof getResolvedItemUrl === 'function' ? getResolvedItemUrl(bm, localLinks) : bm.url;
    url = url || bm.url;
    if (!url || (typeof isSafeNavigationUrl === 'function' && !isSafeNavigationUrl(url))) return;
    var newTab = !!(o && o.newTab);
    if (typeof opts.onOpen === 'function') opts.onOpen(bm, { newTab: newTab, url: url });
    else if (newTab && typeof openSavedItemInNewTab === 'function') openSavedItemInNewTab('bookmark', bm.id, url);
    else if (typeof openSavedItemInCurrentTab === 'function') openSavedItemInCurrentTab('bookmark', bm.id, url);
    if (!skipAfter && typeof opts.onAfterOpen === 'function') opts.onAfterOpen();
  }

  async function openAll(folderId) {
    var list = bvOnlyItems(await getAllBookmarksInFolder(folderId));
    if (!list.length) return;
    var links = {};
    try { links = await getBookmarkLocalLinks(); } catch (e) {}
    for (var i = 0; i < list.length; i++) openBookmark(list[i], { newTab: true }, links, true);
    if (typeof opts.onAfterOpen === 'function') opts.onAfterOpen();
  }

  /* ---- toast ---- */
  function afterUndo() {
    bvAfterChange();
    if (destroyed) return;
    if (state.view === 'list') renderList({ keepScroll: true });
    else if (formCtl) formCtl.syncFolders();
  }

  function showToast(handle, text, icon) {
    gToast({ text: text, icon: icon, handle: bvToastHandle(handle, toastBox, afterUndo), container: toastBox });
  }

  /* ---- delete ---- */
  async function deleteBookmark(id) {
    var handle = await softDeleteBookmark(id);
    bvAfterChange();
    await renderList({ keepScroll: true });
    if (handle) showToast(handle, 'Deleted ' + handle.label, 'trash');
  }

  async function deleteFolder(id) {
    var handle = await softDeleteFolder(id);
    bvAfterChange();
    await renderList({ keepScroll: true });
    if (!handle) return;
    var text = 'Deleted ' + handle.label;
    if (handle.movedCount > 0) text += ', ' + handle.movedCount + ' moved up';
    showToast(handle, text, 'trash');
  }

  async function reorder(type, from, to, mode) {
    var parent = state.folderId;
    if (type === 'folder') {
      var folders = await getFolders();
      if (!Array.isArray(folders)) return;
      reorderScopedItems(folders, 'parentId', parent, from, to, mode);
      normalizeScopedItems(folders, 'parentId', parent);
      await setFolders(folders);
    } else {
      var all = await getBookmarks();
      if (!Array.isArray(all)) return;
      reorderScopedItems(all, 'folderId', parent, from, to, mode);
      normalizeScopedItems(all, 'folderId', parent);
      await setBookmarks(all);
    }
    bvAfterChange();
    renderList({ keepScroll: true });
  }

  /* ---- list view ---- */
  function skeleton() {
    state.view = 'loading';
    container.setAttribute('aria-busy', 'true');
    headSlot.replaceChildren();
    if (rootHeader) headSlot.appendChild(buildHead({ title: 'Bookmarks', subtitle: '' }).el);
    var list = gEl('div', 'bv-list bv-skel-list');
    var widths = [58, 42, 66, 50, 38];
    for (var i = 0; i < widths.length; i++) {
      var r = gEl('div', 'bv-skel-row');
      r.appendChild(gEl('span', 'g-skel bv-skel-ico'));
      var line = gEl('span', 'g-skel bv-skel-line');
      line.style.width = widths[i] + '%';
      r.appendChild(line);
      list.appendChild(r);
    }
    viewSlot.replaceChildren(list);
  }

  function emptyState(isRoot) {
    var box = gEl('div', 'bv-empty');
    var ico = gEl('div', 'bv-empty-ico');
    ico.appendChild(gIcon(isRoot ? 'bookmark' : 'folder', 22));
    box.appendChild(ico);
    box.appendChild(gEl('p', 'bv-empty-title', isRoot ? 'No bookmarks yet' : 'This folder is empty'));
    var text = opts.emptyText || (isRoot
      ? 'Save the sites you open most. They show up here and on the bar.'
      : 'Add a bookmark or a folder to start.');
    box.appendChild(gEl('p', 'bv-empty-text', text));
    var acts = gEl('div', 'bv-empty-actions');
    if (showPlus) {
      var addBtn = gButton({ kind: 'primary', label: 'Add bookmark', icon: 'plus' });
      addBtn.addEventListener('click', function () { openForm('add', null, { kind: 'bookmark' }); });
      acts.appendChild(addBtn);
    }
    var folderBtn = gButton({ kind: 'quiet', label: 'New folder', icon: 'folder' });
    folderBtn.addEventListener('click', function () { openForm('add', null, { kind: 'folder' }); });
    acts.appendChild(folderBtn);
    box.appendChild(acts);
    return box;
  }

  async function renderList(o) {
    o = o || {};
    var my = ++seq;
    destroyForm();
    var focus = captureFocus();
    var scrollTop = o.keepScroll ? currentScroll() : 0;
    var firstLoad = state.view === null;
    if (firstLoad) skeleton();

    var data;
    try { data = await loadData(); } catch (e) { data = { folders: [], bookmarks: [], localLinks: {} }; }
    if (my !== seq || destroyed) return;
    container.removeAttribute('aria-busy');

    var resolved = resolveFolder(state.folderId, state.path, data.folders);
    state.folderId = resolved.id;
    state.path = resolved.chain;
    state.view = 'list';
    state.mode = null;
    state.id = null;
    var isRoot = !state.folderId;

    var level = { folders: [], bookmarks: [] };
    data.folders.forEach(function (f) { if ((f.parentId || null) === state.folderId) level.folders.push(f); });
    data.bookmarks.forEach(function (b) { if ((b.folderId || null) === state.folderId) level.bookmarks.push(b); });
    bvSortFolders(level.folders);
    bvSortFolders(level.bookmarks);

    /* header */
    headSlot.replaceChildren();
    if (!isRoot || rootHeader) {
      var actions = [];
      if (!isRoot) {
        var n = countFolderBookmarks(state.folderId, data.folders, data.bookmarks);
        if (n > 0) {
          var openAllBtn = gButton({ kind: 'quiet', label: 'Open all ' + n, icon: 'external-link', small: true });
          openAllBtn.addEventListener('click', function () { openAll(state.folderId); });
          actions.push(openAllBtn);
        }
      }
      if (showPlus) {
        var plus = gButton({ kind: 'quiet', icon: 'plus', ariaLabel: 'Add bookmark or folder' });
        plus.addEventListener('click', function () { openForm('add', null, {}); });
        actions.push(plus);
      }
      var parentOf = state.path.length > 1 ? state.path[state.path.length - 2].id : null;
      var cameFrom = state.folderId;
      headSlot.appendChild(buildHead({
        title: isRoot ? 'Bookmarks' : state.path[state.path.length - 1].name,
        subtitle: countsText(isRoot, level.folders.length, level.bookmarks.length),
        onBack: isRoot ? null : function () { goFolder(parentOf, 'f:' + cameFrom); },
        actions: actions
      }).el);
    }

    /* body */
    var list = gEl('div', 'bv-list g-scroll');
    if (!level.folders.length && !level.bookmarks.length) {
      list.appendChild(emptyState(isRoot));
    } else {
      var inner = gEl('div', 'bv-list-inner');
      var onMore = typeof opts.moreMenu === 'function' ? opts.moreMenu : undefined;
      if (isRoot && level.folders.length) inner.appendChild(gEl('p', 'g-section-label', 'Folders'));
      level.folders.forEach(function (f, i) {
        inner.appendChild(createFolderRow(f, countFolderItems(f.id, data.folders, data.bookmarks), {
          bookmarkCount: countFolderBookmarks(f.id, data.folders, data.bookmarks),
          onOpen: function (folder) { goFolder(folder.id, 'first'); },
          onOpenAll: function (folder) { openAll(folder.id); },
          onDelete: function (folder) { deleteFolder(folder.id); },
          onMore: onMore, index: i, onReorder: reorder
        }));
      });
      if (isRoot && level.bookmarks.length) inner.appendChild(gEl('p', 'g-section-label', 'Bookmarks'));
      level.bookmarks.forEach(function (b, i) {
        inner.appendChild(createBookmarkRow(b, {
          localLinks: data.localLinks,
          onOpen: function (bm, ev) { openBookmark(bm, ev, data.localLinks); },
          onEdit: function (bm) { openForm('edit', bm.id); },
          onDelete: function (bm) { deleteBookmark(bm.id); },
          onMore: onMore, index: i, onReorder: reorder
        }));
      });
      list.appendChild(inner);
    }
    viewSlot.replaceChildren(list);
    if (scrollTop) list.scrollTop = scrollTop;
    if (focus.inside) restoreFocus(focus, o.focusKey && o.focusKey !== 'first' ? o.focusKey : null);
    relayout();
    notify();
    readyResolve();
  }

  function goFolder(id, focusKey) {
    state.folderId = id || null;
    renderList({ focusKey: focusKey });
  }

  /* ---- form view ---- */
  function openForm(mode, id, prefill, fromListOverride) {
    seq++;
    gClearToast();
    gDisarmAll();
    destroyForm();
    container.removeAttribute('aria-busy');
    state.fromList = fromListOverride !== undefined ? fromListOverride : state.view === 'list';
    state.view = 'form';
    state.mode = mode;
    state.id = id || null;

    var pre = {};
    var src = prefill || {};
    for (var k in src) if (Object.prototype.hasOwnProperty.call(src, k)) pre[k] = src[k];
    if (pre.folderId === undefined) pre.folderId = state.folderId;

    formHead = buildHead({ title: mode === 'edit' ? 'Edit bookmark' : 'New bookmark', subtitle: '', onBack: cancelForm });
    headSlot.replaceChildren(formHead.el);
    formCtl = createBookmarkForm(viewSlot, {
      mode: mode, id: id, prefill: pre,
      pickerDirection: host === 'panel' ? 'down' : 'auto',
      toastContainer: toastBox,
      onHeader: function (m) {
        if (!formHead) return;
        formHead.title.textContent = m.title;
        formHead.sub.textContent = m.subtitle;
      },
      onDone: formDone,
      onCancel: cancelForm
    });
    formCtl.focusFirst();
    relayout();
    notify();
    readyResolve();
  }

  function cancelForm() {
    if (!state.fromList && typeof opts.onClose === 'function') { opts.onClose(); return; }
    renderList({ focusKey: state.id ? 'b:' + state.id : null });
  }

  function formDone(r) {
    bvAfterChange();
    if (r.deleted) {
      state.folderId = r.folderId || null;
      renderList().then(function () {
        if (r.handle) showToast(r.handle, 'Deleted ' + r.label, 'trash');
      });
      return;
    }
    if (r.created) {
      state.folderId = r.folderId || null;
      renderList().then(function () {
        if (!r.handle) return;
        showToast(r.handle, r.kind === 'folder' ? 'Created ' + r.name : 'Added to ' + (r.folderName || 'Bookmarks'), 'check');
      });
      return;
    }
    if (!state.fromList && typeof opts.onClose === 'function') { opts.onClose(); return; }
    renderList({ focusKey: 'b:' + r.id });
  }

  /* While a form is open, only check that what it points at still exists. */
  async function refreshForm() {
    if (!formCtl) return;
    if (state.mode === 'edit' && state.id) {
      var all = bvOnlyItems(await getBookmarks());
      var there = all.some(function (b) { return b.id === state.id; });
      if (!formCtl) return;
      if (!there) {
        gToast({ text: 'This bookmark was already removed.', container: toastBox });
        cancelForm();
        return;
      }
    }
    if (formCtl) formCtl.syncFolders();
  }

  /* ---- public ---- */
  var api = {
    ready: ready,
    getState: getState,
    showRoot: function () { state.folderId = null; state.path = []; renderList(); },
    showFolder: function (id) { state.folderId = id || null; renderList(); },
    showAdd: function (prefill) { openForm('add', null, prefill || {}); },
    showEdit: function (id) { if (id) openForm('edit', id); else renderList(); },
    refresh: function () {
      if (destroyed) return Promise.resolve();
      if (state.view === 'form') return refreshForm();
      return renderList({ keepScroll: true });
    },
    focusFirst: function () {
      if (state.view === 'form' && formCtl) formCtl.focusFirst();
      else restoreFocus(null, null);
    },
    /* Runs an action chosen from the touch menu on a freshly built browser: edit or delete. */
    act: async function (kind, id, key) {
      await ready;
      if (key === 'edit' && kind === 'bookmark') openForm('edit', id);
      else if (key === 'delete' && kind === 'bookmark') await deleteBookmark(id);
      else if (key === 'delete' && kind === 'folder') await deleteFolder(id);
    },
    destroy: function () {
      destroyed = true;
      seq++;
      destroyForm();
    }
  };
  /* Nothing asked for yet by the end of this tick: show the root. */
  Promise.resolve().then(function () {
    if (state.view === null && !destroyed) api.showRoot();
  });
  return api;
}
