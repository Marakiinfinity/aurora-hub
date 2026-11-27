#!/usr/bin/env bash
# Records the Hub's backfill queries with your `gh` login, for
# `npm run backfill -- --replay <dir>` and the acceptance check without the
# App. Spends a few points of your own GraphQL quota, once.
# Recordings hold real logins and comments: keep them out of git (.scratch/).
# Usage: scripts/record-github.sh <out-dir> [owner] [name]
set -euo pipefail
cd "$(dirname "$0")/.."
out="${1:?out dir}"; owner="${2:-Aurora-Viewer}"; name="${3:-Aurora-Viewer}"
q=src/github/queries
mkdir -p "$out"
gh api graphql --paginate --slurp -F owner="$owner" -F name="$name" \
  -f query="$(cat $q/open-prs.graphql $q/pr-fields.graphql)" | jq 'map(.data)' > "$out/OpenPrs.json"
gh api graphql -F owner="$owner" -F name="$name" \
  -f query="$(cat $q/merged-prs.graphql $q/pr-fields.graphql)" | jq '[.data]' > "$out/MergedPrs.json"
gh api graphql --paginate --slurp -F owner="$owner" -F name="$name" \
  -f query="$(cat $q/open-issues.graphql $q/issue-fields.graphql)" | jq 'map(.data)' > "$out/OpenIssues.json"
gh api graphql -F owner="$owner" -F name="$name" \
  -f query="$(cat $q/repo-state.graphql $q/head-fields.graphql $q/crash-fields.graphql)" | jq '[.data]' > "$out/RepoState.json"
# Crash reports past RepoState's first 100, as the sync reads them: each page
# from the last change of the one before (the replay serves them in order).
last='.repository.crashes | select(.pageInfo.hasNextPage) | .nodes[-1].updatedAt // empty'
since="$(jq -r ".[0]$last" "$out/RepoState.json")"
pages=()
while [ -n "$since" ]; do
  page="$(gh api graphql -F owner="$owner" -F name="$name" -F crashesSince="$since" \
    -f query="$(cat $q/crash-issues.graphql $q/crash-fields.graphql)" | jq '.data')"
  pages+=("$page")
  next="$(jq -r "$last" <<<"$page")"
  [ "$next" != "$since" ] || break
  since="$next"
done
if [ ${#pages[@]} -gt 0 ]; then printf '%s\n' "${pages[@]}" | jq -s . > "$out/CrashIssues.json"; fi
# Two REST requests (core quota): the latest merge-queue runs and TASKS.md.
gh api "repos/$owner/$name/actions/runs?event=merge_group&per_page=10" > "$out/QueueRuns.json"
gh api -H 'Accept: application/vnd.github.raw+json' "repos/$owner/$name/contents/TASKS.md" > "$out/TASKS.md"
jq -r '"open PRs: \(map(.repository.pullRequests.nodes|length)|add), cost \(map(.rateLimit.cost)|add), remaining \(.[-1].rateLimit.remaining)"' "$out/OpenPrs.json"
