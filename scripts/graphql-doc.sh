#!/usr/bin/env bash
# Prints GraphQL documents of src/github/queries/ followed by every fragment
# they spread, and the fragments those spread, each once: the document the
# Hub sends (src/github/queries.ts). The scripts that send the Hub's queries
# with `gh api graphql` build them here, so a fragment a query gains never
# goes missing from theirs (it did: ClaimFields, from #141, broke
# `review-pr.sh --list` and record-github.sh's OpenPrs).
#
# Usage: scripts/graphql-doc.sh <name>...   open-prs for src/github/queries/open-prs.graphql
#        ... | scripts/graphql-doc.sh -      a document on stdin, as one of the names
set -euo pipefail
q="$(cd "$(dirname "$0")/.." && pwd -P)/src/github/queries"
[ $# -gt 0 ] || { sed -n '9,10p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2; }

doc=
for a in "$@"; do
  if [ "$a" = - ]; then doc+="$(cat)"$'\n'; else doc+="$(cat "$q/$a.graphql")"$'\n'; fi
done

# Comments left out: a `...Name` in one is no spread.
names() { sed 's/#.*//' <<<"$doc" | grep -oE "$1" | sed -E "s/$2//" | sort -u || true; }
while true; do
  defined="$(names '^fragment +[A-Za-z_][A-Za-z0-9_]*' '^fragment +')"
  # `...on Type` without a space is an inline fragment, not a spread.
  missing="$(comm -23 <(names '\.\.\.[A-Za-z_][A-Za-z0-9_]*' '^\.\.\.' | grep -vx on || true) <(printf '%s\n' "$defined"))"
  [ -n "$missing" ] || break
  for f in $missing; do
    file="$(grep -lE "^fragment +$f( |\$)" "$q"/*.graphql | head -n1 || true)"
    [ -n "$file" ] || { echo "graphql-doc: no fragment $f in $q" >&2; exit 1; }
    doc+="$(cat "$file")"$'\n'
  done
done
printf '%s' "$doc"
