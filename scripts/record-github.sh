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
  -f query="$(cat $q/open-issues.graphql)" | jq 'map(.data)' > "$out/OpenIssues.json"
jq -r '"open PRs: \(map(.repository.pullRequests.nodes|length)|add), cost \(map(.rateLimit.cost)|add), remaining \(.[-1].rateLimit.remaining)"' "$out/OpenPrs.json"
