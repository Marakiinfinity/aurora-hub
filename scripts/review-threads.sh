#!/usr/bin/env bash
# CodeRabbit's review threads on a pull request (AGENTS.md, "Reviews"):
# lists the open ones, shows one, and posts a reply in one. Every CodeRabbit
# thread is resolved before the merge, and CodeRabbit resolves its own once
# the conversation settles it: the author's agent answers each finding in
# its thread until it does. This script reads GitHub, and only writes with
# --reply: a reply in an open thread that CodeRabbit started on that pull
# request. Port of the Aurora Viewer's scripts/review-threads.ps1.
#
# Usage: scripts/review-threads.sh <n>                      the open CodeRabbit threads: id, place, finding, replies
#        scripts/review-threads.sh <n> --all                resolved ones too
#        scripts/review-threads.sh <n> --show <id>          one thread, its whole conversation
#        scripts/review-threads.sh <n> --reply <id> <file>  posts the file's text (in .scratch/) as a reply in that thread
#        scripts/review-threads.sh <n> --json [--all]       the threads as JSON
#        scripts/review-threads.sh <n> --anyone [--json]    every open thread, whoever started it (scripts/merge-pr.sh)
#
# The reply's file sits in a .scratch/ folder, where an agent drafts it, and
# is no link to another file: a reply is public, and nothing else (a secret,
# .env) may go out this way.
# Needs gh (signed in) and jq.
set -euo pipefail

usage() { sed -n '10,15p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2; }
die() { echo "review-threads: $*" >&2; exit 1; }

command -v jq >/dev/null || die "needs jq."

pr=
mode=list
all=
anyone=
json=
id=
file=
while [ "$#" -gt 0 ]; do
  case "$1" in
    --all) all=yes ;;
    --anyone) anyone=yes ;;
    --json) json=yes ;;
    --show) [ "$#" -ge 2 ] && [ "$mode" = list ] || usage; mode=show id="$2"; shift ;;
    --reply) [ "$#" -ge 3 ] && [ "$mode" = list ] || usage; mode=reply id="$2" file="$3"; shift 2 ;;
    [0-9]*) [[ "$1" =~ ^[0-9]+$ ]] && [ -z "$pr" ] || usage; pr="$1" ;;
    *) usage ;;
  esac
  shift
done
[ -n "$pr" ] || usage
if [ -n "$id" ] && ! [[ "$id" =~ ^[0-9]+$ ]]; then die "a thread's id is a number: the list gives them."; fi
if [ "$mode" = reply ]; then
  [ -f "$file" ] || die "no file $file."
  # The file itself, not a link to one elsewhere (.scratch/reply.md -> ../.env):
  # a symbolic link is refused, and so is a file with other names (a hard link).
  [ ! -L "$file" ] || die "$file is a link: write the reply itself in .scratch/."
  file="$(cd "$(dirname "$file")" && pwd -P)/$(basename "$file")"
  case "$file" in
    */.scratch/*) ;;
    *) die "the reply's file must sit in a .scratch/ folder (draft it there): $file is not." ;;
  esac
  [ -z "$(find "$file" -prune -links +1)" ] || die "$file has other names (a hard link): write the reply itself in .scratch/."
  grep -q '[^[:space:]]' "$file" || die "$file is empty."
  # CodeRabbit resolves its threads once convinced, and never approves.
  if grep -qiE '@coderabbitai[[:space:]]+(resolve|approve)' "$file"; then
    die "the reply asks CodeRabbit to resolve or approve: answer the finding instead (AGENTS.md, \"Reviews\")."
  fi
fi

# GitHub's login of the CodeRabbit app, as GraphQL gives it (without [bot]).
BOT=coderabbitai

repo="$(gh repo view --json owner,name --jq '.owner.login + "/" + .name')"
owner="${repo%/*}"
name="${repo#*/}"

# Every page of the threads, and of each thread's comments: a thread past
# the first hundred, or a reply past a thread's first hundred, must not go
# unseen.
pages="$(gh api graphql --paginate --slurp -f owner="$owner" -f name="$name" -F number="$pr" -f query='
query($owner: String!, $name: String!, $number: Int!, $endCursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: 100, after: $endCursor) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id isResolved isOutdated path line originalLine
          comments(first: 100) {
            pageInfo { hasNextPage }
            nodes { databaseId author { login } createdAt url body }
          }
        }
      }
    }
  }
}')" || die "gh could not read #$pr (signed in? online?)."
jq -e 'all(.[]; .data.repository.pullRequest != null)' <<<"$pages" >/dev/null || die "no pull request #$pr in $repo."
nodes="$(jq -c '[.[].data.repository.pullRequest.reviewThreads.nodes[]]' <<<"$pages")"
for long in $(jq -r '.[] | select(.comments.pageInfo.hasNextPage) | .id' <<<"$nodes"); do
  more="$(gh api graphql --paginate --slurp -f id="$long" -f query='
query($id: ID!, $endCursor: String) {
  node(id: $id) {
    ... on PullRequestReviewThread {
      comments(first: 100, after: $endCursor) {
        pageInfo { hasNextPage endCursor }
        nodes { databaseId author { login } createdAt url body }
      }
    }
  }
}')" || die "gh could not read the replies of a thread of #$pr."
  # Through a file: a long thread's text is past what one argument holds.
  extra="$(mktemp)"
  printf '%s' "$more" >"$extra"
  nodes="$(jq -c --arg id "$long" --slurpfile more "$extra" \
    'map(if .id == $id then .comments.nodes = [$more[0][].data.node.comments.nodes[]] else . end)' <<<"$nodes")"
  rm -f "$extra"
done

# The rules, pure functions of the threads (tested by
# test/tooling/review-threads.test.ts):
# - a thread is named by its first comment's number, the one the replies
#   endpoint takes, and belongs to whoever wrote that comment;
# - every text from GitHub loses its control and format characters, and a
#   line or paragraph separator becomes a space: anyone can write in a
#   thread of a public repository, and neither an escape sequence nor a
#   bidi override or a hidden line break may reach the terminal or the
#   agent reading it;
# - a comment's text drops what only GitHub draws (HTML comments, pictures)
#   and the block of instructions CodeRabbit writes for coding agents;
# - a finding's title is its first bold line that is not the severity line
#   ("Minor · Functional Correctness"), else its first line of text.
RULES='
def strip: sub("^\\s+"; "") | sub("\\s+$"; "");
def inert: tostring | [explode[] | select((. < 32 and . != 9 and . != 10) or (. >= 127 and . < 160) | not)] | implode
  | gsub("\\p{Cf}"; "") | gsub("[\\p{Zl}\\p{Zp}]"; " ");
def clean:
  gsub("<!-- ai-agent-prompt:start -->[\\s\\S]*?<!-- ai-agent-prompt:end -->"; "")
  | gsub("<!--[\\s\\S]*?-->"; "") | gsub("<picture>[\\s\\S]*?</picture>"; "")
  | gsub("<img[^>]*>"; "") | gsub("\r"; "") | gsub("\n{3,}"; "\n\n") | strip;
def title:
  [clean | split("\n")[] | strip | select(length > 0)] as $lines
  | ([$lines[] | select(test("^\\*\\*[^*]+\\*\\*$") and (test("·") | not))
      | capture("^\\*\\*(?<t>[^*]+)\\*\\*$").t | strip] | first)
    // ($lines[0] // "" | gsub("[*_`]"; "") | if length > 100 then .[0:100] + "…" else . end);
def place: if .line == null then .path else "\(.path):\(.line)" end;
def thread:
  [.comments.nodes[] | {id: .databaseId, author: (.author.login // "" | inert), at: (.createdAt // "" | inert),
     url: (.url // "" | inert), body: (.body // "" | inert)}] as $c
  | {id: ($c[0].id // 0), resolved: .isResolved, outdated: .isOutdated, path: (.path // "" | inert),
     line: (.line // .originalLine), starter: ($c[0].author // ""), comments: $c};
def bot_threads($bot; $all): map(select(.starter == $bot and ($all or (.resolved | not))));
# The threads shown: those CodeRabbit started, or all of them with --anyone (the ruleset
# holds a merge on any open thread, and --admin skips the ruleset).
def pick($bot; $all; $anyone): map(select(($anyone or .starter == $bot) and ($all or (.resolved | not))));
'
threads="$(jq -c "$RULES map(thread)" <<<"$nodes")"

case "$mode" in
  reply)
    refusal="$(jq -r --argjson id "$id" --arg bot "$BOT" '
      (map(select(.id == $id)) | first) as $t
      | if $t == null then "no review thread of this pull request starts with comment \($id) (the list gives the ids)."
        elif $t.starter != $bot then "thread \($id) was started by \(if $t.starter == "" then "a deleted account" else $t.starter end), not CodeRabbit: this script only answers CodeRabbit."
        elif $t.resolved then "thread \($id) is already resolved."
        else "" end' <<<"$threads")"
    [ -z "$refusal" ] || die "not posted: $refusal"
    url="$(gh api -X POST "repos/$owner/$name/pulls/$pr/comments/$id/replies" -F "body=@$file" --jq .html_url)" ||
      die "gh could not post the reply."
    echo "Replied: $url"
    echo "CodeRabbit answers in the thread within a few minutes: list the threads again to read it."
    ;;
  show)
    jq -e --argjson id "$id" 'any(.[]; .id == $id)' <<<"$threads" >/dev/null ||
      die "no review thread of #$pr starts with comment $id."
    if [ -n "$json" ]; then
      jq --argjson id "$id" 'map(select(.id == $id)) | first' <<<"$threads"
    else
      jq -r --argjson id "$id" "$RULES"'
        map(select(.id == $id)) | first
        | "\(place) (\(if .resolved then "resolved" else "open" end)\(if .outdated then ", outdated" else "" end)) \(.comments[0].url)",
          (.comments[] | "", "--- \(.author), \(.at)", (.body | clean))' <<<"$threads"
    fi
    ;;
  list)
    flags=(--arg bot "$BOT" --arg pr "$pr" --argjson all "$([ -n "$all" ] && echo true || echo false)"
      --argjson anyone "$([ -n "$anyone" ] && echo true || echo false)")
    if [ -n "$json" ]; then
      jq "${flags[@]}" "$RULES"'
        pick($bot; $all; $anyone)
        | map({id, resolved, outdated, path, line, starter, title: (.comments[0].body | title),
               replies: (.comments | length - 1), last_author: .comments[-1].author, url: .comments[0].url})' <<<"$threads"
    else
      jq -r "${flags[@]}" "$RULES"'
        (if $anyone then "thread" else "CodeRabbit thread" end) as $what
        | (pick($bot; false; $anyone) | length) as $open
        | pick($bot; $all; $anyone) as $shown
        | if ($shown | length) == 0 then "#\($pr): no \($what) open."
          else
            ($shown[]
              | ([if .resolved then "resolved" else empty end, if .outdated then "outdated" else empty end]) as $flags
              | (.comments | length - 1) as $replies
              | "\(.id)  \(place)\(if ($flags | length) > 0 then " [\($flags | join(", "))]" else "" end)\(if $anyone then "  by \(if .starter == "" then "a deleted account" else .starter end)" else "" end)",
                "    \(.comments[0].body | title)",
                (if $replies > 0 then "    \($replies) repl\(if $replies == 1 then "y" else "ies" end), last by \(.comments[-1].author) at \(.comments[-1].at)" else empty end)),
            "",
            "#\($pr): \($open) \($what)\(if $open == 1 then "" else "s" end) open."
          end' <<<"$threads"
    fi
    ;;
esac
