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
#        scripts/review-threads.sh <n> --reply <id> <file>  posts the file's text as a reply in that thread
#        scripts/review-threads.sh <n> --json [--all]       the threads as JSON (scripts/merge-pr.sh reads it)
#
# Needs gh (signed in) and jq.
set -euo pipefail

usage() { sed -n '10,14p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2; }
die() { echo "review-threads: $*" >&2; exit 1; }

command -v jq >/dev/null || die "needs jq."

pr=
mode=list
all=
json=
id=
file=
while [ "$#" -gt 0 ]; do
  case "$1" in
    --all) all=yes ;;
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
  grep -q '[^[:space:]]' "$file" || die "$file is empty."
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
          id isResolved isOutdated path line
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
  nodes="$(jq -c --arg id "$long" --argjson more "$more" \
    'map(if .id == $id then .comments.nodes = [$more[].data.node.comments.nodes[]] else . end)' <<<"$nodes")"
done

# The rules, pure functions of the threads (tested by
# test/tooling/review-threads.test.ts):
# - a thread is named by its first comment's number, the one the replies
#   endpoint takes, and belongs to whoever wrote that comment;
# - a comment's text drops what only GitHub draws (HTML comments, pictures)
#   and the block of instructions CodeRabbit writes for coding agents;
# - a finding's title is its first bold line that is not the severity line
#   ("Minor · Functional Correctness"), else its first line of text.
RULES='
def strip: sub("^\\s+"; "") | sub("\\s+$"; "");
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
  [.comments.nodes[] | {id: .databaseId, author: (.author.login // ""), at: .createdAt, url, body: (.body // "")}] as $c
  | {id: ($c[0].id // 0), resolved: .isResolved, outdated: .isOutdated, path, line,
     starter: ($c[0].author // ""), comments: $c};
def bot_threads($bot; $all): map(select(.starter == $bot and ($all or (.resolved | not))));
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
    if [ -n "$json" ]; then
      jq --arg bot "$BOT" --argjson all "$([ -n "$all" ] && echo true || echo false)" "$RULES"'
        bot_threads($bot; $all)
        | map({id, resolved, outdated, path, line, title: (.comments[0].body | title),
               replies: (.comments | length - 1), last_author: .comments[-1].author, url: .comments[0].url})' <<<"$threads"
    else
      jq -r --arg bot "$BOT" --argjson all "$([ -n "$all" ] && echo true || echo false)" --arg pr "$pr" "$RULES"'
        (bot_threads($bot; false) | length) as $open
        | bot_threads($bot; $all) as $shown
        | if ($shown | length) == 0 then "#\($pr): no CodeRabbit thread open."
          else
            ($shown[]
              | ([if .resolved then "resolved" else empty end, if .outdated then "outdated" else empty end]) as $flags
              | (.comments | length - 1) as $replies
              | "\(.id)  \(place)\(if ($flags | length) > 0 then " [\($flags | join(", "))]" else "" end)",
                "    \(.comments[0].body | title)",
                (if $replies > 0 then "    \($replies) repl\(if $replies == 1 then "y" else "ies" end), last by \(.comments[-1].author) at \(.comments[-1].at)" else empty end)),
            "",
            "#\($pr): \($open) CodeRabbit thread\(if $open == 1 then "" else "s" end) open."
          end' <<<"$threads"
    fi
    ;;
esac
