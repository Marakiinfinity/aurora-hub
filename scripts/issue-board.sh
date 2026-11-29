#!/usr/bin/env bash
# Reads the repository's project board and moves an issue's Status on it
# (AGENTS.md, "Issues"). The owner sets Priority, Size and the milestone: this
# script only ever changes Status, and adds the issue to the board when it
# isn't on it yet. Port of the Aurora Viewer's scripts/issue-board.ps1.
#
# Usage: scripts/issue-board.sh --todo                     open Todo issues, highest Priority first
#        scripts/issue-board.sh --list '<Status>'          open issues with that Status, the same way
#        scripts/issue-board.sh <n>                        an issue's Status, Priority, Size, milestone
#        scripts/issue-board.sh <n> --status '<Status>'    moves its Status
#
# The board is the open project linked to the repository (HUB_BOARD=<number>
# when there are several). Needs gh and jq; moving a Status, or reading a
# private board, needs the project scope on gh's token, once per machine:
#   gh auth refresh -s project
set -euo pipefail

usage() { sed -n '7,10p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2; }
die() { echo "issue-board: $*" >&2; exit 1; }

command -v jq >/dev/null || die "needs jq."

mode=
issue=
status=
while [ "$#" -gt 0 ]; do
  case "$1" in
    --todo) [ -z "$status" ] || usage; mode=list status=Todo ;;
    --list) [ "$#" -ge 2 ] && [ -z "$status" ] || usage; mode=list status="$2"; shift ;;
    --status) [ "$#" -ge 2 ] && [ -z "$status" ] || usage; status="$2"; shift ;;
    [0-9]*) [[ "$1" =~ ^[0-9]+$ ]] && [ -z "$issue" ] || usage; issue="$1" ;;
    *) usage ;;
  esac
  shift
done
if [ -n "$issue" ]; then
  [ -z "$mode" ] || usage
  if [ -n "$status" ]; then mode=move; else mode=show; fi
fi
[ -n "$mode" ] || usage

# gh api graphql, with the one fix a person can make for its usual refusal.
gql() {
  local out
  if ! out="$(gh api graphql "$@" 2>&1)"; then
    if grep -qiE 'INSUFFICIENT_SCOPES|required scopes|read:project|project scope' <<<"$out"; then
      die "gh's token lacks the project scope. Ask your human to run, in their own terminal: gh auth refresh -s project"
    fi
    # gh prints the reply's JSON, then a line of its own: the reply's first
    # error says it best, and gh's line is the rest (a network failure).
    local message
    message="$(grep -o '"message":"[^"]*"' <<<"$out" | head -n 1 | sed 's/^"message":"//; s/"$//' || true)"
    [ -n "$message" ] && die "GitHub refused: $message"
    die "gh failed (signed in? online?): $out"
  fi
  printf '%s\n' "$out"
}

repo="$(gh repo view --json owner,name --jq '.owner.login + "/" + .name')"
owner="${repo%/*}"
name="${repo#*/}"

# The board, its Status field and options, and the order of its Priority options.
board="$(gql -f query='
query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    projectsV2(first: 20) {
      nodes {
        id number title closed
        fields(first: 50) { nodes { ... on ProjectV2SingleSelectField { id name options { id name } } } }
      }
    }
  }
}' -f owner="$owner" -f name="$name" |
  jq -c --arg want "${HUB_BOARD:-}" '
    [.data.repository.projectsV2.nodes[] | select(.closed | not)
      | select($want == "" or (.number | tostring) == $want)]')"
count="$(jq length <<<"$board")"
if [ "$count" = 0 ]; then
  die "no open project board is linked to $repo${HUB_BOARD:+ with the number $HUB_BOARD}."
elif [ "$count" -gt 1 ]; then
  die "several boards are linked to $repo: $(jq -r 'map("\(.number) (\(.title))") | join(", ")' <<<"$board"). Set HUB_BOARD to one number."
fi
board="$(jq -c '.[0]' <<<"$board")"
board_id="$(jq -r .id <<<"$board")"
board_title="$(jq -r .title <<<"$board")"
status_field="$(jq -c '[.fields.nodes[] | select(.name == "Status")][0] // empty' <<<"$board")"
[ -n "$status_field" ] || die "the board $board_title has no Status field."
priorities="$(jq -c '[.fields.nodes[] | select(.name == "Priority") | .options[].name]' <<<"$board")"

if [ -n "$status" ]; then
  option="$(jq -r --arg s "$status" '.options[] | select(.name == $s) | .id' <<<"$status_field")"
  [ -n "$option" ] || die "no Status '$status' on $board_title: $(jq -r '[.options[].name] | join(", ")' <<<"$status_field")."
fi

# An item's Status, Priority and Size (null when unset, or when the board
# has no such field). An item archived on the board is left out of both
# reads: the board doesn't show it.
values='{Status: .status.name, Priority: .priority.name, Size: .size.name}'

if [ "$mode" = list ]; then
  gql --paginate -f query='
query($id: ID!, $endCursor: String) {
  node(id: $id) {
    ... on ProjectV2 {
      items(first: 100, after: $endCursor) {
        pageInfo { hasNextPage endCursor }
        nodes {
          content { ... on Issue { number title state repository { nameWithOwner } } }
          status: fieldValueByName(name: "Status") { ... on ProjectV2ItemFieldSingleSelectValue { name } }
          priority: fieldValueByName(name: "Priority") { ... on ProjectV2ItemFieldSingleSelectValue { name } }
          size: fieldValueByName(name: "Size") { ... on ProjectV2ItemFieldSingleSelectValue { name } }
        }
      }
    }
  }
}' -f id="$board_id" |
    jq -rs --arg repo "$repo" --arg status "$status" --argjson prio "$priorities" "
      [.[].data.node.items.nodes[]
        | select(.content.number and .content.state == \"OPEN\" and .content.repository.nameWithOwner == \$repo)
        | {n: .content.number, title: .content.title, f: ($values)}
        | select(.f.Status == \$status)]
      | sort_by(.f.Priority as \$p | [(\$prio | map(. == \$p) | index(true)) // 99, .n])
      | if length == 0 then \"No open issue with the Status \" + \$status + \".\"
        else .[] | \"#\(.n)\t\(.f.Priority // \"-\")\t\(.f.Size // \"-\")\t\(.title)\" end"
  exit 0
fi

read_issue() {
  gql -f query='
query($owner: String!, $name: String!, $n: Int!) {
  repository(owner: $owner, name: $name) {
    issue(number: $n) {
      id number title state milestone { title }
      projectItems(first: 20, includeArchived: false) {
        nodes {
          id project { id }
          status: fieldValueByName(name: "Status") { ... on ProjectV2ItemFieldSingleSelectValue { name } }
          priority: fieldValueByName(name: "Priority") { ... on ProjectV2ItemFieldSingleSelectValue { name } }
          size: fieldValueByName(name: "Size") { ... on ProjectV2ItemFieldSingleSelectValue { name } }
        }
      }
    }
  }
}' -f owner="$owner" -f name="$name" -F n="$issue" | jq -c '.data.repository.issue // empty'
}
show() {
  jq -r --arg board "$board_id" --arg title "$board_title" "
    ([.projectItems.nodes[] | select(.project.id == \$board)][0]) as \$item
    | \"#\(.number) \(.title) (\(.state | ascii_downcase))\",
      (if \$item == null then \"Not on the board \(\$title).\"
       else (\$item | $values) as \$f
         | \"Status: \(\$f.Status // \"-\") · Priority: \(\$f.Priority // \"-\") · Size: \(\$f.Size // \"-\") · Milestone: \(.milestone.title // \"-\")\" end)" <<<"$1"
}

found="$(read_issue)"
[ -n "$found" ] || die "no issue #$issue in $repo."
if [ "$mode" = show ]; then
  show "$found"
  exit 0
fi

item="$(jq -r --arg board "$board_id" '[.projectItems.nodes[] | select(.project.id == $board)][0].id // empty' <<<"$found")"
if [ -z "$item" ]; then
  item="$(gql -f query='
mutation($board: ID!, $content: ID!) {
  addProjectV2ItemById(input: { projectId: $board, contentId: $content }) { item { id } }
}' -f board="$board_id" -f content="$(jq -r .id <<<"$found")" | jq -r '.data.addProjectV2ItemById.item.id')"
  echo "Added #$issue to the board $board_title."
fi
gql -f query='
mutation($board: ID!, $item: ID!, $field: ID!, $option: String!) {
  updateProjectV2ItemFieldValue(input: {
    projectId: $board, itemId: $item, fieldId: $field, value: { singleSelectOptionId: $option }
  }) { projectV2Item { id } }
}' -f board="$board_id" -f item="$item" -f field="$(jq -r .id <<<"$status_field")" -f option="$option" >/dev/null
after="$(read_issue)"
show "$after"
