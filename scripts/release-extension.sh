#!/usr/bin/env bash
# Build the extension zip and submit it to the Chrome Web Store. Run it by hand, or from
# .github/workflows/release-extension.yml, which calls it after CI passes on main. A
# version the store already has (live or in review) is skipped, so running it twice is safe.
#
#   scripts/release-extension.sh                 checks, package, upload, submit
#   scripts/release-extension.sh --skip-checks   when CI just passed on this commit
#   scripts/release-extension.sh --wait-ok       exit 0 when the store has a version in review
#                                                and the upload has to wait (CI uses this)
#
# Credentials: CWS_* environment variables, or .cws.env in the repo root (gitignored).
# See scripts/cws.mjs. This script never reads or prints them. Set CWS_PENDING_UPLOAD=1 when
# this version was uploaded earlier and never submitted (see scripts/cws.mjs).
#
# Publish goes to whatever audience the item is set to in the developer dashboard, so keep
# the item's visibility on Private (trusted testers) there until the listing goes public.
set -euo pipefail
cd "$(dirname "$0")/.."

skip_checks=false
wait_ok=false
for arg in "$@"; do
  case "$arg" in
    --skip-checks) skip_checks=true ;;
    --wait-ok) wait_ok=true ;;
    *) echo "unknown argument: $arg" >&2; exit 2 ;;
  esac
done

step() { printf '\n\033[1m> %s\033[0m\n' "$*"; }

# The store has a version in review, so this one uploads later. Nothing was uploaded.
waiting() {
  echo "$1" >&2
  if [ -n "${GITHUB_OUTPUT:-}" ]; then echo "waiting=true" >> "$GITHUB_OUTPUT"; fi
  if [ "$wait_ok" = true ]; then exit 0; fi
  exit 1
}

if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "Uncommitted changes in tracked files. Commit them first." >&2
  exit 1
fi

version=$(node -p "require('./manifest.json').version")

# Ask the store first: a version that is already live or in review is not uploaded again,
# and a release the store would refuse (older review in flight, draft, rejected) stops here.
step "Store status for v$version"
if ! store=$(env -u GITHUB_OUTPUT node scripts/cws.mjs status --want "$version" 2>&1); then
  echo "$store" >&2
  exit 1
fi
echo "$store"
decision=$(sed -n 's/^decision=//p' <<<"$store")
reason=$(sed -n 's/^reason=//p' <<<"$store")
case "$decision" in
  skip)
    echo "Nothing to upload: $reason."
    exit 0
    ;;
  wait)
    waiting "$reason Run it again once it clears. Do not bump the version."
    ;;
  staged)
    echo "$reason" >&2
    exit 1
    ;;
  blocked)
    echo "$reason" >&2
    exit 1
    ;;
  upload) ;;
  *)
    echo "Could not decide from the store status." >&2
    exit 1
    ;;
esac

if [ "$skip_checks" = false ]; then
  step "Checks"
  node scripts/ci.mjs syntax test version
fi

step "Package v$version"
node scripts/build-store-zip.js
zip="dist/my-chrome-tab-$version.zip"
if [ ! -f "$zip" ]; then
  echo "Expected $zip after the build, but it is missing." >&2
  exit 1
fi

# Upload and publish are separate calls, so a refused submission never discards a good
# upload. If the store has a version in review it refuses the upload (exit code 75): that is
# a wait, not a failure.
step "Upload $zip"
set +e
node scripts/cws.mjs upload --zip "$zip" --want "$version"
upload_status=$?
set -e
if [ "$upload_status" -eq 75 ]; then
  waiting "An earlier version is in review in the Chrome Web Store. v$version uploads after the review clears."
elif [ "$upload_status" -ne 0 ]; then
  exit "$upload_status"
fi
# The store cannot show an upload that was never submitted, so say it happened. The release
# workflow records it and will not upload this version again on its own.
if [ -n "${GITHUB_OUTPUT:-}" ]; then echo "uploaded=true" >> "$GITHUB_OUTPUT"; fi

step "Submit for review"
if ! node scripts/cws.mjs publish; then
  echo "v$version is uploaded but NOT submitted. Open the Chrome Web Store dashboard and press Submit for review." >&2
  exit 1
fi

if [ -n "${GITHUB_OUTPUT:-}" ]; then echo "submitted=true" >> "$GITHUB_OUTPUT"; fi
printf '\n\033[1;32mv%s uploaded and submitted for review\033[0m\n' "$version"
