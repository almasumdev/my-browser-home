/*
 * Glass UI helpers. Globals only, no modules.
 * Needs glass/icons.js (gIcon) loaded first. No DOM access when this file loads:
 * the layer, the catcher and the document listeners are created on first use.
 *
 *   gEl(tag, cls, text)            element; text goes in through textContent only
 *   gButton({kind,label,icon,ariaLabel,small})
 *   gSheetMode()                   true at 600px wide and below
 *   gTimeAgo(ts)                   "just now", "2 minutes ago", ...
 *   gOpenSurface(el, opts)         one popup, menu or dialog at a time (see below)
 *   gCloseSurface(reason), gCurrentSurface(), gRefreshSurface()
 *   gPlace(el, anchorRect, {align, gap})
 *   gMenu({...})                   a menu or action sheet built from an items list
 *   gArm(btn, {onConfirm, variant, host}), gDisarmAll()   two-click delete
 *   gToast({text, icon, handle, container}), gClearToast()
 *
 * gOpenSurface(el, {trigger, kind:'popup'|'menu'|'dialog', anchorRect, align:'start'|'end'|'beside',
 *                   width, sheet, initialFocus, onClose(reason)})
 *   - popup and menu: el is appended to #glass-layer, placed next to the anchor (the trigger's rect unless
 *     anchorRect is given) and removed again on close. A transparent catcher under it closes it on mousedown.
 *   - dialog: el stays where it is. The owner shows it before the call and hides it in onClose. There is
 *     no catcher and no placement. The owner wires its scrim click to gCloseSurface('outside').
 *   - sheet:true turns it into a bottom sheet with a grabber at 600px and below.
 *   - close reasons: 'outside', 'esc', 'select', 'grabber', 'replaced', 'api'. Focus goes back to the
 *     trigger on esc, select, grabber and api.
 */

var G_ARM_MS = 3000;
var G_TOAST_MS = 5000;
var G_SHEET_MAX = 600;

var _gSurface = null;
var _gListening = false;
var _gToastCur = null;
var _gArmed = [];

/* ===== Small helpers ===== */

function gEl(tag, cls, text) {
  var el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined && text !== null) el.textContent = text;
  return el;
}

function gSheetMode() {
  return window.innerWidth <= G_SHEET_MAX;
}

function gButton(o) {
  o = o || {};
  var b = document.createElement('button');
  b.type = 'button';
  var iconOnly = !o.label && !!o.icon;
  if (iconOnly) {
    b.className = 'g-icon-btn' + (o.kind === 'quiet' ? ' g-icon-btn--q' : '') + (o.small ? ' g-icon-btn--sm' : '');
    b.appendChild(gIcon(o.icon, o.small ? 16 : 18));
    if (o.ariaLabel) b.title = o.ariaLabel;
  } else {
    b.className = 'g-btn g-btn--' + (o.kind || 'quiet') + (o.small ? ' g-btn--small' : '');
    if (o.icon) b.appendChild(gIcon(o.icon, o.small ? 16 : 18));
    if (o.label) b.appendChild(gEl('span', 'g-btn-label', o.label));
  }
  if (o.ariaLabel) b.setAttribute('aria-label', o.ariaLabel);
  return b;
}

function gTimeAgo(ts) {
  var t = Number(ts);
  if (!isFinite(t) || t <= 0) return '';
  var s = Math.floor((Date.now() - t) / 1000);
  if (s < 60) return 'just now';
  var m = Math.floor(s / 60);
  if (m < 60) return m === 1 ? '1 minute ago' : m + ' minutes ago';
  var h = Math.floor(m / 60);
  if (h < 24) return h === 1 ? '1 hour ago' : h + ' hours ago';
  var d = Math.floor(h / 24);
  if (d < 7) return d === 1 ? '1 day ago' : d + ' days ago';
  try { return new Date(t).toLocaleDateString(); } catch (e) { return ''; }
}

/* ===== Layers ===== */

function gLayer() {
  var layer = document.getElementById('glass-layer');
  if (!layer) {
    layer = document.createElement('div');
    layer.id = 'glass-layer';
    document.body.appendChild(layer);
  }
  return layer;
}

function gCatcher() {
  var c = document.getElementById('glass-catcher');
  if (!c) {
    c = document.createElement('div');
    c.id = 'glass-catcher';
    c.hidden = true;
    c.addEventListener('mousedown', function () { gCloseSurface('outside'); });
    c.addEventListener('contextmenu', function (e) { e.preventDefault(); gCloseSurface('outside'); });
    document.body.appendChild(c);
  }
  return c;
}

/* UI zoom of #glass-layer (1 normally, 1.1 or 1.25 on big screens). Measured, not read from CSS:
   a fixed probe at left:100px lands at 100 * zoom on screen. */
function gZoom() {
  var layer = gLayer();
  var p = layer.querySelector(':scope > .g-probe');
  if (!p) {
    p = document.createElement('div');
    p.className = 'g-probe';
    p.setAttribute('aria-hidden', 'true');
    p.style.cssText = 'position:fixed;left:100px;top:100px;width:1px;height:1px;visibility:hidden;pointer-events:none';
    layer.appendChild(p);
  }
  var z = p.getBoundingClientRect().left / 100;
  return z > 0.2 && z < 5 ? z : 1;
}

/* Place a position:fixed element next to anchorRect (viewport coordinates, like getBoundingClientRect).
   align 'start': under the anchor, left edges together. 'end': under the anchor, right edges together.
   'beside': to the right of the anchor and top aligned, flipping to the left when it does not fit. */
function gPlace(el, anchorRect, opts) {
  opts = opts || {};
  var align = opts.align || 'start';
  var gap = opts.gap === undefined ? 8 : opts.gap;
  var z = gZoom();
  var vw = window.innerWidth / z;
  var vh = window.innerHeight / z;
  var m = window.innerWidth <= 900 ? 8 : 12;
  var a = anchorRect || { left: m, right: m, top: m, bottom: m };
  var aL = a.left / z, aR = a.right / z, aT = a.top / z, aB = a.bottom / z;

  el.style.position = 'fixed';
  el.style.right = 'auto';
  el.style.bottom = 'auto';
  el.style.maxHeight = '';
  el.style.maxWidth = Math.max(0, vw - 2 * m) + 'px';
  el.style.left = '0px';
  el.style.top = '0px';
  var r = el.getBoundingClientRect();
  var w = r.width / z;
  var h = r.height / z;

  var left, top;
  if (align === 'beside') {
    left = aR + gap;
    if (left + w > vw - m) left = aL - gap - w;
    top = aT;
    if (top + h > vh - m) top = vh - m - h;
  } else {
    top = aB + gap;
    if (align === 'end') {
      left = aR - w;
      if (left < m) left = aL;
    } else {
      left = aL;
      if (left + w > vw - m) left = aR - w;
    }
  }
  left = Math.max(m, Math.min(left, vw - m - w));
  top = Math.max(m, top);
  if (top + h > vh - m) el.style.maxHeight = Math.max(96, vh - m - top) + 'px';
  el.style.left = Math.round(left * 100) / 100 + 'px';
  el.style.top = Math.round(top * 100) / 100 + 'px';
}

/* ===== Surfaces ===== */

var G_FOCUSABLE = 'a[href], button, input:not([type="hidden"]), select, textarea, [tabindex]';

function _gVisible(n) {
  if (n.hasAttribute('disabled') || n.closest('[hidden]')) return false;
  if (n.tabIndex < 0 && n.getAttribute('role') !== 'menuitem') return false;
  if (!n.getClientRects().length) return false;
  return getComputedStyle(n).visibility !== 'hidden';
}

function _gFocusables(el) {
  return Array.prototype.filter.call(el.querySelectorAll(G_FOCUSABLE), function (n) {
    return n.tabIndex >= 0 && _gVisible(n);
  });
}

function _gMenuItems(el) {
  return Array.prototype.filter.call(el.querySelectorAll('[role="menuitem"]'), _gVisible);
}

function _gAnchor(s) {
  if (s.opts.anchorRect) return s.opts.anchorRect;
  if (s.trigger && s.trigger.isConnected) return s.trigger.getBoundingClientRect();
  return null;
}

function _gLayout(s) {
  var el = s.el;
  var opts = s.opts;
  var sheet = !!opts.sheet && gSheetMode();
  var catcher = s.kind === 'dialog' ? null : gCatcher();
  if (catcher) catcher.classList.toggle('g-catcher--sheet', sheet);
  var grabber = el.querySelector(':scope > .g-grabber');
  if (sheet) {
    el.classList.add('g-sheet');
    el.style.left = el.style.top = el.style.width = el.style.maxWidth = el.style.maxHeight = '';
    if (!grabber) {
      grabber = gEl('button', 'g-grabber');
      grabber.type = 'button';
      grabber.setAttribute('aria-label', 'Close');
      grabber.appendChild(gEl('span'));
      grabber.addEventListener('click', function () { gCloseSurface('grabber'); });
      el.insertBefore(grabber, el.firstChild);
    }
  } else {
    el.classList.remove('g-sheet');
    if (grabber) grabber.remove();
    if (opts.width !== undefined && opts.width !== null) {
      el.style.width = typeof opts.width === 'number' ? opts.width + 'px' : String(opts.width);
    }
    if (s.kind !== 'dialog') gPlace(el, _gAnchor(s), { align: opts.align || 'start' });
  }
}

function _gFocusFirst(s) {
  var el = s.el;
  var target = s.opts.initialFocus || null;
  if (!target && s.kind === 'menu') target = _gMenuItems(el)[0] || null;
  if (!target) {
    target = _gFocusables(el).filter(function (n) { return !n.classList.contains('g-grabber'); })[0] || null;
  }
  if (!target) {
    if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
    target = el;
  }
  target.focus({ preventScroll: true });
}

function _gEnsureListeners() {
  if (_gListening) return;
  _gListening = true;
  document.addEventListener('keydown', _gOnKey);
  window.addEventListener('resize', function () { if (_gSurface) _gLayout(_gSurface); });
}

function _gOnKey(e) {
  var s = _gSurface;
  if (!s || e.defaultPrevented) return;
  var el = s.el;

  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    if (gDisarmAll()) return;
    gCloseSurface('esc');
    return;
  }

  if (e.key === 'Tab') {
    var list = _gFocusables(el);
    if (!list.length) { e.preventDefault(); return; }
    var active = document.activeElement;
    var idx = list.indexOf(active);
    if (idx === -1) {
      e.preventDefault();
      (e.shiftKey ? list[list.length - 1] : list[0]).focus();
    } else if (e.shiftKey && idx === 0) {
      e.preventDefault();
      list[list.length - 1].focus();
    } else if (!e.shiftKey && idx === list.length - 1) {
      e.preventDefault();
      list[0].focus();
    }
    return;
  }

  if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
    var act = document.activeElement;
    if (!act || !el.contains(act)) return;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(act.tagName)) return;
    var items = _gMenuItems(el);
    if (!items.length) return;
    var cur = items.indexOf(act);
    var next;
    if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = items.length - 1;
    else if (e.key === 'ArrowDown') next = cur === -1 ? 0 : (cur + 1) % items.length;
    else next = cur === -1 ? items.length - 1 : (cur - 1 + items.length) % items.length;
    e.preventDefault();
    items[next].focus();
  }
}

function gOpenSurface(el, opts) {
  opts = opts || {};
  var kind = opts.kind || 'popup';
  if (_gSurface) gCloseSurface('replaced');
  _gEnsureListeners();
  gDisarmAll();

  var s = { el: el, kind: kind, opts: opts, trigger: opts.trigger || null, owned: false };
  _gSurface = s;
  el.classList.add('glass');
  if (kind === 'popup' && !el.hasAttribute('role')) el.setAttribute('role', 'dialog');
  if (kind !== 'dialog') {
    if (el.parentNode !== gLayer()) { gLayer().appendChild(el); s.owned = true; }
    var catcher = gCatcher();
    catcher.hidden = false;
  }
  if (s.trigger) s.trigger.setAttribute('aria-expanded', 'true');
  _gLayout(s);
  if (kind !== 'dialog') el.classList.add('g-in');
  _gFocusFirst(s);
  return s;
}

function gCurrentSurface() {
  return _gSurface;
}

function gRefreshSurface() {
  if (_gSurface) _gLayout(_gSurface);
}

function gCloseSurface(reason) {
  var s = _gSurface;
  if (!s) return;
  reason = reason || 'api';
  _gSurface = null;
  gDisarmAll();
  var catcher = document.getElementById('glass-catcher');
  if (catcher) { catcher.hidden = true; catcher.classList.remove('g-catcher--sheet'); }
  var el = s.el;
  var grabber = el.querySelector(':scope > .g-grabber');
  if (grabber) grabber.remove();
  el.classList.remove('g-in', 'g-sheet');
  if (s.owned || s.kind !== 'dialog') el.remove();
  if (s.trigger) s.trigger.setAttribute('aria-expanded', 'false');
  if (reason !== 'outside' && reason !== 'replaced' && s.trigger && s.trigger.isConnected) {
    s.trigger.focus({ preventScroll: true });
  }
  if (typeof s.opts.onClose === 'function') s.opts.onClose(reason);
}

/* ===== Menu ===== */

/* gMenu({trigger, anchorRect, width, align, header, items, sheetTitle, sheetSubtitle, onClose})
   items: {icon, label, onSelect, danger, separatorBefore, chevron}. header: an element or a string, followed
   by a separator. With sheetTitle the menu becomes an action sheet at 600px and below. A danger item is a
   two-click delete (gArm, variant 'item'). The menu closes first, then onSelect runs. Returns the element. */
function gMenu(o) {
  o = o || {};
  var el = gEl('div', 'g-menu glass');
  el.setAttribute('role', 'menu');
  if (o.sheetTitle) el.setAttribute('aria-label', o.sheetTitle);

  if (o.sheetTitle) {
    var sh = gEl('div', 'g-menu-sheethead');
    sh.appendChild(gEl('p', 'g-title', o.sheetTitle));
    if (o.sheetSubtitle) sh.appendChild(gEl('p', 'g-sub', o.sheetSubtitle));
    el.appendChild(sh);
    var sep0 = gEl('div', 'g-sep');
    sep0.setAttribute('role', 'separator');
    sh.appendChild(sep0);
  }
  if (o.header) {
    var head = gEl('div', 'g-menu-head');
    if (typeof o.header === 'string') head.appendChild(gEl('p', 'g-title', o.header));
    else head.appendChild(o.header);
    el.appendChild(head);
    var sep1 = gEl('div', 'g-sep');
    sep1.setAttribute('role', 'separator');
    el.appendChild(sep1);
  }

  var list = gEl('div', 'g-menu-scroll g-scroll');
  (o.items || []).forEach(function (it) {
    if (!it) return;
    if (it.separatorBefore) {
      var sep = gEl('div', 'g-sep');
      sep.setAttribute('role', 'separator');
      list.appendChild(sep);
    }
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'g-menu-item' + (it.danger ? ' g-menu-item--danger' : '');
    b.setAttribute('role', 'menuitem');
    if (it.icon) {
      var ic = gIcon(it.icon, 18);
      ic.classList.add('g-menu-ico');
      b.appendChild(ic);
    }
    b.appendChild(gEl('span', 'g-menu-label', it.label));
    if (it.chevron) {
      var ch = gIcon('chevron-right', 16);
      ch.classList.add('g-menu-chev');
      b.appendChild(ch);
    }
    var select = function () {
      gCloseSurface('select');
      if (typeof it.onSelect === 'function') it.onSelect();
    };
    if (it.danger) gArm(b, { variant: 'item', host: el, onConfirm: select });
    else b.addEventListener('click', select);
    list.appendChild(b);
  });
  el.appendChild(list);

  gOpenSurface(el, {
    trigger: o.trigger,
    kind: 'menu',
    anchorRect: o.anchorRect,
    align: o.align || 'start',
    width: o.width === undefined ? 240 : o.width,
    sheet: !!o.sheetTitle,
    onClose: o.onClose
  });
  return el;
}

/* ===== Two-click delete ===== */

function _gDisarmEntry(entry) {
  var i = _gArmed.indexOf(entry);
  if (i === -1) return;
  _gArmed.splice(i, 1);
  clearTimeout(entry.timer);
  entry.host.removeEventListener('mouseleave', entry.onLeave);
  if (entry.variant !== 'row') {
    entry.btn.classList.remove(entry.variant === 'item' ? 'g-armed-item' : 'g-armed-pill');
    entry.btn.replaceChildren.apply(entry.btn, entry.saved);
    if (entry.savedLabel === null) entry.btn.removeAttribute('aria-label');
    else entry.btn.setAttribute('aria-label', entry.savedLabel);
  }
  if (entry.variant === 'row' || (entry.variant === 'pill' && entry.host !== entry.btn)) entry.host.classList.remove('g-armed-row');
  if (entry.tag) entry.tag.remove();
}

/* Disarm every armed delete. Returns true when something was armed. */
function gDisarmAll() {
  var any = _gArmed.length > 0;
  _gArmed.slice().forEach(_gDisarmEntry);
  return any;
}

function _gDrain(ms) {
  var d = gEl('span', 'g-drain');
  d.setAttribute('aria-hidden', 'true');
  /* important, so reduced motion (which shortens every animation) does not empty the timer bar at once */
  d.style.setProperty('animation-duration', ms + 'ms', 'important');
  return d;
}

/* gArm(btn, {onConfirm, variant:'row'|'item'|'pill', host})
   First click arms (3 s), a second click runs onConfirm. The click is stopped here, so a row that also
   listens for clicks does not see it. host is the row or menu to wash and to watch for mouseleave. */
function gArm(btn, opts) {
  opts = opts || {};
  var variant = opts.variant || 'item';
  var host = opts.host || btn.closest('.g-row, .g-menu') || btn;
  var entry = null;

  btn.addEventListener('click', function (e) {
    e.preventDefault();
    e.stopPropagation();
    if (entry && _gArmed.indexOf(entry) !== -1) {
      _gDisarmEntry(entry);
      entry = null;
      if (typeof opts.onConfirm === 'function') opts.onConfirm(e);
      return;
    }
    gDisarmAll();
    entry = {
      btn: btn, host: host, variant: variant,
      saved: Array.prototype.slice.call(btn.childNodes),
      savedLabel: btn.getAttribute('aria-label'),
      tag: null,
      timer: null,
      onLeave: null
    };
    entry.onLeave = function () { _gDisarmEntry(entry); };
    var text = 'Click again to delete';
    if (variant === 'row') {
      host.classList.add('g-armed-row');
      entry.tag = gEl('span', 'g-armed-pill g-armed-tag', text);
      entry.tag.appendChild(_gDrain(G_ARM_MS));
      host.appendChild(entry.tag);
    } else {
      btn.classList.add(variant === 'item' ? 'g-armed-item' : 'g-armed-pill');
      btn.replaceChildren(gEl('span', 'g-menu-label', text), _gDrain(G_ARM_MS));
      btn.setAttribute('aria-label', text);
      if (variant === 'pill' && host !== btn) host.classList.add('g-armed-row');
    }
    host.addEventListener('mouseleave', entry.onLeave);
    entry.timer = setTimeout(function () { _gDisarmEntry(entry); }, G_ARM_MS);
    _gArmed.push(entry);
  });
}

/* ===== Toast ===== */

function _gCloseToast(commit) {
  var t = _gToastCur;
  if (!t) return;
  _gToastCur = null;
  clearTimeout(t.timer);
  t.el.remove();
  var h = t.handle;
  if (commit && h && typeof h.commit === 'function' && !(typeof h.isDone === 'function' && h.isDone())) h.commit();
}

/* Remove the current toast and commit its handle (the change can no longer be undone). */
function gClearToast() {
  _gCloseToast(true);
}

/* gToast({text, icon:'check'|'trash', handle, container})
   One toast at a time: a new one commits and replaces the old one. Undo calls handle.undo(), dismiss and
   the 5 s timeout call handle.commit(). Without a container it is a page toast (.glass, bottom centre).
   With a container it sits inside it on --g-solid. */
function gToast(o) {
  o = o || {};
  _gCloseToast(true);
  var inline = !!o.container;
  var el = gEl('div', inline ? 'g-toast g-toast--inline' : 'g-toast glass');
  el.setAttribute('role', 'status');
  var handle = o.handle || null;

  if (o.icon === 'check' || o.icon === 'trash') {
    var ico = gEl('span', 'g-toast-ico' + (o.icon === 'check' ? ' g-toast-ico--check' : ''));
    ico.appendChild(gIcon(o.icon === 'check' ? 'check' : 'trash-2', 18));
    el.appendChild(ico);
  }
  el.appendChild(gEl('span', 'g-toast-text', o.text));

  var t = { el: el, handle: handle, timer: null };
  if (handle && typeof handle.undo === 'function') {
    var undo = gButton({ kind: 'quiet', label: 'Undo', small: true });
    undo.addEventListener('click', function () {
      if (_gToastCur !== t) return;
      _gCloseToast(false);
      var r = handle.undo();
      if (r && typeof r.catch === 'function') r.catch(function () {});
    });
    el.appendChild(undo);
  }
  var close = gButton({ icon: 'x', ariaLabel: 'Dismiss', small: true });
  close.addEventListener('click', function () {
    if (_gToastCur === t) _gCloseToast(true);
  });
  el.appendChild(close);
  el.appendChild(_gDrain(G_TOAST_MS));

  (o.container || gLayer()).appendChild(el);
  _gToastCur = t;
  t.timer = setTimeout(function () {
    if (_gToastCur === t) _gCloseToast(true);
  }, G_TOAST_MS);
  return { el: el, close: function () { if (_gToastCur === t) _gCloseToast(true); } };
}
