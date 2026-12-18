/*
 * The "Bookmark added" bubble of the bar on web pages: name, folder, Remove and Done, like Chrome's own.
 * Loaded after content/page-bar-menu.js (pbEl, pbLabel, pbIcon, pbPreventDown) and content/page-bar-core.js
 * (pbCleanName, pbFolderPickList). Nothing here runs at load time.
 *
 * pbOpenSaveBubble(ctx) opens the bubble as a surface of the menu controller (type "save"). The page's address
 * and title never come here: the service worker saved the page from its own view of the tab, and this file only
 * sends { id, name? } or { id, folderId? } to change it, or { id } to remove it.
 *
 * The only user text on screen is the name input's value. It is a property of the input, not a text node, it is
 * set when the bubble opens and cleared when it closes. The name field is a real input in the page's frame.
 * The page it names can read or change what is typed there (selection APIs, execCommand). Event guards only
 * reduce noise: the input events are stopped at the window in content/page-bar.js (input, beforeinput,
 * textInput, composition*, paste, copy, cut, select). Bookmark URLs, other bookmarks, folder names and account
 * data are never exposed. Folder names are drawn as generated content (pbLabel).
 * Because those guards run first, this file does not listen for input events: it reads the value when it needs it.
 * The name is saved only by a trusted click on Done or a trusted Enter, and read at that moment. Closing the bubble any
 * other way (a click outside, Esc, the bar closing, a page change, Remove, the side panel link) discards what was typed.
 */

var PB_SAVE_AUTO_CLOSE_MS = 6000;
var PB_SAVE_TRY_AGAIN = "Couldn't save your changes. Try again.";

// ctx: { menus, trigger, saved: {id, name, folderId}, created, folders, byKeyboard, guard(), send(msg),
//        isDead(), rememberFocus(), restoreFocus(), toast(text), openPanel(), onSaved(saved), onRemoved(id) }
// Returns true when the bubble opened.
function pbOpenSaveBubble(ctx) {
  var state = { id: ctx.saved.id, name: pbCleanName(ctx.saved.name), folderId: ctx.saved.folderId || null };
  var picks = pbFolderPickList(ctx.folders);
  var viaKeyboard = !!ctx.byKeyboard;
  var api = null;
  var closed = false;
  var removing = false;
  var entered = false;
  var timer = 0;
  var initialValue = "";
  var input = null;
  var selectBtn = null;
  var selectLabel = null;
  var list = null;
  var linkBtn = null;
  var removeBtn = null;
  var doneBtn = null;

  function closeBubble(reason) {
    if (api) api.close(viaKeyboard, reason);
  }

  function activeEl() {
    var root = input && input.getRootNode ? input.getRootNode() : null;
    return root && root.activeElement ? root.activeElement : null;
  }

  function folderName() {
    for (var i = 0; i < picks.length; i++) {
      if (picks[i].id === state.folderId) return picks[i].name;
    }
    return picks[0].name;
  }

  function paintFolder() {
    var next = pbLabel("pb-select-label", folderName());
    selectLabel.replaceWith(next);
    selectLabel = next;
  }

  // ===== Name =====
  // Sends the name when it is not empty and not the one the bookmark already has. Only called from a trusted Done click or a
  // trusted Enter, and the value is read here, at that moment: closing the bubble any other way throws the edit away, so a
  // page that changes the focused input (execCommand and the like) cannot get its text saved by an outside click.
  function applyName() {
    if (closed) return;
    var value = input ? pbCleanName(input.value) : "";
    if (!value || value === state.name) return;
    var id = state.id;
    ctx.send({ type: PAGE_BAR_UPDATE_SAVED, id: id, name: value }).then(function (res) {
      if (ctx.isDead()) return;
      if (res && res.ok === true && res.saved) ctx.onSaved(res.saved);
      else ctx.toast(PB_SAVE_TRY_AGAIN);
    });
  }

  function onClose(reason) {
    closed = true;
    if (timer) { clearTimeout(timer); timer = 0; }
    if (input) input.value = "";
    // A bubble opened with the mouse took the page's focus: it goes back.
    if (!viaKeyboard) ctx.restoreFocus();
  }

  // ===== Folder list =====
  function openList(focusRow) {
    if (list || closed) return;
    list = pbEl("div", "pb-pick pb-scroll");
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-label", "Folder");
    for (var i = 0; i < picks.length; i++) list.appendChild(buildPickRow(picks[i]));
    selectBtn.parentNode.insertBefore(list, selectBtn.nextSibling);
    selectBtn.setAttribute("aria-expanded", "true");
    var chosen = list.querySelector('[aria-selected="true"]');
    if (chosen && chosen.scrollIntoView) chosen.scrollIntoView({ block: "nearest" });
    if (api) api.place();
    if (focusRow) focusEl(chosen || list.querySelector("button"));
  }

  function closeList(focusButton) {
    if (!list) return;
    list.remove();
    list = null;
    selectBtn.setAttribute("aria-expanded", "false");
    if (api) api.place();
    if (focusButton) focusEl(selectBtn);
  }

  function buildPickRow(entry) {
    var row = pbEl("button", "pb-mi pb-pick-row");
    row.type = "button";
    row.tabIndex = -1;
    row.setAttribute("role", "option");
    var selected = entry.id === state.folderId;
    row.setAttribute("aria-selected", selected ? "true" : "false");
    row.setAttribute("aria-label", entry.name);
    row.style.paddingLeft = 10 + entry.depth * 14 + "px";
    row.appendChild(pbIcon("folder", 16, "pb-mico pb-mfold"));
    row.appendChild(pbLabel("pb-mlabel", entry.name));
    if (selected) row.appendChild(pbIcon("check", 16, "pb-mchev"));
    row.addEventListener("mousedown", pbPreventDown);
    row.addEventListener("click", function (e) {
      if (!e.isTrusted || !ctx.guard()) return;
      chooseFolder(entry.id, e.detail === 0);
    });
    return row;
  }

  // Sends the new folder at once. When the service worker says no, the old one comes back.
  function chooseFolder(folderId, byKey) {
    closeList(byKey);
    var previous = state.folderId;
    if (folderId === previous) return;
    state.folderId = folderId;
    paintFolder();
    ctx.send({ type: PAGE_BAR_UPDATE_SAVED, id: state.id, folderId: folderId }).then(function (res) {
      if (ctx.isDead()) return;
      if (res && res.ok === true && res.saved) {
        ctx.onSaved(res.saved);
        return;
      }
      if (state.folderId === folderId) {
        state.folderId = previous;
        paintFolder();
      }
      ctx.toast(PB_SAVE_TRY_AGAIN);
    });
  }

  // ===== Remove =====
  function removeBookmark() {
    if (removing) return;
    removing = true;
    var id = state.id;
    ctx.send({ type: PAGE_BAR_REMOVE_SAVED, id: id }).then(function (res) {
      removing = false;
      if (ctx.isDead()) return;
      if (res && res.ok === true) {
        ctx.onRemoved(id);
        if (!closed) closeBubble("remove");
        ctx.toast("Bookmark removed.");
      } else {
        ctx.toast("Couldn't remove the bookmark. Try again.");
      }
    });
  }

  // ===== Building =====
  function focusEl(node) {
    if (!node) return;
    try { node.focus({ preventScroll: true }); } catch (e) {}
    if (node === input) { try { input.select(); } catch (e) {} }
  }

  function textButton(cls, label, onClick) {
    var btn = pbEl("button", cls, label);
    btn.type = "button";
    btn.tabIndex = -1;
    btn.addEventListener("mousedown", pbPreventDown);
    btn.addEventListener("click", function (e) {
      if (!e.isTrusted || !ctx.guard()) return;
      onClick();
    });
    return btn;
  }

  function build(el, a) {
    api = a;
    var root = pbEl("div", "pb-save");
    // Clicking the bubble's own background must not take the focus away from the name.
    root.addEventListener("mousedown", function (e) {
      if (e.target !== input) e.preventDefault();
    });
    root.addEventListener("pointerenter", function (e) {
      if (e.isTrusted) entered = true;
    });
    root.appendChild(pbEl("h2", "pb-save-title", ctx.created ? "Bookmark added" : "Edit bookmark"));

    var nameField = pbEl("div", "pb-save-field");
    nameField.appendChild(pbEl("span", "pb-save-label", "Name"));
    input = pbEl("input", "pb-input");
    input.type = "text";
    input.maxLength = 300;
    input.spellcheck = false;
    input.autocomplete = "off";
    input.setAttribute("autocapitalize", "off");
    input.setAttribute("aria-label", "Name");
    input.value = state.name;
    initialValue = input.value;
    nameField.appendChild(input);
    root.appendChild(nameField);

    var folderField = pbEl("div", "pb-save-field");
    folderField.appendChild(pbEl("span", "pb-save-label", "Folder"));
    selectBtn = pbEl("button", "pb-select");
    selectBtn.type = "button";
    selectBtn.tabIndex = -1;
    selectBtn.setAttribute("aria-haspopup", "listbox");
    selectBtn.setAttribute("aria-expanded", "false");
    selectBtn.setAttribute("aria-label", "Folder");
    selectBtn.appendChild(pbIcon("folder", 16, "pb-mico pb-mfold"));
    selectLabel = pbLabel("pb-select-label", folderName());
    selectBtn.appendChild(selectLabel);
    selectBtn.appendChild(pbIcon("chevron-down", 16, "pb-mchev"));
    selectBtn.addEventListener("mousedown", pbPreventDown);
    selectBtn.addEventListener("click", function (e) {
      if (!e.isTrusted || !ctx.guard()) return;
      if (list) closeList(false);
      else openList(e.detail === 0);
    });
    folderField.appendChild(selectBtn);
    root.appendChild(folderField);

    var foot = pbEl("div", "pb-save-foot");
    linkBtn = textButton("pb-link", "Open side panel", function () {
      // The panel opens first: it needs the click that is still running.
      ctx.openPanel();
      closeBubble("done");
    });
    removeBtn = textButton("pb-btn", "Remove", removeBookmark);
    doneBtn = textButton("pb-btn pb-btn--primary", "Done", function () { applyName(); closeBubble("done"); });
    foot.appendChild(linkBtn);
    foot.appendChild(removeBtn);
    foot.appendChild(doneBtn);
    root.appendChild(foot);
    el.appendChild(root);
  }

  // ===== Keyboard =====
  // Tab goes through: the name, the folder button, the open list (one stop), the link, Remove, Done.
  function stops() {
    var all = [input, selectBtn];
    if (list) all.push(list);
    all.push(linkBtn, removeBtn, doneBtn);
    return all;
  }

  function cycle(active, back) {
    var all = stops();
    var at = -1;
    for (var i = 0; i < all.length; i++) {
      if (all[i] === active || (all[i] === list && list.contains(active))) { at = i; break; }
    }
    var next = all[(at + (back ? -1 : 1) + all.length) % all.length];
    if (next === list) next = list.querySelector('[aria-selected="true"]') || list.querySelector("button");
    focusEl(next);
  }

  function moveInList(active, key) {
    var rows = Array.prototype.slice.call(list.querySelectorAll("button"));
    var at = rows.indexOf(active);
    var next = at;
    if (key === "ArrowDown") next = Math.min(at + 1, rows.length - 1);
    else if (key === "ArrowUp") next = Math.max(at - 1, 0);
    else if (key === "Home") next = 0;
    else if (key === "End") next = rows.length - 1;
    var target = rows[next];
    if (!target) return;
    focusEl(target);
    if (target.scrollIntoView) target.scrollIntoView({ block: "nearest" });
  }

  // true or false: the key was handled or left alone. undefined: the menu's own keys go on.
  function onKey(e, active) {
    if (e.ctrlKey || e.altKey || e.metaKey) return undefined;
    var inList = !!list && list.contains(active);
    if (e.key === "Escape") {
      // The first Escape closes an open list, the next one the bubble.
      if (list) closeList(inList);
      else closeBubble("escape");
      return true;
    }
    if (e.key === "Tab") {
      cycle(active, e.shiftKey);
      return true;
    }
    if (active === input) {
      // Enter ends a word in an input method, it is not Done.
      if (e.key === "Enter" && !e.isComposing && e.keyCode !== 229) {
        // Only a real key press saves the name; a made-up Enter does nothing.
        if (e.isTrusted) {
          applyName();
          closeBubble("done");
        }
        return true;
      }
      return undefined;
    }
    if (inList) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Home" || e.key === "End") {
        moveInList(active, e.key);
        return true;
      }
      return e.key === "ArrowLeft" || e.key === "ArrowRight" ? false : undefined;
    }
    if (active === selectBtn && e.key === "ArrowDown" && !list) {
      openList(true);
      return true;
    }
    return undefined;
  }

  var opened = ctx.menus.openSurface(ctx.trigger, {
    type: "save",
    label: ctx.created ? "Bookmark added" : "Edit bookmark",
    role: "dialog",
    width: 320,
    build: build,
    onKey: onKey,
    onClose: onClose
  }, viaKeyboard);
  if (!opened) return false;

  // Focus goes to the name. A bubble opened with the mouse takes it from the page, so the page's own
  // focus is remembered first and given back when the bubble closes.
  if (!viaKeyboard) ctx.rememberFocus();
  focusEl(input);

  // Opened with the mouse and left alone (the pointer never came in, the name was not touched): it goes away.
  if (!viaKeyboard) {
    timer = setTimeout(function () {
      timer = 0;
      if (closed || entered || list || !input || input.value !== initialValue) return;
      var active = activeEl();
      if (active && active !== input) return;
      closeBubble("done");
    }, PB_SAVE_AUTO_CLOSE_MS);
  }
  return true;
}
