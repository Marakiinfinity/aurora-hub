#!/usr/bin/env bash
# Creates the labels the PR conventions check sets and the release notes
# group by (docs/maintaining.md, "Labels") when the repository lacks them:
# the types, `breaking` and the areas of scripts/pr-conventions.mjs, with
# the colours of scripts/labels.mjs. Keeps every other label, and never
# changes one that exists. Run it again after adding a type or an area.
# Port of the Aurora Viewer's scripts/setup-labels.ps1.
#
# Usage: scripts/setup-labels.sh [--dry-run]
#   --dry-run  lists what it would create, and creates nothing
#
# Needs gh, signed in with write access to the repository.
set -euo pipefail

usage() { sed -n '9,10p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2; }

dry=0
case "${1:-}" in
  '') ;;
  --dry-run) dry=1 ;;
  *) usage ;;
esac
[ "$#" -le 1 ] || usage

cd "$(dirname "$0")/.."
missing="$(gh label list --limit 500 --json name | scripts/npm.sh run --silent labels)"
if [ -z "$missing" ]; then
  echo "setup-labels: every label is there."
  exit 0
fi
while IFS=$'\t' read -r name color description; do
  if [ "$dry" = 1 ]; then
    echo "would create: $name (#$color) $description"
  else
    gh label create "$name" --color "$color" --description "$description"
    echo "created: $name"
  fi
done <<<"$missing"
