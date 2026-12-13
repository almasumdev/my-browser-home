# Chrome Web Store listing: My Chrome Tab (v2.2.0)

Draft for the owner. Nothing here has been submitted. Items marked CHECK need a decision or a look before submitting.
Facts below were checked against manifest.json and the code in the repo (branch glass-redesign).

## 1. Basics

**Name** (limit 75, this is 39)
My Chrome Tab: Start Page and Bookmarks

Note: the Web Store takes the listed name from manifest.json ("name": "My Chrome Tab"). To show the longer name, change the manifest name. If you keep "My Chrome Tab", use that as the name. CHECK: "Chrome" in a name can draw a trademark question. Many extensions use "for Chrome" or "Chrome" in the name and pass, but if it is rejected, rename (for example "My New Tab").

**Short summary** (limit 132, this is 107)
A calm new tab page with search, shortcuts and photos, plus your bookmarks in a side panel and on any page.

Note: the manifest "description" is still "A customizable new tab page for Chrome". The store summary comes from the manifest description (max 132). CHECK: update the manifest description to the line above before building the zip.

**Category:** Productivity (alternative: Tools)

**Language:** English (primary). More languages can be added later.

## 2. Detailed description (paste as plain text)

My Chrome Tab replaces the new tab page with a personal start page, and keeps your bookmarks close wherever you are in the browser.

WHAT YOU GET

- A clock and date, and a search box that searches Google.
- Round shortcut tiles for the sites you use most. Add, rename, reorder and remove them.
- 20 background photos in four groups: Landscapes, Water, Sky and space, and City and objects. The bar and menus use light or dark glass to match the photo, so text stays easy to read.
- A glass bookmarks bar and a bookmarks popup on the new tab page, with folders.
- A side panel with three tabs: Bookmarks, Backgrounds and Accounts. Open it from the toolbar button or with Alt+B.
- In the side panel, save the page you are on with one click, or search all your bookmarks.
- A Google accounts list with quick links to Gmail, Drive, Meet, Docs, Sheets, Gemini and Cloud for each account you are signed in to in Chrome.

BOOKMARKS ON ANY PAGE (OPTIONAL)

Point at the top edge of a web page and your bookmarks bar slides in. Click a bookmark to open it. Press Alt+Shift+M to show or hide it.
The bar only shows the bookmarks you saved. It does not read or send the content of the page you are on.
You are in control. Hide it on a single site, set it to always show, or turn it off on all sites. It never moves the page down.

SYNC (OPTIONAL)

Sign in with Google to keep your shortcuts, bookmarks and background the same on every computer. If you never sign in, everything stays on your device.

SITE ICONS

Icons come from Chrome's own icon store. If Chrome has none for a site, the extension asks that site for its own icon, without cookies, and keeps a small copy on your device. If a site has none, you see a letter.

PRIVACY

- No ads, no tracking, no analytics, nothing sold.
- Your shortcuts, bookmarks and settings are stored in your browser.
- Sync is off until you sign in.
- Background photos are downloaded from Unsplash when you pick them.

Keyboard shortcuts can be changed at chrome://extensions/shortcuts.

CHECK before pasting: confirm the count of 20 photos still matches `themes` in tab/theme-core.js.

## 3. Single purpose

My Chrome Tab replaces the new tab page with a personal start page and keeps your bookmarks at hand.

How each part serves that purpose (use this in the "Single purpose" field, or the second paragraph as support):

The new tab page is the start page: clock, search, shortcut tiles and a background photo. The bookmarks bar and bookmarks popup on that page hold your saved sites. The side panel is the same start page's tools in a panel that can sit beside any tab: it saves the current page to your bookmarks, searches them, changes the background and lists your Google accounts. The optional bar on web pages shows the same bookmarks at the top edge of other pages, so you do not have to return to the new tab to reach them. Sync keeps the same shortcuts, bookmarks and background on each of your computers. All of these work on one set of data: your shortcuts, bookmarks and settings.

CHECK: the Google accounts list and Google sign-in are the parts most likely to be questioned as a second purpose. They are framed as links on your start page and as sync for the same data. If a reviewer pushes back, the accounts list is the easiest piece to remove.

## 4. Permission justifications

Paste each paragraph into its field on the Privacy practices tab.

**storage**
Stores your shortcuts, bookmarks, folders, chosen background, Google accounts list, bar settings and a small cache of site icons in chrome.storage.local on your device. The extension needs this to remember your start page between tabs and restarts.

**unlimitedStorage**
Stores the chosen background photo, small previews of the photo choices and the site icon cache as local data. These are images and can exceed the default 10 MB local storage limit. They are stored only on the device.

**favicon**
Reads site icons from Chrome's own icon store (the _favicon API) to draw shortcut tiles, bookmarks and the bookmarks bar. The icons stay on the device and are used only to display icons.

**identity**
Uses chrome.identity.launchWebAuthFlow to open the Google sign-in page when the user chooses "Sign in with Google" for optional sync. It requests only the openid, email and profile scopes. If the user does not sign in, this is never used.

**sidePanel**
Provides the extension's side panel (Bookmarks, Backgrounds, Accounts). The toolbar button, the Alt+B shortcut and the bookmarks bar button on web pages open it.

**Host permission: <all_urls>**
This is used for four things.
1. The optional bookmarks bar on web pages is a content script that runs on http and https pages. It needs access to those pages to draw the bar. It does not read, collect or send page content. The bar can be turned off or hidden per site.
2. The side panel "save this page" feature reads the title and address of the active tab, only to show and save the page when the user chooses to.
3. When Chrome has no icon for a site, the extension fetches that site's home page and icon, without cookies, to show its icon. This can be any site the user has a shortcut or bookmark for.
4. The extension fetches background photos (images.unsplash.com), reads Google's account chooser page (accounts.google.com) to list the user's signed-in accounts, and talks to Google and Firebase sign-in and sync services.
No other use. No page content is read or collected.

**Content script on http and https pages**
Draws the optional bookmarks bar at the top edge of web pages. It runs only in the top frame, skips the Chrome Web Store, and the user can turn it off. It never gets a bookmark address. It gets names and icons, and the background script opens a bookmark from its id.

**chrome_url_overrides: newtab**
Replaces the new tab page with the start page. This is the core feature.

**Commands (not a permission, listed for completeness)**
Alt+B (Mac: Control+Shift+B) opens the side panel. Alt+Shift+M shows or hides the bookmarks bar on a web page. Both can be changed at chrome://extensions/shortcuts.

**Not requested:** tabs, activeTab, scripting, cookies, history, bookmarks (Chrome's own bookmarks), webRequest, downloads. CHECK: panel/panel-bookmarks.js reads the active tab's URL and title through chrome.tabs.query, which works because of <all_urls>. If you ever replace <all_urls> with narrower access, this needs the "tabs" permission or activeTab.

## 5. Remote code

The extension does not use remote code.

Verified in the repo:
- manifest content_security_policy.extension_pages is `script-src 'self'; ... object-src 'none'; base-uri 'none'; frame-src 'none'; form-action 'none'`.
- The Firebase SDK is vendored in the package at tab/vendor/firebase (app, auth and firestore compat builds). There is no script tag, importScripts or fetch for a CDN script.
- All scripts load from the package. The only network requests are data and images (Unsplash photos, site icons, Google account chooser HTML, Firestore and Google sign-in REST calls).

CHECK (flag, not a blocker today): tab/vendor/firebase/firebase-auth-compat.js contains the strings `apis.google.com/js/api.js` and `recaptcha/api.js` (dormant loaders used only for popup and phone sign-in, which this extension does not call; the CSP would block them anyway). Chrome's review sometimes flags vendored Firebase for "remotely hosted code" from string scans. If the review comes back with a Blue Argon or remote code rejection, answer that these paths are never called and are blocked by CSP, and consider dropping firebase-auth-compat.js (the extension signs in through its own REST call in tab/sync-auth.js, but tab/sync.js ensureRealtimeClient() calls firebase.auth(), so removing it needs a code change).

## 6. Data usage (Privacy practices form)

Privacy policy URL: [hosted URL of docs/store/privacy-policy.md]

The form asks what the extension collects or handles. Recommended answers:

| Category | Answer | Why |
|---|---|---|
| Personally identifiable information | Yes | Email address, name and a Firebase user id when the user signs in for sync. The Google accounts list (name, email, picture) is read on the device and stored locally only. |
| Health information | No | |
| Financial and payment information | No | |
| Authentication information | Yes | A Google ID token and Firebase session tokens kept on the device (localStorage "_fbu") and sent to Google and Firebase to sign in and sync. |
| Personal communications | No | |
| Location | No | |
| Web history | Yes (CHECK) | The addresses and titles of the user's shortcuts and bookmarks sync to Firestore. The side panel reads the active tab's address and title to offer "save this page". These are saved links and a page the user chooses to save, not a record of browsing. Ticking it is the cautious answer. Leaving it unticked is defensible. Pick one and match the privacy policy. |
| User activity | No (CHECK) | The page bar watches the pointer near the top edge to decide when to show, on the device only, never stored or sent. No click, keystroke or scroll tracking is stored or sent. |
| Website content | No | The content script never reads page text, images or links. |

Certifications (all three can be ticked, all are true):
- I do not sell or transfer user data to third parties, outside of the approved use cases.
- I do not use or transfer user data for purposes that are unrelated to my item's single purpose.
- I do not use or transfer user data to determine creditworthiness or for lending purposes.

"Approved use cases" note: the data goes to Google (sign-in) and Google Firebase (sync storage) as the services that run the sync feature. Add this to the privacy policy (it is there).

Limited Use: the policy contains the Chrome Web Store User Data Policy and Limited Use statement.

## 7. Screenshot plan (5 screenshots, 1280x800)

Use real-looking sample data. No personal accounts or email addresses visible. Use a light and a dark photo to show both glass looks. Do not use any logo that is not the owner's.

1. New tab page with the clock, search box, round shortcut tiles and the glass bookmarks bar over a lake photo. Caption: "A calm start page with search and your shortcuts."
2. Bookmarks popup open from the bar, showing folders and a folder menu. Caption: "Your bookmarks in folders, one click away."
3. Side panel open beside a news site, on the Bookmarks tab, "This page" card with the Save button and the search field. Caption: "Save the page you are on and search everything you saved."
4. Backgrounds tab in the side panel, four groups of photos, with the new tab behind in dark glass. Caption: "20 photos, with light or dark glass to match."
5. A web page with the bookmarks bar revealed at the top edge, plus the "..." menu showing "Hide on this site" and "Turn off on all sites". Caption: "Your bookmarks at the top edge of any page. Hide or turn off anytime."

Optional 6th if allowed (store accepts up to 5; keep this as a swap): Accounts tab with a sample account and the Gmail, Drive, Meet, Docs, Sheets tiles (use a demo account name and email such as "Alex Sample, alex@example.com").

**Small promo tile (440x280):** the new tab page cropped on a calm lake photo, centered clock, a row of five round shortcut tiles under a glass bar, product name "My Chrome Tab" in clean sans text bottom left, no tagline longer than four words ("Your start page"). Marquee (1400x560, optional): same scene wider, side panel peeking in from the right.

Screenshots can be generated from the real extension in a clean Chrome profile at 1280x800 window size.

## 8. Other form fields

- Homepage URL: [your site or repo URL]
- Support URL: [support page or email]
- Mature content: No.
- Visibility: start with Private + trusted testers (see review-notes.md), then switch to Public.
- Distribution: all regions unless you decide otherwise.
