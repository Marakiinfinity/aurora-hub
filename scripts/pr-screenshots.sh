#!/usr/bin/env bash
# Puts a pull request's screenshots on the `pr-screenshots` branch and prints
# the Markdown for its description. CONTRIBUTING.md, "Screenshots".
#
# Usage: scripts/pr-screenshots.sh <image>...   (.png, .jpg, .gif or .webp)
#
# The images go in a folder named after the current branch
# (feat/merge-queue-timer/clash-light.png), in one commit on top of
# origin/pr-screenshots, made without touching the checkout or its index. The
# links name that commit, so a later push (the same name again, another pull
# request) never changes what a description shows. Fixture data only.
set -euo pipefail

usage() { sed -n '5p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2; }
die() { echo "pr-screenshots: $*" >&2; exit 1; }

[ "$#" -ge 1 ] || usage
for f in "$@"; do [[ "$f" != -* ]] || usage; done

# The caller's paths, resolved before leaving their folder.
files=()
for f in "$@"; do
  [ -f "$f" ] || die "$f is not a file."
  name="$(basename -- "$f")"
  [[ "$name" =~ ^[A-Za-z0-9._-]+\.(png|jpg|jpeg|gif|webp)$ ]] ||
    die "$name: an image (.png, .jpg, .gif, .webp) named with letters, digits, dots, dashes and underscores."
  # Everyone who clones the repository downloads the branch: keep it small.
  [ "$(wc -c <"$f")" -le 2000000 ] || die "$name is over 2 MB: crop it, or take it at a smaller size."
  files+=("$(realpath -- "$f")")
done

cd "$(dirname "$0")/.."
branch="$(git symbolic-ref --quiet --short HEAD)" || die "not on a branch: run it from the pull request's branch."
case "$branch" in
  main | pr-screenshots) die "run it from the pull request's branch, not $branch." ;;
esac

url="$(git remote get-url origin)"
repo="$(sed -E 's#^(https://github\.com/|git@github\.com:|ssh://git@github\.com/)##; s#\.git$##' <<<"$url")"
[[ "$repo" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || die "origin is not a GitHub repository: $url"

index="$(mktemp)"
trap 'rm -f "$index"' EXIT

# Another pull request may push in between: start again from its commit.
for attempt in 1 2 3; do
  parent=
  heads="$(git ls-remote origin refs/heads/pr-screenshots)" || die "couldn't reach origin."
  if [ -n "$heads" ]; then
    # Not FETCH_HEAD: a `git pull` may be reading it in another checkout.
    git fetch --quiet --no-write-fetch-head origin +refs/heads/pr-screenshots:refs/remotes/origin/pr-screenshots
    parent="$(git rev-parse refs/remotes/origin/pr-screenshots)"
  fi

  rm -f "$index"
  if [ -n "$parent" ]; then
    GIT_INDEX_FILE="$index" git read-tree "$parent"
  else
    GIT_INDEX_FILE="$index" git read-tree --empty
  fi
  for f in "${files[@]}"; do
    blob="$(git hash-object -w -- "$f")"
    GIT_INDEX_FILE="$index" git update-index --add --cacheinfo "100644,$blob,$branch/$(basename -- "$f")"
  done
  tree="$(GIT_INDEX_FILE="$index" git write-tree)"
  if [ -n "$parent" ] && [ "$tree" = "$(git rev-parse "$parent^{tree}")" ]; then
    commit="$parent" # The same images are already there.
    break
  fi

  msg="Screenshots for $branch. Not for merging."
  if [ -n "$parent" ]; then
    commit="$(git commit-tree "$tree" -p "$parent" -m "$msg")"
  else
    commit="$(git commit-tree "$tree" -m "$msg")"
  fi
  # Never forced: a rejected push means someone else's commit came first.
  if git push --quiet origin "$commit:refs/heads/pr-screenshots" 2>/dev/null; then
    break
  fi
  [ "$attempt" -lt 3 ] || die "couldn't push to the pr-screenshots branch: run it again."
  commit=
done

echo "On origin/pr-screenshots ($(git rev-parse --short "$commit")). Paste into the description, with alt text that says what each shows:"
echo
for f in "${files[@]}"; do
  name="$(basename -- "$f")"
  echo "![${name%.*}](https://github.com/$repo/blob/$commit/$branch/$name?raw=true)"
done
