#!/usr/bin/env bash
# Create and push a lightweight tag from CI, if it does not exist yet.
#
#   GH_TOKEN=... scripts/ci-tag.sh <tag> [commit]
#
# The token goes in through git's environment config, not an argument or a file.
set -euo pipefail

tag=${1:?usage: ci-tag.sh <tag> [commit]}
commit=${2:-${GITHUB_SHA:-HEAD}}

header="AUTHORIZATION: basic $(printf 'x-access-token:%s' "$GH_TOKEN" | base64 | tr -d '\n')"
export GIT_CONFIG_COUNT=1
export GIT_CONFIG_KEY_0="http.https://github.com/.extraheader"
export GIT_CONFIG_VALUE_0="$header"

if git ls-remote --exit-code --tags origin "refs/tags/$tag" >/dev/null 2>&1; then
  echo "Tag $tag already exists."
else
  git tag "$tag" "$commit"
  git push origin "refs/tags/$tag"
fi
