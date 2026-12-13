# CI and release setup

Three workflows in `.github/workflows`:

| Workflow | When | What |
| --- | --- | --- |
| `ci.yml` | pull requests, pushes to any branch except `main`, and called by `deploy.yml` | syntax check, tests, version check, store zip build, then `ci-ok` |
| `deploy.yml` | push to `main`, or run by hand | CI, then Firebase rules and hosting for what changed, then the extension release |
| `release-extension.yml` | called by `deploy.yml`, every 6 hours, or run by hand | uploads the manifest version to the Chrome Web Store when the store does not have it yet |

The same checks run on your machine with `node scripts/ci.mjs all`. No install step, the
scripts have no dependencies.

Until you finish the setup below, CI works with no setup. The release job prints a notice
and skips itself while the store secrets are missing, and the Firebase step skips itself
while its variables are missing.

## 1. GitHub environment (already done)

The environment `production` exists and is limited to the `main` branch. It holds:

| Name | Kind | Value | Status |
| --- | --- | --- | --- |
| `GCP_WIF_PROVIDER` | variable | the Workload Identity provider (Firebase deploy) | set |
| `GCP_DEPLOY_SA` | variable | `github-deploy@my-browser-tab.iam.gserviceaccount.com` | set |
| `CWS_PUBLISHER_ID` | secret | Chrome Web Store publisher id | set |
| `CWS_EXTENSION_ID` | secret | Chrome Web Store item id (step 2) | to do |
| `CWS_CLIENT_ID` | secret | OAuth client id (step 3) | to do |
| `CWS_CLIENT_SECRET` | secret | OAuth client secret (step 3) | to do |
| `CWS_REFRESH_TOKEN` | secret | OAuth refresh token (step 4) | to do |

## 2. Item id

1. Open the Chrome Web Store developer dashboard and click the My Chrome Tab item.
2. The item id is the 32 letter id in the page address (`.../devconsole/<publisher>/<item id>/edit`)
   and on the Store listing tab.
3. Put it in `.cws.env` as `EXTENSION_ID=...` (step 4 explains the file).

Keep the item's visibility on Private (trusted testers) in the dashboard. A release goes to
whatever audience the dashboard says, so switching to Public there makes releases public.

## 3. OAuth client for the store API

1. In the Google Cloud console pick (or create) a project. Any project works.
2. Enable the "Chrome Web Store API" for it (APIs and services, Library).
3. Open OAuth consent screen (Google Auth platform). Set the user type to External, fill in
   the app name and your email, and add yourself as a test user.
4. Set the publishing status to **In production**. If you leave it on Testing, the refresh
   token stops working after 7 days and every release fails with `invalid_grant`. No
   verification is needed for a token only you use.
5. Create an OAuth client id of type **Desktop app**. The helper in step 4 needs this type
   because it signs in through a local address with a random port.
6. Keep the client id and client secret. Step 4 asks for them (or reads them from `.cws.env`).

## 4. Refresh token and secrets (one local command)

1. Create `.cws.env` in the repo root. It is gitignored, never commit it:

   ```
   EXTENSION_ID=...
   CLIENT_ID=...
   CLIENT_SECRET=...
   ```

   Anything missing is asked for when the helper starts (the secret is not shown).
2. Run `node scripts/cws-auth.mjs --gh`.
3. Your browser opens. Sign in with the Google account that owns the store item and allow
   access. The helper saves `REFRESH_TOKEN` in `.cws.env`.
4. Because of `--gh`, it then sets `CWS_CLIENT_ID`, `CWS_CLIENT_SECRET`, `CWS_REFRESH_TOKEN`
   and `CWS_EXTENSION_ID` as secrets of the `production` environment, using the GitHub CLI
   (`gh auth login` first if needed). Without `--gh` it only writes `.cws.env`, and you add
   the secrets by hand.

The helper never prints a secret or token. Use `--repo owner/name` or `--env name` to target
somewhere else, and `--no-browser` to open the printed address yourself.

If a release ever fails with `invalid_grant`, the token was revoked (password change,
account security reset). Run the helper again.

## 5. Firebase deploy (keyless, already set up)

Firebase rules and hosting deploy without any stored key. GitHub signs in to Google Cloud
through Workload Identity Federation (`google-github-actions/auth`), using the two
variables `GCP_WIF_PROVIDER` and `GCP_DEPLOY_SA` of the `production` environment.

- The service account `github-deploy@my-browser-tab.iam.gserviceaccount.com` has the roles
  Firebase Rules Admin, Firebase Hosting Admin and Service Usage Consumer. If the deploy
  log ever asks for it, add API Keys Viewer.
- The provider only accepts this repository (`almasumdev/my-browser-home`).
- There is no `FIREBASE_DEPLOY_SA_JSON` secret and no key file. If a variable is empty the
  Firebase step is skipped with a warning.

## 6. Branch protection

Require the status check `ci-ok` on `main` (Settings, Branches, or a ruleset). It is the
only check you need. It passes when every CI job passed.

## How a release works

1. Bump `version` in `manifest.json` (for example 2.2.0 to 2.3.0) in a pull request.
2. Merge to `main`. `deploy.yml` runs CI on that commit.
3. If `firestore.rules` changed, the rules are deployed. If `site/` or `firebase.json`
   changed, hosting is deployed. The first run after setup deploys both.
4. The release job asks the store about the manifest version and does one of these:
   - The store has no such version yet (or the item was never published): it builds the
     zip, checks the version inside the zip, uploads it, submits it for review, then tags
     the commit `ext-v<version>`.
   - The version is already live or in review: nothing to do, finishes green.
   - An older version is still in review, or an upload is still being processed: finishes
     green with a warning. The 6 hourly run tries again. Do not bump the version again.
     The store's status call does not show a first submission that is waiting for review,
     so this can also come from the upload itself: the store answers "You may not edit or
     publish an item that is in review". The job does not retry inside the run, nothing is
     uploaded, tagged or recorded, and the next scheduled run tries again.
   - A version is approved and staged: finishes green with a warning. Publish it from the
     dashboard.
   - The manifest version is older than the store's: the job fails. Bump `version`.
   - The version is in the store but was never submitted, or was rejected: the job fails
     with the reason and nothing is tagged. Open the dashboard, press Submit for review, or
     read the rejection.
   - The upload worked but submitting failed: the job fails and tags the commit
     `ext-pending-v<version>`. The store cannot show an upload that was never submitted, so
     this tag is what stops the next run from uploading the same version again. Press
     Submit for review in the dashboard. To allow a fresh upload instead, delete that tag.
5. The same version is never uploaded twice.

Changes that do not touch the extension (docs, `site/`) do not need a version bump. The
release job simply finds the version already in the store.

## Manual release from your machine

1. Make sure `.cws.env` in the repo root (gitignored, never commit it) has all five values.
   Step 4 fills in three of them; add the other two:

   ```
   EXTENSION_ID=...
   PUBLISHER_ID=...
   CLIENT_ID=...
   CLIENT_SECRET=...
   REFRESH_TOKEN=...
   ```

2. Commit your changes, then run `bash scripts/release-extension.sh`. It checks the store,
   runs the CI checks, builds `dist/my-chrome-tab-<version>.zip`, uploads it and submits it
   for review. Add `--skip-checks` to skip the CI checks.

Other useful commands:

- `node scripts/cws.mjs status --want 2.3.0` shows what the store has and what a release
  of that version would do.
- `node scripts/build-store-zip.js` builds the zip only.
- `node scripts/ci.mjs all` runs every CI check.
- `node scripts/cws-auth.mjs --gh` gets a new refresh token and updates the GitHub secrets.

A release done from your machine does not create the `ext-v<version>` tag. Create it by hand
if you want it.

## Things to know

- Run Deploy by hand (Actions, Deploy, Run workflow) with scope `everything` to redeploy
  rules and hosting regardless of what changed.
- The scheduled and manual runs of the release job only release a commit whose Deploy run
  passed `ci-ok`.
- Secrets are never printed. The store script only prints the API's own error message.
