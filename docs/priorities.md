# Priorities: the order of your work

Your [work](dashboard.md#your-work-one-engine), which Today, My queue and
your person page show, is in five stages; **Up next** is one list: up to ten
PRs ready for your review and the issues assigned to you that are in the
board's **Todo**, your urgent ones in **Triage**, and the ones you claimed
and haven't started (epics left out: they are landmarks, on their own
card). An issue In progress is under way (In flight), one in Waiting Review
is with its QA, and one in Triage that isn't urgent, in Backlog or on no
board isn't planned yet. Every stage follows these keys, in this order
(`src/domain/priorities.ts`):

1. the board's **Priority** field (Urgent, High, Medium, Low, then none). A
   PR is not on the board: it takes the best Priority of the issues it
   closes or refers to (`Refs #n`);
2. a planner's **highlight** ([below](#highlights)): a highlighted item
   comes first of its Priority;
3. the **Team Focus**: up to three labels, milestones or epics, in their
   order;
4. your **assigned labels and epics**: the labels assigned to you, in their
   order, then the epics assigned to you, in theirs;
5. **how long it has waited**, the longest first.

An item takes the place of the first Team Focus item, assigned label or
epic it matches: an
issue by its labels, its milestone and its epic; a PR by its own labels and
those of the issues it closes or refers to, their milestones, and their
epics (or an epic it closes itself).

With **Reviews first**, a team switch, the PRs ready for your
review (not yours, nobody reviewing them, no conflict, no review of yours
since their last update) come before the rest, after the board Priority:
a PR that closes no prioritised issue still comes after your prioritised
issues. Off, a PR to review is placed by its labels like an issue.

Each row shows what it is (an issue, or a PR to review), its Priority, the
Team Focus item, assigned label or epic it matched (or "PR review"), and
how long it has waited. Up next's line on Today names the Team Focus and
says whether your assigned labels and epics order it, its stage empty or not; for a planner it opens the Team page.

## The Team Focus

The **Team Focus** is what the team pushes for now: up to three labels,
milestones or epics, in order. It is **time-boxed**: it ends on a date (the
end of the day the planner picks, where they are), or when an open
milestone ships (closes, or is deleted). Once it ends it orders nothing
more, and the Control room asks a planner to renew it or set a new one.
The pages follow at their next update: within 10 minutes of the end. Instead of picking items, the Team Focus can **follow the oldest open
milestone** (the first created): it moves on by itself when that milestone
closes, and needs no end.

It is **Team Focus first** (the default: it orders, everything still shows) or
**Team Focus only**: only the items matching it show in what you would pick up
next; the others are parked and counted (for PRs, those that would have had
one of the ten places). With **Reviews first**, Team Focus only keeps the
PRs ready for your review too; without it, they show only when they match
the Team Focus.

Team Focus only holds for what you would pick up next, in Act now and Up next:
the next reviews, the issues to test and your Todo and urgent issues, and a
maintainer's moves (by their labels: PR review doesn't keep those); what
it leaves out is parked and counted, once, unless another stage shows it.
Your own PRs, the reviews you are in, your work under way, a maintainer's
move on your PR or on a PR suggested to you to review, and the issues you
[claimed](dashboard.md#contribute) are never left out. An ended Team Focus, or
one following a milestone when none is open, leaves nothing out.

The third key is the time an item shows: a PR's time in its lane
(`src/domain/pipeline.ts`), an urgent or quiet issue's time since its last
update, an issue to test's since it reached Waiting Review, any other
issue's since it was opened. Your waiting sessions come first in Act now,
and the next reviews keep their own order (by the time since they were
opened) within Up next.

## Assigned labels and epics

Each person's **assigned labels and epics** are the labels they look after
(the parts of the project), most important first, and the epics they look
after, after their labels. An issue under one of their epics is theirs as
one carrying one of their labels is, and a PR by the issues it closes or refers
to (or an epic it closes itself), as the Team Focus matches an epic. They only
order: their items with an assigned label or epic come after the Team
Focus, before the rest. Two
people can share a label or an epic: the page marks it, and saves it.

A planner sets them in the person's sheet on the Team page. Each box lists
every choice as soon as it has the focus (the labels on the board's issues
and PRs, the board's open epics) and filters them as you type: an epic by
its number or any words of its title. A click or Enter adds one; a label
nothing carries yet can be typed and added too. Drag a row by its grip, or
use its arrows, to change the order. The Team Focus's items are picked and
ordered the same way.

Epics serve the work a label can't single out: crash reports, say, all
carry the same area label as the rest of that part of the project, but sit under their
own epics. Whoever has epics assigned gets **Your epics** on Today's
side column (and on Contribute, for a contributor): each epic with how much
is left to take and the next issues in their queue's order
([Today](dashboard.md#control-room)). The epic itself shows to them whatever
their access level; what sits under it follows their level.

A contributor's assigned labels and epics also **offer** them the Todo issues nobody is
assigned that carry one, or sit under one of their epics, on the
[contributor view](dashboard.md#contribute):
a contributor assigned `good first issue` is offered those. Only
for the `contributor` role: anyone else's order their queue, and
widen what they see when their rule is at
[their own and labels](access.md#rules) (the devs' rule the Hub starts
with). The Team
Focus offers nothing: it holds for everyone.

With **Suggest open issues**, a team switch (off until a planner turns it
on), a dev's assigned labels and epics offer them the same issues, in Up next
on [Today](dashboard.md#control-room): after their own issues and what a
planner offered them, the first ten open issues of their assigned labels and epics nobody is
assigned or claiming, in the queue's order (the next ones come as those are
taken), each with **Claim**. A claim is the contributors' one: the
first to claim an issue takes it, from devs and contributors alike, and
with the write path on it assigns them on GitHub
([writes](writes.md)). It grants nothing: a dev is offered only what their
access already shows them, and what Team Focus only leaves out is not offered
(nor parked: it isn't theirs yet). Only for the `dev` and `maintainer`
roles; a contributor's offers stay on Contribute. An issue a planner
offered someone by hand is in their Up next too, switch or not, with
**Claim** (_offered by_ the planner).

## Reviewers

By default everyone gets PRs to review in Up next. Once a planner names
**reviewers** (in a person's sheet, the **Reviewer** switch, which asks
first for the first reviewer), only reviewers
are suggested PRs to review; someone who isn't one sees "No PRs suggested
to review: the planners named the reviewers" instead. A review already
under way, a re-review, and a maintainer's moves are left as they are.

A reviewer can be the **reviewer of record** for contributors (each has
one at most). A contributor's PR goes to their reviewer of record alone
for 5 days from when it was opened (`RECORD_DAYS`,
src/domain/priorities.ts), marked "Review it: your contributor" and how
long it stays theirs alone; then to every reviewer, which its row says
("open to every reviewer since…"). Meanwhile the other reviewers see
"#47 waits for its reviewer of record, alice, for 2 more days" under
their Up next (the first five; the rest counted). A PR from anyone
without a reviewer of record goes to every reviewer at once. Nobody
reviews their own PR, so a reviewer's PR goes to the other reviewers, and
to everyone when they are the only one. Taking someone off the reviewers
frees their contributors, named in the History. Nobody is refused anything: a PR can always be reviewed
from its page; this only decides whom Up next suggests it to.

### Review duty

A planner can give a reviewer a **weekly review duty**, under **Weekly
Reviews** in their sheet: **Off** (the default: the team's order, as
before), **Always first**, a **Goal** of a number, or a **Limit** of a
number of PRs a week (1 to 100). A week runs Monday to Sunday, from Monday 00:00 UTC
(the Hub has no team time zone). Each PR counts once a week, re-reviews
included: a team `## Review`, `## Maintainer review` or `## Changes
requested` comment of theirs this week on it (`weekCounts`,
src/domain/priorities.ts), merged PRs too; not one on their own PR. The
Hub keeps a PR's last 10 comments only, so the reviews it sees are also
logged (`review_log`, src/sync/review-log.ts, kept two weeks): a review
pushed out by later comments still counts. The week turns at the first
recompute after Monday 00:00 UTC.

- **Always first**: their PRs to review always come before their
  issues.
- **A Goal of N**: before their issues until N are reviewed that week, then
  the team's order. Suggestions never stop.
- **A Limit of N**: the team's order, and no more than what is left of N; none
  once N are reviewed, until Monday. A PR a planner [highlights](#highlights)
  for them by name still shows. Their contributors' PRs then go to every
  reviewer at once, without waiting out `RECORD_DAYS`; on Monday, one still
  inside those days and nobody reviewing goes back to them alone. A
  re-review that comes back to them stays in Act now: the cap holds back
  new PRs only.

A duty puts the reviews first for that person over the team's **reviews
before new work**, with what that switch does under Team Focus only: while
their reviews come first, their PRs to review all pass it. The sheet's
preview of their assigned labels and epics follows the same order. Since most PRs
carry no Priority, Today shows a reviewer with a duty their **PRs to
review** and their **Issues** as two lists in Up next, in the role view
their PRs to review show in, each under its heading, the PRs first while
reviews come first; an Urgent issue stays above both. The Issues list
shows its first 10, and a button under it 10 more at a time, so a long
list (every open issue of their assigned labels and epics) never pushes the PRs out of sight. My queue and a
person's page keep one list, in the same order. The PRs' heading says where
the week stands ("12 of 20 this week", "21 this week · 20 reached"), and at
a Limit, "Your weekly review duty is reached: more PRs are suggested
on Monday". Planners see every reviewer's count on the Team page roster (the duty's
name, the count and a meter),
and the devs' in the Control room's team load; no warning, nothing red,
when someone is below a goal.

## Highlights

A planner **highlights** an issue or a PR the team should look at first:
the star at the end of its row on Today, Pull requests or the Board opens a
popup with an optional note (200 characters), and who gets it: **everyone**,
or **some people**, picked among those whose access already shows the item
(the others are greyed out with a lock, and the API refuses them). The star is
there under [View as](dashboard.md#control-room) too, so a planner can nudge someone from
their own queue: it stays the planner's star and the planner's highlight
(the person viewed never gets a star), and a new one starts on **some
people** with that person picked, who also heads the list of people to add. There is
no limit on how many: planners keep them few.

The issue and PR side panels and pages have the same highlight as a
**highlight bar** under the title, for planners on an open item: one line
that reads as a sentence, ★ Highlighted · for these people · the note · by
whom, edited in place without a popup. Not highlighted, it is a dashed bar;
a click opens the editor: people picked as you type (only those who can see
it; none picked means everyone, and Save says **Save for everyone**), the
note, Cancel and Save (Escape and Ctrl+Enter). Highlighted, each person is
a chip with ×, + Add opens the editor, the pencil edits the note. Taking off
the last person never widens it to everyone by itself: the editor opens
instead, for the planner to save it for everyone or pick someone. The star
removes the highlight at once, with **Undo** for 8 seconds instead of a
confirm (Undo sets it again, as the planner's, with the same people and
note).

Under the highlight bar, **Who sees it** tells the planner, by name, where
the item stands for the team, in up to four lines: **Near the top** (among
the first five of someone's Act now and Up next, their My queue card),
**Further down** (in their queue, only on Today), each with its place in
their Today ("2nd") and a green star when it is highlighted for them;
**Author** (a PR's, and where it stands for them); and **Can see it** (not
in their queue, but a label or an epic of their Areas, or the Team Focus,
brings it to them; what matched after their name; devs only, a maintainer
included). Each queue is the person's own Today, every role counted: a PR
ready to merge names the maintainers who have it in Act now, an issue
nobody is on the planners who have it as theirs to staff (the reason shows
on hover). Seeing an item is never enough: wide access alone puts nothing
in a queue and matches no Area. The planner reading the card isn't listed
among the others, but as the author; their own place is said apart
("Yours: 8th in your Up next", or "Nobody else has it…; it's 8th in your Up
next"). Its rule is behind the (i) by its title. An item with no
Priority says so: even highlighted, it comes after their prioritized work.
The editor's suggestions say the same of each person ("In their queue · Up
next, 14th of 16", or "Can see it · not in their queue"). Both read
`GET /api/highlights/:number/people` (`src/widgets/reach.ts`), asked again
with each new snapshot, so a highlight just saved shows in the queues once
the Hub has recomputed them.

A highlighted item goes to the top of its own Priority, in every stage and
list built on that order (Today's stages, the PRs suggested for review,
Contribute's offers, Your epics): a highlighted Medium comes after every
High and before every other Medium. A PR takes its highlight from itself,
not from the issues it closes. What Team Focus only leaves out stays out.

- Its row's reason ends with a green star (the note on hover). On Today,
  the rows of the highest Priority among the highlights and the
  [Urgent issues](design.md#the-row) of Act now and Up next move: a
  highlight gets a moving violet and green edge and a sheen, an Urgent
  issue its red pulse. Urgent comes first, so with an Urgent issue there
  only the Urgent rows move, and a highlight of a lower Priority shows only
  its star; a highlighted Urgent issue keeps the Urgent look, with the
  star. With `prefers-reduced-motion`, the same look without movement.
- Highlighted **for some people**, only they get it, and it joins their Up
  next even when it isn't theirs: an issue with **Claim** while nobody is
  on it (the same claim as Contribute's), a PR among their PRs to review,
  even one the [reviewers](#reviewers) would give someone else. Everyone
  else sees nothing.
- It goes by itself once its issue closes or its PR merges or closes, with
  a line in the history. Nothing is written to GitHub.

## On the Team page

The **planners** (the `planner` role, [Access](access.md#the-roster)) set
all of it on the [Team page](access.md#the-team-page) (`/plan/team`, from
the foot of the sidebar, Today's order line or the Control room):

- **Priorities**, one grouped list under the cards:
  - **Team Focus**: its items as they hold (the milestone it follows now),
    until when, first or only, or why it ended. **Set**, **Edit** or
    **Renew** opens the editor: up to three labels, milestones or epics in
    order (or follow the oldest open milestone), its end (a date, or when a
    milestone ships), Team Focus first or only, with a preview of the order
    it gives. The bin clears it.
  - **Reviews first** and **Suggest open issues**, two switches, each saved
    as it is turned.
- **Assigned labels and epics**: on the People tab, each person's row shows
  them (a label or an epic someone else has too in amber); their sheet
  edits them, labels and epics (picked among the board's open epics; one of
  theirs that has closed since reads "no longer open", for the planner to
  remove, and never blocks a change of the rest), with a preview (the Team
  Focus, then these). Everyone on the roster is listed, and anyone else with
  some, so a planner can set them before someone's first visit and clear a
  leaver's.
- **Highlighted**, a tile above the Priorities on the People tab: how many
  (its green rail once there are some), how many for you and for everyone.
  It opens the list, newest first and grouped by day (Today, Yesterday,
  Earlier this week, Older), with filters **All**, **For you**, **For
  everyone** and **For others**; each with its note, whom it is for, who set
  it and when, and a bin to remove it, with **Undo** for 8 seconds, as the
  star's.
- **Reviewers**: a person's row says **Reviewer**, with their duty and this
  week's count on a meter ("Goal 12 of 20"); their sheet turns
  **Reviewer** on, sets the [review duty](#review-duty) (with this week's
  count, what is left, and when it resets), and, once they review, lists
  the **Contributors** they are the reviewer of record for, to add and
  remove.
- **History**: every change, on its tab.

The editors' previews show the order a change gives, in one list as Up next
orders it: the first ten PRs ready for a review (anyone's) and the board's
Todo issues, 19 rows at most, with how many Team Focus only leaves out.

The page, and its API, are the planners' alone: anyone else is refused, and
sees only what Today says of their order (the Team Focus's items and whether
their assigned labels and epics order it, on Up next's line; each row's
reason). Nothing is
written to GitHub: the Priority, labels, milestones and epics are read as
they are.

## Upgrading

The first start with the Focus and Areas (drizzle/0031; since called the
Team Focus and assigned labels and epics):

- The team focus becomes the Focus: its first three labels (the history
  names any left out), **Focus only** if any of its labels was a limit, and
  no end. The Control room asks a planner to give it one; it orders as
  before meanwhile. Reviews before new work is on if its first entry was PR
  review.
- Each person's profile in use, their own labels or a shared profile set as
  theirs, becomes their areas (its labels, in order). Own labels not in use
  and the shared profiles go.
- A person's limits go: areas only order. Only the team's Focus only
  leaves items out.
- PR review in the middle of a profile, after some labels, has no place
  now: on or off for the whole team.
- The profiles are kept in the database, unread, for one release: rolling
  back to the image before finds them as they were (changes made since
  are lost there).

The endpoints behind the page are in the [API](api.md#priorities).
