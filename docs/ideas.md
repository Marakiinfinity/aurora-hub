# Ideas

The team's feature ideas, at `/ideas` (the sidebar's Team zone): someone
proposes a feature, the team votes it up or down, and once a planner
approves it the Hub opens its feature request issue on GitHub. From there
the idea follows its issue to the merge.

## Who does what

| Who                                                                                                      | Can                                                                             |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Everyone signed in                                                                                       | read every idea, its score and how its issue goes                               |
| The team: a planner, maintainer, dev, QA, community manager (by role: someone with no role doesn't vote) | propose an idea, vote on any idea that is voting                                |
| A team member's agent, with their read token                                                             | propose an idea in their name, and read them: never vote, edit or decline       |
| An idea's author                                                                                         | edit or withdraw it while it is voting                                          |
| A planner                                                                                                | the same on anyone's, approve one, decline one (saying why), try an issue again |

A contributor alone reads them only: an outside person can't push an issue
onto the board (the owner's choice).

## Proposing one

An idea has a title, a description (Markdown) and one or more **areas**,
picked from the repository's area labels (hub.config.yaml `ideas.areas`;
the Aurora Viewer's by default: `render`, `avatar`, `world`, `network`,
`audio-voice`, `ui`, `chat`, `nameplate`, `contact-group`, `inventory`,
`build-tools`, `tooling`, `macos`). Its issue is opened with them as
written, so they are written as the repository wants an issue: in English,
other viewers named by their names (Firestorm, the Second Life viewer), no
AI assistant named.

- **Duplicates first**, as the repository's issue rules ask: while the
  title is written, the page lists the open issues (that the reader may
  see) and the ideas whose titles look like it (`GET /api/ideas/similar`,
  the `similar_ideas` tool), and the answer to a proposal lists them too.
- **From an agent**: with its owner's read token, `POST /api/ideas` or the
  MCP tool `propose_idea` ([API](api.md#mcp)). The idea is in its owner's
  name, marked as their agent's on the page, and starts with **no vote**:
  a person's vote is theirs to give, on the page. Votes, edits,
  withdrawals and the planners' moves need the person's own session, so
  an issue is only ever opened by a planner's own Approve.

## Votes and approval

- **One vote per person per idea**, up or down; clicking it again takes it
  back. Proposing an idea on the page comes with its author's vote up; an
  agent's comes with none.
- **The score is up minus down.** It tells the planners how much the team
  wants the idea; it never approves it, however high.
- **A planner approves it**, by hand: **Approve** on an idea that is
  voting (the page asks first, in place, as it does for Withdraw). Its
  author's Edit and Withdraw sit on the left, a planner's Approve and
  Decline on the right. Once voting is over, the idea shows its score
  alone, no arrows. The idea is then **approved**: its votes
  stop, it can no longer be edited or withdrawn, the planner who approved
  it is named on it ("approved by"), and its issue is opened (below). The
  PM decides which features become issues, so an issue is never opened by
  votes alone. Ideas approved before (when a score of 3 approved an idea)
  name no planner: they read "approved by the team's votes".
- **Declined**: a planner closes the vote on an idea, with a reason shown
  under it; declined ideas are listed last, folded.

## Its issue

With `writes.ideas: true` in `hub.config.yaml` (off by default, the App
only: [writes](writes.md)), approval queues an `open-issue` write. The
Hub's App opens the issue on the Hub's repository, as that repository's
issue rules want one (the Aurora Viewer's AGENTS.md, section 15):

- **Title**: the idea's. **Body**: its description, then a line crediting
  its author (`@login`), the planner who approved it (`@login`) and the
  votes (up, down, net), and the idea's address in the Hub.
- **Type**: the organisation's issue type `Feature` (hub.config.yaml
  `ideas.issueType`). No type label: those are for pull requests.
- **Labels**: its areas, only those the repository has (asked before, one
  by one): GitHub would create the others, and the Hub never creates a
  label. With none left, it isn't opened, and the idea says why.
- **Nothing else**: no assignee, milestone, Priority or parent. The board
  adds every new issue to `Triage` by itself, where the QA sorts it; the
  Hub never moves it out.
- Opened once: GitHub may have opened an issue it didn't answer for, so a
  failure other than a rate limit, or a restart while it was being opened,
  is not tried again by itself. Once GitHub has answered, the idea is
  linked to its issue before anything else is done. The idea
  says why, and a planner's **Try again** sends it again once they have
  checked GitHub.
- With the switch off, an approved idea waits, saying so; the first start
  with it on queues the issues of the ideas approved meanwhile.

## Followed to the merge

Once its issue is open, an idea shows it and every PR that closes or
refers to it (`Closes #n` or `Refs #n` in the PR's description), with
where each stands: those the reader's access shows ([Access](access.md));
the issue itself, made from an idea the whole team read, shows to all. Its stage reads:

| Stage      | When                                                   |
| ---------- | ------------------------------------------------------ |
| Voting     | waiting for a planner to approve or decline it         |
| Approved   | approved, its issue on its way (or why not)            |
| Issue open | its issue is open, no PR open for it yet               |
| In a PR    | a PR that closes or refers to it is open               |
| Merged     | such a PR merged                                       |
| Done       | its issue closed as completed with no linked PR merged |
| Closed     | its issue closed as not planned                        |
| Declined   | a planner declined it                                  |

The page reads again every minute, and after every change of yours.
