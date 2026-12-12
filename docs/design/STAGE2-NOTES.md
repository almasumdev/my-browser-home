# Stage 2 notes (read before starting any UI piece)

Read these first: docs/design/GLASS-SPEC.md, docs/design/GLASS-BUILD-PLAN.md (your piece, the Contracts section, and Decisions), and this file.

## Foundation as built (P0a)
- `tab/glass/glass-ui.js` globals:
  - Helpers: gEl, gButton, gSheetMode, gTimeAgo.
  - Surfaces: gOpenSurface, gCloseSurface, gCurrentSurface, gRefreshSurface (re-place after content changes), gPlace, gMenu.
  - Delete and undo: gArm, gDisarmAll, gToast, gClearToast.
  - Read the file for exact options.
- `#glass-layer` is a 0x0 box that carries the zoom. Each surface inside it is position:fixed with its own z-index: popup 50, menu 60, toast 95. The catcher is z 45, above the bar (z 40), so a bar click while a popup is open only closes the popup.
- Dialogs (`kind:'dialog'`): gOpenSurface does NOT show, move or catch for dialogs. The owner shows the element before the call, hides it in onClose, and wires scrim clicks to gCloseSurface('outside').
- gArm stops click propagation. Variants:
  - 'item': the button turns solid red.
  - 'pill': the button becomes a pill and its row is washed.
  - 'row': the row is washed and a pill is added at the end.
- Extra classes in glass.css: .g-icon-btn--q, .g-icon-btn--sm, .g-link-btn, .g-form-row, .g-label-row, .g-scroll, .g-title, .g-sub, .g-btn--block.
- Icons come from `gIcon(name,size)` (27 Lucide names; see icons.js). Never use fa- classes; Font Awesome is gone.
- index.html markup already in place:
  - The bar: #bookmark-bar.glass, #bookmark-btn (static bookmark svg plus .g-bar-label), .g-bar-divider, #bookmark-bar-items, and empty #sync-btn and #account-btn for P4 and P5 to fill.
  - The dialog: #shortcut-scrim.g-scrim and #shortcut-dialog.glass.g-dialog with .g-dialog-head/-title/-body/-foot, #shortcut-cancel, #shortcut-save, and error slots #shortcut-url-error, #shortcut-name-error, #shortcut-local-error.
  - #open-backgrounds and #glass-layer.
- Leftovers that their owners must remove:
  - bookmarks.css `body.bookmark-bar-visible { padding-top... }` and the old #bookmark-bar rules: P1 removes the bar rules, P2 rewrites the rest of the file.
  - The old .modal rules in modal.css: P3.

## Data layer as built (P0b)
- Stores (globals):
  - bookmarks-store.js: listLevel, countFolderItems (direct children), countFolderBookmarks (whole subtree, the N in "Open all N"), findBookmarksByUrl, addBookmark, addFolder, updateBookmark, softDeleteBookmark, softDeleteFolder, and the moved getters and setters.
  - shortcuts-store.js: saveShortcut, softDeleteShortcut, and the moved helpers.
  - theme-core.js: themes with names, analyzeImage, pickGlass, getThemeGlass, resolveThemeImage, persistThemeChoice.
  - accounts-core.js: scanAccounts() returns {status:'ok'|'none'|'error', accounts}.
- Store write functions THROW on an empty name or link, or an unsafe link. Validate in the UI first and show the inline error.
- Handles: handle.undo() resolves FALSE when undo isn't possible (already committed, or deleted on another device meanwhile). Then the toast must change to "Couldn't undo. It was already removed." and auto-dismiss. Never assume undo succeeded.
- Deletes are committed on pagehide, at the start of any sync, or after 5 s. Switching tabs does not commit them.
- Folder delete moves child bookmarks to the parent, and its handle has movedCount. The UI owns navigation: if the folder you are viewing (or one of its ancestors) is deleted, go up to the nearest folder that still exists. This includes deletes that arrive through sync (syncdataloaded).
- setSyncIcon(state) writes localStorage._syncState and _lastSyncedAt, and dispatches window 'syncstatechange' {detail:{state}}. A sign-in failure inside fbSaveAll can leave the state on 'syncing'; P4 must handle that.

## Rules for every piece
- Branch glass-redesign. Do NOT commit; the reviewer commits.
- Only edit the files your piece owns. If you need a change elsewhere, report it instead of making it.
- User data goes through textContent only, never innerHTML with variables. Every navigation goes through isSafeNavigationUrl or the existing openSavedItem* helpers.
- Copy: plain, sentence case, no em dashes.
- Verify:
  - node --check on every touched file;
  - every tab/tests/*.test.js exits 0 (check exit codes);
  - load tab/index.html over a local http server in headless Edge with a chrome.* stub if you need one, and screenshot your component at 1440x900, 1366x650, 768x1024 and 375x812, in light and dark glass. The P0a demo driver is in C:\Users\namcs\AppData\Local\Temp\claude\s\742742360648\scratchpad\tools\run-demo.js; reuse its approach. Compare against the mockups in C:\Users\namcs\AppData\Local\Temp\claude\s\742742360648\scratchpad\prev_g\png\ (G-*.png).
- Report: the files changed, what you verified (with screenshot paths), and anything left over for other pieces.
