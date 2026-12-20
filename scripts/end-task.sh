#!/usr/bin/env bash
# Ends a task once its pull request is merged: removes its worktree and its
# local branch. Any worktree of the repository counts as a task, the ones
# scripts/new-task.sh makes and the ones other tools make.
# AGENTS.md, "One worktree per task".
#
# Usage: scripts/end-task.sh --list           every task, and which can end
#        scripts/end-task.sh <name>           ends one (its folder name, its path or its branch)
#        scripts/end-task.sh <name> --force   ends it though work would be lost (never a locked one)
#
# Without --force it ends a task only when nothing would be lost:
# - its pull request, one of this repository's own (not a fork's), is merged,
#   and the branch's commit is one that pull request had;
# - the worktree has no uncommitted change, and no ignored file but build
#   outputs and its .scratch/ (.env, hub.config.yaml or secrets/ keep it):
#   what must stay is moved out of .scratch/ before the task ends;
# - it isn't locked, and isn't on the default branch.
# Never, even with --force: a locked worktree, the default branch, a
# worktree that holds another task's, or any task but the one named.
# Pull requests are squash-merged, so git can't tell a merged branch from an
# unmerged one: the pull request's state is the test. Read-only toward
# GitHub (gh pr list, git fetch); GitHub deletes a merged branch there.
# It assumes a clone of this repository as origin, not of a fork.
set -euo pipefail

usage() { sed -n '7,9p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2; }
die() { echo "end-task: $*" >&2; exit 1; }

force=0
target=
case "$#:${1:-}:${2:-}" in
  1:--list:) target=--list ;;
  1:-*:) usage ;;
  1:*:) target="$1" ;;
  2:*:--force) target="$1"; force=1 ;;
  *) usage ;;
esac
[[ "$target" != -* || "$target" == --list ]] || usage
# A path is the caller's: resolve it before leaving their folder.
abs="$(realpath -m -- "$target" 2>/dev/null || echo "$target")"

cd "$(dirname "$0")/.."
# Other tasks may be working now: reading their status must not take their index lock.
export GIT_OPTIONAL_LOCKS=0
command -v gh >/dev/null || die "gh is needed."
command -v jq >/dev/null || die "jq is needed."

# The worktrees, from git's NUL-separated listing: a path, a branch or none,
# a commit and a lock can hold any character, and an empty field must stay
# empty. The first is the main checkout.
paths=() branches=() locks=()
while IFS= read -r -d '' field; do
  case "$field" in
    "worktree "*) paths+=("${field#worktree }"); branches+=(""); locks+=("") ;;
    "branch refs/heads/"*) branches[${#branches[@]}-1]="${field#branch refs/heads/}" ;;
    locked) locks[${#locks[@]}-1]="locked" ;;
    "locked "*) locks[${#locks[@]}-1]="locked: ${field#locked }" ;;
  esac
done < <(git worktree list --porcelain -z)
main="${paths[0]}"
default="$(git symbolic-ref --quiet --short refs/remotes/origin/HEAD 2>/dev/null || echo origin/main)"
default="${default#origin/}"

# This repository's own pull requests, newest first, read once. Without
# GitHub nothing can be shown merged, so nothing ends.
if ! prs="$(gh pr list --state all --limit 500 --json number,state,headRefName,headRefOid,isCrossRepository 2>/dev/null)"; then
  echo "end-task: GitHub can't be read: no task can be shown merged." >&2
  prs='[]'
fi
pr_of() {
  jq -c --arg b "$1" 'map(select(.headRefName == $b and (.isCrossRepository | not))) | first // empty' <<<"$prs"
}

# Ignored files a task would lose, build outputs and its .scratch/ aside.
GENERATED='^(node_modules|\.npm-cache|dist|web/dist|coverage|test-results|playwright-report|test/parity/\.cache|desktop/target|desktop/gen|\.scratch)/$'
# Said, as it goes for good: what was left there unmoved is lost.
scratch_note() {
  local n
  n="$(find "$1/.scratch" -type f 2>/dev/null | wc -l)"
  if [ "$n" = 1 ]; then printf ', its .scratch/ (1 file) going with it'
  elif [ "$n" -gt 1 ]; then printf ', its .scratch/ (%s files) going with it' "$n"; fi
}
kept_files() {
  git -C "$1" status --porcelain --ignored=matching --untracked-files=normal |
    sed -n 's/^!! //p' | { grep -Ev "$GENERATED" || true; } | awk 'NR <= 5' | paste -sd ' ' -
}

# Whether the branch's commit is one its merged pull request had.
merged_pr() {
  local branch="$1" head="$2" pr number oid
  pr="$(pr_of "$branch")"
  [ -n "$pr" ] || { echo "none"; return; }
  number="$(jq -r .number <<<"$pr")"
  oid="$(jq -r .headRefOid <<<"$pr")"
  case "$(jq -r .state <<<"$pr")" in
    OPEN) echo "open #$number" ;;
    CLOSED) echo "closed #$number" ;;
    MERGED)
      # The PR's head may be gone from the branch: GitHub keeps it under refs/pull.
      git cat-file -e "$oid^{commit}" 2>/dev/null ||
        git fetch --quiet --no-write-fetch-head origin "refs/pull/$number/head" 2>/dev/null || true
      if [ "$head" = "$oid" ] || git merge-base --is-ancestor "$head" "$oid" 2>/dev/null; then
        echo "merged #$number"
      else
        echo "after #$number"
      fi
      ;;
    *) echo "none" ;;
  esac
}

# Another task's worktree inside this one: removing the folder would take it along.
nested() {
  local p
  for p in "${paths[@]}"; do [[ "$p" == "$1/"* ]] && { echo "$p"; return; }; done
  return 0
}

# One task's verdict: "end" or "keep", a tab, and why. The commit judged is
# the branch's own: a folder already gone still has its branch, and maybe
# commits of its own.
verdict() {
  local path="$1" branch="$2" lock="$3" tip="$4" pr status kept inner
  inner="$(nested "$path")"
  if [ -n "$inner" ]; then printf 'keep\tit holds another task: %s\n' "$inner"; return; fi
  if [ -n "$lock" ]; then printf 'keep\t%s (git worktree unlock first: a tool may be using it)\n' "$lock"; return; fi
  if [ -z "$branch" ]; then printf 'keep\tno branch (detached): --force to end it\n'; return; fi
  if [ "$branch" = "$default" ]; then printf 'keep\ton %s, which is never ended\n' "$default"; return; fi
  if [ -d "$path" ]; then
    status="$(git -C "$path" status --porcelain --untracked-files=normal 2>/dev/null)" ||
      { printf "keep\tgit can't read it\n"; return; }
    if [ -n "$status" ]; then printf 'keep\tuncommitted changes\n'; return; fi
    kept="$(kept_files "$path")"
    if [ -n "$kept" ]; then printf 'keep\tignored files that would go with it: %s\n' "$kept"; return; fi
  fi
  pr="$(merged_pr "$branch" "$tip")"
  case "$pr" in
    "merged "*) printf 'end\t%s is merged%s\n' "${pr#merged }" "$([ -d "$path" ] && scratch_note "$path" || echo ', its folder already gone')" ;;
    "after "*) printf "keep\t%s is merged, but the branch has commits it didn't have\n" "${pr#after }" ;;
    "open "*) printf 'keep\t%s is open\n' "${pr#open }" ;;
    "closed "*) printf 'keep\t%s was closed without a merge: --force to end it\n' "${pr#closed }" ;;
    *) printf 'keep\tno pull request of this repository yet\n' ;;
  esac
}
tip_of() { git rev-parse --quiet --verify "refs/heads/$1^{commit}" 2>/dev/null || true; }
# A verdict that can't be reached is a keep, said so, never silence.
judge() { verdict "$@" || printf "keep\tit can't be judged (git or GitHub failed)\n"; }

if [ "$target" = --list ]; then
  [ "${#paths[@]}" -gt 1 ] || { echo "No task: only the main checkout ($main)."; exit 0; }
  for i in "${!paths[@]}"; do
    [ "$i" -gt 0 ] || continue
    b="${branches[$i]}"
    IFS=$'\t' read -r word why < <(judge "${paths[$i]}" "$b" "${locks[$i]}" "$([ -z "$b" ] || tip_of "$b")") ||
      { word=keep why="it can't be judged"; }
    printf '%-4s %q\n     %s, %s\n' "$word" "${paths[$i]}" "${b:-(detached)}" "$why"
  done
  exit 0
fi

# The task: a folder name, a path or a branch; never the main checkout.
match=-1
for i in "${!paths[@]}"; do
  p="${paths[$i]}" b="${branches[$i]}"
  if [ "$p" = "$abs" ] || [ "$(basename -- "$p")" = "$target" ] ||
    { [ -n "$b" ] && { [ "$b" = "$target" ] || [ "${b#*/}" = "$target" ]; }; }; then
    [ "$i" -gt 0 ] || die "that is the main checkout."
    [ "$match" -lt 0 ] || die "'$target' names more than one task: give its path."
    match="$i"
  fi
done
[ "$match" -ge 0 ] || die "no task named '$target' (scripts/end-task.sh --list shows them)."
path="${paths[$match]}" branch="${branches[$match]}" lock="${locks[$match]}"
tip="$([ -z "$branch" ] || tip_of "$branch")"

IFS=$'\t' read -r word why < <(judge "$path" "$branch" "$lock" "$tip") || die "$path can't be judged: it stays."
# Never, even with --force: a lock is another tool's, the default branch
# everyone's, a nested worktree another task's.
[ -z "$lock" ] || die "$path stays: $why."
[ "$branch" != "$default" ] || die "$path stays: $why."
[ -z "$(nested "$path")" ] || die "$path stays: $why."
[ "$word" = end ] || [ "$force" = 1 ] || die "$path stays: $why."

# Leave the folder first: the caller's shell may be in it, this script never is.
cd "$main"
# git removes the record of a folder already gone too; no `worktree prune`,
# which would forget other tasks' records along with it.
if [ "$force" = 1 ]; then git worktree remove --force "$path"; else git worktree remove "$path"; fi
if [ -n "$tip" ]; then
  # Only the commit the verdict judged: one made since keeps the branch.
  # (A squash-merged branch is never an ancestor of main: `branch -d` would refuse it.)
  git update-ref -d "refs/heads/$branch" "$tip" 2>/dev/null ||
    echo "end-task: the branch $branch moved since it was checked: kept." >&2
fi
if [ "$word" = end ]; then
  echo "Ended $path${branch:+ ($branch)}: $why."
else
  echo "Ended $path${branch:+ ($branch)} with --force (it stayed otherwise: $why)."
fi
