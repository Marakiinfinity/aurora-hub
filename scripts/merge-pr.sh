#!/usr/bin/env bash
# Squash-merges a pull request once nothing holds it (AGENTS.md, "The life
# of a task", and docs/reviewing.md, "8. Approve and merge"). Run it only
# when your human said to merge that pull request.
#
# Usage: scripts/merge-pr.sh <n>                    checks, then merges the PR at the head it checked
#        scripts/merge-pr.sh <n> --admin            the same, past the approval the owner can't give their own PR
#        scripts/merge-pr.sh <n> --without-review   past a CodeRabbit review that never came (rate-limited, skipped):
#                                                   only when your human says so, for that PR
#        scripts/merge-pr.sh <n> --dry-run          only says whether it would merge (with the options above)
#
# First it checks what the ruleset does not, or what --admin would skip:
# - CodeRabbit finished its review of the head (its check, from the
#   CodeRabbit app, passed), and no review thread is open, CodeRabbit's or
#   a person's: the ruleset holds a merge while a thread is open, not while
#   CodeRabbit is still reviewing a new push, and --admin skips even the
#   threads. An open thread always holds the merge; --without-review only
#   gets past a review CodeRabbit ended without giving it;
# - the checks the ruleset requires passed on the head, and the branch has
#   all of main (--admin skips both).
# The merge is tied to that head (--match-head-commit): a push after the
# check makes GitHub refuse it. Needs gh (signed in) and jq.
set -euo pipefail

usage() { sed -n '6,11p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2; }
die() { echo "merge-pr: $*" >&2; exit 1; }
hold() { if [ -n "$dry" ]; then echo "PR #$pr would not merge: $*" >&2; else echo "PR #$pr not merged: $*" >&2; fi; exit 1; }

command -v jq >/dev/null || die "needs jq."

pr=
admin=
without_review=
dry=
while [ "$#" -gt 0 ]; do
  case "$1" in
    --admin) admin=yes ;;
    --without-review) without_review=yes ;;
    --dry-run) dry=yes ;;
    [0-9]*) [[ "$1" =~ ^[0-9]+$ ]] && [ -z "$pr" ] || usage; pr="$1" ;;
    *) usage ;;
  esac
  shift
done
[ -n "$pr" ] || usage
here="$(cd "$(dirname "$0")" && pwd)"

repo="$(gh repo view --json owner,name --jq '.owner.login + "/" + .name')"
owner="${repo%/*}"
name="${repo#*/}"

state="$(gh api graphql -f owner="$owner" -f name="$name" -F number="$pr" -f query='
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      state isDraft mergeable headRefOid baseRefName
      commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) { nodes {
        __typename
        ... on CheckRun { name status conclusion title startedAt checkSuite { app { slug databaseId } } }
        ... on StatusContext { context state description createdAt creator { login __typename } }
      } } } } } }
    }
  }
}' --jq '.data.repository.pullRequest')" || die "gh could not read #$pr (signed in? online?)."
[ -n "$state" ] && [ "$state" != null ] || die "no pull request #$pr in $repo."
head="$(jq -r .headRefOid <<<"$state")"
base="$(jq -r .baseRefName <<<"$state")"

# The checks the base branch's rules require, as GitHub reports them for
# anyone who can read the repository.
required="$(gh api "repos/$owner/$name/rules/branches/$base" \
  --jq '[.[] | select(.type == "required_status_checks") | .parameters.required_status_checks[]]')" ||
  die "gh could not read the rules of $base."
behind="$(gh api "repos/$owner/$name/compare/$base...$head" --jq .behind_by)" ||
  die "gh could not compare #$pr with $base."
threads="$("$here/review-threads.sh" "$pr" --json --anyone)" || die "could not read #$pr's review threads."

# The rules, a pure function of what was read (tested by
# test/tooling/review-threads.test.ts): the first reason to hold the merge,
# or nothing. A check is known by its name and the app that runs it (a
# workflow job named CodeRabbit is not CodeRabbit's review), and read from
# its latest run on the head: a run cancelled by a newer one doesn't count,
# and one not started yet is the latest. CodeRabbit ends a rate-limited
# review NEUTRAL and a skipped one SKIPPED: only SUCCESS is a review. It may
# also report as a commit status, known by its creator, the coderabbitai bot
# (a rate-limited rerun replaced its review's check run with one on #219):
# its latest report counts, a check run or a status, and a status that
# passed while saying it was rate limited, skipped or paused is no review.
# A pass counts as a review only in the words CodeRabbit uses for one
# ("Finished"; "Review completed"): it posts a pass for a review it never
# gave too, so a wording it has not used before holds the merge rather than
# letting it through, until a person reads the PR.
# Checks are grouped by who posted them too, so a later status of the same
# name from someone else never hides CodeRabbit's.
refusal="$(jq -nr --arg n "$pr" --argjson pr "$state" --argjson required "$required" --argjson behind "$behind" \
  --argjson threads "$threads" --argjson without "$([ -n "$without_review" ] && echo true || echo false)" '
  def pending: . as $s | ["PENDING", "EXPECTED", "QUEUED", "IN_PROGRESS", "WAITING", "REQUESTED"] | index($s) != null;
  def passed: . as $s | ["SUCCESS", "NEUTRAL", "SKIPPED"] | index($s) != null;
  [($pr.commits.nodes[0].commit.statusCheckRollup.contexts.nodes // [])[]
    | if .__typename == "StatusContext"
      then {name: .context, app: null,
            slug: (if .creator.__typename == "Bot" then .creator.login else "" end),
            state: (if .context == "CodeRabbit" and .state == "SUCCESS"
                      and ((.description // "") | test("rate.?limit|skipped|paused"; "i"))
                    then "NEUTRAL" else .state end),
            title: (.description // ""), at: (.createdAt // "~")}
      else {name, app: .checkSuite.app.databaseId, slug: (.checkSuite.app.slug // ""),
            state: (if .status != "COMPLETED" or .conclusion == null then "PENDING" else .conclusion end),
            title: (.title // ""), at: (.startedAt // "~")} end]
  | group_by([.name, .app, .slug]) | map(max_by(.at)) as $checks
  | ($checks | map(select(.name == "CodeRabbit" and .slug == "coderabbitai")) | max_by(.at)) as $rabbit
  | ($threads | map(select(.starter == "coderabbitai")) | length) as $open
  | ($threads | length - $open) as $others
  | ($pr.headRefOid[0:9]) as $short
  | [ if $pr.state != "OPEN" then "it is \($pr.state | ascii_downcase)." else empty end,
      if $pr.isDraft then "it is a draft." else empty end,
      if $pr.mergeable == "CONFLICTING" then "it conflicts with \($pr.baseRefName): merge origin/\($pr.baseRefName) into it and resolve the conflict." else empty end,
      if $behind > 0 then "its branch is \($behind) commit\(if $behind == 1 then "" else "s" end) behind \($pr.baseRefName): merge origin/\($pr.baseRefName) into it, push, and wait for CI and CodeRabbit again." else empty end,
      ($required[] as {context: $r, integration_id: $by}
        | ($checks | map(select(.name == $r and ($by == null or .app == $by))) | max_by(.at)) as $c
        | if $c == null then "the required check \($r) has not run on \($short) yet: gh pr checks \($n) --watch."
          elif ($c.state | pending) then "the required check \($r) is still running on \($short): wait for it."
          elif ($c.state | passed) | not then "the required check \($r) ended \($c.state) on \($short): fix it first."
          else empty end),
      if $rabbit == null then
        "CodeRabbit has not reported on \($short) yet: wait for its check, or comment \"@coderabbitai review\" if it never reviewed this PR."
      elif ($rabbit.state | pending) then "CodeRabbit is still reviewing \($short): wait for its check."
      elif $rabbit.state == "SUCCESS" and ($rabbit.title | test("^(review )?(finished|completed)[.]?$"; "i") | not) and ($without | not) then
        "CodeRabbit passed \($short) saying \"\($rabbit.title)\", not words merge-pr.sh knows for a review it finished: read the PR to see whether it reviewed it; --without-review merges without its review, only when your human says so for this PR."
      elif $rabbit.state != "SUCCESS" and ($without | not) then
        "CodeRabbit did not review \($short) (\($rabbit.state): \($rabbit.title)). Comment \"@coderabbitai review\" once its limit resets, or \"@coderabbitai resume\" if it paused; --without-review merges without its review, only when your human says so for this PR."
      else empty end,
      if $open > 0 then "\($open) CodeRabbit thread\(if $open == 1 then "" else "s" end) still open: answer them (scripts/review-threads.sh \($n)) until CodeRabbit resolves them." else empty end,
      if $others > 0 then "\($others) review thread\(if $others == 1 then "" else "s" end) of a person still open (scripts/review-threads.sh \($n) --anyone): settle them with whoever opened them." else empty end
    ] | first // ""')"
[ -z "$refusal" ] || hold "$refusal"

if [ -n "$dry" ]; then
  echo "PR #$pr can merge at ${head:0:9}: nothing holds it."
  exit 0
fi
# Once more, right before the merge: main may have moved while the rest was
# read, and --admin skips the ruleset's own up-to-date rule. GitHub's merge
# takes no base commit to match, so a push to main in the second between
# this and the merge still gets through (docs/maintaining.md).
behind="$(gh api "repos/$owner/$name/compare/$base...$head" --jq .behind_by)" ||
  die "gh could not compare #$pr with $base."
[ "$behind" = 0 ] || hold "$base moved while it was checked: its branch is now $behind commit$([ "$behind" = 1 ] || echo s) behind. Merge origin/$base into it, push, and wait for CI and CodeRabbit again."
merge=(gh pr merge "$pr" --squash --match-head-commit "$head")
[ -z "$admin" ] || merge+=(--admin)
"${merge[@]}" || die "gh refused the merge (a push since the check? the ruleset?): read the PR, then run this again."
echo "PR #$pr merged at ${head:0:9}."
