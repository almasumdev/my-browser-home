# Glass build plan

The spec is `docs/design/GLASS-SPEC.md`. Mockup screenshots are in `C:\Users\namcs\AppData\Local\Temp\claude\s\742742360648\scratchpad\prev_g\png\`.
Branch: `glass-redesign`. It merges to main after QA.

## Decisions
- Undo: deletes are applied locally at once. The tombstone and dirty flag are written only when the 5 s window ends, and there is a synchronous flush on pagehide. Undo puts the original object back. A restore is never pushed, because tombstones always win in mergeLatestItems (sync-merge.js:29,36).
- Folder delete keeps TODAY's behaviour: subfolders are deleted and their bookmarks move to the parent. Spec section 6 is overruled on this point.
- Icons: inline SVG through `gIcon` (Lucide paths, ISC licence). Font Awesome is removed and cdnjs is dropped from the CSP.
- Font: `fonts/InterVariable.woff2` plus `fonts/Inter-OFL.txt`.
- No `tabs` permission. The current tab's URL and title come from the existing <all_urls> host access.
- No `minimum_chrome_version`. Use a fallback toast when `chrome.sidePanel` is missing.
- Shortcut grid keeps every current feature: drag to reorder (including dropping onto the Add tile), Edit and Delete in the ⋮ menu (Delete becomes two clicks plus Undo), local link override, middle-click and Ctrl-click for a new tab, and the favicon fetch on save. Dragging gets the Glass look (a lifted tile and a 3x24 `--ring` insertion line); the behaviour does not change.
- Security rules that stay: isSafeNavigationUrl on every navigation, textContent for user data (never innerHTML with variables), the sender.id check in background.js.

## Stages
| Stage | Pieces | Parallel |
|---|---|---|
| 1 | P0a UI foundation, P0b data foundation | yes |
| 2 | P1 bar, P2 bookmarks popup, P3 shortcuts, P4 sync, P5 accounts, P6 backgrounds, P7a manifest/SW/panel shell | yes |
| 3 | P7b panel Bookmarks + Accounts | after P2, P5, P7a |
| 4 | Cleanup + QA | last |

## P0a: UI foundation
Owns:
- New: tab/styles/tokens.css, tab/styles/glass.css, tab/glass/icons.js, tab/glass/glass-ui.js, fonts/InterVariable.woff2, fonts/Inter-OFL.txt.
- Edits: tab/index.html, tab/styles/base.css, tab/styles/theme.css (cleanup only).

1. **tokens.css**: spec section 2 verbatim. Add `@font-face { font-family: Inter; src: url('../../fonts/InterVariable.woff2') format('woff2'); font-weight: 100 900; font-display: swap; }`. Add UI zoom: `@media (min-width:1920px) and (min-height:1000px){ #bookmark-bar,#glass-layer{zoom:1.1} }` and 1.25 at 2400x1300.
2. **glass.css**: shared classes only.
   - Buttons: .g-btn--primary|quiet|danger|small, .g-icon-btn (--hit).
   - Fields: .g-field (40px, --field), .g-label, .g-hint, .g-error.
   - Rows and menus: .g-section-label, .g-row (--row-h), .g-menu/.g-menu-item (--menu-item-h), .g-sep.
   - .g-pop: --pop-w, --r-pop, max-height per section 4.
   - .g-sheet: at <=600, fixed; top 88px; left, right and bottom 0; radius 24 24 0 0; grabber; g-up animation.
   - Layers: #glass-catcher (fixed inset 0, z 45, transparent); #glass-layer (z 50, menus z 60).
   - Armed delete: .g-armed-row, .g-armed-item, .g-drain (2px, 3 s animation).
   - .g-toast: fixed bottom 24px; left calc(50% - 190px); 380 wide; z 95. Variant .g-toast--inline uses --g-solid.
   - Loading: .g-skel shimmer, .g-spin.
3. **icons.js**: `gIcon(name, size)` returns an SVGElement with aria-hidden="true" and stroke=currentColor. Names: bookmark, folder, chevron-down, chevron-right, chevron-left, plus, x, external-link, pencil, trash-2, undo-2, check, cloud, cloud-off, refresh-cw, loader, log-out, arrow-left-right, image, search, more-horizontal, more-vertical, grip-vertical, circle-alert, user-plus, link, user. Copy the paths exactly from one pinned lucide-static version, downloaded into an empty scratch dir (never into the repo). Include the ISC notice.
4. **glass-ui.js**: globals only. No top-level DOM access, except creating the layer and catcher lazily.
   - Helpers: gEl(tag, cls, text) (text through textContent only), gButton({kind,label,icon,ariaLabel,small}), gSheetMode() (innerWidth<=600), gTimeAgo(ts).
   - `gOpenSurface(el,{trigger,kind:'popup'|'menu'|'dialog',anchorRect,align:'start'|'end'|'beside',width,sheet,onClose})`:
     - One surface at a time.
     - Catcher mousedown closes it ('outside').
     - Esc disarms first, otherwise closes and returns focus to the trigger.
     - Focuses the first item, traps Tab, and arrow keys move through [role=menuitem].
     - At <=600 with sheet:true it adds .g-sheet plus a grabber button that closes.
     - Also gCloseSurface(reason) and gCurrentSurface().
   - `gPlace(el, anchorRect, {align, gap:8})`:
     - Margin 12px (8 at <=900).
     - If it would overflow the right edge, align its right edge to the trigger.
     - If it would overflow the bottom, use the remaining height.
     - Divide coordinates by the zoom of #glass-layer.
   - `gMenu({trigger,anchorRect,width,align,header,items,sheetTitle,sheetSubtitle})`, with items {icon,label,onSelect,danger,separatorBefore,chevron}. Renders .g-menu.glass in #glass-layer, or an action sheet at <=600 when sheetTitle is set. danger items use gArm.
   - `gArm(btn,{onConfirm,variant:'row'|'item'|'pill',host})`:
     - First click arms: adds the armed class, the "Click again to delete" text and the drain bar, and starts a 3000 ms disarm timer.
     - A second click runs onConfirm.
     - gDisarmAll() runs on open, close, Esc and mouseleave of the host.
   - `gToast({text,icon:'check'|'trash',handle,container})`:
     - One toast at a time. A new toast commits the old one's handle.
     - Undo calls handle.undo(). Dismiss calls handle.commit().
     - role=status, 5 s drain.
     - With no container it is a page .glass toast; with one it is inline on --g-solid.
5. **index.html** (final skeleton):
   - `<body data-glass="dark">`. Remove the Font Awesome link.
   - CSS order: tokens.css, glass.css, existing files, then new bar.css and sync.css. Preload the font with crossorigin.
   - Bar: `<header id="bookmark-bar" class="glass">` containing:
     - #bookmark-btn (bookmark icon plus `<span class="g-bar-label">Bookmarks</span>`);
     - a divider;
     - #bookmark-bar-items;
     - #sync-btn and #account-btn.
   - Remove the old corner buttons, the theme panel and the old dropdowns.
   - Add `<button id="open-backgrounds" class="glass g-bg-btn" title="Backgrounds (opens the side panel)" aria-label="Backgrounds">`.
   - Shortcut dialog: #shortcut-scrim and #shortcut-dialog.glass are SIBLINGS. Inner markup per section 5.8, with error slots #shortcut-url-error, #shortcut-name-error and #shortcut-local-error.
   - End of body: `<div id="glass-layer"></div>`.
   - Script order:
     1. runtime, firebase x3;
     2. sync.js, sync-auth.js, sync-merge.js, sync-runtime.js, storage.js, sync-defer.js;
     3. utils.js, favicon-core.js, favicon-capture.js, favicon-page.js;
     4. glass/icons.js, glass/glass-ui.js;
     5. bookmarks-store.js, shortcuts-store.js, theme-core.js, accounts-core.js;
     6. clock, search, glass/accounts-view.js, mail, sync-popup, shortcuts, shortcuts-favicons, theme, bookmarks, glass/bookmark-views.js, bookmarks-bar, bookmarks-bar-interactions, bookmarks-dropdown, bookmarks-init.

     Create empty stubs for new files that belong to other pieces so the page loads.
6. **base.css**: padding-top becomes calc(72px + 12vh). Do not touch the clock, search or grid.
7. **theme.css**: delete the .corner-btn*, .sync-*, .sync-info-bubble and .theme-panel*/.theme-thumb rules. KEEP body.dark-text/light-text and the label, clock and search rules.

Check:
- node --check on every file.
- A temporary demo page to test the popup, menu and toast: Esc, outside click, Tab trap, clamping at 375/768/1440, the sheet at 375, and the drain animations.

## P0b: data foundation and sync hooks (codex review)
Owns:
- New: tab/sync-defer.js, tab/bookmarks-store.js, tab/shortcuts-store.js, tab/theme-core.js, tab/accounts-core.js, tab/tests/deferred-change.test.js.
- Edits: tab/sync-runtime.js; tab/scripts/bookmarks.js, shortcuts.js, theme.js and mail.js (only to move code out).

**sync-defer.js**:
```js
var SYNC_DEFER_MS = 5000;
function beginDeferredSyncChange(opts) // {keys, commitNow() sync/localStorage only, commitLater(): Promise, revert(): Promise} -> handle {commit(), undo(): Promise<boolean>, isDone()}; a 5000 ms timer calls commit()
function commitAllDeferredSyncChanges() // commitNow + markSyncDirty for every open handle, then commitLater + autoSync
```
- commit() runs once: commitNow, then markSyncDirty(k) for each key, then commitLater().then(autoSync).
- undo() returns false after commit.
- Register pagehide, and visibilitychange when it becomes hidden, to call commitAllDeferredSyncChanges(). Tombstones and the dirty flag are synchronous localStorage writes.

**bookmarks-store.js**: move every data function out of bookmarks.js, with the same names and behaviour:
- get/set and the cached variants, local links, collectFolderSubtreeIds, reorderScopedItems, normalizeScopedItems, getNextScopedOrderKey, repairBookmarkHierarchy, getAllBookmarksInFolder, fetchBookmarkFaviconOnSave, bmFaviconCb.
- Remove the currentFolderId and folderPath side effects from folder delete.
- Add setFoldersLocalOnly.

New functions:
- listLevel(parentId) returns {folders, bookmarks}, sorted.
- countFolderItems(id, folders, bookmarks).
- findBookmarksByUrl(url), matching on normalizeFaviconUrl.
- addBookmark({url,name,folderId,localUrl}) returns {id, handle}.
  - Write locally only, set the local link and start favicon capture now.
  - Commit marks dirty.
  - Revert removes it, calls addDeletedSyncTombstones('bookmarks',[id]), marks dirty, and clears the local link and favicon.
- addFolder({name,parentId}) returns {id, handle}. Same pattern, with the name capped at 30 characters.
- updateBookmark(id,{url,name,folderId,localUrl}): today's edit path (bookmarks-dropdown.js:219-259), including the folder move and normalizeScopedItems. It marks dirty at once and has no undo.
- softDeleteBookmark(id) returns a handle with .label = name.
  - Remove the bookmark locally only and keep a snapshot.
  - commitNow adds the tombstone.
  - commitLater re-filters the id if a merge brought it back, and clears the local link and favicon.
  - revert re-inserts the original with the same orderKey.
- softDeleteFolder(id): today's rules (subfolders are deleted, their bookmarks move to the parent). The handle has movedCount.
  - commitNow tombstones the subtree.
  - revert restores the folders, and each moved bookmark's original folderId, orderKey and updatedAt, but only if it still sits where the delete put it.
- Keep deleteBookmarkById and deleteFolderById until the cleanup stage.

**shortcuts-store.js**: move getShortcuts, setShortcuts, the local-only and local-link helpers and fetchShortcutFaviconOnSave out of shortcuts.js. Add:
- saveShortcut({id?,name,url,localUrl}), using today's logic (shortcuts.js ~371-422). It returns {id, created, handle}, with a handle only for a new shortcut (deferred add).
- softDeleteShortcut(id).

**theme-core.js**: move the themes array, the caches, download, preview and analyzeImage out of theme.js.
- analyzeImage uses a 64x40 canvas (section 1.5).
- pickGlass(canvas, brightness): if the top 15% band is 128 or brighter, return 'light'; otherwise brightness<128 ? 'dark' : 'light'.
- Store `glass` in the themeCache. Old entries fall back to brightness.
- resolveThemeImage(url) returns {dataUrl, brightness, glass}.
- persistThemeChoice(url): syncSet customBg, markSyncDirty('customBg'), autoSync.
- Theme names: see the section below.

**accounts-core.js**: move storage, normalize and scan out of mail.js. scanAccounts() returns {status:'ok'|'none'|'error', accounts}. Keep the merge that preserves the user's order.

**sync-runtime.js**: only these three changes.
1. Start of fbSaveAll, after the getSyncId check: `if (typeof commitAllDeferredSyncChanges === "function") commitAllDeferredSyncChanges();`
2. Call setSyncIcon("syncing") at the start of fbSaveAll.
3. In setSyncIcon(state), before the #sync-btn null check:
   - write localStorage._syncState = state;
   - on 'synced', also write localStorage._lastSyncedAt = Date.now();
   - dispatch window CustomEvent('syncstatechange',{detail:{state}}).

Check:
- node --check; all tests; sync-reset.test.js unchanged and passing.
- deferred-change.test.js asserts:
  - a soft delete leaves no tombstone and no dirty flag;
  - commit adds both, and re-filters an id that came back;
  - undo restores the same orderKey and order;
  - undo after commit is a no-op;
  - folder undo restores the subtree and the moved folderIds;
  - undo of an add writes a tombstone;
  - commitAll is called inside fbSaveAll;
  - the pagehide flush writes the tombstone synchronously.

## Contracts between pieces
- P2 exports openBookmarkPopup({mode:'root'|'folder'|'add'|'edit', id, trigger}), refreshBookmarkPopup() (a no-op when closed) and closeBookmarkPopup().
- Every bookmark favicon img carries data-bm-id, data-favicon-kind="bookmark" and data-bm-url.

## P1: bar, fit, folder menus, More, right-click menus (sections 5.1, 5.4-5.6)
Owns: tab/scripts/bookmarks-bar.js, bookmarks-bar-interactions.js, bookmarks-init.js, and new tab/styles/bar.css.

Chips:
- Chips are `<button type=button draggable=true>`, with text set through textContent.
- Folder chips: --fold glyph plus a chevron.
- Bookmark chips: max-width 202px.

Fit:
- Folders first, then as many bookmarks as fit. Folders also overflow into More if they don't fit.
- The rest go into an "N more" chip that opens gMenu aligned right.
- Recalculate on resize (debounced 100 ms) and after document.fonts.ready.

Breakpoints:
- 601 to 900: bookmarks show icons only, with title and aria-label; folders have no chevron.
- 600 and below: no chips; the bar shows the "Bookmarks" label.

Folder menu (gOpenSurface kind menu, 280 wide):
- Header: the folder name and an "Open all N" quiet button.
- Subfolders come first. A subfolder replaces the content and adds a back button that goes up one level.
- A fade at the bottom. "This folder is empty." when empty.

Right-click (gMenu, 240 wide, under the chip):
- Bookmark: Open in new tab, Edit (openBookmarkPopup({mode:'edit',id})), a separator, then Delete (armed, then softDeleteBookmark and the page toast "Deleted {name}" with Undo).
- Folder: "Open all N in new tabs".

Other states and behaviour:
- Empty bar: "Your bookmarks show up here." plus an "Add bookmark" quiet button that opens the popup in add mode.
- Drag: keep wireBarDragReorder and the reorder logic. The indicator is 3x24 in --ring; the lifted chip uses --g-solid and a small rotate.
- Remove the wheel scroll (bookmarks-init.js ~77), wireDropdownDragReorder and reorderLevel*.
- Retarget refreshAllFaviconsFromCache and refreshRenderedBookmarkIcons to img[data-favicon-kind="bookmark"][data-bm-id].
- On syncdataloaded and when a local link changes, call refreshBookmarkPopup().

Constraint: bookmarks-bar-interactions.js keeps no top-level DOM access. It must keep openBookmarkInNewTab, collectBookmarksInFolderSnapshot, openFolderBookmarksSnapshotInNewTabs and openFolderBookmarksInNewTabs with the same signatures (tab/tests/bookmark-open.test.js loads it in a vm).

## P2: bookmarks popup and shared views (sections 5.2, 5.3)
Owns: tab/glass/bookmark-views.js (new), tab/scripts/bookmarks-dropdown.js (rewrite), tab/styles/bookmarks.css (rewrite), and tab/scripts/bookmarks.js (remove leftover state).

API:
```js
createBookmarkBrowser(container,{host:'popup'|'panel',rootHeader,toastContainer,onOpen(bm,{newTab}),onAfterOpen(),onNavigate(state)}) // -> {showRoot(), showFolder(id), showAdd(prefill), showEdit(id), refresh(), getState()}
createBookmarkRow(bm, opts); createFolderRow(folder, count, opts)
createBookmarkForm(container,{mode,id,prefill,pickerDirection:'auto'|'down',onDone({id,folderId,handle}),onCancel})
```

Rows and actions:
- Header copy per section 5.2. Rows are 44px (48 on touch).
- On hover or focus-within, an action strip on --g-solid shows: Open in new tab, Edit, Delete.
- Folders: Open all in new tabs, Delete folder.
- On (hover: none), a "..." button opens gMenu with a sheet title.
- Delete is gArm variant 'pill', then an inline toast with Undo.

Form:
- A Bookmark/Folder switch. Fields: Link, Name ("Use name from link" fills the capitalised first label of the domain), Folder picker, Local link.
- Inline validation uses the section 5.8 copy and replaces alert() (bookmarks-dropdown.js ~209).
- The footer sits outside the scroll area. Saving shows a spinner and "Saving".
- In edit mode the footer has a two-click Delete.
- Opening the form clears any toast.
- Folder picker: a listbox on --g-solid. It opens downward unless there is no room. Keys: Enter or Space opens it, arrows move, Esc closes only the list.
- After an add: an "Added to {folder}" toast with Undo, then the popup shows that folder.

Reorder and opening:
- Row drag reorder within a level uses reorderScopedItems, through wireRowDragReorder.
- The popup uses gOpenSurface kind popup, 360 wide, under #bookmark-btn, and becomes a sheet at 600 and below.
- A row click goes through openSavedItemInCurrentTab, then closes the popup.

## P3: shortcut menu and dialog (sections 5.7, 5.8)
Owns: tab/scripts/shortcuts.js, tab/styles/modal.css (rewrite), and tab/styles/shortcuts.css (only .shortcut-menu* plus the Glass drag styling; the grid look stays).

Menu:
- The ⋮ button opens gMenu, 220 wide, beside the tile and top-aligned. It opens to the left when tileRect.right + 228 > innerWidth.
- At 600 and below it is an action sheet with the name and site.
- Items: Open in new tab, Edit, Delete. Delete arms, then softDeleteShortcut and a page toast with Undo.

Dialog:
- Scrim and dialog are siblings at z 90, opened with gOpenSurface kind dialog.
- Inline validation uses the four section 5.8 messages and replaces alert(). Focus goes to the first field with an error.
- "Use name from link" is always visible.
- Save goes through saveShortcut. A new shortcut shows an "Added {name}" toast with Undo.
- Esc or a scrim click closes it, and focus returns to the trigger.
- At 600 and below it is a full-height sheet, with Cancel and Save half width each.

Keep: drag reorder (including the Add tile drop), middle-click and Ctrl-click, the local link and the favicon fetch.

## P4: sync popup and sync button (sections 5.1, 5.9)
Owns: tab/scripts/sync-popup.js (new), tab/storage.js (remove the UI), tab/styles/sync.css (new).

Move updateSyncUI, showSyncBubble and renderSyncDropdown into sync-popup.js:
- showSyncBubble becomes a page toast with the same signature, because sync-auth.js:58 calls it.
- storage.js keeps only the storage functions and initSync().
- sync-popup.js calls updateSyncUI(getCurrentUser()) on load.

Sync button icon:
- States: cloud with an --ok-dot when synced, spinning while syncing, cloud-off when signed out, a red "!" on error.
- Driven by the syncstatechange event and localStorage._syncState.

Popup states (section 5.9), all built with textContent:
- "Last synced {gTimeAgo(_lastSyncedAt)}".
- Syncing: "Syncing" and "Sending your changes".
- Sync now: commitAllDeferredSyncChanges(), then fbSaveAll(), then read _syncState.
- Sign-in waiting: Cancel only resets the UI.
- Error: "Sign-in didn't finish. Try again."

## P5: Google accounts popup and account button (section 5.10)
Owns: tab/glass/accounts-view.js (new), tab/scripts/mail.js (rewrite as the controller), tab/styles/mail.css (rewrite).

renderAccountsView(container,{onClose}):
- Header buttons: Look again (spins) and Add account.
- Rows show the 7-service grid.
- Loading: a skeleton when nothing is stored, otherwise the stored list plus a spinner.
- Empty: "No Google accounts found". Error: "Couldn't check your accounts".
- A container query hides the service labels below 360px.
- Keep drag reorder.

#account-btn:
- Shows the first account's avatar at 26px (30 at 900 and below), falling back to a user icon.
- aria-label "Google accounts".
- Keep the once-per-session auto-scan.

## P6: backgrounds on the new tab (sections 1, 5.12)
Owns: tab/scripts/theme.js, tab/styles/theme.css (button styles).

- applyBrightnessClass also sets body.dataset.glass from cachedTheme.glass or the brightness; a failed load sets 'dark'.
- Remove renderThemeOptions and the old panel.
- In the syncdataloaded handler, await preloadCache() before applyTheme.
- Backgrounds button:
  - Cache windowId from chrome.windows.getCurrent at load.
  - On click, call chrome.storage.session.set({panelRequestedTab:'backgrounds'}) (not awaited) and chrome.sidePanel.open({windowId}) IN THE SAME TICK.
  - If that is missing or rejected, show the toast "Couldn't open the side panel. Try again."

## P7a: manifest, service worker and panel shell with the Backgrounds tab (section 7)
Owns: manifest.json, background/background.js, tab/favicon-page.js (one function), panel/index.html, panel/panel.css, panel/panel.js, panel/panel-backgrounds.js, and new tab/tests/panel-open.test.js.

background.js:
- Guarded `chrome.sidePanel.setPanelBehavior({openPanelOnActionClick:true}).catch(()=>{})`.
- Extract openSavedItemInExistingTab(tabId, request, sendResponse).
- Add a new ITEM_FAVICON_OPEN_IN_TAB branch. It is accepted only when:
  - !sender.tab;
  - sender.url starts with chrome.runtime.getURL('panel/');
  - typeof request.tabId === 'number'.
  It keeps the isSafeNavigationUrl check.

favicon-page.js:
- Add openSavedItemInTab(tabId, kind, itemId, url). Its fallback is chrome.tabs.update(tabId,{url}) after the safe-URL check, NEVER window.location.
- The panel must never call openSavedItemInCurrentTab.

Panel page:
- Loads tokens.css, glass.css, panel.css, and from ../tab/: runtime, sync.js, sync-auth.js, sync-merge.js, sync-runtime.js, storage.js, sync-defer.js, utils, the three favicon files, icons, glass-ui, the three stores and theme-core. No Firebase vendor files.
- Tabs: a segmented role=tablist with arrow keys.
  - The last tab is kept in chrome.storage.local.panelLastTab.
  - panelRequestedTab comes from storage.session (on load and through onChanged) and is then cleared.
- Backdrop: themeCache.dataUrl with blur(40px) saturate(1.3) plus the veil from section 7.7. data-glass comes from themeCache. Re-apply on onChanged for themeCache or customBg.
- Backgrounds tab (section 7.5):
  - A preview card and a grid of 2, 3 or 4 columns through container queries.
  - On pick: show "Loading" on the tile, then resolveThemeImage (writes themeCache), THEN persistThemeChoice.
  - Names go in the tile text and aria-labels.

Manifest:
```json
"version": "2.1.0",
"permissions": ["storage","favicon","webNavigation","identity","sidePanel"],
"action": { "default_title": "My Chrome Tab", "default_icon": { "16": "icons/icon16.png", "48": "icons/icon48.png" } },
"side_panel": { "default_path": "panel/index.html" },
"commands": { "_execute_action": { "suggested_key": { "default": "Alt+B" }, "description": "Open the side panel" } },
"content_security_policy": { "extension_pages": "style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data: blob:; font-src 'self'; object-src 'self'" }
```

panel-open.test.js: model it on createContext in favicon-rewrite.test.js. It covers:
- a panel sender with tabId gets tabs.update on that id;
- a sender with sender.tab is rejected;
- a non-panel URL is rejected;
- javascript: is rejected.

## P7b: panel Bookmarks and Accounts tabs
Owns: panel/panel-bookmarks.js, panel/panel-accounts.js, and the panel.css additions and script tags.

This-page card:
- Data comes from chrome.tabs.query({active:true,currentWindow:true}), refreshed on tabs.onActivated and tabs.onUpdated for the panel's windowId.
- Favicon from `/_favicon/?pageUrl=…&size=32`.
- Add: addBookmark at the root, then an "Added to Bookmarks" toast with Undo.
- Shows "Saved" when findBookmarksByUrl matches, and clicking it opens edit.
- No URL: the "Save a link" paste state.

Search and list:
- Search: <mark> nodes built from text segments (no innerHTML), with "In {folder}".
- The list uses createBookmarkBrowser(...,{host:'panel',rootHeader:false,onOpen}).
- A click calls openSavedItemInTab(activeTabId,...). Ctrl, middle-click or the action button calls openSavedItemInNewTab.
- Edit replaces the blocks, with the picker opening downward.
- The empty state follows section 7.4.

Accounts tab: renderAccountsView inside a card.

## Theme names (theme.js order)
1 Valley at dawn, 2 Misty forest, 3 Quiet ridge, 4 Tropical beach, 5 Far horizon, 6 Laptop glow, 7 Stars over peaks, 8 Earth at night, 9 Open valley, 10 City skyline, 11 Circuit board, 12 Ocean wave, 13 Soft light, 14 Green hills, 15 Mountain lake, 16 Lakeside cabin, 17 Evening peaks, 18 Snow ridge, 19 Night colours, 20 Still morning. (Check names 2, 3, 5, 9, 13, 14, 17, 18, 19 and 20 by eye.) Names must not contain & < >.

## Risks
- Nested backdrop-filter: the scrim and the dialog are siblings, and the toast is not nested in glass.
- Removing cdnjs means any leftover fa- class renders nothing.
- Zoom at 1920 and above: check that menus line up with their chips.
- Tests load files directly: bookmark-open (DOM-free interactions file), favicon-rewrite (sidePanel guarded), sync-reset (sync-runtime edits guarded with typeof).

## P3 addendum: shortcut features that must keep working exactly as today
1. Opening a tile:
   - Click opens it in the current tab through openSavedItemInCurrentTab.
   - Ctrl/Cmd-click opens a new tab through openSavedItemInNewTab.
   - Middle-click opens a new tab through auxclick. Keep the mousedown preventDefault for button 1.
   - All of these use getResolvedItemUrl(shortcut, localLinks).
2. Local link override:
   - The dialog keeps calling primeLocalUrlInput, syncLocalUrlInputWithRemote, updateLocalUrlInputManualState and normalizeLocalOverrideUrl.
   - It is stored with setShortcutLocalLink and never synced.
3. Drag reorder:
   - computeDropZone thresholds stay at 25% and 75%.
   - A swap uses swapSyncOrderItems. Before and after use moveSyncOrderItem with today's insertAt.
   - Then call assignSyncPositions, setShortcuts, renderShortcuts and refreshShortcutFavicons.
   - Dropping on the Add tile moves the shortcut to the end.
   - The _dragCounter and dragend cleanup stay unchanged.
4. ⋮ menu:
   - Use gMenu (aria-haspopup="menu" and aria-expanded).
   - Open in new tab.
   - Edit uses today's priming, including the local link.
   - Delete uses gArm variant 'item'. Confirming calls softDeleteShortcut and shows the toast "Deleted {name}" with Undo, which puts the tile back in the same place.
   - Opening the menu, starting a drag, or Esc disarms.
   - Remove the document click listener and closeAllMenus.
5. Adding a new shortcut shows the "Added {name}" toast with Undo. Editing marks dirty at once.

Glass drag CSS (shortcuts.css, drag rules only):
- .shortcut-item.dragging: background var(--g-solid); radius var(--r-row); box-shadow var(--g-shadow); transform translateY(-2px) rotate(-2deg); opacity .92.
- .drag-insert-before::before and .drag-insert-after::after: 3px wide, 24px tall, centred on the icon, var(--ring), radius 2px.
- .drag-over: background var(--sel), with box-shadow inset 0 0 0 1px var(--line).
- With reduced motion, no rotate.

Click-check: click, Ctrl-click and middle-click; the local link; drag to the left quarter, right quarter and middle; drop on the Add tile; ⋮ Open, ⋮ Edit (favicon refreshes); delete arm, disarm, confirm and Undo; the menu in the last column opens to the left; the 375 sheet; every validation message; Esc and scrim close.
