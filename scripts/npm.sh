#!/usr/bin/env bash
# Runs npm/npx in a throwaway Node container, so a dev PC needs only Docker.
# Usage: scripts/npm.sh install | scripts/npm.sh test | scripts/npm.sh npx tsc --noEmit
# PWSH_DIR (default /usr/lib/powershell-7) is mounted when present, for the
# parity tests against the Aurora Viewer scripts the Hub ports.
set -euo pipefail
cd "$(dirname "$0")/.."
image="${NODE_IMAGE:-node:26-bookworm-slim}"
args=(--rm -i -u "$(id -u):$(id -g)" -e HOME=/tmp -e npm_config_cache=/work/.npm-cache -v "$PWD:/work" -w /work)
[ -t 0 ] && args+=(-t)
pwsh_dir="${PWSH_DIR:-/usr/lib/powershell-7}"
if [ -x "$pwsh_dir/pwsh" ]; then
  args+=(-v "$pwsh_dir:/opt/pwsh:ro" -e PATH=/opt/pwsh:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin -e DOTNET_SYSTEM_GLOBALIZATION_INVARIANT=1)
fi
[ -n "${PRS_PS1:-}" ] && args+=(-e PRS_PS1)
[ -n "${PR_DESCRIPTION_PS1:-}" ] && args+=(-e PR_DESCRIPTION_PS1)
[ -n "${CRASH_TRIAGE_PS1:-}" ] && args+=(-e CRASH_TRIAGE_PS1)
[ -n "${PR_SLOTS_PS1:-}" ] && args+=(-e PR_SLOTS_PS1)
[ -n "${REVIEW_CLAIM_PS1:-}" ] && args+=(-e REVIEW_CLAIM_PS1)
[ -n "${REVIEW_QUEUE_PS1:-}" ] && args+=(-e REVIEW_QUEUE_PS1)
# Extra docker run arguments, e.g. NPM_DOCKER_ARGS="--network host -e DATABASE_URL=..."
# shellcheck disable=SC2206
[ -n "${NPM_DOCKER_ARGS:-}" ] && args+=($NPM_DOCKER_ARGS)
if [ "${1:-}" = npx ]; then shift; exec docker run "${args[@]}" "$image" npx "$@"; fi
exec docker run "${args[@]}" "$image" npm "$@"
