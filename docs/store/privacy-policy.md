# Privacy Policy for My Chrome Tab

Effective date: 19 December 2026
Contact: nam.cse.ruet@gmail.com

My Chrome Tab is a Chrome extension that replaces the new tab page with a personal start page and keeps your bookmarks at hand. This policy explains what the extension stores, what leaves your device, and who it goes to.

The short version: your data stays in your browser. If you choose to sign in for sync, your shortcuts, bookmarks, AI icons and background choice are also stored in your own private area of a Google Firebase database. We have no ads, no analytics and no tracking. We never sell your data.

## 1. What is stored on your device

The extension keeps the following in your browser (chrome.storage.local and the browser's local storage). It does not leave your device unless a section below says so.

- Your shortcut tiles and bookmarks: names, web addresses, folders and order.
- Your AI icons (the AI tab in the side panel): the web address and name of each AI tool you add, which side of the new tab it sits on, and their order.
- Your chosen background photo, small previews of the photo choices, and a copy used to paint the page quickly.
- Site icons: small copies of icons so the page loads fast.
- Your settings, including the bookmarks bar on web pages (on or off) and the list of sites where you hid the bar.
- The Google accounts list (name, email address and picture of the accounts you are signed in to in Chrome), if you open the accounts list.
- If you sign in for sync: your email address, display name, a user id and sign-in tokens.

You can delete all of this by removing the extension. Chrome deletes the extension's stored data when you uninstall it.

## 2. Sync (optional, only when you sign in)

Sync is off until you choose "Sign in with Google".

When you sign in, the extension uses Google sign-in with the scopes openid, email and profile. We receive your email address, name and a Google-issued token. We do not get your password, and we do not get access to Gmail, Drive, Contacts or any other Google data.

After sign-in, these items are copied to Google Firebase (Cloud Firestore) under a path that belongs only to your user id:

- Your shortcuts and bookmarks (names, addresses, folders and order).
- Your AI icons, in a separate collection called "aiRails" (the web address and name of each AI tool you added, which side of the new tab it is on, its order, and the times it was added and last changed).
- Your selected background (the photo link).
- Technical sync information, such as change times and which items were deleted.

Items on this computer are only uploaded to the account they belong to, or to another account only when you choose "Add them to this account". Firestore security rules allow only the signed-in user with that same id to read or write that data. We do not read it or use it. Site icons, your Google accounts list, and the bookmarks bar settings are not synced. They stay on the device.

Sync data is stored on Google's servers (Firebase, a Google service) and is kept until you delete it or ask us to (see section 8).

## 3. The Google accounts list

The accounts list shows the Google accounts you are already signed in to in Chrome, with quick links to Gmail, Drive, Meet, Docs, Sheets, Gemini and Cloud.

The extension finds these by loading Google's account chooser page (accounts.google.com) from your browser and reading the names, email addresses and pictures on it. This happens on your device. The list is saved on your device only. It is never sent to us and it is not synced. The account pictures are downloaded from Google (googleusercontent.com) and saved on your device. When you click a link, the page opens at Google, which receives your email address in the link so it can open the right account.

## 4. Site icons

To draw icons for your shortcuts, bookmarks and AI icons, the extension first asks Chrome for the icon it already has. If Chrome has none, the extension requests the site's home page and icon directly from that site, without cookies, and saves a small copy on your device. The site you have a shortcut, bookmark or AI icon for can see a normal request from your IP address, the same as when you visit its home page. If the site has no icon, a letter is shown. No icon is sent to us. The suggested AI tools in the AI tab (such as ChatGPT or Claude) use icons built into the extension. Nothing is fetched from the network for them until you add one.

## 5. Background photos

The 20 background photos are downloaded from Unsplash (images.unsplash.com) when you choose one or open the Backgrounds list. Unsplash can see a normal request from your IP address. No cookies are sent. The photo is saved on your device so it shows without a connection. See Unsplash's privacy policy for how they handle requests.

## 6. The bookmarks bar on web pages

If you leave it on, the extension adds a small script to web pages (http and https). When you rest the pointer in the top right corner of a page, the script shows a small bookmark icon. When you click the icon, it opens a bookmarks bar over the top of the page. The bar floats over the page. It never moves or changes the page.

- It never reads the content of the page. It does not read text, forms, passwords, links or images on the page.
- It never sends information about the page to us or to anyone.
- To show the icon, the script watches where the pointer is near the top right corner of the page. This happens on your device only. The position is never stored and never sent.
- When you press the bookmark button, the bar saves the page's address and title to your bookmarks. They stay on your device and sync with your other bookmarks if you use sync. Nothing is sent to us.
- It shows only your own bookmarks. To work, the extension looks at the address of the page you are on to check whether you hid the bar on that site. This check stays on your device.
- When you choose "Hide on this site", the site name (for example example.com) is saved on your device in the hidden list. This is not saved for Incognito windows.
- You can set the bar to "On" or "Off" in the side panel, hide it on one site, or choose "Turn off on all sites" in the bar's menu.

## 7. Other things the extension does

- Search: the search box on the new tab page sends what you type to Google Search when you press Enter. Google's privacy policy applies. We do not keep your searches.
- Save this page: when the side panel is open, it reads the address and title of the current tab to show a "Save" button. Nothing is saved or sent unless you click Save.
- Fonts and other resources load from inside the extension. No remote scripts are loaded.

## 8. Your choices and deleting data

- Sign out: use the sync button on the new tab page and choose "Sign out". This removes your sign-in from the device and stops syncing. Your data stays on the device and in the cloud.
- Delete data on the device: remove the extension. You can also remove individual shortcuts, bookmarks, AI icons and hidden sites in the extension. If you are signed in for sync, removing a shortcut, bookmark or AI icon also marks it as deleted in your cloud data, so it disappears on your other computers.
- Delete your cloud data: write to nam.cse.ruet@gmail.com from the Google account you used to sign in, and ask us to delete your cloud data. We will delete it and confirm within 30 days.
- Turn off the page bar: side panel, Bookmarks tab, "Bar on web pages", choose Off.

## 9. Who receives data

- Google (sign-in, account chooser page, search, Firebase and Cloud Firestore storage). Your synced AI icons go to the same Firebase and Cloud Firestore storage as your other synced data.
- Unsplash (background photo requests).
- The sites you have shortcuts, bookmarks or AI icons for (icon requests).

We do not share your data with any other third party. We do not sell your data. We do not use it for advertising, for credit decisions, or for anything outside the features described here.

## 10. Analytics, ads and tracking

The extension has no analytics, no advertising, no crash reporting service and no tracking. We do not collect usage statistics.

## 11. Chrome Web Store User Data Policy

The use of information received from Google APIs will adhere to the Chrome Web Store User Data Policy, including the Limited Use requirements.

## 12. Security

Connections to Google, Firebase and Unsplash use HTTPS. Your sync data is protected by Firebase security rules that restrict each user to their own data. Sign-in tokens are stored in your browser on your device. No method of storage is perfectly secure.

## 13. Children

The extension is not directed at children under 13, and we do not knowingly collect data from them.

## 14. Changes

If this policy changes, we will update the date at the top. If the change is significant, we will say so in the extension's update notes.

## 15. Contact

nam.cse.ruet@gmail.com
