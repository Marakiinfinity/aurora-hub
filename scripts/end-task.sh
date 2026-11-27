#!/usr/bin/env bash
# Ends a task once its pull request is merged or closed: removes its worktree
# and its local branch. Any worktree of the repository counts as a task, the
# ones scripts/new-task.sh makes and the ones other tools make.
# AGENTS.md, "One worktree per task".
#
# Usage: scripts/end-task.sh --list           every task, and which can end
#        scripts/end-task.sh <name>           ends one (its folder name, its path or its branch)
#        scripts/end-task.sh <name> --force   ends it whatever its state: its work is lost
#
# Without --force it ends a task only when nothing would be lost: its pull
# request is merged, the worktree has no uncommitted change, and its commit is
# one the pull request had. Pull requests are squash-merged, so git can't tell
# a merged branch from an unmerged one: the pull request's state is the test.
# Read-only toward GitHub; the remote branch is GitHub's to delete on merge.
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

cd "$(dirname "$0")/.."
command -v gh >/dev/null || die "gh is needed."
command -v jq >/dev/null || die "jq is needed."

# Every worktree but the main checkout, as path<TAB>branch<TAB>head.
worktrees() {
  # A blank line ends each record, the last one included; the first is main's.
  git worktree list --porcelain | awk '
    function flush() { if (path != "" && n++ > 0) print path "\t" branch "\t" head; path = "" }
    /^worktree / { flush(); path = substr($0, 10); branch = ""; head = "" }
    /^HEAD / { head = $2 }
    /^branch / { branch = substr($0, 19) }
    /^$/ { flush() }
    END { flush() }'
}
main="$(git worktree list --porcelain | sed -n '1s/^worktree //p')"

# The repository's pull requests, newest first, once: number, state, branch, head.
prs="$(gh pr list --state all --limit 300 --json number,state,headRefName,headRefOid)"
pr_of() { jq -c --arg b "$1" 'map(select(.headRefName == $b)) | first // empty' <<<"$prs"; }

dirty() { [ -n "$(git -C "$1" status --porcelain --untracked-files=normal 2>/dev/null)" ]; }

# Why a task can or can't end, in one word and a reason.
verdict() {
  local path="$1" branch="$2" head="$3" pr state number oid
  if [ ! -d "$path" ]; then echo "end	its folder is already gone"; return; fi
  if [ -z "$branch" ]; then echo "keep	no branch (detached): --force to end it"; return; fi
  if dirty "$path"; then echo "keep	uncommitted changes"; return; fi
  pr="$(pr_of "$branch")"
  if [ -z "$pr" ]; then echo "keep	no pull request yet"; return; fi
  state="$(jq -r .state <<<"$pr")"
  number="$(jq -r .number <<<"$pr")"
  oid="$(jq -r .headRefOid <<<"$pr")"
  case "$state" in
    OPEN) echo "keep	#$number is open" ;;
    CLOSED) echo "keep	#$number was closed without a merge: --force to end it" ;;
    MERGED)
      # Commits made after the merge would be lost: the head must be one the PR had.
      if [ "$head" = "$oid" ]; then
        echo "end	#$number is merged"
      elif git fetch --quiet origin "refs/pull/$number/head" 2>/dev/null &&
        git merge-base --is-ancestor "$head" FETCH_HEAD; then
        echo "end	#$number is merged"
      else
        echo "keep	#$number is merged, but this worktree has commits it didn't have"
      fi
      ;;
    *) echo "keep	#$number is $state" ;;
  esac
}

if [ "$target" = --list ]; then
  found=0
  while IFS=$'\t' read -r path branch head; do
    found=1
    IFS=$'\t' read -r word why < <(verdict "$path" "$branch" "$head")
    printf '%-4s %s\n     %s, %s\n' "$word" "$path" "${branch:-(detached)}" "$why"
  done < <(worktrees)
  [ "$found" = 1 ] || echo "No task: only the main checkout ($main)."
  exit 0
fi

# The task: a folder name, a path or a branch; never the main checkout.
if [ "$target" = "$main" ] || [ "$target" = "$(basename "$main")" ]; then die "that is the main checkout."; fi
match=
while IFS=$'\t' read -r path branch head; do
  if [ "$path" = "$target" ] || [ "$(basename "$path")" = "$target" ] || [ "$branch" = "$target" ] ||
    [ "${branch#*/}" = "$target" ]; then
    [ -z "$match" ] || die "'$target' names more than one task: give its path."
    match="$path	$branch	$head"
  fi
done < <(worktrees)
[ -n "$match" ] || die "no task named '$target' (scripts/end-task.sh --list shows them)."
IFS=$'\t' read -r path branch head <<<"$match"

IFS=$'\t' read -r word why < <(verdict "$path" "$branch" "$head")
if [ "$word" != end ] && [ "$force" = 0 ]; then
  die "$path stays: $why."
fi

# Leave the folder first: the caller's shell may be in it, this script never is.
cd "$main"
if [ -d "$path" ]; then
  if [ "$force" = 1 ]; then git worktree remove --force "$path"; else git worktree remove "$path"; fi
fi
git worktree prune
if [ -n "$branch" ] && git show-ref --verify --quiet "refs/heads/$branch"; then
  # -D: a squash-merged branch is never an ancestor of main, -d would refuse it.
  git branch --quiet -D "$branch"
fi
if [ "$word" = end ]; then
  echo "Ended $path${branch:+ ($branch)}: $why."
else
  echo "Ended $path${branch:+ ($branch)} with --force (it stayed otherwise: $why)."
fi
if [ -n "$branch" ] && git ls-remote --exit-code --heads origin "$branch" >/dev/null 2>&1; then
  echo "Its branch is still on origin: GitHub deletes it on merge, or delete it there."
fi
