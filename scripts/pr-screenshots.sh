#!/usr/bin/env bash
# Puts a pull request's screenshots on the `pr-screenshots` branch and prints
# the Markdown for its description. CONTRIBUTING.md, "Screenshots".
#
# Usage: scripts/pr-screenshots.sh <image>...   (.png, .jpg, .jpeg, .gif or .webp)
#
# Run it from the pull request's branch. The images go in a folder named
# after that branch (feat/merge-queue-timer/clash-light.png), in one commit on
# top of origin/pr-screenshots, made without touching the checkout or its
# index. The links name that commit, so a later push (the same name again,
# another pull request) never changes what a description shows. Fixture data
# only.
set -euo pipefail

usage() { sed -n '5p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2; }
die() { echo "pr-screenshots: $*" >&2; exit 1; }

[ "$#" -ge 1 ] || usage
for f in "$@"; do [[ "$f" != -* ]] || usage; done

# The name checked is the one stored: a symlink's target could name it otherwise.
paths=() names=()
for f in "$@"; do
  [ -f "$f" ] || die "$f is not a file."
  name="$(basename -- "$f")"
  [[ "$name" =~ ^[A-Za-z0-9._-]+\.(png|jpg|jpeg|gif|webp)$ ]] ||
    die "$name: a .png, .jpg, .jpeg, .gif or .webp named with letters, digits, dots, dashes and underscores."
  # Everyone who clones the repository downloads the branch: keep it small.
  [ "$(wc -c <"$f")" -le 2000000 ] || die "$name is over 2 MB: crop it, or take it at a smaller size."
  for n in "${names[@]}"; do
    [ "$n" != "$name" ] || die "two images are named $name: one would replace the other."
  done
  paths+=("$(realpath -- "$f")")
  names+=("$name")
done

# The caller's checkout, not this script's: another worktree's copy may run it.
branch="$(git symbolic-ref --quiet --short HEAD)" || die "not on a branch: run it from the pull request's branch."
case "$branch" in
  main | pr-screenshots) die "run it from the pull request's branch, not $branch." ;;
esac
# It goes into a URL and a Markdown link unescaped: `#` would end the path, `)` the link.
[[ "$branch" =~ ^[A-Za-z0-9._/-]+$ ]] ||
  die "the branch name $branch has characters a link can't hold: letters, digits, dots, dashes, underscores and slashes only."

# Never printed whole: an https URL may carry a token.
url="$(git config --get remote.origin.url | sed -E 's#://[^@/]*@#://#')"
repo="$(sed -E 's#^(https://github\.com/|git@github\.com:|ssh://git@github\.com(:22)?/)##; s#/$##; s#\.git$##' <<<"$url")"
[[ "$repo" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || die "origin is not a GitHub repository: $url"

index="$(mktemp)"
trap 'rm -f "$index"' EXIT

# Another pull request may push in between: start again from its commit.
for attempt in 1 2 3; do
  heads="$(git ls-remote origin refs/heads/pr-screenshots)" || die "couldn't reach origin."
  # A fork, or a deleted branch: a new root commit would lose the history the links name.
  [ -n "$heads" ] || die "origin has no pr-screenshots branch. From a fork, drop the images into the description on GitHub instead."
  # Not FETCH_HEAD: a `git pull` may be reading it in another checkout.
  if ! git fetch --quiet --no-write-fetch-head origin +refs/heads/pr-screenshots:refs/remotes/origin/pr-screenshots; then
    # Another worktree may hold the ref's lock for a moment.
    [ "$attempt" -lt 3 ] || die "couldn't fetch the pr-screenshots branch."
    continue
  fi
  parent="$(git rev-parse refs/remotes/origin/pr-screenshots)"

  rm -f "$index"
  GIT_INDEX_FILE="$index" git read-tree "$parent"
  for i in "${!paths[@]}"; do
    blob="$(git hash-object -w -- "${paths[$i]}")"
    GIT_INDEX_FILE="$index" git update-index --add --cacheinfo "100644,$blob,$branch/${names[$i]}"
  done
  tree="$(GIT_INDEX_FILE="$index" git write-tree)"
  if [ "$tree" = "$(git rev-parse "$parent^{tree}")" ]; then
    commit="$parent" # The same images are already there.
    break
  fi

  commit="$(git commit-tree "$tree" -p "$parent" -m "Screenshots for $branch. Not for merging.")"
  # Never forced: a rejected push means someone else's commit came first.
  if out="$(git push --quiet origin "$commit:refs/heads/pr-screenshots" 2>&1)"; then
    break
  fi
  # Only a branch that moved is worth another try; anything else (access, a
  # rule, e-mail privacy) would fail the same way again.
  now="$(git ls-remote origin refs/heads/pr-screenshots | cut -f1)" || true
  if [ "$now" = "$parent" ] || [ "$attempt" -ge 3 ]; then
    echo "$out" >&2
    die "couldn't push to the pr-screenshots branch."
  fi
done

echo "On origin/pr-screenshots ($(git rev-parse --short "$commit")). Paste into the description, with alt text that says what each shows:"
echo
for name in "${names[@]}"; do
  echo "![${name%.*}](https://github.com/$repo/blob/$commit/$branch/$name?raw=true)"
done
