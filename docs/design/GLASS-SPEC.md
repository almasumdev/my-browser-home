# Glass: build spec for My Chrome Tab

Repo: `h:\chrome_ext\my-browser-home` (Manifest V3, vanilla JS and CSS, no build step).
Mockups: canvas pages "Glass: screen sizes", "Glass: components", "Glass: side panel" (files `G-*.dc.html`).
Live references: `G-1440` (new tab, every control works), `G-Panel-website` and `G-Panel-newtab` (side panel).

Scope. The main page (clock, Google search, shortcut grid, full-screen photo) stays exactly as it is today. Only these get the glass look: the bookmarks bar, the bookmarks popup, folder menus, the More menu, right-click menus, the shortcut menu, the shortcut dialog, the sync popup, the Google accounts popup, toasts, and the new side panel.

---

## 1. How the glass is picked (light or dark)

`theme.js` already measures every photo with `analyzeImage()` and calls `applyBrightnessClass(brightness)`.

1. In `applyBrightnessClass`, also set `document.body.dataset.glass = brightness < 128 ? 'dark' : 'light'`.
2. Before any photo is measured, and when the photo fails to load, leave `data-glass="dark"` (set it in `tab/index.html` on `<body>`). The fallback page background is dark navy, so dark glass is right there.
3. Every glass colour is a CSS custom property, so the bar, popups, menus, dialog and toasts all switch together with no JS beyond step 1.
4. Optional, better: sample only the top 15 percent of the photo for the bar (it sits there). If that band is 128 or above, use light glass even if the whole photo is darker. Keep it behind one function `pickGlass(img)` so it is easy to change.
5. Performance: `analyzeImage` draws the photo at full size. Draw it into a 64 x 40 canvas instead. The result is the same within 1 or 2 points and it is far cheaper.

Measured for the mockups: lake photo 146 (light glass), sea photo 114 (dark glass).

Contrast, worst case (light glass over a dark blurred area at 40 of 255; dark glass over a bright blurred area at 220 of 255):

| Token | Light glass | Dark glass |
|---|---|---|
| Main text `--t1` | #0e1420, 10.2:1 | #ffffff, 6.7:1 |
| Second text `--t2` | #364152, 5.7:1 | #d6dde8, 4.9:1 |
| Error text `--d-t` | #8e1616, 5.1:1 | #ffd2cc, 4.9:1 |
| Success text `--ok` | #0b4f23, 5.4:1 | #8ff0b0, 4.9:1 |
| White on danger fill | on #c8232f, 5.6:1 | on #d92d3a, 4.8:1 |
| Focus ring `--ring` (non-text, 3:1) | #1a4fd6, 3.7:1 | #a8d8ff, passes |

---

## 2. tokens.css (paste as `tab/styles/tokens.css`, load it first)

```css
/* Glass tokens. body[data-glass] is set by theme.js (applyBrightnessClass). */
:root {
  --font: Inter, "Segoe UI", system-ui, sans-serif;

  /* radii */
  --r-chip: 10px;      /* bar chips, menu items, icon buttons */
  --r-row: 12px;       /* list rows, fields, buttons */
  --r-bar: 16px;       /* bar on desktop (18px at 900 and below) */
  --r-menu: 16px;
  --r-pop: 20px;
  --r-dialog: 24px;    /* dialog and bottom sheets */
  --r-toast: 14px;

  /* spacing (4px grid) */
  --s-1: 4px; --s-2: 8px; --s-3: 12px; --s-4: 16px; --s-5: 20px; --s-6: 24px;

  /* sizes */
  --bar-h: 48px;
  --bar-inset: 12px;
  --hit: 36px;
  --row-h: 44px;
  --menu-item-h: 36px;
  --pop-w: 360px;
  --menu-w: 280px;
  --dialog-w: 440px;
  --pop-top: calc(var(--bar-inset) + var(--bar-h) + 8px);

  /* motion */
  --ease-out: cubic-bezier(.2, .8, .2, 1);
  --t-pop: .18s;
  --t-menu: .16s;
  --t-sheet: .28s;
  --t-toast: .2s;
  --t-hover: .12s;
  --arm-ms: 3000;      /* two-click delete window */
  --undo-ms: 5000;     /* undo toast */
}

@media (max-width: 900px) {
  :root { --bar-h: 56px; --bar-inset: 8px; --hit: 44px; --row-h: 48px; --menu-item-h: 44px; --pop-w: 400px; --r-bar: 18px; }
}

/* Dark glass: dark photos, no photo, photo failed */
body, body[data-glass="dark"] {
  --g-tint: rgba(17, 23, 35, .58);
  --g-sheen: linear-gradient(180deg, rgba(255,255,255,.07), rgba(255,255,255,0) 44%);
  --g-filter: blur(28px) saturate(170%) brightness(.72);
  --g-border: rgba(255, 255, 255, .14);
  --g-hi: inset 0 1px 0 rgba(255, 255, 255, .16);
  --g-shadow: 0 1px 2px rgba(0,0,0,.18), 0 12px 28px -8px rgba(0,0,0,.34), 0 32px 72px -24px rgba(0,0,0,.5);
  --g-solid: #2a303c;          /* opaque surface for anything layered inside glass */
  --t1: #ffffff;
  --t2: #d6dde8;
  --hover: rgba(255, 255, 255, .10);
  --press: rgba(255, 255, 255, .16);
  --sel: rgba(255, 255, 255, .14);
  --line: rgba(255, 255, 255, .12);
  --field: rgba(0, 0, 0, .22);
  --field-bd: rgba(255, 255, 255, .2);
  --ring: #a8d8ff;
  --ring-wash: rgba(140, 200, 255, .28);
  --p-bg: #ffffff; --p-fg: #0e1420; --p-hover: #e6ecf4;           /* primary button */
  --q-bg: rgba(255, 255, 255, .12); --q-bd: rgba(255, 255, 255, .16); /* quiet button */
  --d-bg: #d92d3a; --d-fg: #ffffff; --d-t: #ffd2cc;
  --d-wash: rgba(217, 45, 58, .24); --d-bd: rgba(255, 150, 140, .42);
  --ok: #8ff0b0; --ok-dot: #4ade80;
  --fold: #ffd27a;              /* folder glyph */
  --scrim: rgba(5, 8, 14, .42);
  --skel: rgba(255, 255, 255, .10); --skel-hi: rgba(255, 255, 255, .22);
  --mark: rgba(255, 214, 102, .38);  /* search highlight */
}

/* Light glass: bright photos (brightness 128 and up) */
body[data-glass="light"] {
  --g-tint: rgba(247, 249, 252, .72);
  --g-sheen: linear-gradient(180deg, rgba(255,255,255,.45), rgba(255,255,255,0) 44%);
  --g-filter: blur(28px) saturate(150%) brightness(1.2);
  --g-border: rgba(255, 255, 255, .75);
  --g-hi: inset 0 1px 0 rgba(255, 255, 255, .9), 0 0 0 .5px rgba(15, 23, 42, .14);
  --g-shadow: 0 1px 2px rgba(15,23,42,.08), 0 12px 28px -8px rgba(15,23,42,.2), 0 32px 72px -24px rgba(15,23,42,.32);
  --g-solid: #ffffff;
  --t1: #0e1420;
  --t2: #364152;
  --hover: rgba(15, 23, 42, .06);
  --press: rgba(15, 23, 42, .10);
  --sel: rgba(15, 23, 42, .08);
  --line: rgba(15, 23, 42, .10);
  --field: rgba(255, 255, 255, .62);
  --field-bd: rgba(15, 23, 42, .18);
  --ring: #1a4fd6;
  --ring-wash: rgba(26, 79, 214, .18);
  --p-bg: #0e1420; --p-fg: #ffffff; --p-hover: #283347;
  --q-bg: rgba(255, 255, 255, .62); --q-bd: rgba(15, 23, 42, .12);
  --d-bg: #c8232f; --d-fg: #ffffff; --d-t: #8e1616;
  --d-wash: rgba(200, 35, 47, .12); --d-bd: rgba(200, 35, 47, .38);
  --ok: #0b4f23; --ok-dot: #16a34a;
  --fold: #8a5800;
  --scrim: rgba(15, 23, 42, .24);
  --skel: rgba(15, 23, 42, .07); --skel-hi: rgba(15, 23, 42, .14);
  --mark: rgba(250, 204, 21, .45);
}

/* One class for every glass surface */
.glass {
  background: var(--g-sheen), var(--g-tint);
  -webkit-backdrop-filter: var(--g-filter);
  backdrop-filter: var(--g-filter);
  border: 1px solid var(--g-border);
  box-shadow: var(--g-hi), var(--g-shadow);
  color: var(--t1);
  font-family: var(--font);
}
@supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))) {
  body[data-glass="dark"] .glass, body:not([data-glass]) .glass { background: #1b2230; }
  body[data-glass="light"] .glass { background: #f4f6fa; }
}

/* Shared states */
.g-hover { transition: background-color var(--t-hover); }
.g-hover:hover { background-color: var(--hover); }
.g-hover:active { background-color: var(--press); }
.g-focus:focus-visible { outline: 2px solid var(--ring); outline-offset: 2px; }
.g-field:focus { border-color: var(--ring); box-shadow: 0 0 0 3px var(--ring-wash); outline: none; }

@keyframes g-pop { from { opacity: 0; transform: translateY(-6px) scale(.98); } to { opacity: 1; transform: none; } }
@keyframes g-up { from { transform: translateY(100%); } to { transform: none; } }
@keyframes g-fade { from { opacity: 0; } to { opacity: 1; } }
@keyframes g-drain { from { transform: scaleX(1); } to { transform: scaleX(0); } }
@keyframes g-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) {
  .glass, .glass * { animation-duration: .01ms !important; transition-duration: .01ms !important; }
}
```

Rules that matter:
- Never nest one `backdrop-filter` inside another. The popups, menus and dialog must be siblings of the bar in the DOM, not children of it (a filtered parent becomes the backdrop root and the child blurs nothing). Mount them in one `#glass-layer` div at the end of `<body>`.
- Anything layered inside a glass surface (folder picker list, row action strip, a toast inside a popup) uses `background: var(--g-solid)`, never a second glass.
- Fonts: the CSP blocks Google Fonts. Bundle Inter 400, 500, 600 and 700 as woff2 in the existing root `fonts/` folder (next to the Digital-7 files) with `@font-face` and `font-display: swap`.

---

## 3. Type scale (Inter)

| Use | Weight, size/line | Colour |
|---|---|---|
| Dialog title | 600, 18/24, letter-spacing -0.015em | t1 |
| Popup title | 600, 16/22, -0.01em | t1 |
| Row name, menu item | 500, 14/20 | t1 |
| Body, field text | 400, 14/20 | t1 |
| Subtitle, row second line | 400, 13/18 (12.5/16 in rows) | t2 |
| Section label ("Folders") | 600, 12/16, +0.02em, sentence case | t2 |
| Field label | 600, 13/18 | t1 |
| Hint and error | 400 or 500, 12.5/18 | t2 or d-t |
| Bar chip | 500, 13/18 | t1 |
| Buttons | 600, 14/20 (13 in small buttons) | by kind |

Main page text (clock, date, search, shortcut names) keeps the app's current fonts and sizes.

---

## 4. Breakpoints

| Window | Bar | Popups | Notes |
|---|---|---|---|
| Wider than 900 | 48px tall, 12px from edges, 36px targets, folders and bookmarks with labels, "N more" at the end | 360 wide, 8px under the bar | |
| 1920 x 1000 and up | UI zoom 1.1 | same | `.container` already zooms 1.15 |
| 2400 x 1300 and up | UI zoom 1.25 | same | `.container` already zooms 1.35 |
| 601 to 900 | 56px, 8px from edges, 44px targets, bookmarks icon-only, folder chips without chevron | 400 wide | rows 48px, menu items 44px |
| 600 and below | Bookmarks button with label, then sync and account only | Bottom sheets (radius 24 on top, grabber, 88px gap at top). Dialog becomes a full-height sheet | 44px targets |

Height: every popup and menu has `max-height: min(640px, 100vh - var(--pop-top) - var(--bar-inset))` and scrolls inside. Footers (Save, Cancel) stay outside the scroll area so they are always visible.

Page offset: change `body { padding-top }` to `calc(72px + 12vh)` so the clock clears the floating bar at every size.

---

## 5. Components

Every popup below is one `.glass` element in `#glass-layer`. Shared behaviour:
- Open: `g-pop` animation, `--t-pop`. Close: no animation.
- Only one popup or menu open at a time. Opening one closes the other.
- Esc closes and returns focus to the button that opened it.
- Click outside closes. Use one transparent catcher div under the popup layer (z-index below the bar but above the page), not a document listener per popup.
- On open, focus the first interactive item. Tab cycles inside. Arrow keys move inside menus.
- Clamp to the window: never closer than 12px (8px at 900 and below) to any edge. If a menu would cross the right edge, align its right edge to the trigger instead.

### 5.1 Bookmarks bar
- Anatomy: [Bookmarks icon button] | [folder chips] | [bookmark chips] [N more] | [sync button] [account button]. Dividers: 1 x 20px, `--line`.
- Container: `.glass`, radius `--r-bar`, height `--bar-h`, `position: fixed; left/right/top: var(--bar-inset)`, padding 0 6px, gap 2px, z-index 40.
- Folder chip: height `--hit`, padding 0 8px, gap 6px, radius 10, folder glyph 18px in `--fold`, chevron 14px in t2. Hover `--hover`. Open state `--sel` plus `inset 0 0 0 1px var(--line)`.
- Bookmark chip: favicon 16, name, max-width 202px, ellipsis. Right-click opens the bookmark menu. Middle-click opens in a new tab (keep current behaviour).
- Fit: measure chips, show all folders first, then as many bookmarks as fit, then "N more". Recalculate on resize (debounced 100ms).
- Sync button icon: cloud with a 9px dot (`--ok-dot`) when up to date, spinning arrows while syncing, crossed cloud when off, red "!" badge on error. Its aria-label states the status ("Sync is on, up to date").
- Account button: one 26px avatar (30px at 900 and below). No stacked avatars.
- Empty bar: "Your bookmarks show up here." plus an "Add bookmark" quiet button.
- Drag to reorder: keep current logic. Show a 3 x 24px `--ring` insertion line and lift the dragged chip (`--g-solid`, small rotate).

### 5.2 Bookmarks popup (`bookmarks-dropdown.js`)
- 360 wide, radius 20, left-aligned under the Bookmarks button.
- Header (min 60px): back button 36 (only inside a folder or form), title 16/22, subtitle 13/18 ("4 folders and 11 bookmarks", "Goes into Reading", "Changes sync to all your computers"). Right side: "Open all N" quiet button (inside a folder with bookmarks) and a + button (`--q-bg`, 36px).
- List: sections "Folders" and "Bookmarks" at root, plain list inside a folder. 16px left content inset for everything (title, sections, rows).
- Row: 44px (48 touch), radius 12, icon 20 slot (favicon 18 or folder glyph 20), name 14/20 with ellipsis, folders show count and chevron in t2.
- Row actions (desktop): on hover or focus-within, a small strip on `--g-solid` appears at the right with Open in new tab, Edit, Delete (28px buttons, 16px icons). Folders get Open all in new tabs and Delete folder. Touch: a 44px "..." button opens an action sheet.
- Two-click delete: first click arms. The row turns `--d-wash` with a `--d-bd` inset border and a red pill "Click again to delete" with a 2px bar that drains over 3 seconds. Second click deletes. After 3 seconds it disarms. Moving to another row disarms.
- After delete: toast inside the popup ("Deleted Hacker News", Undo, dismiss), on `--g-solid`, 8px from the popup edges, drains over 5 seconds.
- Add (+): form with a Bookmark or Folder switch.
  - Bookmark fields in this order: Link, Name (label row has "Use name from link"), Folder picker, Local link (optional).
  - Folder: Folder name, max 30 characters.
  - Edit uses the same form plus Delete on the left of the footer (same two-click rule).
- Footer: border-top `--line`, padding 12, [Delete] [space] [Cancel] [Save / Add bookmark / Create folder]. Saving state: spinner plus "Saving", disabled.
- After add: toast "Added to Tools" with Undo, then the popup shows the folder it went into.
- Opening a form clears any toast in the popup.

### 5.3 Folder picker
- Looks like a field (40px, radius 12, `--field`), folder glyph, current folder name, chevron.
- Opens a listbox on `--g-solid` (radius 12, padding 4, options 36px, nested folders indented 22px, check on the selected one).
- Opens downward if there is room inside the scroll area, otherwise upward. Never let it be clipped by the footer.
- Keyboard: Enter or Space opens, arrows move, Enter picks, Esc closes the list only.
- Options: No folder, then every folder in tree order.

### 5.4 Folder menu (click a folder chip)
- 280 wide, radius 16, padding 6, left edge on the chip (clamped).
- Header row: folder name (600 14/20) and "Open all N" quiet button. Separator.
- Items 36px: subfolders first (glyph plus chevron, opening replaces the menu content and shows a back button), then bookmarks.
- Long folders cap at the window height and fade the last 28px with a mask, scrolling inside.
- Empty folder: "This folder is empty."

### 5.5 More menu
- 280 wide, right edge aligned to the "N more" chip. Same items as the folder menu, no header.

### 5.6 Bookmark menu (right-click a bookmark chip) and folder menu (right-click a folder chip)
- 240 wide, opens under the chip. Bookmark: Open in new tab, Edit, separator, Delete. Folder: "Open all N in new tabs".
- Delete armed: the item turns solid `--d-bg` with white text "Click again to delete" and the drain bar. Delete shows a page toast with Undo.
- Edit opens the bookmarks popup in edit mode for that bookmark.

### 5.7 Shortcut menu (the dots on a shortcut tile)
- 220 wide, opens beside the tile (to the right, or to the left for the last two columns), top aligned with the tile, z-index above the outside-click catcher.
- Items: Open in new tab, Edit, separator, Delete (two-click, page toast with Undo).
- At 600 and below: an action sheet with the shortcut name and site at the top.

### 5.8 Shortcut dialog (`shortcuts.js`, `modal.css`)
- 440 wide, radius 24, centred, `max-height: calc(100% - 48px)`, body scrolls, footer fixed. Scrim `--scrim` with `backdrop-filter: blur(2px)`. z-index 90.
- Header: title 18/24 ("Add shortcut" or "Edit shortcut"), close button 36.
- Fields: Link (hint "Synced to all your computers"), Name (label row has "Use name from link", which fills the name from the domain, capitalised), Local link (optional, hint "Opens instead of the link on this computer only").
- Validation on Save, shown inline under each field, replacing today's `alert()`:
  - Empty link: "Add a link, like https://example.com."
  - No http or https: "Start the link with https:// so it opens."
  - Empty name: "Add a name, or press Use name from link."
  - Local link with an unsupported scheme: "This link type isn't supported. Use a link that starts with http or https."
  - Typing in a field clears its error. Focus moves to the first field with an error.
- Esc and the scrim close it. Focus returns to the tile or the Add shortcut button.
- At 600 and below it is a full-height sheet with Cancel and Save each taking half the footer.

### 5.9 Sync popup (`tab/storage.js` renderSyncDropdown)
- 360 wide, right-aligned under the sync button.
- Signed in: avatar 40, email, "Signed in with Google"; status block (radius 12, `--sel`): "Up to date / Last synced 2 minutes ago", "Syncing / Sending 3 changes" with a sliding 2px progress line, "Synced just now", or error "Couldn't sync / Your changes are safe on this computer. Try again in a moment." (`--d-wash`). Primary "Sync now" (or "Try again"), full width. Separator. Rows: Switch account, Sign out.
- Signed out: cloud icon in a 48 circle, "Sync is off", "Sign in to keep your shortcuts, bookmarks and background the same on every computer.", primary "Sign in with Google". While waiting: disabled "Waiting for Google", "Finish signing in the window that opened.", Cancel. Sign-in error: inline alert "Sign-in didn't finish. Try again."

### 5.10 Google accounts popup (`mail.js`)
- 360 wide, right-aligned. Header buttons: Look again (refresh, spins while checking) and Add account (link).
- Each account: avatar 36, name, email (ellipsis), then a 7-column grid of services (Gmail, Drive, Meet, Docs, Sheets, Gemini, Cloud), 34px tiles with labels 11.5/14. Below 360 wide (side panel at 320) hide the labels and keep tooltips.
- Separator between accounts. Drag handle shows on hover for reorder (keep current drag logic).
- Loading: status line with spinner, then two skeleton accounts (`--skel`, shimmer).
- None found: "No Google accounts found", "Sign in to Google in this browser, then come back and press Look again.", buttons Sign in to Google, Look again.
- Error: "Couldn't check your accounts", "Google didn't answer. Check your connection, then try again.", Try again.

### 5.11 Toasts
- Page toast: centred at the bottom, 24px up, 380 wide, `.glass`, radius 14, min-height 48, icon (check in `--ok` or trash in t2), text with ellipsis, Undo quiet button, dismiss button, 2px drain bar over 5 seconds.
- Popup toast: same content on `--g-solid`, inside the popup or side panel, 8 to 12px from its edges.
- Do not center with `transform` (the pop animation resets it). Use `left: calc(50% - 190px)` or a flex wrapper.
- Use `role="status"`. Only one toast at a time; a new one replaces the old.

### 5.12 Backgrounds button
- Bottom-right of the new tab, 40px circle (44 at 900 and below), `.glass`, settings (gear) icon. Opens the side panel on Backgrounds. Title "Settings (opens the side panel)".

---

## 6. Undo and delete timing

- Arm: 3000ms. Show the drain bar (`g-drain` linear 3s, transform-origin left). Esc, moving away, or opening anything else disarms.
- Undo: 5000ms. Keep the deleted item and its index in memory. Undo puts it back at the same index and re-saves.
- Sync: do not push the delete to Firestore until the undo window ends (queue it), or push it and push a restore on Undo. The first is simpler and avoids tombstone churn. Same for "add" with Undo.
- Deleting a folder deletes its children; Undo restores the folder and all children.

---

## 7. Side panel (new)

Manifest changes:
```json
"permissions": ["storage", "favicon", "webNavigation", "identity", "sidePanel"],
"action": { "default_title": "My Chrome Tab" },
"side_panel": { "default_path": "panel/index.html" },
"commands": {
  "_execute_action": { "suggested_key": { "default": "Alt+B" }, "description": "Open the side panel" }
}
```
In `background/background.js`: `chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })`.

The current page for one-click Add: `chrome.tabs.query({ active: true, currentWindow: true })`. The extension already has `<all_urls>` host access, which exposes the tab's url and title without the `tabs` permission, so no new install warning is needed. When the url is missing (chrome:// pages, or the user limited site access), show the "Save a link" state: a paste field, Add, and the hint "To add the page you are on with one click, allow tab access in the extension settings."

Layout (any width 320 to 600):
1. Tabs: Bookmarks, Backgrounds, Accounts (segmented, 36px, selected on `--g-solid`). Below 360 wide use 12.5px labels.
2. Bookmarks tab: this-page card (favicon, page title, host, Add or "Saved" which opens edit), search field (pill, 40px), list card (same rows, sections, hover actions, two-click delete and folder navigation as the popup). Edit replaces the three blocks with one form card (same form as 5.2, picker opens downward).
3. Search: filters all bookmarks as you type, highlights the match with `--mark`, second line "In Reading". No results: "Nothing matches" and "Try a shorter word, or search by the site address."
4. Empty: "No bookmarks yet", "Press Add above to save the page you are on. Press Alt+B to open this panel on any page.", New folder.
5. Backgrounds tab: preview card of the current photo with an "In use" pill and its name, then a grid of themes (2 columns below 380, 3 below 560, 4 above), 16:10 tiles with the name on a dark gradient. Picking a tile shows "Loading" on it, then sets it as the background, moves the check and switches the glass if the brightness class changes.
6. Accounts tab: the accounts content from 5.10 in one card.
7. Backdrop: the panel is its own page, so draw the current background photo (load it the same way the new tab does) full-bleed with `filter: blur(40px) saturate(1.3)` and a veil (light `rgba(244,247,251,.42)`, dark `rgba(8,12,20,.38)`). Cards use `.glass`. The panel reads the same brightness value from storage to set `data-glass`.
8. Toasts sit 12px from the panel edges on `--g-solid`.

Theme names: `theme.js` labels themes "Theme 1" to "Theme 20". Add a short human name to each theme entry (for example "Valley at dawn") for the panel and aria-labels.

---

## 8. Files a coder touches

New:
- `tab/styles/tokens.css` (section 2)
- `fonts/inter-*.woff2` plus `@font-face` in tokens.css
- `panel/index.html`, `panel/panel.css`, `panel/panel.js` (side panel)

Changed:
- `manifest.json` (action, side panel, sidePanel permission, Alt+B command)
- `background/background.js` (setPanelBehavior)
- `tab/index.html` (`data-glass="dark"` on body, tokens.css first, `#glass-layer` and catcher at the end of body)
- `tab/scripts/theme.js` (`data-glass` in applyBrightnessClass, smaller analyze canvas, theme names, Backgrounds button opens the panel)
- `tab/styles/base.css` (body padding-top)
- `tab/styles/bookmarks.css`, `tab/scripts/bookmarks-bar.js`, `bookmarks-bar-interactions.js`, `bookmarks-dropdown.js` (bar, chips, fit and More, folder and context menus, popup, form, picker, two-click delete, undo)
- `tab/styles/modal.css`, `tab/scripts/shortcuts.js` (dialog, inline errors instead of alerts, shortcut menu, undo)
- `tab/styles/mail.css`, `tab/scripts/mail.js` (accounts popup states)
- `tab/storage.js` renderSyncDropdown and the sync bubble (sync popup states, status icon)
- `tab/styles/layout.css` (breakpoints from section 4)

Not touched: clock, search, shortcut grid layout and the photo itself.

---

## 9. Done when

1. Both glass variants pass the contrast table on the lake and sea photos and on the fallback page.
2. At 1366 x 650 every popup fits and scrolls inside; Save is always visible.
3. At 375 x 812 the bar shows three controls and every popup is a sheet.
4. Every popup and menu: Esc closes, outside click closes, focus returns to the trigger, Tab stays inside.
5. Delete is two clicks within 3 seconds everywhere, and Undo works for 5 seconds after every delete and add.
6. No nested backdrop-filter anywhere (check in DevTools Layers).
