#!/usr/bin/env bash
# Collect review material locally. Only the editor decides what goes in the release notes.
set -euo pipefail

usage() {
  echo "Usage: scripts/release_notes.sh PREVIOUS_TAG [TARGET_REF]"
  echo "Example: scripts/release_notes.sh v0.1.3 v0.1.4"
}

if [[ ${1:-} == --help ]]; then
  usage
  exit 0
fi
if (( $# < 1 || $# > 2 )) || [[ ! $1 =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  usage >&2
  exit 2
fi

cd "$(git rev-parse --show-toplevel)"
repo=https://github.com/cdalamagkas/tagmonia
previous=$1
base=$(git rev-parse --verify "refs/tags/$previous^{commit}")
target=$(git rev-parse --verify --end-of-options "${2-HEAD}^{commit}")
if ! git merge-base --is-ancestor "$base" "$target"; then
  echo "The target must descend from $previous. Check the refs and fetch any missing history." >&2
  exit 1
fi
if [[ $base == "$target" ]]; then
  echo "No commits since $previous at this target." >&2
  exit 1
fi
range=$base..$target

printf '# Release notes source material\n\n'
printf '[Compare %s with %s](%s/compare/%s...%s)\n' "$previous" "${target:0:7}" "$repo" "$previous" "$target"

# GitHub's default merge subject and the PR number appended to squash subjects.
printf '\n## Pull requests identified in Git history\n\n'
numbers=$(git log --first-parent --format=%s "$range" |
  sed -nE 's/^Merge pull request #([0-9]+) .*/\1/p; s/^.*\(#([0-9]+)\)$/\1/p' |
  sort -nu)
if [[ -n $numbers ]]; then
  while read -r number; do
    printf -- '- [#%s](%s/pull/%s)\n' "$number" "$repo" "$number"
  done <<< "$numbers"
else
  echo "No PR numbers found. Check merged pull requests on GitHub."
fi

printf '\n## Commits\n\n'
git log --reverse --no-merges --format="- [%h]($repo/commit/%H) %s" "$range"

printf '\n## Database migration changes\n\n'
migrations=$(git diff --name-status "$base" "$target" -- server/db/migrations/)
printf '%s\n' "${migrations:-No migration files changed.}"
