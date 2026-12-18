/*
 * Folder, "N more" and options menus of the bar on web pages, and its popup surfaces (accounts).
 * Ported from tab/scripts/bookmarks-bar.js (renderBarMenuContent, openBarMenu, reconcileBarMenu),
 * drawn inside the bar's closed shadow root. Needs tab/glass/icons.js (gIcon).
 *
 * pbCreateMenus(ctx) returns the menu controller. content/page-bar.js owns the bar, the model and
 * the icons and hands them in through ctx. Nothing here runs at load time. Text is always set with
 * textContent, never as html (bookmark and folder names go through pbLabel, as data-t). Every click
 * handler asks ctx.guard() first: it is false when the page hid or moved the bar's host.
 *
 * A surface (openSurface) is a popup that the caller fills: it gets the same placing, outside click, Esc and
 * key guard handling as a menu, and its content is built by the caller with the same rules.
 */

var PB_MENU_PAGE = 120;       // items drawn per chunk, so a folder with thousands of bookmarks opens fast
var PB_MENU_MARGIN = 8;
var PB_OPEN_ALL_MAX = 100;    // the service worker opens at most this many

// pbEl(tag, cls, text): a new element. text goes in as textContent.
function pbEl(tag, cls, text) {
  var node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

// pbLabel(cls, text): a label that holds no text node. The text sits in data-t and the stylesheet draws it
// as generated content (.pb-label::before and the like), so window.find() and selections on the page
// cannot see a bookmark or folder name. Direction is decided here, because dir="auto" has no text to
// look at: it follows the first letter, like dir="auto" does.
function pbLabel(cls, text) {
  var node = document.createElement("span");
  node.className = cls;
  var value = text === undefined || text === null ? "" : String(text);
  node.setAttribute("data-t", value);
  var first = value.match(/\p{L}/u);
  node.dir = first && /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/.test(first[0]) ? "rtl" : "ltr";
  return node;
}

// An svg icon (tab/glass/icons.js) with extra classes.
function pbIcon(name, size, cls) {
  var svg = gIcon(name, size);
  svg.setAttribute("class", "pb-ico" + (cls ? " " + cls : ""));
  return svg;
}

function pbPreventDown(e) {
  if (e.button === 0 || e.button === 1) e.preventDefault();
}

function pbCreateMenus(ctx) {
  var current = null;

  function isOpen() { return !!current; }
  function triggerOf() { return current ? current.trigger : null; }
  function contains(node) { return !!(current && node && current.el.contains(node)); }
  // True when the keyboard is inside the menu. Closing it then hands focus back to the chip.
  function hasFocus() { return !!current && current.el.contains(ctx.activeEl()); }

  // ===== Open and close =====
  // root: { type: "folder", id } for a folder chip, { type: "more" } for the "N more" chip.
  function open(root, trigger, byKeyboard) {
    close(false, "replace");
    var menu = {
      type: root.type,
      rootId: root.id || null,
      path: root.type === "folder" ? [root.id] : [],
      trigger: trigger,
      el: pbEl("div", "pb-menu pb-glass"),
      scroll: null,
      items: [],
      rendered: 0,
      returnTo: null,
      align: root.type === "more" ? "end" : "start"
    };
    menu.el.setAttribute("role", "menu");
    current = menu;
    if (!render(menu)) {
      current = null;
      return false;
    }
    finishOpen(menu, byKeyboard);
    return true;
  }

  // items: [{ label, onSelect, active? }] and [{ note }]. Used by the "..." button. An active item shows a check mark.
  // A note is a line of plain text between the items (no button, so the keyboard skips it).
  function openOptions(trigger, items, byKeyboard) {
    close(false, "replace");
    var menu = {
      type: "options",
      rootId: null,
      path: [],
      trigger: trigger,
      el: pbEl("div", "pb-menu pb-glass"),
      scroll: null,
      items: items,
      rendered: 0,
      returnTo: null,
      align: "end"
    };
    menu.el.setAttribute("role", "menu");
    menu.el.setAttribute("aria-label", "Bar options");
    current = menu;
    var scroll = pbEl("div", "pb-scroll");
    for (var i = 0; i < items.length; i++) scroll.appendChild(buildOptionItem(items[i]));
    menu.scroll = scroll;
    menu.el.appendChild(scroll);
    finishOpen(menu, byKeyboard);
    return true;
  }

  // spec: { type, label, role: "dialog" | "menu", width, build(el, api), onKey(e, active), onClose(reason) }.
  // build fills el (it holds no user text as text nodes, see pbLabel). api: { close(restore, reason), place() }.
  // onKey returns true or false when it handled the key, anything else lets the menu keys go on.
  // onClose gets "escape", "outside", "done", "replace" or "hide", or the text the surface passed to api.close.
  function openSurface(trigger, spec, byKeyboard) {
    close(false, "replace");
    var menu = {
      type: spec.type,
      rootId: null,
      path: [],
      trigger: trigger,
      el: pbEl("div", "pb-menu pb-pop pb-glass"),
      scroll: null,
      items: [],
      rendered: 0,
      returnTo: null,
      align: "end",
      surface: true,
      width: spec.width || 280,
      spec: spec
    };
    menu.el.setAttribute("role", spec.role === "menu" ? "menu" : "dialog");
    menu.el.setAttribute("aria-label", spec.label || "");
    current = menu;
    spec.build(menu.el, {
      close: function (restore, reason) { if (current === menu) close(restore, reason); },
      place: function () { if (current === menu) place(menu); }
    });
    finishOpen(menu, byKeyboard);
    return true;
  }

  function finishOpen(menu, byKeyboard) {
    menu.trigger.setAttribute("aria-expanded", "true");
    ctx.wrap().appendChild(menu.el);
    place(menu);
    ctx.flushFavs();
    updateFade(menu.scroll);
    if (byKeyboard) focusFirstItem(menu);
  }

  // reason: "escape", "outside", "done" (the default), "replace" or "hide". Only a surface reads it.
  function close(restoreFocus, reason) {
    var menu = current;
    if (!menu) return;
    current = null;
    menu.el.remove();
    menu.trigger.setAttribute("aria-expanded", "false");
    if (menu.spec && typeof menu.spec.onClose === "function") {
      try { menu.spec.onClose(reason || "done"); } catch (e) {}
    }
    if (restoreFocus && menu.trigger.isConnected) {
      try { menu.trigger.focus({ preventScroll: true }); } catch (e) {}
    }
  }

  // Under the trigger, clamped to the viewport. All numbers in the bar's own (zoom compensated) units.
  function place(menu) {
    var ez = ctx.scale();
    var vp = ctx.viewport();
    var r = menu.trigger.getBoundingClientRect();
    var width = Math.min(menu.width || 280, vp.w - PB_MENU_MARGIN * 2);
    var left = menu.align === "end" ? r.right / ez - width : r.left / ez;
    left = Math.max(PB_MENU_MARGIN, Math.min(left, vp.w - width - PB_MENU_MARGIN));
    var top = r.bottom / ez + 8;
    if (menu.surface) menu.el.style.width = width + "px";
    menu.el.style.left = Math.round(left * 100) / 100 + "px";
    menu.el.style.top = Math.round(top * 100) / 100 + "px";
  }

  function updateFade(scroll) {
    if (!scroll || !scroll.isConnected) return;
    scroll.classList.toggle("pb-fade", scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight > 2);
  }

  // ===== Content =====
  function canGoBack(menu) {
    return menu.path.length > (menu.type === "folder" ? 1 : 0);
  }

  // Fills the menu from the current model. When the folder being viewed (or one of its ancestors)
  // is gone, the view moves up to the nearest folder that still exists.
  // Returns false when nothing is left to show (the root folder was removed, or no overflow).
  function render(menu) {
    var path = [];
    for (var p = 0; p < menu.path.length; p++) {
      var step = ctx.findFolder(menu.path[p]);
      if (!step) break;
      if (p > 0 && (step.parentId || null) !== path[p - 1]) break;
      path.push(menu.path[p]);
    }
    menu.path = path;
    if (menu.type === "folder" && path.length === 0) return false;

    var folder = path.length ? ctx.findFolder(path[path.length - 1]) : null;
    var kids;
    if (folder) {
      kids = ctx.children(folder.id);
    } else {
      kids = ctx.overflow();
      if (kids.folders.length === 0 && kids.bookmarks.length === 0) return false;
    }

    var parts = [];
    if (folder) {
      var head = pbEl("div", "pb-menu-head");
      if (canGoBack(menu)) {
        var back = pbEl("button", "pb-ibtn");
        back.type = "button";
        back.tabIndex = -1;
        back.setAttribute("aria-label", "Back");
        back.appendChild(pbIcon("chevron-left", 18));
        back.addEventListener("mousedown", pbPreventDown);
        back.addEventListener("click", function (e) {
          if (!e.isTrusted || !ctx.guard()) return;
          goBack(menu);
        });
        head.appendChild(back);
      }
      var title = pbLabel("pb-menu-title", folder.name);
      title.title = folder.name;
      head.appendChild(title);
      var total = Math.min(Number(folder.count) || 0, PB_OPEN_ALL_MAX);
      if (total > 0) {
        var openAll = pbEl("button", "pb-btn");
        openAll.type = "button";
        openAll.tabIndex = -1;
        openAll.appendChild(pbIcon("external-link", 16));
        openAll.appendChild(pbEl("span", "", "Open all " + total));
        openAll.addEventListener("mousedown", pbPreventDown);
        openAll.addEventListener("click", function (e) {
          if (!e.isTrusted || !ctx.guard()) return;
          close(hasFocus());
          ctx.openFolder(folder.id);
        });
        head.appendChild(openAll);
      }
      parts.push(head);
      var hr = pbEl("div", "pb-hr");
      hr.setAttribute("role", "separator");
      parts.push(hr);
    }

    var scroll = pbEl("div", "pb-scroll");
    menu.items = [];
    menu.rendered = 0;
    if (kids.folders.length === 0 && kids.bookmarks.length === 0) {
      scroll.appendChild(pbEl("p", "pb-menu-empty", "This folder is empty."));
    } else {
      var f;
      var b;
      for (f = 0; f < kids.folders.length; f++) menu.items.push({ folder: kids.folders[f] });
      for (b = 0; b < kids.bookmarks.length; b++) menu.items.push({ bookmark: kids.bookmarks[b] });
    }
    menu.scroll = scroll;
    scroll.addEventListener("scroll", function () {
      updateFade(scroll);
      if (menu.rendered < menu.items.length && scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 240) {
        appendChunk(menu, true);
      }
    }, { passive: true });
    appendChunk(menu, false);
    parts.push(scroll);

    menu.el.setAttribute("aria-label", folder ? folder.name : "More bookmarks");
    menu.el.replaceChildren.apply(menu.el, parts);
    return true;
  }

  // Draws the next PB_MENU_PAGE items.
  function appendChunk(menu, flush) {
    var scroll = menu.scroll;
    var end = Math.min(menu.rendered + PB_MENU_PAGE, menu.items.length);
    var frag = document.createDocumentFragment();
    for (var i = menu.rendered; i < end; i++) {
      var entry = menu.items[i];
      frag.appendChild(entry.folder ? buildFolderItem(menu, entry.folder) : buildBookmarkItem(menu, entry.bookmark));
    }
    menu.rendered = end;
    scroll.appendChild(frag);
    if (flush && menu === current && menu.el.isConnected) {
      ctx.flushFavs();
      updateFade(scroll);
    }
  }

  function buildFolderItem(menu, folder) {
    var item = pbEl("button", "pb-mi pb-mfolder");
    item.type = "button";
    item.tabIndex = -1;
    item.setAttribute("role", "menuitem");
    item.dataset.folderId = folder.id;
    item.appendChild(pbIcon("folder", 18, "pb-mico pb-mfold"));
    item.setAttribute("aria-label", folder.name);
    item.appendChild(pbLabel("pb-mlabel", folder.name));
    item.appendChild(pbIcon("chevron-right", 16, "pb-mchev"));
    item.addEventListener("mousedown", pbPreventDown);
    item.addEventListener("click", function (e) {
      if (!e.isTrusted || !ctx.guard()) return;
      navigate(menu, folder.id);
    });
    item.addEventListener("auxclick", function (e) {
      if (!e.isTrusted || e.button !== 1 || !ctx.guard()) return;
      e.preventDefault();
      close(hasFocus());
      ctx.openFolder(folder.id);
    });
    return item;
  }

  function buildBookmarkItem(menu, bm) {
    var item = pbEl("button", "pb-mi pb-mbookmark");
    item.type = "button";
    item.tabIndex = -1;
    item.setAttribute("role", "menuitem");
    item.dataset.bmId = bm.id;
    item.title = bm.name;
    item.setAttribute("aria-label", bm.name);
    item.appendChild(ctx.makeFav(bm, "pb-mfav", false));
    item.appendChild(pbLabel("pb-mlabel", bm.name));
    item.addEventListener("mousedown", pbPreventDown);
    function opened(e) {
      var where = ctx.openBookmark(bm.id, e);
      if (where === "current") close(hasFocus());
    }
    item.addEventListener("click", function (e) {
      if (!e.isTrusted || !ctx.guard()) return;
      opened(e);
    });
    item.addEventListener("auxclick", function (e) {
      if (!e.isTrusted || e.button !== 1 || !ctx.guard()) return;
      e.preventDefault();
      opened(e);
    });
    return item;
  }

  function buildOptionItem(option) {
    if (typeof option.note === "string") return pbEl("p", "pb-menu-note", option.note);
    var item = pbEl("button", "pb-mi");
    item.type = "button";
    item.tabIndex = -1;
    item.setAttribute("role", "menuitem");
    var label = pbEl("span", "pb-mlabel", option.label);
    label.dir = "auto";
    item.appendChild(label);
    if (option.active) {
      item.setAttribute("aria-current", "true");
      item.appendChild(pbIcon("check", 16, "pb-mchev"));
    }
    item.addEventListener("mousedown", pbPreventDown);
    item.addEventListener("click", function (e) {
      if (!e.isTrusted || !ctx.guard()) return;
      close(hasFocus());
      option.onSelect();
    });
    return item;
  }

  // ===== Moving through folders =====
  function buttons(menu) {
    return Array.prototype.slice.call(menu.el.querySelectorAll("button"));
  }

  function focusAt(menu, index) {
    var list = buttons(menu);
    if (list.length === 0) return;
    var target = list[Math.max(0, Math.min(index, list.length - 1))];
    try { target.focus({ preventScroll: true }); } catch (e) {}
    if (target.scrollIntoView) target.scrollIntoView({ block: "nearest" });
  }

  // The first menu item (the header buttons come after the keyboard lands on the list).
  function focusFirstItem(menu) {
    var list = buttons(menu);
    var target = null;
    for (var i = 0; i < list.length; i++) {
      if (list[i].getAttribute("role") === "menuitem") { target = list[i]; break; }
    }
    if (!target) target = list[0];
    if (!target) return;
    try { target.focus({ preventScroll: true }); } catch (e) {}
  }

  // Redraws after a move. When focus was inside the menu it goes to the folder we came from, or the first button.
  function finish(menu, hadFocus) {
    if (!render(menu)) {
      close(false);
      return;
    }
    place(menu);
    ctx.flushFavs();
    updateFade(menu.scroll);
    if (!hadFocus) return;
    var list = buttons(menu);
    var target = null;
    if (menu.returnTo) {
      for (var i = 0; i < list.length; i++) {
        if (list[i].dataset.folderId === menu.returnTo) { target = list[i]; break; }
      }
    }
    menu.returnTo = null;
    if (!target) {
      for (var j = 0; j < list.length; j++) {
        if (list[j].getAttribute("role") === "menuitem") { target = list[j]; break; }
      }
    }
    if (!target) target = list[0];
    if (target) {
      try { target.focus({ preventScroll: true }); } catch (e) {}
    }
  }

  function navigate(menu, folderId) {
    var had = menu.el.contains(ctx.activeEl());
    menu.path.push(folderId);
    menu.returnTo = null;
    finish(menu, had);
  }

  function goBack(menu) {
    if (!canGoBack(menu)) return;
    var had = menu.el.contains(ctx.activeEl());
    menu.returnTo = menu.path.pop();
    finish(menu, had);
  }

  // ===== Keyboard =====
  // Called by the bar's key guard for a keydown while focus is inside the menu.
  // Returns true when the key was used (the caller then prevents the default).
  function handleKey(e, active) {
    var menu = current;
    if (!menu || !active || !menu.el.contains(active)) return false;
    if (menu.spec && typeof menu.spec.onKey === "function") {
      var used = menu.spec.onKey(e, active);
      if (typeof used === "boolean") return used;
    }
    // In a text field only Escape is ours, the rest is typing.
    if (active.tagName === "INPUT") {
      if (e.key !== "Escape") return false;
      close(true, "escape");
      return true;
    }
    if (e.ctrlKey || e.altKey || e.metaKey) return false;
    var list = buttons(menu);
    var idx = list.indexOf(active);
    if (menu.surface && list.length > 0 && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      var step = e.key === "ArrowRight" ? 1 : -1;
      focusAt(menu, (idx + step + list.length) % list.length);
      return true;
    }
    switch (e.key) {
      case "ArrowDown":
        if (idx === list.length - 1 && menu.rendered < menu.items.length) {
          appendChunk(menu, true);
          list = buttons(menu);
        }
        focusAt(menu, idx + 1 >= list.length ? 0 : idx + 1);
        return true;
      case "ArrowUp":
        focusAt(menu, idx <= 0 ? list.length - 1 : idx - 1);
        return true;
      case "Home":
        focusAt(menu, 0);
        return true;
      case "End":
        while (menu.rendered < menu.items.length) appendChunk(menu, true);
        focusAt(menu, buttons(menu).length - 1);
        return true;
      case "ArrowLeft":
        if (canGoBack(menu)) goBack(menu);
        else close(true);
        return true;
      case "ArrowRight":
        if (active.classList.contains("pb-mfolder") && active.dataset.folderId) {
          navigate(menu, active.dataset.folderId);
          return true;
        }
        return false;
      case "Escape":
        close(true, "escape");
        return true;
      case "Tab":
        close(true, "done");
        return true;
      default:
        return false;
    }
  }

  // ===== After the bar is rebuilt or re-fitted =====
  // Points the open menu at the chip that now exists and refreshes its content. This is where a folder
  // removed on another computer moves the view up to the nearest folder that is still there.
  function reconcile() {
    var menu = current;
    if (!menu || menu.type === "options" || menu.surface) return;
    var trigger = null;
    if (menu.type === "folder") {
      if (!ctx.findFolder(menu.rootId)) {
        close(false);
        return;
      }
      trigger = ctx.folderChip(menu.rootId) || ctx.moreChip();
    } else {
      trigger = ctx.moreChip();
    }
    if (!trigger) {
      close(false);
      return;
    }
    if (trigger !== menu.trigger) {
      menu.trigger.setAttribute("aria-expanded", "false");
      menu.trigger = trigger;
      trigger.setAttribute("aria-expanded", "true");
    }
    var hadFocus = menu.el.contains(ctx.activeEl());
    var scrollTop = menu.scroll ? menu.scroll.scrollTop : 0;
    var pathBefore = menu.path.join("/");
    if (!render(menu)) {
      close(false);
      return;
    }
    place(menu);
    ctx.flushFavs();
    if (menu.path.join("/") === pathBefore) {
      // The first chunk only: a long list loses its place, which is better than drawing all of it again.
      menu.scroll.scrollTop = scrollTop;
    }
    updateFade(menu.scroll);
    if (hadFocus && !menu.el.contains(ctx.activeEl())) {
      var first = menu.el.querySelector('[role="menuitem"]') || menu.el.querySelector("button");
      if (first) {
        try { first.focus({ preventScroll: true }); } catch (e) {}
      }
    }
  }

  return {
    open: open,
    openOptions: openOptions,
    openSurface: openSurface,
    close: close,
    isOpen: isOpen,
    type: function () { return current ? current.type : null; },
    trigger: triggerOf,
    contains: contains,
    place: function () { if (current) place(current); },
    handleKey: handleKey,
    reconcile: reconcile
  };
}
