# Ideas

The team's feature ideas, at `/ideas` (the sidebar's Team zone): someone
proposes a feature, the team votes it up or down, and once enough of the
team wants it the Hub opens its feature request issue on GitHub. From
there the idea follows its issue to the merge.

## Who does what

| Who                                                                                   | Can                                                                                   |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Everyone signed in                                                                    | read every idea, its score and how its issue goes                                     |
| The team: a planner, maintainer, dev, QA (by role: someone with no role doesn't vote) | propose an idea, vote on any idea that is voting                                      |
| An idea's author                                                                      | edit or withdraw it while it is voting                                                |
| A planner                                                                             | the same on anyone's, decline one (saying why), set the threshold, try an issue again |

A contributor alone reads them only: an outside person can't push an issue
onto the board (the owner's choice).

## Votes and the threshold

- **One vote per person per idea**, up or down; clicking it again takes it
  back. Proposing an idea comes with its author's vote up.
- **The score is up minus down.** When a vote brings it to the threshold
  the idea is **approved**: its votes stop, it can no longer be edited or
  withdrawn, and its issue is opened (below). Approval is automatic: no
  planner's click (the owner's choice).
- **The threshold** is 3 until a planner sets another (1 to 50) on the
  page. Lowering it approves at once every voting idea whose score already
  reaches it.
- **Declined**: a planner closes the vote on an idea, with a reason shown
  under it; declined ideas are listed last, folded.

## Its issue

With `writes.ideas: true` in `hub.config.yaml` (off by default, the App
only: [writes](writes.md)), approval queues an `open-issue` write. The
Hub's App opens the issue on the Hub's repository:

- **Title**: the idea's. **Body**: its description, then a line crediting
  its author (`@login`) and the votes (up, down, net, threshold), and the
  idea's address in the Hub.
- **Nothing else**: no label, assignee or milestone. The board's Triage is
  where a planner sorts it (when the board adds new issues itself), as any
  new issue.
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
| Voting     | its score is under the threshold                       |
| Approved   | approved, its issue on its way (or why not)            |
| Issue open | its issue is open, no PR open for it yet               |
| In a PR    | a PR that closes or refers to it is open               |
| Merged     | such a PR merged                                       |
| Done       | its issue closed as completed with no linked PR merged |
| Closed     | its issue closed as not planned                        |
| Declined   | a planner declined it                                  |

The page reads again every minute, and after every change of yours.
