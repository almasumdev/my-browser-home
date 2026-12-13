#!/usr/bin/env bash
# What does a deploy need to touch? Compares two commits and prints rules= and hosting=
# (true or false); appends them to $GITHUB_OUTPUT when that is set.
#
#   scripts/ci-changes.sh <base> [head]
#
# An empty or unknown <base> (first deploy, a manual "everything" run, a rewritten
# history) means everything changed.
set -euo pipefail
cd "$(dirname "$0")/.."

base=${1:-}
head=${2:-HEAD}
rules=false
hosting=false

if [ -z "$base" ] || ! git cat-file -e "$base^{commit}" 2>/dev/null; then
  echo "No usable base commit, treating everything as changed."
  rules=true
  hosting=true
else
  changed=$(git diff --name-only "$base" "$head")
  if grep -qE '^(firestore\.rules|\.firebaserc)$' <<<"$changed"; then rules=true; fi
  if grep -qE '^(site/|firebase\.json$|\.firebaserc$)' <<<"$changed"; then hosting=true; fi
fi

echo "rules=$rules"
echo "hosting=$hosting"
if [ -n "${GITHUB_OUTPUT:-}" ]; then
  printf 'rules=%s\nhosting=%s\n' "$rules" "$hosting" >> "$GITHUB_OUTPUT"
fi
