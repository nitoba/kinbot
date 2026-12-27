#!/usr/bin/env bash
# Whether every check already passed on exactly the files of this commit: on the commit itself, or, for a merge that added nothing, on
# the pull request's head (the same tree). Prints `true` or `false`; what can't be told is `false`, and the checks run.
# Needs the commit's parents (`fetch-depth: 2`), `gh` and GITHUB_REPOSITORY.
set -uo pipefail
tree="$(git rev-parse "HEAD^{tree}")" || { echo false; exit 0; }
for commit in $(git rev-list --parents --max-count=1 HEAD); do
  [ "$(git rev-parse "$commit^{tree}" 2>/dev/null)" = "$tree" ] || continue
  passed="$(gh api "repos/$GITHUB_REPOSITORY/actions/workflows/check.yml/runs?head_sha=$commit&status=success&per_page=1" --jq .total_count 2>/dev/null)"
  if [ "${passed:-0}" -gt 0 ] 2>/dev/null; then
    echo "Every check passed on $commit, which has these same files." >&2
    echo true
    exit 0
  fi
done
echo false
