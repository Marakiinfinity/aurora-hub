#!/usr/bin/env bash
# Records the Hub's backfill queries with your `gh` login, for
# `npm run backfill -- --replay <dir>` and the acceptance check without the
# App. Spends your own GraphQL quota, once: a few points, and about 100 more
# (three minutes) for the history of merged PRs and releases.
# Recordings hold real logins and comments: keep them out of git (.scratch/).
# Usage: scripts/record-github.sh <out-dir> [owner] [name]
set -euo pipefail
cd "$(dirname "$0")/.."
out="${1:?out dir}"; owner="${2:-Aurora-Viewer}"; name="${3:-Aurora-Viewer}"
# Each query with the fragments it spreads, as the Hub sends it.
doc() { scripts/graphql-doc.sh "$1"; }
mkdir -p "$out"
gh api graphql --paginate --slurp -F owner="$owner" -F name="$name" \
  -f query="$(doc open-prs)" | jq 'map(.data)' > "$out/OpenPrs.json"
gh api graphql -F owner="$owner" -F name="$name" \
  -f query="$(doc merged-prs)" | jq '[.data]' > "$out/MergedPrs.json"
gh api graphql --paginate --slurp -F owner="$owner" -F name="$name" \
  -f query="$(doc open-issues)" | jq 'map(.data)' > "$out/OpenIssues.json"
gh api graphql --paginate --slurp -F owner="$owner" -F name="$name" \
  -f query="$(doc merged-history)" | jq 'map(.data)' > "$out/MergedHistory.json"
gh api graphql --paginate --slurp -F owner="$owner" -F name="$name" \
  -f query="$(doc release-history)" | jq 'map(.data)' > "$out/ReleaseHistory.json"
gh api graphql -F owner="$owner" -F name="$name" \
  -f query="$(doc repo-state)" | jq '[.data]' > "$out/RepoState.json"
gh api graphql --paginate --slurp -F owner="$owner" -F name="$name" \
  -f query="$(doc crash-issues)" | jq 'map(.data)' > "$out/CrashIssues.json"
gh api graphql --paginate --slurp -F owner="$owner" -F name="$name" \
  -f query="$(doc qa-issues)" | jq 'map(.data)' > "$out/QaIssues.json"
# Two REST requests (core quota): the latest merge-queue runs and TASKS.md.
gh api "repos/$owner/$name/actions/runs?event=merge_group&per_page=10" > "$out/QueueRuns.json"
gh api -H 'Accept: application/vnd.github.raw+json' "repos/$owner/$name/contents/TASKS.md" > "$out/TASKS.md"
jq -r '"open PRs: \(map(.repository.pullRequests.nodes|length)|add), cost \(map(.rateLimit.cost)|add), remaining \(.[-1].rateLimit.remaining)"' "$out/OpenPrs.json"
