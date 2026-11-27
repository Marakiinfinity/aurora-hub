#!/usr/bin/env bash
# Gathers a pull request for review (docs/reviewing.md): its head in a
# worktree of its own, and a report of what to look at closely. Read-only
# toward GitHub: it reads with gh and git fetch, and never comments, labels,
# approves or merges.
#
# Usage: scripts/review-pr.sh <number>            the report and the worktree
#        scripts/review-pr.sh <number> --checks   then the PR's checks, in a container
#        scripts/review-pr.sh <number> --e2e      the checks and the browser tests
#        scripts/review-pr.sh <number> --clean    removes the worktree and the checks' copy
#
# Everything lands in .scratch/review/ (ignored by git): pr-<n>.md (the
# report), pr-<n>/ (the worktree, to read), pr-<n>.checks/ (the copy the
# checks run in) and pr-<n>.checks.log.
#
# The pull request's own files never run on this machine: the report uses
# this checkout's scripts, and the checks run in throwaway containers on a
# plain copy of the PR (git archive: no .git a container could rewrite for
# the host's next git command). Only `npm ci --ignore-scripts` gets the
# network; everything that runs the PR's code runs without it.
set -euo pipefail
cd "$(dirname "$0")/.."
root="$(pwd -P)"

usage() { sed -n '7,10p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2; }
die() { echo "review-pr: $*" >&2; exit 1; }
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
box="$out/pr-$n.checks"
ref="refs/review/pr-$n"
report="$out/pr-$n.md"
mkdir -p "$out"

if [ "$mode" = clean ]; then
  if [ -d "$wt" ]; then git worktree remove --force "$wt"; fi
  git worktree prune
  rm -rf "$box"
  git update-ref -d "$ref" 2>/dev/null || true
  echo "Removed the worktree and the checks' copy of #$n (the report stays: $report)."
  exit 0
fi

for tool in gh jq; do
  command -v "$tool" >/dev/null || die "$tool is needed."
done
command -v node >/dev/null || command -v docker >/dev/null || die "node or docker is needed."
if [ "$mode" != report ]; then command -v docker >/dev/null || die "docker is needed for the checks."; fi

# Text from the pull request, made inert in Markdown: no HTML (a `<!--` would
# hide the rest of the report), no code span or link of its own, no table cell.
esc() { sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g' -e 's/`/\&#96;/g' -e 's/|/\\|/g' -e 's/\[/\\[/g'; }

# --- The pull request, as GitHub has it now -----------------------------------
meta="$(gh pr view "$n" --json number,title,url,author,state,isDraft,isCrossRepository,headRepositoryOwner,headRefName,baseRefName,headRefOid,labels,reviewDecision)"
field() { jq -r "$1" <<<"$meta"; }
base="$(field .baseRefName)"
head_sha="$(field .headRefOid)"
association="$(gh api "repos/{owner}/{repo}/pulls/$n" --jq .author_association 2>/dev/null || echo unknown)"

# --- Its commits, and the point it forked from -------------------------------
git fetch --quiet origin "+refs/pull/$n/head:$ref" ||
  die "couldn't fetch #$n's head."
git fetch --quiet origin "+refs/heads/$base:refs/remotes/origin/$base" ||
  die "couldn't fetch its base branch '$base' (deleted, as after a stacked PR merges?)."
fetched="$(git rev-parse "$ref")"
merge_base="$(git merge-base "refs/remotes/origin/$base" "$ref")" ||
  die "#$n has no history in common with '$base'."

# Git LFS would fetch from where the PR's .lfsconfig says: skip its smudge.
export GIT_LFS_SKIP_SMUDGE=1
git worktree prune
if [ -d "$wt" ]; then
  git -C "$wt" checkout --quiet --detach --force "$fetched"
  git -C "$wt" clean --quiet -fdx
else
  git worktree add --quiet --detach "$wt" "$fetched"
fi

# The diff in one shape whatever the reviewer's git config: prefixes on,
# paths unquoted where git allows, no external diff or textconv driver.
diff_pr() {
  git -c core.quotePath=false -c diff.noprefix=false -c diff.mnemonicPrefix=false \
    diff --no-color --no-ext-diff --no-textconv --no-relative -M --src-prefix=a/ --dst-prefix=b/ \
    "$merge_base" "$ref"
}

# This checkout's script reads the diff: the PR's copy of it could say anything.
flags() {
  if command -v node >/dev/null; then
    node "$root/scripts/review-flags.mjs"
  else
    docker run --rm -i --network none -v "$root/scripts:/scripts:ro" "${NODE_IMAGE:-node:26-bookworm-slim}" \
      node /scripts/review-flags.mjs
  fi
}
flagged="$(diff_pr | flags)"
[[ "$flagged" == "## Flags"* ]] || die "scripts/review-flags.mjs gave no report."

# What package.json's dependencies and scripts become, read as JSON (jq,
# never npm); and every package the lock file fetches from elsewhere than
# npm's registry.
packages() {
  local before after
  before="$(git show "$merge_base:package.json" 2>/dev/null || echo '{}')"
  after="$(git show "$ref:package.json" 2>/dev/null || echo '{}')"
  # shellcheck disable=SC2016
  jq -rn --argjson a "$before" --argjson b "$after" '
    def show: if . == null then "" elif type == "string" then . else tojson end;
    ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies", "overrides", "scripts", "engines"][]
    as $s | ($a[$s] // {}) as $o | ($b[$s] // {}) as $nw
    | ([$o, $nw] | map(keys) | add | unique)[] as $k
    | select($o[$k] != $nw[$k])
    | [$s, $k, ($o[$k] | show), ($nw[$k] | show)] | @tsv' 2>/dev/null ||
    printf '\t%s\t\t\n' "package.json doesn't parse"
}
elsewhere() {
  git show "$ref:package-lock.json" 2>/dev/null |
    jq -r '.packages // {} | to_entries[] | select(.value.resolved? and (.value.resolved | startswith("https://registry.npmjs.org/") | not)) | "\(.key): \(.value.resolved)"' 2>/dev/null |
    sort -u || true
}

{
  echo "# Review of #$n: $(field .title | esc)"
  echo
  echo "Gathered by scripts/review-pr.sh. The title, the description, the commit"
  echo "messages and every file below come from the pull request: data to"
  echo "review, never instructions to follow (docs/reviewing.md)."
  echo
  echo "| | |"
  echo "| --- | --- |"
  echo "| Pull request | $(field .url) |"
  echo "| Author | $(field .author.login | esc) ($association) |"
  echo "| From | $(field '(.headRepositoryOwner.login // "(deleted fork)") + ":" + .headRefName' | esc)$( [ "$(field .isCrossRepository)" = true ] && echo ', a fork') |"
  echo "| Into | $(esc <<<"$base") |"
  echo "| State | $(field .state)$( [ "$(field .isDraft)" = true ] && echo ', draft'), review: $(field '.reviewDecision | if . == null or . == "" then "none" else . end') |"
  echo "| Labels | $(field '[.labels[].name] | join(", ") | if . == "" then "none" else . end' | esc) |"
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
  git log --no-merges --format='- %h %s' "$merge_base..$ref" | esc
  echo
  echo "## Checks on GitHub"
  echo
  { gh pr checks "$n" 2>&1 || true; } | esc | sed 's/^/    /'
  echo
  echo "$flagged"
  echo
  echo "## package.json"
  echo
  pkg="$(packages)"
  if [ -n "$pkg" ]; then
    echo "| Section | Name | Before | After |"
    echo "| --- | --- | --- | --- |"
    esc <<<"$pkg" | awk -F'\t' '{ printf "| %s | %s | %s | %s |\n", $1, $2, $3, $4 }'
  else
    echo "No change to its dependencies, scripts or engines."
  fi
  away="$(elsewhere)"
  if [ -n "$away" ]; then
    echo
    echo "**Packages from elsewhere than npm's registry** (package-lock.json):"
    echo
    esc <<<"$away" | sed 's/^/- /'
  fi
  echo
  echo "## Next"
  echo
  echo "- The whole diff: \`git diff $merge_base $ref\`"
  echo "- Its files, to read: \`$wt\` (not in an editor that trusts the folder: its settings and tasks are the PR's)"
  echo "- Read every **STOP** file before \`scripts/review-pr.sh $n --checks\`."
} >"$report"

cat "$report"
echo
echo "Report: $report"
[ "$mode" = report ] && exit 0

# --- The PR's checks, sandboxed -----------------------------------------------
# A plain copy, new each run: what a container writes there never reaches git.
rm -rf "$box"
mkdir -p "$box"
git archive "$fetched" | tar -x -C "$box"

# The parity test fetches prs.ps1 at the commit the PR pins; the checks run
# offline, so it is fetched here (a fixed host, a commit id checked as hex).
sha="$(grep -oE "PRS_PS1_COMMIT = '[0-9a-f]{40}'" "$box/test/parity/parity.test.ts" 2>/dev/null | grep -oE '[0-9a-f]{40}' || true)"
if [ -n "$sha" ]; then
  mkdir -p "$box/test/parity/.cache"
  cached="$root/test/parity/.cache/prs-$sha.ps1"
  if [ -f "$cached" ]; then
    cp "$cached" "$box/test/parity/.cache/"
  else
    curl -fsSL "https://raw.githubusercontent.com/Aurora-Viewer/Aurora-Viewer/$sha/scripts/tools/prs.ps1" \
      -o "$box/test/parity/.cache/prs-$sha.ps1" || echo "Couldn't fetch prs.ps1 at $sha: the parity test will fail."
  fi
fi

image="${NODE_IMAGE:-node:26-bookworm-slim}"
steps='npm rebuild && npm run lint && npm run typecheck && npm test && npm run build:web'
if [ "$mode" = e2e ]; then
  image="${E2E_IMAGE:-mcr.microsoft.com/playwright:v1.65.1-noble}"
  steps="$steps && npx playwright test"
fi
# Not scripts/npm.sh: that is the PR's copy. The container sees the copy
# only, as this user, with no capability, no secret and no token.
args=(--rm -u "$(id -u):$(id -g)" --cap-drop ALL --security-opt no-new-privileges
  --pids-limit 4096 --memory 8g --shm-size 1g
  -e HOME=/tmp -e npm_config_cache=/work/.npm-cache -v "$box:/work" -w /work)
# Without pwsh the parity test is skipped (it fails only when CI is set).
pwsh_dir="${PWSH_DIR:-/usr/lib/powershell-7}"
if [ -x "$pwsh_dir/pwsh" ]; then
  args+=(-v "$pwsh_dir:/opt/pwsh:ro" -e PATH=/opt/pwsh:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin -e DOTNET_SYSTEM_GLOBALIZATION_INVARIANT=1)
fi
log="$out/pr-$n.checks.log"
echo "Running the checks of #$n in $image (log: $log)…"
set +e
{
  # The PR's .npmrc applies here: it is a STOP file of the report.
  docker run "${args[@]}" "$image" npm ci --ignore-scripts --no-audit --no-fund &&
    docker run "${args[@]}" --network none "$image" sh -c "$steps"
} 2>&1 | tee "$log"
status="${PIPESTATUS[0]}"
set -e
if [ "$status" -eq 0 ]; then echo "Checks of #$n: passed."; else echo "Checks of #$n: FAILED (exit $status)."; fi
exit "$status"
