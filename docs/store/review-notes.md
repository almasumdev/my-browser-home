# Review notes and owner checklist: My Chrome Tab

Part A goes in the "Notes for the reviewer" / test instructions field. Part B is for the owner only.

---

## Part A. Notes for the Web Store reviewer (paste)

My Chrome Tab replaces the new tab page with a personal start page and keeps the user's bookmarks at hand (new tab page, side panel, and an optional bar on web pages). No account is needed to test. Sign-in is optional and only used for sync.

**How to test (about 5 minutes)**

1. Install the extension and open a new tab. You see a clock, a Google search box, round shortcut tiles and a bookmarks bar in glass style over a photo.
2. Click the plus tile to add a shortcut (for example https://example.com). The icon comes from Chrome's icon store, or a letter if none is available.
3. Click the toolbar icon (or press Alt+B). The side panel opens with four tabs: Bookmarks, Backgrounds, Accounts, AI. The gear button in the corner of the new tab also opens and closes it.
4. Bookmarks tab: open any normal web page, then the panel shows a "This page" card. Click Save to save it. Use the search field to find it.
5. Backgrounds tab: pick a photo. It downloads from images.unsplash.com and the bar changes to light or dark glass to match.
6. Accounts tab: lists the Google accounts the browser is signed in to (read from Google's account chooser page on the device, stored locally). It shows an empty or "none found" state if the browser has no Google account.
   AI tab: add an AI tool such as ChatGPT or Claude from the suggestions, or any https address. It appears as a round icon on the left or right side of the new tab, and a click opens that site. Suggestion icons are built into the extension and need no network. Icons for sites you add are fetched the same way as shortcut icons.
7. Bookmarks bar on web pages: open any https page. Move the pointer to the top right corner and rest it there for a moment. A small bookmark icon slides in at the right edge. Click it and the bookmarks bar opens over the top of the page (the page itself does not move or change). Press Esc, click outside the bar, or click the close button to close it. Alt+Shift+M also opens and closes it. Click the "..." button: "Hide on this site" and "Turn off on all sites" are there. The same setting (On or Off) is in the side panel under Bookmarks, "Bar on web pages". Bookmark names saved from the bar on websites are renamed in the side panel: "Rename" opens it.
8. Sync (optional): click the sync button on the new tab page and choose "Sign in with Google". Any Google account works. This uses chrome.identity.launchWebAuthFlow with scopes openid, email and profile. After sign-in, shortcuts, bookmarks, AI icons and the background sync to the user's own private Firestore path. Use "Sign out" in the same popup to stop. If you sign in to a different account than the one this computer's items belong to, the items are not moved. The sync popup asks "Add them to this account" or "Sign out".

**Why <all_urls> host permission is needed**

- The optional bar on web pages is a content script on http and https pages. It needs to run on any site the user visits to show their bookmarks. It does not read page content, does not send anything about the page, and the user can turn it off globally or per site. It is off on the Chrome Web Store pages.
- Shortcuts and bookmarks can point to any site. When Chrome's own icon store has no icon for a site, the new tab page fetches that site's home page and icon without cookies (credentials omitted) so a real icon can be shown, and keeps a small copy locally.
- The side panel reads the active tab's address and title to offer "Save this page". It does this through chrome.tabs.query.
- The extension reads Google's account chooser page (accounts.google.com), loads background photos (images.unsplash.com), and calls Google sign-in and Firestore REST endpoints.

No page content is read or collected. No analytics or ads. No remote code: the CSP is `script-src 'self'`, and the Firebase SDK is bundled in the package (tab/vendor/firebase).

**Things a reviewer might notice**

- The vendored firebase-auth-compat.js contains strings such as apis.google.com/js/api.js. These are Firebase's dormant popup and phone sign-in loaders. They are never called, and the CSP would block them. Sign-in is a direct call to identitytoolkit.googleapis.com using an ID token from chrome.identity.launchWebAuthFlow.
- Firebase API keys in the code are public web identifiers by design. Access is controlled by Firestore rules (each user can read and write only /users/{their uid}).
- Storage access for the extension is set to TRUSTED_CONTEXTS so the content script cannot read the user's data directly. The content script gets only ids, names and icons through the background worker, never bookmark addresses.

Contact for the reviewer: [contact email]

---

## Part B. Owner checklist

### 1. Before building
- [ ] Update manifest "description" to the short summary from listing.md (it is still "A customizable new tab page for Chrome").
- [ ] Decide on the name (listing.md section 1). Chrome trademark risk is low but not zero. CHECK.
- [ ] Bump version if you already uploaded one. Last store release: 2.3.0. Current: 2.8.0.
- [ ] Commit the untracked `scripts/build-store-zip.js` and the modified files (git status showed modified files on branch glass-redesign). Do not commit docs with real personal data.
- [ ] Build with `node scripts/build-store-zip.js`. It writes dist/my-chrome-tab-<version>.zip and removes the manifest "key" (the store rejects it).
- [ ] Open the zip and check: no tests, no .md, no firebase.json or firestore.rules, no .env, manifest has no "key".
- [ ] Load the unzipped build in a clean Chrome profile and walk through Part A.

### 2. Developer account and listing
- [ ] Chrome Web Store developer account (one-time registration fee, 2-step verification on). Decide individual vs. group publisher. If you want trader status shown (EU), fill the trader details.
- [ ] Create the item and upload the zip. Fill the store listing (listing.md), privacy practices (listing.md sections 3 to 6), screenshots, promo tile.
- [ ] Choose the category (Productivity) and language.
- [ ] Host the privacy policy at a public https URL (a page on your own site is best) and paste the URL in the Privacy practices tab. The text is in privacy-policy.md. Fill [date], [developer name], [contact email]. Make sure the page works without sign-in.
- [ ] Fill Support URL and Homepage URL (optional but recommended).
- [ ] The README in the repo is out of date (mentions localStorage, daily tasks). The store listing does not claim those, but update the repo readme if you link to the repo as the homepage.

### 3. Sign-in must work on the store build (important)
The store build gets a different extension ID than your dev build (the dev ID comes from the manifest "key", which the zip removes). The redirect URI the extension uses is `https://<extension-id>.chromiumapp.org/`, built from chrome.runtime.id in background/background.js.
- [ ] After the first upload, read the store extension ID (Item ID on the dashboard).
- [ ] In Google Cloud Console, open the OAuth client used by the extension (client id 692720523871-cd6v5ba5ancrjj92iljqhhcr7vrbl8sn.apps.googleusercontent.com). It must be a Web application client. Add `https://<store-id>.chromiumapp.org/` to Authorized redirect URIs.
- [ ] OAuth consent screen: publishing status must be "In production", not "Testing". In Testing, only listed test users can sign in and the reviewer will fail. The scopes openid, email and profile are non-sensitive. Add the privacy policy URL and app home page there too. Verify the app name and support email.
- [ ] Firebase console, project my-browser-tab, Authentication: Google provider enabled. CHECK: add `<store-id>.chromiumapp.org` to Authentication, Settings, Authorized domains if sign-in returns an unauthorized domain error (the extension calls signInWithIdp with requestUri set to the chromiumapp.org URL). Keep the existing domains too.
- [ ] Deploy firestore.rules (file in the repo) if not already live. Users can only read and write /users/{uid}/**. Confirm in the console.
- [ ] Test sign-in and a sync round trip using the store build in Private mode before going public (section 4).
- [ ] CHECK: the Web Store keeps the ID stable for the item. If you want the same ID as your dev build, you can copy the public key from the dashboard (Package, View public key) into your dev manifest. Not required.

### 4. Trusted testers (private test first)
- [ ] On the dashboard, Distribution tab: set Visibility to Private, then choose trusted testers.
- [ ] Add tester email addresses (Google accounts) or a Google Group. A Google Group is easier to maintain. A group must be a Google Group that the testers belong to.
- [ ] Send testers the install link from the listing's store page. They install from the store and get updates.
- [ ] Test: install, new tab, side panel, page bar on three or four sites, sync sign-in, sign-out, uninstall.
- [ ] When happy, switch Visibility to Public and submit for review. (Private items still go through review, but trusted testers can use them as soon as it is published.)

### 5. Expected review behavior
- Expect an in-depth review. `<all_urls>` host access plus a content script on every http and https page is a well-known trigger. This can add days to the first review (often one to a few days, can be longer).
- Be ready to answer: why <all_urls> (Part A), what the content script reads (nothing), data handling (policy), remote code (none).
- Common rejection reasons to prepare for: (a) single purpose unclear, (b) permission justification missing or vague, (c) privacy policy missing the sync and Google account details, (d) the Privacy practices form not matching the policy, (e) remote code false positive from Firebase auth strings. Section 5 of listing.md covers (e).
- Optional risk reducer (needs code, not done here): move the page bar to optional host permissions so install shows only low-risk prompts and the user grants the bar on sites they choose. This lowers review friction and the install warning text ("Read and change all your data on all websites"). It costs a first-run grant step.
- The install dialog will show: "Read and change all your data on all websites". This is the cost of <all_urls>. Say in the listing that the bar never reads page content (done).

### 6. Open items (CHECK)
1. Delete cloud data: there is no in-app button. The policy promises deletion by email within 30 days. Confirm you will do this, or add a button first.
2. Web history and User activity answers in the data usage form (listing.md section 6).
3. The Google accounts list request to accounts.google.com is made with the browser's session. If a reviewer asks, the answer is that it is read on the device and stored locally.
4. Unsplash: images are hotlinked from images.unsplash.com. Unsplash's guidelines ask for attribution when using their API. Hotlinking an image URL falls under the Unsplash license, which does not require credit, but confirm you are comfortable. CHECK. Consider adding photographer credits in the Backgrounds tab later.
5. Firebase Authentication compat build strings (see listing.md section 5).
6. The privacy policy and listing must match the final build. Re-read them if the code changes (for example if sync starts storing more).
