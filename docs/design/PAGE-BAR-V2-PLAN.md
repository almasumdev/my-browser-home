# Page bar v2: home-bar look, accounts button (A), one-click save with edit bubble (B)

Owner requests:
- A) The on-page bar looks like the new tab bar (flush top, full width, square corners, bottom hairline, same chips) and gets the Google accounts button at the right (popup with each signed-in account and Gmail, Drive, Meet, Docs, Sheets, Gemini, Cloud). Plain click opens a service in the current tab, middle or Ctrl click a new tab.
- B) The bookmark button on the right saves the current page instantly and shows a Chrome-style "Bookmark added" bubble (Name, Folder, Remove, Done). It no longer opens the side panel. Saved page: filled icon, click opens the same bubble.

## Approach
- A: restyle the page bar to match `#bookmark-bar` (flush top, 48px, square corners, bottom hairline, 36px chips, divider drawn on the items box). Right group: Save, Accounts, "...". The accounts popup is a new surface type in the existing menu controller (`content/page-bar-menu.js`), so outside click, Esc, key guard and keep-open work. The service worker (SW) sends account data only when the popup opens and opens services from (index, service key, list rev).
- B: the SW saves from `sender.url` and `sender.tab.title`, duplicates found by URL inside a write queue. The content script only sends `{id, name?, folderId?}`.
- Sync problem: dirty flags and tombstones live in `localStorage` (`tab/sync.js:32-44`, `:98-122`), which the SW cannot reach, and `applyRemoteDocData` replaces local bookmarks with remote when `bookmarks` is not dirty (`tab/sync.js:311-313`). So an SW-written bookmark without a dirty flag would be wiped by the next snapshot. Fix: a sync outbox in `chrome.storage.local`. The SW writes bookmarks + outbox in one `set()`. Pages apply the outbox to localStorage (tombstones + `markSyncDirty`) at `initSync`, before every merge and when the outbox key changes, then `autoSync()`. The SW only writes the outbox, pages only write the ack key.
- Rejected: offscreen document (new permission, Firebase in a hidden page); messaging an open extension page (often none open).

## Piece 1: store helpers and sync outbox (no UI)

`tab/bookmarks-store.js`: extract pure helpers, no behaviour change.
- `matchBookmarksByUrl(list, url)`: loop body of `findBookmarksByUrl` (~:331); `findBookmarksByUrl` calls it.
- `createBookmarkRecord(all, {name, url, folderId}, now)`: returns the `created` object from `addBookmark` (~:363-369); `addBookmark` keeps validation and calls it.
- `applyBookmarkEdit(all, id, {name?, url?, folderId?}, now)`: ~:461-492 on the array in place, returns item or null; `updateBookmark` calls it.
- `removeBookmarkFromList(all, id, now)`: returns `{removed, index, scope}` or null (splice + `normalizeScopedItems`); `softDeleteBookmark` uses it.

New `tab/sync-outbox.js` (header: "Loaded by pages and the service worker. No work at load time."):
- `SYNC_OUTBOX_KEY = "_syncOutboxV1"`, `SYNC_OUTBOX_ACK_KEY = "_syncOutboxAckV1"`.
- Shape `{seq, keys:{bookmarks: at}, tombstones:{bookmarks:{id: at}}}`. Collections limited to shortcuts, bookmarks, bookmarkFolders. Ids strings <= 100 chars, at most 5000 per collection (oldest dropped).
- `syncOutboxAdd(outbox, ack, change, now)` pure; `change` = `{keys:[...], tombstones:{coll:[ids]}}`. If outbox missing or `outbox.seq <= ack`, start fresh with `seq = max(outbox.seq||0, ack||0) + 1`; else merge and `seq + 1`.
- `syncOutboxPending(outbox, ack)` pure: cleaned copy, or null when nothing new or bad shape.
- `drainSyncOutbox()` pages only (resolves false when `typeof localStorage === "undefined"`), one promise while running: read both keys; per tombstone `addDeletedSyncTombstones(coll, [id], at)`; per key `markSyncDirty(key)`; write `{[ACK]: seq}`; resolve true.

Hook up:
- Load `sync-outbox.js` right after `sync.js` in `tab/index.html` and `panel/index.html`, before `storage.js` (which calls `initSync()` on load). Grep for other pages loading `storage.js`.
- `tab/sync-runtime.js`: in `initSync` `await drainSyncOutbox()` (typeof guard + try/catch) before `syncInitialized = true`; in the `storage.onChanged` listener (~:378), before the `hasSyncUiRefresh` early return, if `changes[SYNC_OUTBOX_KEY]` then `drainSyncOutbox().then(d => d && autoSync())`; same guarded await at top of `buildSyncMergeState`.
- `tab/sync.js`: same guarded await at top of `applyRemoteDocData`.
- `background/background.js`: add `'../tab/sync-outbox.js'` to `importScripts` after `bookmarks-store.js`.

Tests: new `tab/tests/sync-outbox.test.js` (merge bumps seq; ack makes next add fresh; caps; bad shapes dropped; drain writes tombstones (max at) and dirty map into a localStorage mock then the ack; second drain with same seq does nothing) + cases for the four helpers. `deferred-change.test.js` and `sync-reset.test.js` must still pass unchanged.

## Piece 2: service worker (needs 1)

New `tab/accounts-services.js` (pure): move `ACV_ADD_ACCOUNT_URL`, `ACV_SERVICE_ICON_OVERRIDES`, `ACV_SERVICES`, `acvInitials` out of `tab/glass/accounts-view.js`, and `MAIL_STORAGE_KEY` out of `tab/accounts-core.js`. Add `acvServiceUrl(email, svc)` = `"https://accounts.google.com/AccountChooser?Email=" + encodeURIComponent(email) + "&continue=" + svc.targetUrl`; `acvServiceLink` uses it. Load before `accounts-core.js` in both HTML files, in SW `importScripts`, and in `accounts-signed-out.test.js`.

`content/page-bar-core.js`:
- New request types added to `PAGE_BAR_REQUEST_TYPES`: `PAGE_BAR_GET_PAGE`, `PAGE_BAR_SAVE_PAGE`, `PAGE_BAR_UPDATE_SAVED`, `PAGE_BAR_REMOVE_SAVED`, `PAGE_BAR_GET_ACCOUNTS`, `PAGE_BAR_OPEN_ACCOUNT`. SW-to-tab: `PAGE_BAR_PAGE_CHANGED`.
- `PAGE_BAR_MAX_SAVE_URL = 4096`, `PAGE_BAR_LAST_FOLDER_KEY = "pageBarLastFolderV1"`.
- `pbCleanName(v)`: strip `[\u0000-\u001F\u007F-\u009F‪-‮⁦-⁩]`, collapse whitespace, trim, cut to 300.
- `pbFolderPickList(folders)`: `[{id:null,name:"Bookmarks",depth:0}, ...]` depth-first in sibling order, loop-safe, depth cap 8.

`background/page-bar.js`:
- Write queue `pageBarWrite(fn)` runs writes in order (like `pageBarUpdateSettings`). Each reads `bookmarks`, `bookmarkFolders`, `_bookmarkLocalLinks`, outbox, ack, last folder fresh; missing bookmarks/folders key = `[]`. `fn` returns `{set, result}`, all in ONE `storage.local.set`.
- Generalise `pageBarAllowOpen` into `pageBarAllow(logMap, tabId, count, limit, ms)`: opens 120 per 10 s, writes 20 per 60 s per tab.
- `pageBarGrants`: Map tabId -> ids returned by GET_PAGE or SAVE (<= 20 per tab, 200 tabs). Clear in `tabs.onRemoved`.
- `pageBarSavableUrl(url)`: http/https, `isSafeNavigationUrl`, <= 4096, empty `URL.username`/`password`.
- Matching: first match in sorted order of `matchBookmarksByUrl(raw.bookmarks, sender.url)`.
- `pageBarOnTabUpdated`: before the favicon early return, on `changeInfo.url` matching `^https?:` debounce 250 ms per tab, then send `{type: PAGE_BAR_PAGE_CHANGED}` to frame 0.
- `pageBarOnStorageChanged`: also invalidate + broadcast on `changes[MAIL_STORAGE_KEY]`; add `MAIL_STORAGE_KEY` to `pageBarLoad` keys.
- GET_MODEL (full answers only, not incognito): add `answer.account = {initials, color, image}` from the first valid account; `image` only if `^data:image/(png|jpeg|gif|webp);base64,` and <= 150000 chars. No name, no email.

Every new type first requires `isPageBarSender` and `pageBarEnabledFor`; every branch calls `sendResponse` and returns true.

| Type | Payload | SW rules | Reply |
|---|---|---|---|
| GET_PAGE | {} | read only | `{ok, savable, saved:{id,name,folderId}\|null}`; grants `saved.id` |
| SAVE_PAGE | {} (request fields ignored) | URL = `sender.url`, must pass `pageBarSavableUrl` else `reason:"unsupported"`; write limit else `reason:"limit"`; existing match -> `created:false`, no write; else `createBookmarkRecord` name = `pbCleanName(sender.tab.title)` or `getFullDomain(url)`, folder = last folder if it exists else root; outbox `{keys:["bookmarks"]}` | `{ok, created, saved}`; grants id |
| UPDATE_SAVED | {id, name?, folderId?} | id string <= 100; granted to this tab OR its URL matches `sender.url`, else `reason:"gone"`; name cleaned, not empty; folderId null or existing folder; `applyBookmarkEdit`; outbox; folder change sets last-folder key | `{ok, saved}` |
| REMOVE_SAVED | {id} | same id rules; `removeBookmarkFromList`; delete id from `_bookmarkLocalLinks`; outbox `{keys:["bookmarks"], tombstones:{bookmarks:[id]}}` | `{ok}` |
| GET_ACCOUNTS | {} | refused in Incognito (`reason:"incognito"`); emails 3-320 chars containing "@"; at most 20 | `{ok, rev, accounts:[{index,name,email,initials,color,image}], services:[{key,title,icon}]}` (icon = override or `pageBarIconFor(targetUrl)` with 3 s timeout, else "") |
| OPEN_ACCOUNT | {service, index, rev, where} | refused in Incognito; `where` in `PAGE_BAR_OPEN_WHERE`; `"add"` opens `ACV_ADD_ACCOUNT_URL`; else key in `ACV_SERVICES`, integer index in range, `rev` equals current else `reason:"changed"`; URL from `acvServiceUrl`; `isSafeNavigationUrl`; open limit; `pageBarOpenTab` | `{ok}` |

`rev` = djb2 hex of emails joined with "\n".

Tests (in `tab/tests/page-bar-background.test.js`): SAVE uses sender URL/title and ignores `request.url`/`request.title`; duplicate URL (differs only by hash) does not write; credentials URL and > 4096 refused; writes refused when bar off or site hidden; outbox seq increases and keys.bookmarks set; missing bookmarks key saves `[x]`; UPDATE of ungranted non-matching id refused; control/bidi chars cleaned; unknown folder refused; REMOVE writes tombstone and removes local link; 21st write refused; GET_ACCOUNTS in Incognito refused; `https:`/SVG image not passed; full model has `account` without email, lite model has none; OPEN_ACCOUNT current -> `tabs.update`, new-bg -> `tabs.create` active:false; wrong rev -> `reason "changed"`, no tab; bad service/index and `request.url` ignored; still exactly one `onMessage` listener. Add `pbCleanName` and `pbFolderPickList` tests to `page-bar-model.test.js`.

## Piece 3: content restyle, right group, accounts popup (A) (needs 2)

`content/page-bar-css.js` (mirror `tab/styles/bar.css`, `tokens.css`, `mail.css`):
- Tokens on `.pb-wrap` for both themes: `--pb-bar-shadow` (copy `--g-bar-shadow`), `--pb-bar-edge` (dark `rgba(255,255,255,.14)`, light `rgba(15,23,42,.12)`), `--pb-p-bg/fg/hover` (copy `--p-*`), `--pb-field/--pb-field-bd/--pb-ring-wash` (copy `--field`, `--field-bd`, `--ring-wash`), `--pb-d-t` (copy `--d-t`).
- `.pb-bar`: `top:0; left:0; right:0; height:48px; border-radius:0; border-width:0 0 1px; border-color:var(--pb-bar-edge); box-shadow:var(--pb-bar-shadow); transform:translateY(-100%)` while hidden.
- `.pb-items`: `padding:0 8px 0 4px; margin-right:6px; background:linear-gradient(var(--pb-line),var(--pb-line)) right center/1px 20px no-repeat`. Delete `.pb-div`.
- `.pb-chip`, `.pb-ibtn` 36px high (icon buttons 36px wide), also at <= 900px.
- `.pb-av { --pb-av:26px; round; background:var(--pb-av-bg) }`, img `object-fit:cover`, `.pb-av[data-t]::before{content:attr(data-t)}`.
- `.pb-ibtn[data-saved]{color:var(--pb-ring)} .pb-ibtn[data-saved] svg path{fill:currentColor}`.
- `.pb-acc-*` ported from `mail.css` `.acv-*` (rows, 7-col service grid, tiles, labels, skeleton with `pb-shimmer`), no drag/grip/container query, no row dividers. Add `.pb-acc-name[data-t]::before` and `.pb-acc-email[data-t]::before` to the generated-content rule. New animations in the reduced-motion block.

`content/page-bar-menu.js`:
- `openSurface(trigger, spec, byKeyboard)`, spec `{type, label, role:"dialog"|"menu", width, build(el, api), onKey(e, active), onClose(reason)}`, reuse `finishOpen`.
- `place()` uses `Math.min(menu.width || 280, vp.w - 16)` and sets `el.style.width` for surfaces.
- `close(restore, reason)` passes reason (`"escape"|"outside"|"done"|"replace"|"hide"`) to `spec.onClose`.
- `reconcile()` returns early for surfaces.
- `handleKey`: ask `spec.onKey` first (boolean wins); when active element is `INPUT` handle only Escape (`close(true,"escape")`); in surfaces ArrowLeft/Right move between buttons.
- Expose `openSurface` and the current type.

`content/page-bar.js`:
- `INSET=0`, `BAR_H=48`, `ITEMS_PAD=12`, `MIN_CHIP_W=38`.
- Remove `.pb-div`; order `itemsEl, saveBtn, accBtn, optsBtn`. In this piece `saveBtn` (old `panelBtn`) still opens the panel. Add "Open side panel" as first item of the "..." menu (`openPanel()`).
- `accBtn`: `aria-label="Google accounts"`, `aria-haspopup="dialog"`, not built when `chrome.extension.inIncognitoContext`. Shows `res.account` cleaned in `applyAnswer` (initials <= 3 chars via `data-t`, color `^#[0-9a-f]{6}$`, image via `validImage`, no SVG, <= 200000) else `pbIcon("user",18)`. Repaints on model reload.
- Popup: `openSurface` type `"accounts"`, width 360, aligned end. Skeleton rows; send `GET_ACCOUNTS`; render if still current (token check). Cache 60 s; drop on CHANGED.
- Content: head "Google accounts", "N accounts in this browser" / "1 account in this browser", plus-icon button "Add account" -> OPEN_ACCOUNT `service "add"`, `where "new-fg"`. Rows: avatar, name, email via `pbLabel`, seven `button.pb-acc-svc` (title = service title, aria-label "Gmail, email"). Click `where = pbDisposition(e)`; middle click (auxclick) -> `new-bg`; close popup when `current`. `reason "changed"`: refetch + toast "Your accounts changed. Try again." Empty: "No Google accounts found." / "Sign in to Google, then open a new tab to update this list." + "Sign in to Google" button. Failure: "Couldn't load your accounts." + "Try again". Every handler starts with `isTrusted && guard()`.
- Check: dark and light page vs new tab bar (height, hairline, chip hover); size holds at zoom 50/100/175%; fullscreen, modals, narrow widths, Top edge reveal unchanged; popup closes on Esc and outside click.

## Piece 4: one-click save and edit bubble (B) (needs 2 and 3)

`content/page-bar.js`:
- Input guard at document_start: window-capture listeners for `beforeinput, input, textInput, compositionstart, compositionupdate, compositionend, paste, copy, cut, select`, each `stopImmediatePropagation()` when `e.target === host` (else page capture listeners could log typed name via `InputEvent.data`).
- `pageState = {known, savable, saved}`; `refreshPage()` sends GET_PAGE (sequence check) on reveal when unknown, after a full model load while visible, and on `PAGE_BAR_PAGE_CHANGED` (refresh if visible else mark unknown; an open save bubble closes with `"replace"`, applying the name).
- `saveBtn`: label "Bookmark this page", or "Edit bookmark" + `data-saved` when saved. Click while a request runs does nothing. Saved -> open bubble in edit mode. Else SAVE_PAGE; success fills icon and opens bubble ("Bookmark added" when `created`, else "Edit bookmark"). `unsupported` -> toast "This page can't be bookmarked."; other -> "Couldn't save this page. Try again."
- Empty state "Add this page" saves the same way.

New `content/page-bar-save.js` (manifest after `page-bar-menu.js`): `pbOpenSaveBubble(ctx)` via `menus.openSurface`, type `"save"`, role dialog, width 320, aligned end.
- Title static text "Bookmark added" / "Edit bookmark".
- "Name" label + `input.pb-input` (`maxLength 300`, `spellcheck false`, `autocomplete off`, `aria-label "Name"`); value set on open, cleared on close; mouse open focuses + selects (save `prevFocus` first).
- "Folder" label + `button.pb-select` (`aria-haspopup="listbox"`) with `pbLabel(folderName)` + chevron; toggles inline `role="listbox"` from `pbFolderPickList(model.folders)`, rows `padding-left: 10 + depth*14px`, folder icon, `aria-selected`, max-height 220px scroll. Picking sends UPDATE `{folderId}` at once; on failure revert + "Couldn't save your changes. Try again."
- Footer: text button "Open side panel" (OPEN_PANEL) left; "Remove" (`pb-btn`) and "Done" (`pb-btn pb-btn--primary`) right.
- Apply name on Done, Enter in input, and close reasons `outside`, `hide`, `replace`: UPDATE `{name}` only if `pbCleanName(value)` non-empty and changed. Escape closes without applying.
- Remove: REMOVE_SAVED; success -> `pageState.saved = null`, clear filled icon, close, toast "Bookmark removed."
- Auto close after 6 s if pointer never entered and focus not inside.
- `spec.onKey`: Tab cycles input, folder button, open list, "Open side panel", Remove, Done (Shift+Tab back); Enter in input = Done.
- Close restores page focus like `restoreFocus()`.
- CSS: `.pb-input` with field tokens and `.g-field:focus` ring; `.pb-select`, `.pb-pick`, `.pb-btn--primary`, `.pb-link`.

Docs: update `docs/design/PAGE-BAR-PLAN.md` ("v1: no add/edit in the bar", messages table, decision 6); privacy text: "When you press the bookmark button, the bar saves the page's address and title to your bookmarks." (`docs/store/privacy-policy.md` and `site/privacy/index.html`). Bump manifest to 2.3.0.

Check: save new page, click again -> no duplicate; SPA navigation (YouTube) with bubble open still applies the name; remove then save again; Incognito saving works; a page capture `input` listener gets nothing while typing; new tab shows the bookmark and after autosync it reaches the other device; removed one does not come back after sync.

## Order
1 -> 2 -> 3 -> 4. Run `node scripts/ci.mjs syntax test` after each piece.

## Risks
- Missing `bookmarks` key in `storage.local` with bookmarks only in localStorage: an SW save would hide them. Needs a profile that has not opened a new tab since the storage change. Accepted; reviewer to confirm.
- Sync race: SW write during a page's `applyRemoteDocData` can be overwritten (same race exists between new tab and panel); draining at the top of every merge keeps it to milliseconds.
- Outbox with no page open: changes stay local until a new tab or panel opens. Tombstones capped at 5000.
- "Always" mode bar now covers 48px; "Open side panel" moves into the "..." menu.
- No new permissions, no web_accessible_resources.

## Security checks for the reviewer
1. No new handler reads `request.url`, `request.title` or any URL from the content script. URL/title only from `sender.url`/`sender.tab.title`; OPEN_ACCOUNT URL from stored email + `ACV_SERVICES`.
2. Every new type behind `isPageBarSender`, `pageBarEnabledFor`, rate limits (opens and writes), and grant-or-URL-match for UPDATE/REMOVE.
3. GET_MODEL never has an email or name; emails only in GET_ACCOUNTS; both refused in Incognito; accounts button not built there.
4. Account names, emails, folder names, initials only as `data-t` generated content. Only text node is the name input value, cleared on close. The name field is a real input in the page's frame. The page it names can read or change what is typed there (selection APIs, execCommand). Event guards only reduce noise. Bookmark URLs, other bookmarks, folder names and account data are never exposed.
5. Input-event guards registered at document_start before page scripts. They only reduce noise: the name field is readable by its own page (see 4).
6. Every new click handler checks `isTrusted && guard()`.
7. Avatar/icon data URLs raster only and size-capped in SW and content script.
8. Pages write only the ack key, SW only the outbox; both under `TRUSTED_CONTEXTS`.
9. Save refuses URLs with username/password and > 4096 chars.
10. Exactly one `onMessage` listener; every branch calls `sendResponse`.
