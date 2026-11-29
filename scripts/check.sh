#!/usr/bin/env bash
# The checks of a pull request, in the order CI runs them, stopping at the
# first that fails: lint, typecheck, the unit tests, the web build and the
# browser tests. AGENTS.md, "Before a pull request". Port of the Aurora
# Viewer's scripts/check.ps1.
#
# Usage: scripts/check.sh            every check
#        scripts/check.sh --no-e2e   all but the browser tests
#
# Each runs in a container through scripts/npm.sh; the browser tests in the
# Playwright image of the version package-lock.json installs (E2E_IMAGE
# to change it).
set -euo pipefail

usage() { sed -n '7,8p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2; }

e2e=1
for a in "$@"; do
  case "$a" in
    --no-e2e) e2e=0 ;;
    *) usage ;;
  esac
done

cd "$(dirname "$0")/.."
# The browsers of the image must match the installed @playwright/test.
playwright="$(sed -n '/"node_modules\/@playwright\/test": {/,/}/s/.*"version": "\([^"]*\)".*/\1/p' package-lock.json)"
[ -n "$playwright" ] || { echo "check: couldn't read the @playwright/test version of package-lock.json." >&2; exit 1; }
e2e_image="${E2E_IMAGE:-mcr.microsoft.com/playwright:v$playwright-noble}"

step() {
  local name="$1"
  shift
  printf '\n== %s\n' "$name"
  if ! "$@"; then
    printf '\ncheck: %s failed.\n' "$name" >&2
    exit 1
  fi
}

step lint scripts/npm.sh run lint
step typecheck scripts/npm.sh run typecheck
step tests scripts/npm.sh test
step 'web build' scripts/npm.sh run build:web
if [ "$e2e" = 1 ]; then
  step 'browser tests' env NODE_IMAGE="$e2e_image" scripts/npm.sh run test:e2e
else
  printf '\n== browser tests: skipped (--no-e2e)\n'
fi
printf '\ncheck: all passed.\n'
