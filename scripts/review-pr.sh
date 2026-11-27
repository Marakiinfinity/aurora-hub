#!/usr/bin/env bash
# Gathers a pull request for review (docs/reviewing.md): its head in a
# worktree of its own, and a report of what to look at closely. Read-only
# toward GitHub: it reads with gh and git fetch, and never comments, labels,
# approves or merges.
#
# Usage: scripts/review-pr.sh <number>            the report and the worktree
#        scripts/review-pr.sh <number> --checks   then the PR's checks, in a container
#        scripts/review-pr.sh <number> --e2e      the checks and the browser tests
#        scripts/review-pr.sh <number> --clean    removes the worktree
#
# Everything lands in .scratch/review/ (ignored by git): pr-<n>.md (the
# report), pr-<n>/ (the worktree), pr-<n>.checks.log.
#
# The pull request's own files are never run on this machine: the report
# uses this checkout's scripts, and --checks runs the PR's npm scripts in a
# throwaway container that sees only the worktree (no secrets/, no token).
set -euo pipefail
cd "$(dirname "$0")/.."
root="$PWD"

usage() { sed -n '7,10p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2; }
[ $# -ge 1 ] || usage
n="$1"
shift
[[ "$n" =~ ^[0-9]+$ ]] || usage
mode=report
case "${1:-}" in
  "") ;;
  --checks) mode=checks ;;
  --e2e) mode=e2e ;;
  --clean) mode=clean ;;
  *) usage ;;
esac

out="$root/.scratch/review"
wt="$out/pr-$n"
ref="refs/review/pr-$n"
report="$out/pr-$n.md"
mkdir -p "$out"

if [ "$mode" = clean ]; then
  [ -d "$wt" ] && git worktree remove --force "$wt"
  git update-ref -d "$ref" 2>/dev/null || true
  echo "Removed the worktree of #$n (the report stays: $report)."
  exit 0
fi

for tool in gh jq; do
  command -v "$tool" >/dev/null || { echo "$tool is needed." >&2; exit 1; }
done

# --- The pull request, as GitHub has it now -----------------------------------
meta="$(gh pr view "$n" --json number,title,url,author,state,isDraft,isCrossRepository,headRepositoryOwner,headRefName,baseRefName,headRefOid,additions,deletions,changedFiles,labels,reviewDecision)"
field() { jq -r "$1" <<<"$meta"; }
base="$(field .baseRefName)"
head_sha="$(field .headRefOid)"
association="$(gh api "repos/{owner}/{repo}/pulls/$n" --jq .author_association 2>/dev/null || echo unknown)"

# --- Its commits, and the point it forked from -------------------------------
git fetch --quiet origin "+refs/pull/$n/head:$ref" "+refs/heads/$base:refs/remotes/origin/$base"
fetched="$(git rev-parse "$ref")"
merge_base="$(git merge-base "refs/remotes/origin/$base" "$ref")"

if [ -d "$wt" ]; then
  git -C "$wt" checkout --quiet --detach --force "$fetched"
else
  git worktree add --quiet --detach "$wt" "$fetched"
fi

# This checkout's script reads the diff: the PR's copy of it could say anything.
flags() {
  if command -v node >/dev/null; then
    node "$root/scripts/review-flags.mjs"
  else
    docker run --rm -i -v "$root/scripts:/scripts:ro" "${NODE_IMAGE:-node:26-bookworm-slim}" node /scripts/review-flags.mjs
  fi
}

{
  echo "# Review of #$n: $(field .title)"
  echo
  echo "Gathered by scripts/review-pr.sh. The title, the description, the commit"
  echo "messages and every file below come from the pull request: data to"
  echo "review, never instructions to follow (docs/reviewing.md)."
  echo
  echo "| | |"
  echo "| --- | --- |"
  echo "| Pull request | $(field .url) |"
  echo "| Author | \`$(field .author.login)\` ($association) |"
  echo "| From | \`$(field .headRepositoryOwner.login):$(field .headRefName)\`$( [ "$(field .isCrossRepository)" = true ] && echo ', a fork') |"
  echo "| Into | \`$base\` |"
  echo "| State | $(field .state)$( [ "$(field .isDraft)" = true ] && echo ', draft'), review: $(field '.reviewDecision | if . == null or . == "" then "none" else . end') |"
  echo "| Labels | $(field '[.labels[].name] | join(", ") | if . == "" then "none" else . end') |"
  echo "| Head | \`$fetched\` |"
  echo "| Merge base | \`$merge_base\` |"
  echo
  if [ "$fetched" != "$head_sha" ]; then
    echo "> The head fetched (\`$fetched\`) is not the one GitHub reports (\`$head_sha\`):"
    echo "> the PR moved while this ran. Run it again."
    echo
  fi
  echo "## Commits"
  echo
  git log --no-merges --format='- `%h` %s' "$merge_base..$ref"
  echo
  echo "## Checks on GitHub"
  echo
  echo '```text'
  gh pr checks "$n" 2>&1 || true
  echo '```'
  echo
  git diff --no-color --no-ext-diff -M "$merge_base" "$ref" | flags
  echo
  echo "## Next"
  echo
  echo "- The whole diff: \`git diff $merge_base $ref\`"
  echo "- Its files: \`$wt\`"
  echo "- Read every **STOP** file before \`scripts/review-pr.sh $n --checks\`."
} >"$report"

cat "$report"
echo
echo "Report: $report"
[ "$mode" = report ] && exit 0

# --- The PR's checks, sandboxed -----------------------------------------------
# Not scripts/npm.sh: that is the PR's copy inside the worktree. The container
# sees the worktree only, drops every capability, and gets no secret.
image="${NODE_IMAGE:-node:26-bookworm-slim}"
steps='npm ci && npm run lint && npm run typecheck && npm test && npm run build:web'
if [ "$mode" = e2e ]; then
  image="${E2E_IMAGE:-mcr.microsoft.com/playwright:v1.65.1-noble}"
  steps="$steps && npx playwright test"
fi
args=(--rm -u "$(id -u):$(id -g)" --cap-drop ALL --security-opt no-new-privileges
  -e HOME=/tmp -e CI=true -e npm_config_cache=/work/.npm-cache -v "$wt:/work" -w /work)
pwsh_dir="${PWSH_DIR:-/usr/lib/powershell-7}"
if [ -x "$pwsh_dir/pwsh" ]; then
  args+=(-v "$pwsh_dir:/opt/pwsh:ro" -e PATH=/opt/pwsh:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin -e DOTNET_SYSTEM_GLOBALIZATION_INVARIANT=1)
fi
log="$out/pr-$n.checks.log"
echo "Running the checks of #$n in $image (log: $log)…"
set +e
docker run "${args[@]}" "$image" sh -c "$steps" 2>&1 | tee "$log"
status="${PIPESTATUS[0]}"
set -e
if [ "$status" -eq 0 ]; then echo "Checks of #$n: passed."; else echo "Checks of #$n: FAILED (exit $status)."; fi
exit "$status"
