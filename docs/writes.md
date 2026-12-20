# Writes to GitHub

The Hub reads GitHub, and writes to it only what this page lists: each
kind agreed in an issue ([#101](https://github.com/Marakiinfinity/aurora-hub/issues/101)),
done the way the Aurora Viewer's own rules for issues say (its AGENTS.md,
"GitHub issues": the board, "Reply and close"), and switched on by whoever
runs the Hub.

## The kinds

| Kind             | What it does on GitHub                                                                                                                                                                      | Made as                                                   | Asked by                                                                                                       | Switch (`hub.config.yaml`) |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | -------------------------- |
| `assign`         | Assigns someone to an issue: their claim                                                                                                                                                    | the App                                                   | the person, claiming an issue offered to them (Contribute)                                                     | `writes.claims`            |
| `unassign`       | Takes them off it: the claim let go                                                                                                                                                         | the App                                                   | the claimer letting it go, a planner releasing it, or the Hub (a quiet claim)                                  | `writes.claims`            |
| `status`         | Moves the issue's board Status: Todo to In progress on a claim, back once let go; after a QA's report, Waiting Review to Todo (Fail); Done for a closed issue whose Pass a planner accepted | the App                                                   | the claimer, a planner releasing it, the Hub (a quiet claim), a QA's report, or a planner in the closing queue | `writes.status`            |
| `comment`        | A fixed line on the issue: the Hub's on a quiet claim's release, or a claimer's "I'm taking this one."                                                                                      | the App, or the claimer ([as the person](#as-the-person)) | the Hub, or the claimer                                                                                        | `writes.claims`            |
| `open-issue`     | Opens an approved idea's Feature issue, its area labels                                                                                                                                     | the App                                                   | the planner who approved it (`aurora-hub` for one the votes approved before), or a planner's Try again         | `writes.ideas`             |
| `reply`          | A person's own comment on an issue, from its panel; the summary before a close, why before a reopen; a QA's report; a planner's note or why in the closing queue                            | the person ([as the person](#as-the-person))              | the person                                                                                                     | `writes.issues`            |
| `close`          | Closes an issue as completed, not planned or a duplicate of another, after its summary; Done on the board                                                                                   | the App                                                   | a planner or a maintainer, or a planner accepting a QA's Pass ([below](#the-closing-queue))                    | `writes.issues`            |
| `reopen`         | Reopens a closed issue, after why; back to Todo on the board                                                                                                                                | the App                                                   | a planner or a maintainer, a QA's Fail, or a planner sending a Pass back to the dev                            | `writes.issues`            |
| `review-claim`   | Assigns a reviewer to someone else's open PR: their review claimed ([below](#review-claims))                                                                                                | the App                                                   | the reviewer, from the PR's panel                                                                              | `writes.claims`            |
| `review-release` | Takes them off it: the claim released                                                                                                                                                       | the App                                                   | the reviewer                                                                                                   | `writes.claims`            |
| `qa`             | Names an issue's QA: the board's QA field set to their option and the `qa-assigned` label put on, or both taken off ([below](#a-planners-qa))                                               | the App                                                   | a planner, from the issue panel or the QA page                                                                 | `writes.status`            |

Planned in #101, each in its own pull request: agents' drafts. Nothing
else: never a label, a merge, a workflow run, a milestone, a Priority, a
board field but the Status and the QA field, or a pull request's content
(an idea's issue and a planner's QA's `qa-assigned` label aside, below). An idea's issue follows the repository's issue rules
([ideas](ideas.md), decided in #112): the Feature type and its area
labels, only labels the repository has (the Hub never creates one), never
an assignee, a milestone or a Priority; the board's Triage is where the
QA sorts it.

## How a write is made

- **One module writes.** `src/github/writes.ts` holds the only calls that
  change GitHub, the routes its kinds need and no other, one GraphQL
  mutation (`updateProjectV2ItemFieldValue`, on the Status field alone),
  and only the queue calls it; `test/tooling/github-writes.test.ts` fails
  otherwise, and if any other file of `src/` calls GitHub with a method
  other than GET or holds a GraphQL mutation (GraphQL reads, the App's
  webhook redelivery and the sign-in's token exchange aside).
- **Every write is a row first** (`github_writes`): its kind, the issue,
  whom it is about and who asked, then its state: `queued`, `sending`,
  `done`, `skipped` (GitHub can't, with why), `failed` (GitHub refused it,
  or five tries went unanswered, with the last error) or `cancelled`
  (never sent: the claim was let go or had ended first, or the board had
  moved since). A `status` keeps the Status it moves to, a `comment` its
  text and, once posted, its address.
- **In order, issue by issue.** A worker sends the due ones one at a time;
  an issue's writes go in the order they were queued (an unassign never
  overtakes its assign), and one waiting to be tried again holds back only
  its own issue's. It tries again after 1, 5, 15 and 60 minutes when GitHub
  doesn't answer, waits as long as GitHub says on a rate limit, and gives
  up at once on a 403, 404, 410 or 422. A write left mid-way by a restart
  is sent again: GitHub takes an assign, an unassign or a Status twice the
  same, and a comment carries a hidden marker
  (`<!-- aurora-hub write <id> -->`) that is looked for first, so it is
  never posted twice. An `open-issue` is the exception: GitHub may have
  opened an issue it didn't answer for, so any failure but a rate limit
  fails it at once, and so does one left mid-way by a restart or by the
  switch turned off; a planner's Try again on the Ideas page sends it
  again once they have looked.
- **Checked before it is sent.** An assign goes only for a claim still
  waiting for it, on an issue still open with no one else assigned; an
  unassign only for someone the Hub may have assigned (its assign made, or
  tried before an error); a Status only from the one it moves from, read
  from the board just before (In progress only from Todo, for a claim
  still holding; Todo only from In progress, once nobody holds the issue:
  no claim, no assignee, and only after an In progress the Hub made or may
  have made), never out of Triage nor from anything a person set since; a
  comment only while its issue is open and nobody else claimed or was
  assigned to it since. The others are cancelled.
- **What GitHub answers is kept at once**: the issue as GitHub returns it
  is stored, so the Hub shows the change before the webhook comes back.
- **The Team page's history** lists each write once it is settled: who
  asked (the Hub, for its own), what, and a link to the issue, or to the
  comment it posted; a skipped or failed one says why, and so does a close
  whose board GitHub refused. A cancelled one is left out, as nothing
  happened on GitHub; but a close or a reopen cancelled after its comment
  was posted is listed, with why.
- **Only with the App.** With a personal token (no App) nothing is written,
  whatever the switches say.
- **Off by default.** A switch turns its kinds on once the organisation
  has accepted the App's permission for them (docs/github-app.md):
  `writes.claims` and `writes.ideas` need Issues: Read and write,
  `writes.status` the organisation's Projects: Read and write, and Issues:
  Read and write for a planner's QA's label. Switched
  off, what was queued for its kinds is cancelled at the next start, never
  sent later (an approved idea keeps waiting, and its issue is queued at
  the first start with `writes.ideas` on).

## Claims

A contributor claims an issue offered to them on Contribute (the
[dashboard](dashboard.md#contribute)); a dev, a maintainer or a contributor
claims a free sub-issue from its epic's page too
([dashboard](dashboard.md#people-epics-and-milestones)). With
`writes.claims` on:

- The claim is made in the Hub at once, as before, then the Hub assigns
  them on GitHub. While it is queued, Contribute says so; once done, the
  claim and the GitHub assignment are one: the claim holds while they are
  the issue's only assignee.
- GitHub assigns only someone who may be: anyone with write access, an
  organisation member with read access, or anyone who has commented on the
  issue. The App always tries the assignment, and only GitHub's answer
  decides: a refusal (a 403, the installation's Issues: Read and write not
  accepted) fails it with what GitHub said; an assignee GitHub left off
  without an error is then checked against its rule (`GET …/assignees/…`),
  which names the person's case (skipped, below) or the installation's
  (failed: GitHub says they can be assigned). That check alone never stops
  an assignment: GitHub answered it 404 to the App for a maintainer it
  would have taken. When they can't be yet (an outside
  contributor who hasn't commented), and they let the Hub comment as them
  ([below](#as-the-person)), the Hub says "I'm taking this one." on the
  issue as them first, and then assigns them. Without their leave the
  write is skipped and the claim stays the Hub's alone; Contribute says
  why, with the way to Settings. Giving it later sends their claims held
  on the Hub alone again: the comment, then the assignment.
- Letting it go (the claimer's Never mind, or a planner's Release) cancels
  an assignment not sent yet, or unassigns them on GitHub after it; the
  planners' offers of the issue stay for when it is free again. The
  claimer's own Never mind waits 10 seconds in the queue for its Undo
  (Contribute's few seconds, and a margin): undone in time, the claim is
  back as it was and neither the let-go nor a second claim reaches GitHub
  (no second assignment, Status move or "I'm taking this one."); what the
  let-go had cancelled unsent is queued again. Claimed by someone else
  meanwhile, the let-go stands and goes first. A planner's Release, asked
  about first, goes at once.
- Someone else assigned on GitHub ends the claim, as before: GitHub wins,
  and an assignment not sent yet never is. So does a claimer taken off the
  issue on GitHub once the Hub had assigned them.

With `writes.claims` off, a claim is the Hub's alone, as it always was:
their own assignment on GitHub ends it too.

### The board's Status

With `writes.status` on, a claim moves its issue from Todo to In progress
on the board, after the assignment (the Viewer's procedure: an issue taken
is assigned and In progress). Letting it go moves it back to Todo once the
unassignment is made, or cancels an In progress not sent yet; an issue the
Hub didn't move (a claim made before the switch, or one In progress already
by someone's hand) stays where it is. Only claims
move it (the owner's choice): the team moves its own issues as it always
has. The Hub moves nothing but Todo and In progress, and only from the one
it expects, read from the board just before: an issue in Triage, moved on
to Waiting Review, or taken by someone else since stays as it is. It
works with `writes.claims` off too: the claim is then the Hub's alone, and
the issue In progress all the same.

### A quiet claim

A claim goes quiet when nothing moves on its issue (no change to it, no
comment, no open PR naming it), counted from its last update, the claim,
a PR naming it merging (a `Refs #n` PR leaves it open), or the claimer's own
task on it moving on their [reporter](reporter.md#live-agents) (a change, a
commit, a Claude event, in a worktree whose branch ends with its number or
whose sessions read or drafted on it last through the Hub's MCP tools, when
nothing else names its issue),
the latest; an epic, or an issue waiting for its test, for its reporter
(Waiting for user response: the claimer's turn is over until they answer)
or Done, never does.
Once quiet for `staleDays` (7), the planners see it in their work (**Check
on the claim**) and the claimer on Contribute (**quiet: released in N
days**). With `writes.claims` on, the Hub releases it once quiet for 14
days (the owner's choice), checked at each snapshot and at least hourly,
only while the open issues were read from GitHub in the last 30 minutes:
a comment on a plain issue reaches the Hub only through that read, and
after a restart or an outage the issues still say what they said days ago.
It releases the claim it saw, never one made again since:

- a comment on the issue first, as the App, in the owner's wording:
  "Released after 14 days without activity: the issue is back in Todo,
  open for someone to take." It mentions no one;
- then what the claim wrote is undone, as any release: the unassignment,
  and back to Todo with `writes.status` on;
- a claim of the Hub alone (GitHub couldn't assign them, the Status not
  moved by the Hub) is released with nothing written on GitHub, the
  comment included;
- the comment is not posted if, by then, the issue was closed, or someone
  claimed or was assigned to it.

The Team page's history says the Hub did it (**The Hub** released
someone's claim, quiet for 14 days), with each write.

## As the person

GitHub assigns an outside contributor to an issue only once they have
commented on it. Someone who claims from the Hub can let it say so for
them: Settings › **Comment on GitHub as you** › Allow on GitHub.

- **Given once, from Settings.** It is the App's user authorization, the
  one the sign-in uses: the button is the page's own request (a link or
  another site can't start it), then GitHub's authorize page (or straight back, when
  the App is authorized already), then Settings. At sign-in its token only
  says who signed in and is revoked at once; given from Settings, it is
  kept. It must be the account signed in to the Hub: another GitHub
  account's is refused, its token revoked, and nothing is kept.
- **Kept encrypted** (`user_grants`), with the deployment's
  `USER_TOKEN_KEY` (AES-256-GCM, each row bound to its account: copied
  onto another, it doesn't open). GitHub's user tokens last 8 hours and are
  renewed with a refresh token that lasts 6 months and is replaced at each
  renewal; renewals are taken one at a time per person, waiting at most 15
  seconds for GitHub. One GitHub no longer takes (its refresh refused or
  run out, its token refused: revoked on GitHub), or that no longer opens
  (the key changed), is forgotten the next time it is used, and Settings
  asks again (a token refused within a minute of its renewal is tried
  again first, GitHub may not know it everywhere yet); the comment it was for fails, said in the history, and the
  claim stays on the Hub.
- **Used for three things only**: what they post themselves from an issue's
  panel (`reply`, [below](#from-the-issue-panel)), a QA's report from the
  test page (`reply`, [below](#a-qas-report)), and the claim's "I'm
  taking this one." (the owner's wording), a `comment` written as them
  (`as_login`), queued
  before the claim's assignment and sent only when GitHub can't assign
  them without it (the owner's choice: a team member's claim leaves no
  comment), only for the claim still waiting for its assignment, on an
  issue open and free. Like the Hub's own comments it ends with a hidden
  marker (`<!-- aurora-hub write <id> -->`, seen only in the comment's
  source) that keeps a retry from posting it twice. The user token can do
  only what both the person and the App may: nothing the App's permissions
  don't allow.
- **Ended** by Settings' **Stop commenting as me** (forgotten here, the
  token revoked on GitHub), and when they leave the sign-in teams (the
  whole authorization revoked on GitHub, at the hourly recheck of a
  session or token they still use: its authorize page asks again at their
  next sign-in). A comment queued when their leave ended fails, said in
  the history, and the claim stays on the Hub.
- **Needs** the App, `secrets/user_token_key` ([deploy](deploy.md)) and
  `writes.claims` or `writes.issues`: Settings offers it only then, and
  claims work as before without it. With both off, an authorization given before can
  still be stopped, and is still revoked when its giver leaves the team;
  without the key, the ones kept stay unused until it comes back.

## From the issue panel

With `writes.issues` on, the issue panel writes on GitHub, as the reader
who let the Hub comment as them ([above](#as-the-person); without their
leave, the panel leads to Settings). Done the way the Aurora Viewer's
"Reply and close" says:

- **Comment** (`reply`): anyone, on an issue their access shows them (the
  owner's choice), in their own words, posted as them.
- **Close**: planners and maintainers only (the owner's choice). The
  summary first, as them (the panel starts it with the merged PRs that
  name the issue: what fixed it, the tests, the version that has it), then
  the App closes it as completed, not planned, or a duplicate of another
  issue (GitHub's own duplicate link, GraphQL's `closeIssue`), and moves
  the board's Status to Done with `writes.status` on (never out of Triage,
  the QA's list). Never an epic (its sub-issues close it), nor while an
  open PR closes or refers to the issue (its merge does): the panel says
  why, the route answers 409, and the queue checks again before it sends.
  A duplicate names an issue of the repository the Hub has. The close
  waits for its summary: if that isn't posted, the issue stays open; one
  not made after its summary is posted is in the history with why. The
  assignment stays. A board GitHub refuses for good doesn't undo the
  close: the history says it with the close; a try cut short after GitHub
  closed it moves the board alone. Whether the board moves is decided
  when it is asked (`writes.status` then).
- **Reopen**: planners and maintainers only. Why first, as them, then the
  App reopens it and moves the board's Status back to Todo from Done.
- **The draft check** (`src/domain/draft-check.ts`) reads each comment as
  it is written: one that names an AI assistant, says the work was
  AI-assisted, or carries a Co-Authored-By line can't be posted until it
  is taken out (the owner's choice); the server refuses it too (422, with
  what it found). It has no way past: a comment that must name one (a bug
  in a viewer feature built on an assistant, an avatar called Claude) is
  written on GitHub. In English, facts only: the procedure's other rules
  are the writer's.
- **From the page only**: a session and the Hub's exact Origin, never a
  token. An agent drafts; its human posts.
- **Needs** the App, `secrets/user_token_key` and `writes.issues`; the
  history lists each line, the comment linked.

## A QA's report

With `writes.issues` on, the QA the board gives an issue to posts their
report from [the test page](dashboard.md#the-test-page) (#101, PR 9a), as
them, with their leave to comment as them. Pass or Fail, as #101 decided:

- **The report** (`reply`): the tester's text, which the Hub drafts from
  their checklist and they edit, posted as their comment, with a hidden
  marker under it that carries the verdict
  (`<!-- aurora-hub qa-report pass -->` or `fail`). Any comment of the Hub's
  naming `aurora-hub` in their text, or in a comment from the issue panel, is
  taken out, so no other comment carries a verdict; an HTML comment opener in
  a PR's steps shows as text. The draft check reads it as any comment. The history
  lists it as a QA report, Pass or Fail.
- **Pass** closes nothing (#183): the report alone is posted, and the issue
  waits in the planners' [closing queue](#the-closing-queue) while it waits
  for its test (open in Waiting Review or off the board, not an epic; or
  closed by the Viewer at release, its Status still Waiting Review).
- **Fail**: a closed issue is reopened after the report (`reopen`, back to
  Todo on the board from Done or Waiting Review, with `writes.status`); an
  open one in Waiting Review goes back to Todo (`status`, with
  `writes.status`). The assignment always stays: the dev who made the fix
  finds it in their work.
- **The board moves after the report only**: a `status` a report (or a
  planner's answer in the closing queue) asks names
  its comment (`follows`) and is cancelled if that isn't posted; it moves
  from Waiting Review alone, read from the board just before, to Todo on an
  open issue or Done on a closed one, never from anything someone set
  since, and with no claim or assignee check: the assignment stays.
- **Pass needs a clean checklist** (the owner's choice): every step passed
  or skipped, checked on the run as saved.
- **Read back** (#101, PR 9b): the `issue_comment` webhook brings a report's
  comment back, matched to the report by the Hub's own write line under it
  and its author, the tester the Hub wrote as (the owner's choice: the Hub's
  own reports only; one written by hand on GitHub is never read, whatever it
  carries), then by its comment id. Its id and address are kept. Deleted on
  GitHub, or edited so that it no longer ends with its verdict (or no longer
  carries the Hub's lines at all), the report no longer stands: a Fail
  leaves the dev's Today (`qa-failed`, [Today](dashboard.md)); edited back,
  it stands again. A delivery older than the last one read is ignored. The
  latest report on an issue decides, among those that reached GitHub: one
  refused or never sent is left out.
- **From the page only**, like the panel: a session and the Hub's exact
  Origin; an agent drafts, its human posts.

## The closing queue

A QA's Pass waits for a planner (#183, the owner's choice), on
[`/plan/closing`](dashboard.md#the-closing-queue), until one answers it. The
answers go through the kinds above, asked by the planner; none is new:

- **Accept** (`close`): the App closes an open issue as completed after the
  QA's report, its summary as the Viewer's "Reply and close" asks (Done on
  the board with `writes.status`, the same checks before it is sent: an open
  PR naming it since cancels it). With a note, the note is posted as the
  planner first (`reply`) and the close follows it; a note is needed when
  the QA's comment stands only as read back (its write gave up), as a
  close follows a comment the Hub posted. A closed issue still in
  Waiting Review goes to Done (`status`, following the report or the note;
  it needs `writes.status`). Not offered past an open PR naming the issue
  (its merge closes it), nor on an epic. An Accept GitHub didn't take
  (cancelled, skipped or failed) waits in the queue again, with why; so
  does a Back to dev whose comment GitHub refused (nothing moved after it).
  A Fail its QA reports before the Accept's close (or Done) is sent cancels
  it: the issue goes back to work instead of closing behind the Fail (the
  planner's note, already queued, is still posted). One already made
  stays, and the Fail reopens the issue (one still being sent as the Fail
  comes may leave it closed: the Fail's plan was read before).
- **Send back**, why posted as the planner (`reply`): **Retest** moves
  nothing on GitHub: the issue is back on its QA's To test, the wait counted
  from then (the QA's earlier comment and report no longer answer it), and
  their next Pass waits again. **Back to dev** does what a Fail does: a
  closed issue reopened (`reopen`, back to Todo), an open one in Waiting
  Review back to Todo (`status`); the assignment stays.
- **Who and how**: the planners, from the page only (a session and the
  Hub's exact Origin), with `writes.issues` on; a note or a send-back needs
  their leave to comment as them, a plain Accept doesn't (the App closes
  after the QA's comment). The answer is kept on the Pass's test run
  (`qa_runs.closing`, migration 0065): one answer per Pass, the second
  refused, and only while it is still the issue's latest report (the QA's
  newer one comes first). The history lists the writes as any other, asked
  by the planner.

## Agents' drafts

Agents only draft (#101): what an agent prepares waits on the Hub for its
person to read, edit and post from the Hub's page, or discard; nothing
reaches GitHub until they post it, as themselves, through the kinds above.

- **What** (the owner's choice): a comment; a close, its summary and reason;
  a reopen, why; a QA report, Pass or Fail and its text, for a test under
  way. Each checked as posting it would be: a close or a reopen only for a
  planner or a maintainer and on an issue that allows it, a report only for
  the QA the board gives the issue to, with a test under way (Pass only on a
  checklist every step of which passed or was skipped; its verdict line put
  first when the agent left it out); the draft check reads it, and a marker
  of the Hub's is taken out of it.
- **Who** (the owner's choice): the person's agent, with their read token or
  their MCP sign-in (`draft`, `discard_draft`: [API](api.md#mcp)), as
  `propose_idea` does; the page too.
- **One per person and issue** (the owner's choice): a new one takes its
  place; posting drops it (a comment posted drops a comment's draft, not a
  close's); discarded, or 14 days unread, it is gone, and a report with its
  test dropped. Kept in `drafts` (migration 0048).
- **Put in where it posts** only as it may be posted now: a close or a
  reopen the issue no longer allows (closed, reopened, an open PR naming it
  since) comes into the comment box, saying so; a Pass the checklist no
  longer allows leaves the verdict to its person.
- **Where** (the owner's choice): an Act now item on their Today, **Read
  the draft** (`agent-draft`), and the draft waiting, prefilled and marked
  as drafted by their agent, in the issue's panel (a comment, a close, a
  reopen) or the test page's report, with Discard. Today shows what and
  where, never the text.

## A planner's QA

A planner names who tests an issue from the Hub, and it shows on GitHub as
the Hub reads it (the [QA page](dashboard.md#qa)): the board's QA field set
to that person's option and the `qa-assigned` label (the owner's choices).

- **Where**: the issue panel's **QA** line, a picker for a planner on an
  issue on the board; and the QA page's rows with no QA named yet. The
  picker offers the board's QA field's options only, one per QA named as
  their login, read with the App and kept ten minutes: the Hub never adds
  an option, a new QA gets theirs on the board by hand first. Picking
  **None** takes the QA off.
- **On GitHub** with `writes.status` on (the owner's choice: no switch of
  its own; it needs the organisation's Projects: Read and write for the
  field, and Issues: Read and write for the label): the App sets the QA
  field to their option (`updateProjectV2ItemFieldValue`), or empties it
  (`clearProjectV2ItemFieldValue`), then puts the `qa-assigned` label on,
  or takes it off. Only a label the repository has: without one, the field
  alone is set and the history says so. Nothing else moves: not the Status,
  not the assignees.
- **Checked before it is sent**: the QA field is read from the board just
  before, and changed only from the QA the planner saw (or the pick still
  waiting before theirs); someone who set another since wins, and the pick
  is cancelled. One that finds the field set already does the label alone,
  so a try sent again after a lost answer changes nothing twice. The QA and
  the labels GitHub answers are kept at once, and a new QA's note is theirs
  to write (Today's To test).
- **The history** on the Team page says it: "pm got Quinn named QA of #10
  on GitHub", "got the QA taken off #10".

## Review claims

A reviewer claims someone else's pull request before reading it, so that
two don't review the same one, and releases it once their review hands it
on (a ❌ or ⚠️ verdict, a `## Changes requested`) or when they stop without
a review; a ✅ keeps the claim until the merge. The rules are the Aurora
Viewer's `review-claim.ps1` (`src/domain/review-claims.ts`, held to it by
its parity test): a claim is an assignee of the PR other than its author;
one with no word from its reviewer for 3 days is stale, and still
respected; once the author answers a review, the re-review is its
reviewer's for 2 days, then anyone's (#101, PR 11a).

- **From the PR's panel**: **Claim the review**, or **Release your claim**,
  for anyone the Hub offers reviews, a dev or a maintainer (the owner's
  choice), never on their own PR; refused while another reviewer holds it
  or a re-review is held for its previous one, the panel saying why.
  **Review on my PC** queues the same `review-claim` once the PC says
  Claude started on the review, by the same rules then
  ([Review on my PC](reporter.md#review-on-my-pc)).
- **On GitHub** with `writes.claims` on (the owner's choice: the switch of
  the issue claims): the App assigns them (`review-claim`) or takes them
  off (`review-release`). Checked again just before it is sent: an open PR,
  not theirs, that the rules still let them claim; two claims made at once
  leave the earlier one, the later taken back (skipped, saying who came
  first). The claim is kept on the PR at once, and the PR's next read from
  GitHub confirms it. Without `writes.claims`, the claims made on GitHub
  still show.
- **Read** from each open PR's assignees, when each was assigned, its last
  40 comments, 20 reviews and 30 commits (`claim-fields.graphql`, the
  script's own limits), at every read of the PR: an assignment made on
  GitHub shows too.
- **Today**: a PR claimed by another reviewer, or a re-review held for its
  previous one, leaves your next reviews; the ones you claimed come first,
  the planners' order kept for the rest (the owner's choice).
