#!/usr/bin/env bash
# Starts a task in a git worktree of its own, from an up-to-date origin/main,
# so tasks done in parallel (by people or agents) never share a checkout.
# AGENTS.md, "One worktree per task".
#
# Usage: scripts/new-task.sh <kind> <name> [--no-install]
#   kind  a type of the PR title (CONTRIBUTING.md): feat, fix, docs…
#   name  in English, lower case, words joined by dashes: merge-queue-timer.
#         A task of the Plan starts with its item's key, ah-176-undo-countdown:
#         the Plan links the branch and its pull request to AH-176 (AGENTS.md).
#
# Makes ../aurora-hub-work/<name> next to the main checkout (HUB_WORK_DIR, an
# absolute path, to change it) on the branch <kind>/<name>, then runs
# `scripts/npm.sh ci` there: each worktree has its own node_modules.
# scripts/end-task.sh removes it once its pull request is merged.
set -euo pipefail

usage() { sed -n '6,10p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2; }
die() { echo "new-task: $*" >&2; exit 1; }

install=1
args=()
for a in "$@"; do
  case "$a" in
    --no-install) install=0 ;;
    -*) usage ;;
    *) args+=("$a") ;;
  esac
done
[ "${#args[@]}" -eq 2 ] || usage
kind="${args[0]}"
name="${args[1]}"

cd "$(dirname "$0")/.."
# The main checkout: the first worktree git lists, wherever this runs from.
main="$(git worktree list --porcelain | sed -n '1s/^worktree //p')"

# The kinds are the PR title types, so the branch and the title agree.
kinds="$(sed -n '/^export const TYPES = {/,/^};/p' scripts/pr-conventions.mjs | sed -n 's/^  \([a-z]*\): {.*/\1/p')"
[ -n "$kinds" ] || die "couldn't read the title types of scripts/pr-conventions.mjs."
grep -qx -- "$kind" <<<"$kinds" || die "'$kind' is not a title type: $(tr '\n' ' ' <<<"$kinds")"
[[ "$name" =~ ^[a-z0-9]+(-[a-z0-9]+)*$ && ${#name} -le 50 ]] ||
  die "the name is lower case words joined by dashes, at most 50 characters: merge-queue-timer"

branch="$kind/$name"
work="${HUB_WORK_DIR:-$(dirname "$main")/aurora-hub-work}"
[[ "$work" == /* ]] || die "HUB_WORK_DIR is an absolute path."
work="$(realpath -m -- "$work" 2>/dev/null || echo "$work")"
dir="$work/$name"
# Not inside a checkout: its tools (Biome, git status) would see the task's files.
while IFS= read -r -d '' field; do
  case "$field" in
    "worktree "*) [[ "$work/" != "${field#worktree }/"* ]] || die "$work is inside the checkout ${field#worktree }." ;;
  esac
done < <(git worktree list --porcelain -z)

[ ! -e "$dir" ] || die "$dir already exists."
git show-ref --verify --quiet "refs/heads/$branch" && die "the branch $branch already exists here."
# Not FETCH_HEAD: a `git pull` may be reading it in the main checkout.
git fetch --quiet --no-write-fetch-head origin main
# The full ref: a bare name would also match someone/<kind>/<name>.
if [ -n "$(git ls-remote origin "refs/heads/$branch")" ]; then
  die "the branch $branch already exists on origin."
fi

mkdir -p "$work"
# No upstream: the first push names the branch (git push -u origin HEAD), so a
# plain `git push` can never land on main.
git worktree add --quiet --no-track -b "$branch" "$dir" origin/main
echo "Task $name: $dir, on $branch from origin/main ($(git rev-parse --short origin/main))."

if [ "$install" = 1 ]; then
  echo "Installing its packages (scripts/npm.sh ci)…"
  "$dir/scripts/npm.sh" ci --no-audit --no-fund --loglevel=error >/dev/null ||
    die "npm ci failed in $dir: run scripts/npm.sh ci there again."
fi

cat <<EOF

Next:
  cd $(printf '%q' "$dir")
  … commit, then: git push -u origin HEAD, and open the pull request
Once it is merged:
  scripts/end-task.sh $name
EOF
