# The dashboard

What each page, tile and card shows, and how they behave. The README has
the short version; this page has the rules. The dashboard of cards gave way
to [Pulse](#pulse) and a page per card; the file keeps its name.

Each card and tile is drawn from a widget: a model computed on the server
(`src/widgets/model.ts`) and pushed whole over the websocket. The browser
only draws it. Bots' PRs and issues appear nowhere.

Everything below is as the reader's access shows it ([Access](access.md)):
each model is built from what their rule lets them see, and the cards and
views it empties are left off the page (Pull requests without PRs, QA
without QA work).

**A PR's issues** are those it closes (GitHub's closing references, from
`Closes #n`) and those its description refers to on a `Refs #n` line, the
Viewer template's line for an issue that stays open after the PR (a part or a
validation still to do), which GitHub links to nothing
(`src/domain/issue-refs.ts`). Only the references right after `Refs` count:
`Refs #1, #2 and #3`, also as `owner/name#n` or an issue's URL in this
repository, not the other numbers of the line. Wherever this page says the
PRs closing an issue, or the issues a PR closes, both kinds are meant: an
issue's PRs, a task's issues, a PR's Priority and labels, the access rules,
the Test bench, "In progress, no PR". The PR panel alone keeps them apart:
**Closes**, then **Refs**.

## Pages and the sidebar

The sidebar (`web/src/Sidebar.tsx`) has three zones: **Me** (your home:
the Control room, Today, Reviews and My PRs for a dev, QA or Contribute,
then My machines; My agents for a contributor), **Team** (Pulse, Pull requests, People, Agents, Builds,
Releases, the [Showcase](showcase.md), Ideas; QA, To close and Offers for the planners) and **Project** (Board, Epics and
milestones, Crashes, Tasks). Its footer holds the Team page (planners),
Settings, the [Hub's state](#hub-status) and you with Sign out; it stays in
sight on any window height, the pages scrolling between it and the role
selector. The bar names the page you are on, a PR's, an issue's or a
person's included.

Every page icon is an outline one, no two pages sharing one, and the logo
is the Aurora wolf in the sidebar's colour. A **Skip to the page** link is
the first thing the keyboard reaches.

Which pages it offers follows your roles, from one table
(`web/src/nav.ts`, tested in `test/web/nav.test.ts`):

| Page                  | Dev | QA                     | Contributor | Community | Planner      |
| --------------------- | --- | ---------------------- | ----------- | --------- | ------------ |
| Control room          | no  | no                     | no          | no        | yes, home    |
| Today                 | yes | only with another role | no          | no        | yes          |
| Reviews, My PRs       | yes | no                     | no          | no        | no           |
| QA                    | no  | yes, as home           | no          | no        | under Team   |
| To close              | no  | no                     | no          | no        | under Team   |
| Contribute            | no  | no                     | yes, home   | no        | Offers, Team |
| My machines           | yes | no                     | yes         | no        | no           |
| Agents                | yes | no                     | My agents   | no        | yes          |
| Pulse, Builds         | yes | yes                    | yes         | yes       | yes          |
| Releases              | yes | yes                    | yes         | yes       | yes          |
| Showcase              | yes | yes                    | yes         | yes, home | yes          |
| Ideas                 | yes | yes                    | no          | yes       | yes          |
| Pull requests, People | yes | no                     | no          | no        | yes          |
| Board, Tasks          | yes | yes                    | yes         | yes       | yes          |
| Epics and milestones  | yes | yes                    | yes         | yes       | yes          |
| Crashes               | yes | yes                    | yes         | yes       | yes          |

Planner is the `planner` role, Community the `community` role ([Access](access.md#the-roster)); with several roles
you get the pages of each. Someone with none of these roles gets a dev's.
Roles only decide what is offered: a page left out still opens from a link
or search, with what your access shows. A page your access empties (Pull
requests without PRs, the board without issues) is left out, as a card is.

The cards have pages of their own, the cards one above the other:
`/people` (Work in progress), `/builds` (Build health and the merge
queue), `/board`, `/epics` (Epics and Milestones), `/crashes`, `/tasks`
and `/activity` (search finds it; it isn't in the sidebar). The five PR
cards gave way to [Pull requests](#pull-requests), My queue to Pulse's You
tile. `/` opens your home (below), [Pulse](#pulse) is at `/pulse`, `/ship`
opens Pull requests, the [Control room](#control-room) is at `/plan` with
its steering pages under it (the [Team page](access.md#the-team-page) at
`/plan/team` and its tabs, `/plan/offers`, and View as at `/plan/as/<login>`;
the sidebar's foot links to the Team page, Offers being under Team), and
the other old addresses (`/today`, `/qa`, `/contribute`, a PR's, a
person's, `/plan/access` and `/plan/priorities`, now the Team page's) open
what they did; a planner's `/contribute` leads to their Offers. Search and
the Start page offer the Control room, Offers and the Team page to the
planners alone.

A card page opens with one lead line under its title, the page in a
sentence: on People, its count (the people at work, the open PRs, the agent
tasks and what is in progress with nobody assigned), the PRs' filter to its
right; on Builds, what it gathers.

**Your home** is where `/` and the logo lead, by your roles
(`web/src/nav.ts`, `homeOf`): a planner's is the Control room; a
contributor alone, Contribute; a QA alone, the QA page; anyone
else, Today; a home your access empties (a QA whose rule shows no QA work)
gives way to Pulse. **Start page** in Settings chooses another page for this
browser (any page your access leaves something in; a page it no longer
does falls back to your home).

**The role selector.** With roles that lead to two homes or more (a dev
planner, a dev who is also a QA), or a maintainer, buttons under the logo pick the role the
views show: one per role, your home's first (a dev planner: Planner, Dev,
All), then **All**, the default, which shows every role's pages and work
together. Picking a role (`web/src/roleView.ts`, kept in this browser):

- narrows the sidebar, the phone's tab bar and the footer to that role's
  pages, as for someone holding only that role (the table above);
  Maintainer keeps the dev's pages, its Today holds the maintainer's moves
  (decisions after a review, PRs to merge, runs to approve, a blocked
  merge queue) and Dev's holds the rest of their work, both with Done
  today, My PRs and My machines beside it: Dev
  leaves out the Control room, QA, Offers, Priorities and Access; Planner
  leaves out My machines; QA keeps the Test bench and drops Today;
- makes `/` and the logo lead to that role's home (a Start page outside its
  sidebar gives way to it). The page you are on stays when that role has it
  (the Board, Pull requests) or it is nobody's role in particular (a PR's, a
  person's, an epic's, Activity); a page of another role's (the Control room
  and View as, QA, Offers, Priorities, Access) gives way to the role's home;
- narrows Today to that role's items, its stages and Parked counted again
  (Done today, My PRs and My machines only in a dev's or a contributor's
  view), and Pulse's You tile to those counts. An item of a role the
  selector doesn't offer you (an issue given you to test, off the QA team)
  shows in the Dev view, else your first, tagged with its role.

Each button counts that role's Act now, after its name, All the whole of it: a role not
shown still tells you when it needs you. The tab's title and the app's icon
count what the sidebar counts, the role in view's; the pushes and the tray
keep the whole count, whichever role is picked.
Search still reaches every page of every role (the role picked's first),
and has the choices too (**Show the Dev view**, **Show every role**). On the
rail one button under the logo shows the role in view (its initial, or All)
and its count, and opens the roles as a menu; the menu on a phone has the
buttons. Only what the
web app draws changes: the server sends what your access shows, whichever
role is picked, and View as shows the person's whole home. A planner's
contributor role adds no button (Contribute is their Offers page), nor
does a role whose home your access empties.

Your Act now count shows on Today's entry, where it is counted (on the
first of Me without Today: a QA's bench, a contributor's Contribute). Under 1200 px wide the
sidebar is a rail of icons, each named beside it on hover and on keyboard
focus. Under 600 px, or on a touch screen under 720 px, it gives way to a
tab bar at the bottom: your home, two more pages, Search, and Menu, which
opens the whole sidebar (a close button at its top, 44 px entries) and
carries a dot when something inside it waits on you (another role's count,
the Showcase's to-do). A desktop window that narrow, beside an editor,
keeps the rail.

## The cards

`decisions`, `queue`, `waiting`, `review` and `outside` have no card since
[Pull requests](#pull-requests) shows every open PR; their models are kept
and still served (`GET /api/widgets/:id`). `decisions` gives the notes
under a decision's row there, and `outside` the Contributors' view.

- **`decisions`**: reviews whose verdict is ⚠️ or ❌, and not hidden. Each
  row gives the reason after the verdict and the Findings bullets "For the
  human to decide" or "For a maintainer".
- **`mergequeue`**: the merge queue by position, then the auto-merge
  requests. Each PR shows its stage (merging, testing, waiting its turn,
  blocked) and live timers for its time in the queue and its merge group's
  CI, as the aurora-tools panel's MERGE QUEUE does. The card also gives how
  long a green group usually takes (the median of the last 10).
- **`queue`**: ✅ PRs not waiting and not in the merge queue ("Ready to
  merge").
- **`waiting`**: PRs waiting on their author: DRAFT, CI FAIL, CHANGES ASKED.
- **`review`**: not waiting, not queued, with a verdict pending or reviewed
  without one.
- **`outside`**: PRs from outside contributors: those whose runs await a
  maintainer's approval (check suites `ACTION_REQUIRED` on the head commit),
  those needing a description, and the review slots. A PR needs a
  description when the description check labelled it `needs-description`;
  its row names the parts the check's rules still find missing (`Issue
  line`, `Sections`, or a section of the template). It names none once the
  author has fixed them (until the check takes the label off), for a draft
  (the check skips them), and while the Hub has not read the description
  yet (up to the next reconcile after an update).
  **Review slots**: an outside contributor has at most 10 PRs in review;
  the Review slots workflow labels the others `waiting-for-slot` and gives
  them back, oldest first, as slots free up (`scripts/tools/pr-slots.ps1`
  of the Aurora Viewer repository, whose `Get-PrSlotPlan`
  `src/domain/pr-slots.ts` ports). For each contributor who has a PR
  waiting, is at the limit, or is owed something: their PRs in review (not
  drafts, not on hold, not waiting) out of 10, how many wait, and the next
  to come back. In amber, what the workflow has yet to do by its rules: PRs
  to give back, PRs to make wait (past the limit, the lowest ranked:
  protected ones first, then those a maintainer started reviewing, then the
  oldest), and drafts or PRs on hold that still carry the label. It does
  that on the PR's next event (opened, closed, made a draft or ready,
  unlabelled) or at its daily sweep (06:41 UTC), so an amber line can stay
  a few hours. "Oldest" is as the workflow sorts it: by `createdAt` written
  `MM/dd/yyyy HH:mm:ss`, so across a new year a January PR counts as older
  than a December one. Two differences with the workflow, which only matter
  for which PR would wait past the limit: a PR counts as reviewed when one
  of its last 10 comments opens with `## Review`, `## Relecture`,
  `## Maintainer review` or `## Changes requested` and is by a team member
  (OWNER, MEMBER or COLLABORATOR) other than its author (the workflow reads
  the last 50); and the Hub doesn't know which PR a maintainer has just given a slot.
  The footnote counts the labelled PRs when no contributor line is drawn.
- **`me`** (My queue): a summary of the signed-in user's
  [work](#your-work-one-engine), the same items as Today: how many are in
  each stage, the first five of Act now then Up next, how many Focus only
  leaves out ([Priorities](priorities.md)). No card draws
  it since Pulse: its counts are Pulse's You tile, and the Act now count of
  the sidebar, the tab and the app.
- **`builds`**: `main`'s head and CI (failed checks named; a red or running CI
  with its rail, a green one a green dot and "CI green" in green, no rail), the latest
  merge-queue runs, the PRs merged since the last nightly (what the next
  one will bring, of the latest 60 merges; with no nightly yet, those 60;
  the first ten shown, in the one row, each opening its side panel; not narrowed by the
  shared filter, and left out for a reader whose access shows no PRs), the
  latest nightly and stable release with downloads.
  Self-hosted runners are worked out from their CI jobs (`workflow_job`
  webhooks, no Administration read): each runner's last job, busy or not,
  and the jobs queued for a runner's labels, amber past 15 minutes and red
  past an hour.
- **`board`**: open issues per Status of project **Aurora Team Planning**,
  Triage oldest first, Waiting Review assigned to the signed-in user.
- **`milestones`**: open milestones by due date (overdue flagged) and those
  closed in the last 30 days, with their progress.
- **`epics`**: the open issues of type Epic, by title (numbers in order:
  1.2 before 1.10). An epic is a landmark that organises the work, not a
  work item: each shows its sub-issues closed out of all (GitHub's count),
  the open ones, and how many of those are In progress on the board. The
  counts come with the 10-minute issues sync, the In progress ones as the
  board changes, so they can briefly disagree. Epics
  are left out of `work` (never In progress, never stale) and of everyone's
  [work](#your-work-one-engine).
- **`crashes`**: the viewer's crash reports, grouped by the signature the
  Crash triage workflow wrote into each (`scripts/tools/crash-triage.ps1` of
  the Aurora Viewer repository, whose reading half `src/domain/crash-report.ts`
  ports). The triage closes a report whose signature an open issue already
  has as a duplicate of the lowest-numbered such issue: a group is that
  issue, and its count every report signed alike, closed ones included, with
  how many came in the last 7 days, when the last one came, the versions
  (the latest report's first) and the system families. Groups with the most
  reports this week come first, then the latest. A group with no open issue
  left (fixed, or closed by hand) is gone. A signature counts only on an
  issue labelled `crash-triaged`, which only a maintainer or the workflow
  can set. Below: open reports labelled without a signature (a crash in a
  module without an id, which the triage leaves to a human), and open
  reports not labelled yet, waiting for the triage. The labelled reports are
  read every 10 minutes (those changed since the last read, all of them the
  first time) and from `issues` webhooks; the unlabelled ones from webhooks
  only. Which reports are open and labelled is what the open issues, read
  in full every 10 minutes, say: a lost webhook is put right there.
- **`tasks`**: the Viewer's tasks, from its It's a Plan project (AV, which
  replaced its `TASKS.md`): per section, how many are to do, in progress,
  waiting for their grid check and done (subtasks included, canceled ones
  left out), and the Priority section's open top-level tasks.
- **`activity`**: merges, new issues and releases, newest first, the last 50.
- **`work`**: who works on what: each person's 5 most recent agent tasks
  (from their reporter) with their PR, then their 5 most recent open PRs and
  In progress issues, in one list by latest update (10 for someone with no
  reporter), the rest folded; then the In progress issues nobody is
  assigned to ([the reporter](reporter.md)).
  Epics are left out; an issue that belongs to one shows its title.

Outside contributors are authors whose association is not OWNER, MEMBER or
COLLABORATOR, as `scripts/tools/pr-slots.ps1` decides.

## Search and pages

- **Search** (Ctrl+K, ⌘K on a Mac, or `/`; the box at the top): PRs, issues,
  milestones, the Viewer's tasks and the cards, a few of each (`GET
  /api/search?q=`), the Hub's pages (`ship` finds Pull requests, `crash` Crashes, whether
  the sidebar offers them or not), and for a single
  word the people whose login holds it. Every word must match: a PR's
  number, title, author, branch or labels; an issue's number, title,
  assignees, labels, type, Priority or Status. A number, with `#` or
  without, puts that PR or issue first; open ones come before closed ones.
  Arrows move, Enter opens, Ctrl+Enter opens in a new tab. A PR, an epic, a
  milestone and a person open their page; another issue or a task opens on
  GitHub. A page is found by its name and by what it holds (`activity`
  opens Activity, `build health` Builds, `ship` Pull requests, `dashboard`
  Pulse); the page named comes first, as **Go to**. An empty box offers what
  you last opened from it (**Recent**, kept in this browser) and the first
  pages of the role in view (**Your pages**), with one line on the filters;
  every page and filter come as you type.
- **Actions**, in the same box (`web/src/actions.tsx`), once something is
  typed, each word the start of one of theirs: Settings, the keyboard shortcuts, the dark, light or
  system theme, compact or comfortable density, copy this page's link,
  reload the Hub, sign out. Typed in full, an action comes first and Enter
  runs it; matched by part of its name, it comes after the results and
  runs only when chosen (`sign` then Enter searches, it doesn't sign out).
- **The keyboard** (`web/src/keys.tsx`), anywhere but in a field or over a
  window: `j` and `k` move along a list's rows (the work rows, the PR
  lists, Today's My PRs; from the first row in view when the focus is in
  none), the focus on the row's title, Enter opens the row as a click on
  its title does (a work row's side panel; GitHub for a list whose titles
  lead there), `o` opens it on GitHub, `g` then `t`, `s` or `b` goes to Today, Pull requests
  (Ship's successor) or the Board, `?` opens Settings at the list of keys,
  which reads the same table (`SHORTCUTS`) and has a switch to turn the
  single-letter keys off in this browser (speech input types letters
  too); Ctrl+K and `/` stay.
- **Filters**, as on GitHub, stack with the words and with each other:
  `pr:fog author:me label:render -is:draft`. `-` before one excludes, and a
  value with spaces goes in quotes (`milestone:"1.0 Release"`). Typing one
  suggests it, then its values (people, labels, board columns, milestones,
  branches from the Hub's data); Enter or a click completes it. Each filter
  the Hub understood shows as a chip under the box; a click takes it out. A
  kind that can't have a filter is left out (`status:` shows issues only),
  and the cards only show for words. An unknown `key:value` is searched as
  text.

  | Filter                                  | Matches                                                                                |
  | --------------------------------------- | -------------------------------------------------------------------------------------- |
  | `pr:` `issue:` `is:milestone` `is:task` | That kind only (`pr:fog`: PRs, and the word `fog`); `-pr:` leaves PRs out              |
  | `author:`                               | Who opened the PR or issue; `me` (or `@me`) is you                                     |
  | `assignee:`                             | An issue's assignee; `me` is you                                                       |
  | `label:`                                | A PR's or an issue's label                                                             |
  | `is:open` `is:closed`                   | PRs (closed counts merged, as on GitHub), issues, milestones; a task open or done (✅) |
  | `is:merged` `is:draft`                  | PRs                                                                                    |
  | `status:` `type:` `priority:`           | An issue's board column, type and Priority                                             |
  | `milestone:`                            | An issue's milestone, by title                                                         |
  | `branch:`                               | A PR's branch (part of the name)                                                       |

  A query that asks for one kind (`pr:`, `is:issue`…) gets a longer list
  of it (25). Names and values match in any case, whole (`label:render`,
  not `label:rend`), except `branch:`. A value typed out in full takes no
  more suggestions, so Enter opens the first result. A quote left open
  takes the rest of the query into the value. At most 12 words and filters
  count.
- **PR page** (`/pr/<number>`): what the side panel shows, at its own
  address, to share or keep open; the bar names it, and the page opens on
  one muted line ("PR #42"), with GitHub on the right. Merged and closed PRs too, with when they
  were merged or closed, so a link never ends on an error; bots' PRs never.
  The side panel's **Page** button opens it. Signed out, the address goes
  through sign-in and comes back to the PR. The browser's Back returns to
  where you were, and the logo at the top left to your home, or the Start
  page chosen in Settings.
- **Issue page** (`/issue/<number>`): the same for an issue, what its side
  panel shows (the highlight bar and Who sees it for a planner, On GitHub
  with `writes.issues` on, the QA picker for a planner with `writes.status`
  on), closed issues too. The issue panel's **Page**
  button opens it; signed out, the address goes through sign-in and comes
  back to it. As with a PR, the links that open an issue's panel (Today's
  **Open #n**, a PR's Closes and Refs, Your epics' next issues) open this
  page on a Ctrl, Cmd or middle click; a row still goes to GitHub, as a PR's
  row does.

## Control room

The planners' home (`/plan`, `web/src/ControlRoom.tsx`, from `GET
/api/plan`, `src/widgets/control-room.ts`), for the planners only;
it reads the whole snapshot, which a planner sees anyway. It opens on
the seven flow tiles, then **Needs you**, with Team load beside it, the
Triage inbox and Steering.

- **Flow**, seven tiles, four a row (two on a narrower screen, one on a
  phone; the first, with its stages' bar, two wide, so the grid has no
  hole), each opening the page behind it. Under 1100 px they fold into one
  line of their figures under the lead, which opens them:
  - **Where the time goes** (Pull requests): the PRs merged in the last 30
    days, from opened to done (merged with no QA issue, or merged and every
    QA issue it waits on had its QA's say after the merge: their comment,
    the issue closed or set Done; one closed before the merge, or set Done
    before it or within 10 minutes of it, waits on nothing; a close within
    10 minutes of the merge is the merge's own, its `Closes #n`, and no
    test), median, against the 30 days before; and
    the median of each stage over the PRs that went through it: from opened
    to the first review comment by a team member other than the author
    (`## Review`, `## Relecture`, `## Maintainer review`,
    `## Changes requested`, in any case), from it
    to the merge, from the merge to the QA's say. A PR still to test is in
    the review stages, not done yet. There is no coding stage: the Hub
    knows no time work on an issue started. The Hub keeps a closed PR's
    comments 30 days, so the first review stage is the last 30 days' only;
    the comparison uses opened to done.
  - **Review wait** (Pull requests): the open PRs waiting for a first
    review, the oldest, and the median wait of the team's and the
    contributors': a PR waits when it is not a draft, not hidden, its CI
    not red, no changes asked, and nobody but its author has reviewed it
    (no verdict at all, or only the author's own among the review comments
    of the last 14 days), counted from when it was opened; and the outside
    PRs in line for a review slot. No trend: the Hub keeps no history of
    open PRs.
  - **QA queue** (QA): the issues to test now, as To test has them (in
    Waiting Review, `qa-assigned`, a QA named, no comment by them since it
    got there), and the oldest; the last 7 days' tested (QA issues whose QA
    had their say since the latest merge for them, as Where the time goes
    has it: a comment, the issue closed or set Done) and arrived (QA issues
    a PR merged for), and whether QA keeps up.
  - **Bugs in vs out** (Board): the bugs (issue type Bug, or the `bug`
    label) opened in the last 14 days against those closed as done, the
    difference on top; one closed as not planned or a duplicate counts in
    neither.
  - **Crash health** (Crashes): the crash reports since the latest nightly
    was published against those between the nightly before and it (with no
    nightly, the last 7 days against the 7 before); the signatures first
    reported since, and the most reported one. The span since the latest
    nightly is still running: just after one, it is short.
  - **Waiting to ship** (Releases): the PRs merged since the latest stable
    release, by [the Releases page's rule](#releases), split by what QA
    says: tested (every QA issue it waits on had its QA's say after the
    merge, as Where the time goes has it), still being tested, and no QA
    issue. With no stable release yet, the PRs merged in the last 60 days.
  - **To close** ([the closing queue](#the-closing-queue)): the QAs'
    Passes waiting for a planner, the oldest, and the last 7 days' answers
    (accepted, sent back).
- **Needs you**: the project manager's items from their work, never a
  maintainer's (a decision, a merge, runs to approve, even on a stuck PR):
  those stay on Today. The lead counts the people blocked, not their items.
  Filters above it by what each waits on, a count on each: **All**; **QA**
  (a QA quiet 3 days on an issue in Waiting Review: no comment by them
  since it got there, and the issue itself untouched 3 days, as the Hub
  keeps no time a QA was named; or no QA named or the label missing); **Users** (the reporter answered an issue waiting for
  them, or hasn't for 14 days); **Contributors** (a quiet claim, with
  **Release the claim**; an offer not taken for 7 days, a row for each
  person it was offered to, with **Withdraw** and an offer to someone else,
  none once someone claimed it, is assigned or has an open PR on it; a
  contributor free since their PR merged in the last 14 days, with
  **Offer #n** for an issue that suits them: Todo, nobody on it, offered it
  or with an open PR on it, sharing the most labels with that PR, a
  `good first issue` counting one more, then by Priority and age, and not
  one suggested to a contributor whose merge is newer, and Offers to pick
  another); **Stalled** (Todo assigned and untouched for
  twice `staleDays`, stuck issues, In progress with nobody on it);
  **Blocked** (people blocked, stuck PRs). Triage shows under All. What
  the Hub doesn't write has a link to GitHub on its row; under View as,
  only the links. "The reporter answered" reads the reporter's latest
  comment on an issue in Waiting for user response: such an issue is read
  with its Status changes and comments, as a QA's is, and read again when
  its reporter comments.
- **Triage inbox**: every Triage issue, the oldest first, with what it
  lacks (a Priority, an assignee), since it got there, a link to GitHub to
  assign it or set its Priority (the Hub only reads), whom it is offered to
  already, and **Offer** to another contributor (not a planner) when nobody
  is assigned (the Hub's own offers, [Contribute](#contribute)).
- **Steering**, three tiles: the Team page (**Set the Team Focus**, or the
  Focus as it holds; who signs in, everyone's assigned labels and epics),
  Offers (how many issues are offered, and claimed) and Access (the Team
  page's access tab), each a page under `/plan/...`.
- **View as**, at the top: pick a person (by the name shown, a nickname
  with its login, and their roles) and **View**, and `/plan/as/<login>` shows their
  home (the one their roles lead them to: Today, the Test bench,
  Contribute, a planner's Control room, or Pulse when their access empties
  it) with their data, as their access scopes it, under a bar saying whose
  it is, which stays in sight as the page scrolls. Someone who doesn't sign
  in gets the way back and the picker. It is read only: no Claim, Release, Offer or Withdraw, since a
  write would be the planner's own, never theirs (`src/http/viewer.ts`).
  The one exception is the planner's star, which is meant as the planner's
  own: a highlight set from someone's queue, starting on them
  ([Highlights](priorities.md#highlights)).
  A planner sees everything already, so it reveals nothing new; it shows
  what that person sees, refreshed every minute, without the planner's own
  change marks. Whom: anyone on a sign-in team or the sign-in logins, with
  their roles now, and the planners; someone taken off can no longer be
  viewed.
- **Team load**, in a narrow column beside (under 1100 px below Needs you,
  its tables no wider than 480 px): what each person has on now,
  in three tables, the most first, each piece of work counted once: an
  issue under its assignee (a claim counts) until an open PR closes it or
  refers to it, then under that PR's author, then under its QA once in
  Waiting Review (as To test has it: not once they have commented since);
  Done and epics never count. A PR still open on an issue in Waiting
  Review (a follow-up) is its author's work as well. **Devs** (Issues, PRs,
  Total) and **QA** (To test) list everyone who signs in with that role,
  idle ones too, and QA anyone named to test; someone in both is in both,
  tagged "QA too" or "dev too". Once planners name reviewers, Devs adds
  **Reviews**: a reviewer's PRs reviewed this week, since Monday 00:00 UTC,
  "12 of 20" with a [review duty](priorities.md#review-duty) that has a
  number. **Contributors** (Issues, PRs, Total): who signs in as one, and
  outside authors of open PRs, only those with work on, eight shown, then
  how many more, and **See them on Offers**.

**Today** (`/today`, first in the sidebar; widget `today`, built for each
signed-in person) is a focus page on your [work](#your-work-one-engine) by
stage, each item once (`web/src/Today.tsx`):

- **Next action**, on top: Act now's first item, big: what to do, on what,
  since when, and the way to it (its side panel; a session connected to
  Remote Control, **Open session**; or the PC a session or a task is on: its
  detail names the PC). Your waiting sessions' rows have **Open session** too
  ([Open this session](reporter.md#open-this-session)), not under View as.
  What one of them waits on shows under it, to allow, deny or answer from
  here, from a PC where you ticked it in the desktop app
  ([Answer Claude from the Hub](reporter.md#answer-claude-from-the-hub)).
  An issue of yours, or yours to claim, has **Start on my PC** while one of
  your PCs asks for tasks ([Start work from the
Hub](reporter.md#start-work-from-the-hub)), not under View as. A PR next
  for you to review or back for your re-review has **Review
  on my PC** while one of your PCs takes reviews
  ([Review on my PC](reporter.md#review-on-my-pc)).
- **Act now** (the rest of it) and **Up next** in full, each under a heading
  that stays in view while its rows scroll, with an info button that shows
  what the stage holds under it. A stage with nothing is one line. Up next's
  line says how it is ordered, empty or not, and for a planner opens the
  Team page. For a reviewer with a [review duty](priorities.md#review-duty),
  Up next shows their **PRs to review** and their **Issues** as two lists,
  the Urgent issues above both, with the week's count on the PRs' heading.
- **In flight** and **Waiting on others** folded to one line each (how
  many, and the first two), opening on a click; **Parked** (drafts, PRs on
  hold, what the limits left out) a line under them.
- Beside them (under them on a narrower screen): first **Your epics**, only
  for someone with [assigned epics](priorities.md#assigned-labels-and-epics): every one of
  them, most issues to take first. Epics sharing a title's prefix ("1.0
  Crashes: …") sit under it, once, with what they have left to take
  together, their names read without the prefix; families with the most to
  take come first, and the other epics follow under **Other epics**. Without
  a prefix two epics share, the card is one list with no heading. A row gives
  the
  epic's name, how many of its sub-issues are closed (GitHub's count, as on
  the Epics card), a thin progress line and how many are **to take** (open,
  in Todo, nobody assigned or claiming them, those your access shows). A row
  opens in place, one at a time: how many are in progress, with the QA and
  waiting on the reporter, the first three to take in your queue's order
  (Priority, Focus, areas, then time waiting; each opens its panel), **Open
  the epic** (its page) and its GitHub link. Then **Done today** (the PRs of
  others you posted a review on, each once, and the PRs merged that you
  wrote or merged yourself, a contributor's PR you merged included, each
  once, since midnight where you are; the model sends the last 36 hours'
  and the page counts its own day; a reader whose access shows only some
  PRs keeps a review only while its PR is open, and a merge only of a PR
  they see; bots' PRs, a Dependabot update you merged included, don't
  count; "Nothing yet today" until there is one, then a green edge and
  wash and "Nice work today, thank you."), **My PRs** (to [its page](#my-prs); each open PR of yours
  on My PRs' track, Opened, Checks, Review, Ready, Merged, in the words Today's rows use: red when
  broken (red CI, a conflict), amber for changes asked, violet when it is the team's move, the steps done green; a held
  PR says why), **My machines** for a dev
  or a contributor (each PC a line: waiting, working, idle or offline; one
  line to set a reporter up without one), and **main** (its CI and the
  nightly).

With nothing to act on, **All clear: nothing waits on you.**, with a green
check on a soft green wash, stands where the next
action would be. The next action's button says its verb (**Fix #43**,
**Review #45**, **Test #928**; **Open** where none fits), its icon is its
item's own, and it rises into place only when it changes. A planner's
items say what is wrong in words ("Red CI for 23 days", "No review for 23
days"), not the pipeline's labels. Waiting on others and In flight are
drawn without rails or colour: none of it is your move. A planner's star
shows on a row under the pointer or the keyboard (always when on, and on a
touch screen).

The line at the top counts Act now, Up next and In flight; your home's entry
in the sidebar, the tab's title ("(3) Today · Aurora Hub") and the installed
app's icon count Act now; none shows at zero. When you wear several hats
(dev, QA, contributor, planner), each item is tagged with its own in All;
with one role picked, only an item of another hat is (the QA item in the
Dev view). Your own avatar isn't drawn on your own rows.

Each item is one row ([the row](design.md#the-row)): what to do, in a few
words in the state's colour, one detail, its Priority or else the Focus
item or area that placed it, whose it is and since when. A PR's time is how long it
has been in its place, the pipeline's clock. An issue's detail is its board column
and the open PRs that close it; a PR's, what it waits on when the reason
doesn't say it, and a conflict whatever the reason. A waiting Claude session
shows what it waits for (a question, a tool use to approve, or your reply
after its turn ended), where it runs (its task or the main checkout, and the
PC) and the open PR it last ran `gh pr` on (when it is one you may see),
which opens in the side panel. Ages are amber when slow and red when stuck: the pipeline's limits for PRs;
two and five days for an urgent issue in Triage or Todo; `staleDays` and
twice that for an In progress issue with no PR and no update for
`staleDays`; a quarter of an hour and an hour for a waiting session; three
and seven days for an issue to test, as for a review. When `main`'s CI is
red, a banner at the top says so: everyone's business.

An issue to test leaves once its QA comments on it after it reached Waiting
Review (any comment of theirs: their note that all is well is their part
done), and comes back if it leaves Waiting Review and returns, is given
to another QA, or a planner sends their Pass back to test again
([the closing queue](#the-closing-queue)): the wait counts from then. The Hub reads when its board Status last changed (when it
was added to the board, if it came with its Status) and its latest 20
comments with the QA issues, and again whenever its Status or its QA
changes or it is commented on: within seconds through the **Projects v2
item** and **Issue comment** webhooks, or, without them, at the next read
of the open issues or the QA issues (every 10 minutes). A QA's note stays counted however many comments follow it.
One the Hub hasn't read that way yet shows until it has.

## Your work, one engine

Today, Pulse's You tile, a person's page and the agents' Today
([`/api/v1/today`](api.md#agents)) show one engine's answer, `buildMyWork`
(`src/widgets/my-work.ts`): none of them selects anything of its own, and a
test fails if one starts to (`test/widgets/my-work-contract.test.ts`,
`test/widgets/agent-today.test.ts`). It
places each item of a person once, in the first of five stages that takes
it:

| Stage             | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Act now           | Your waiting Claude sessions (reporter online); your PRs with red CI, changes asked or a conflict; the reviews you are in, and those back for your re-review (your last review asked for changes and the author has committed since); your issues to test; your fixes that failed the QA's test (**Fix what failed**, below); your agent's drafts to read and post (**Read the draft**, below); your tasks running into someone else's work (**Talk it over**, one per task with everyone it runs into, with **Seen it**: [collisions](reporter.md#collisions)); a maintainer's moves for [maintainers](access.md#the-maintainer-role); the project's items for planners (below) |
| Up next           | The next PRs to review (the ten the queue suggests; once reviewers are named, a reviewer's alone, see [Reviewers](priorities.md#reviewers)); your Todo issues, your urgent Triage issues, your claims not started; then, with Claim, what a planner offered you and, for a dev with the devs' offers on, the first ten open issues of your assigned labels and epics nobody is on; an issue a planner [highlighted](priorities.md#highlights) for you, with Claim while nobody is on it                                                                                                                                                                                          |
| In flight         | Your In progress issues (quiet ones first); your PRs waiting for a decision, ready or in the merge queue; a reporter's task with commits and no PR, which after `openPrDays` (hub.config.yaml, 3 days after its last commit) asks "Open a PR?" (not one whose PR from its branch merged with no commit since); a collision you marked seen, until it grows                                                                                                                                                                                                                                                                                                                       |
| Waiting on others | Your PRs waiting for a review, a review slot or runs to be approved; your issues with the QA (Waiting Review) or waiting for their reporter (Waiting for user response, usually after a `Refs #n` PR merged; since it moved there; a claim stays, yours to start again once a planner moves it back to Todo); PRs whose author has yet to answer the changes you asked for                                                                                                                                                                                                                                                                                                       |
| Parked            | Your drafts and PRs on hold, and what Focus only left out of Act now and Up next, counted                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

**Fix what failed** (`qa-failed`, #101): an issue assigned to you whose
latest QA report, posted from the Hub's [test page](#the-test-page), is a
Fail, in Act now (the owner's choice), with who failed it and the report to
read. It takes the place of the issue's own item (Todo, claimed, urgent, or
with the QA when the board was left in Waiting Review), and Focus only never
parks it: it is your fix. It goes once you pick it up (the owner's choice):
the issue In progress; its board Status moved since to anything but Todo,
or back to Todo after the Hub's own move (through another column); a PR
naming it, anyone's, opened or pushed since; or a newer report. It goes too
once the report is withdrawn on GitHub (the [read
back](writes.md#a-qas-report)). Settings › Notifications can announce it.

**Read the draft** (`agent-draft`, #101): what your agent drafted for you to
post, one per issue ([writes](writes.md#agents-drafts)): a comment, a
close or a reopen opens the issue's panel, the draft in its composer, marked
as your agent's, to read, edit and post, or discard; a QA report, your test
page, its verdict and text in the Report. It goes once posted or discarded,
or after 14 days.

A maintainer's moves are the team's runs to approve, decisions after a
review, PRs ready to merge and a blocked or stuck merge queue, within
Focus only's labels (never leaving out your own PR or one suggested to
you). They go to people with the `maintainer` role, not to the planners: the
planner is the project manager, whose Act now holds the project's items
only: Triage issues with no Priority or nobody assigned, In progress issues
nobody is assigned to, claims with no PR quiet for `staleDays`, the
[Control room](#control-room)'s QA, users' and contributors' items (QA
quiet, no QA named, the reporter answered or not for 14 days, Todo
assigned and untouched for twice `staleDays`, an offer not taken, a
contributor free after a merge), and other people blocked: a Claude
session waiting a day, a PR stuck on its author or its reviewers (the pipeline's
limits; not one whose runs wait for approval, a maintainer's move), an In
progress issue untouched for twice `staleDays`. A Triage issue waits since
it got to Triage. A project
item never takes the place of the planner's own part in the same PR or
issue: a stuck PR that is next for them to review stays a review of theirs.

A founder's move (**Approve on GitHub**, `founder-review`) is a PR waiting
on the founders ([Pull requests](#pull-requests)), for each member of the
team (read from GitHub hourly), whatever their role, never their own PR,
under their Maintainer hat when they have one, and whatever labels **Focus
only** keeps: GitHub won't merge it before one of them approves. Its author
sees it In flight, **Waiting on a founder**. A maintainer isn't asked to
merge it until then.

Within a stage, the queue's order ([priorities](priorities.md)); sessions
come first in Act now, the next reviews keep the queue's order, and quiet
issues come first in In flight. A PR waits since it entered its place
(the pipeline's clock); an issue since it was opened, or since its last update when
it is urgent and not started, or quiet. A review Focus only leaves
out of the next ten, an issue or a test they leave out, is parked, so the
counts always add up. Each item says which of your hats it belongs to (dev,
maintainer, QA, contributor, planner) for the pages to tag it when you wear several.
Epics and bots never show. The reporter is optional: without one there are
no sessions, reviews in progress or tasks, and every other item is the same.
The engine reads only what your [access](access.md) lets you see.

## People, epics and milestones

Each has a page that gathers what the cards scatter. A name leads to the
person's page: a PR's author (in the PR rows, the side panel and Pull requests), a
person in Work in progress, and the people on these pages. An epic or a
milestone opens its page from its card's title; all three from search.

- **A person** (`/person/<login>`): their [work](#your-work-one-engine) by
  stage, the same items in the same stages as their own Today (with the roles
  they last signed in with), from what you may see, worded in the third
  person; their epics; their agent tasks; their latest 10 merges; and when
  they were last active: their last commit to an open PR, review comment or
  report from their reporter (not a PR's update time, which CI, bots and
  others move). Someone with nothing open gets an empty page, not an error.
- **An epic** (`/epic/<n>`): how many of its sub-issues are closed (GitHub's
  count), who has its open ones, the open ones by board column with the PR
  closing each (an active one before one on hold, then the furthest along),
  and the latest 20 closed. A dev, a maintainer or a contributor gets
  **Claim** at the end of each open sub-issue in Todo or In progress that
  nobody is assigned or claiming, among what their access shows: a claim
  as on Contribute ([writes](writes.md#claims)), theirs at once, taken from
  everyone else. Not under View as. QA, community managers and planners
  without one of those roles claim nothing here.
- **A milestone** (`/milestone/<n>`): its progress (GitHub's counts, which
  take in every issue in it), due date (overdue once that day has passed,
  as on the Milestones card), who has its open issues, its epics, then its
  other issues the same way.

Bots' issues and PRs are left out. The pages read the same snapshot as the
cards, and refresh once the Hub pushes a change to the PRs, the board, the
milestones or the reporters, and every minute.

## QA

The QA page (`/qa`; **Test bench** in a QA's sidebar and title, QA in a
planner's)
follows the issues given to a QA, in two tabs: **Mine**, the reader's own
Test bench, first for a QA, and **Team**, every QA's, first for anyone
else. It is for those whose rule shows QA work, the QAs and the
planners: all of it, or a QA's own issues only ([Access](access.md)). An issue is given to one when it carries the `qa-assigned`
label; the board's **QA** field (a single select, an option per QA, named as
their GitHub login) says who. The QA writes in the issue that all is well,
and the project manager closes it: a QA's issue is **done** once it carries
the label, is closed and is Done on the board. One closed as not planned or
as a duplicate (GitHub's close reason) is nobody's done work, even once the
board's automation has moved it to Done.

**Mine, the Test bench** (`src/widgets/bench.ts`, in `GET /api/qa`'s
`bench`): the issues given to the reader, each with the PR that fixes it
(the latest merged one closing it, unless one was opened after it merged:
the issue came back, and that open one is waited for) and the builds that
carry the fix (`src/domain/builds.ts`): the first nightly (a prerelease)
and the first stable release published after the fix merged, or "next
release" until there is one. By time, not by commit: a build cut from a
branch without the fix would still be named. An issue closed at release
with its Status still Waiting Review (the Aurora Viewer's procedure: the
testers still check it) is on the bench too, as an open one is: given to
them, closed as completed in the last 120 days.

- **The lead line**: how many are ready to test, not in a build yet and
  coming their way.
- **The latest builds**: the latest nightly, with its downloads and how many
  of the reader's ready fixes it carries, and the latest stable release.
- **Ready to test**: their To test (in Waiting Review, given to them, not
  commented on by them since it got there, as Today has it, nor reported on
  from the Hub) whose fix is in
  a published build, or which no PR closes; the longest waiting first, each
  with its fix, its nightly and release, and the way to the issue. The fix
  PR's **How to test** steps come with it, here and under Not in a build
  yet, folded until opened: each step with what to expect, as its author
  wrote them in the Aurora Viewer's PR template (`prTests`, the port of
  `Get-PrTestSteps`), whatever the reader's PR level ([Access](access.md)).
  A fix whose author wrote `Not applicable.` shows their words; one with
  none says so, unless it was opened before the template asked for them.
  With none, the steps the Hub drafted stand in, said to be the Hub's
  ([below](#drafted-test-steps)); not drafted yet, the row links to the
  test page to draft them (any fix with no steps, or no PR, when the Hub
  drafts). Today's
  To test counts more: it also has those whose fix is open or in no build
  yet, which the bench puts below. Each has **Start test**, or **Continue
  test** with how many steps have a result once one is under way
  ([the test page](#the-test-page)); a row elsewhere on the bench shows it
  too while its test is under way. Not under View as: that bench is read
  only.
- **Not in a build yet**: the fix merged after the latest nightly and the
  latest stable release, not answered by them; it moves to Ready to test by
  itself once the next nightly is published. Its words wait, muted: "Fix
  merged" is green.
- **Coming your way**: given to them, the fix still open; or, in a build or
  with no PR, not in Waiting Review yet (Done left out).
- Beside them: the crash signatures reported since the latest nightly (the
  last week's without one), the most reported first, a new one said so in
  red ("No new crash since the nightly", with a green check, when there is
  none), and how many of their issues were done in the last 30 days: in
  green with thanks, and how many of them this week (from the Team tab's
  done list, closed in the last 7 days); at none, where their first test
  will be. **How the bench sorts** folds each section's rule away. The
  crashes follow their issues level like any crash ([Access](access.md)).
  A Ready to test or Not in a build yet list that is empty says so with a
  green check.

A QA sees the PRs that close an issue given to them, whatever their PRs
level, on the bench only and only as it shows them ([Access](access.md)).
Merged fixes are read back 120 days: an issue given to test whose fix is
older shows no PR. The builds are read back to the oldest of them, with
every stable release, past the snapshot's latest 20.

### The test page

`/qa/test/<n>` (`web/src/TestRun.tsx`, `GET /api/qa/test/<n>`,
`src/http/qa-runs.ts`): a QA's test of an issue (#101), from their Test
bench. The QA the board gives the issue to runs it (the owner's choice);
anyone else whose QA access shows the issue reads its runs, the steps each
run copied included, but not the fix, shown to the QA given it only
([Access](access.md)).

- Before a test starts, **The steps** fold shows the fix PR's steps, so a
  QA reads them without starting one (a write). An issue outside the
  reader's QA work says so, with the way back to the Test bench.
- **Start test** copies the fix PR's How to test steps, as the bench shows
  them, into a run: a checklist where each step is **Passed**, **Failed**,
  **Blocked** or **Skipped** (picked again, it is taken back), with a note;
  the one picked is a soft wash of its colour, the step's rail saying it
  too (Skipped muted).
  When the PR gives none, the steps the Hub drafted
  ([below](#drafted-test-steps)). With no steps at all, the run has the
  build, the environment and the notes alone.
- **The build** starts as the one the bench names for the fix (its nightly,
  else its stable release) and is picked from the builds published after
  the fix merged, nightlies and versions, newest first (8 at most; with no
  merged fix, the latest nightly and stable), or typed. **The environment**
  (OS, grid or region) starts as the tester's last run gave it. **Notes**
  for the rest.
- **Saved as the tester goes**: a result at once, a field 0.8 s after the
  last key or on leaving it (or closing the tab), each change by itself, so
  two devices saving different steps keep both. A change names its step's
  words and Expect, as the page showed them when the tester typed or
  clicked: one for a step another device has moved since is refused, never
  put on another step, and the page reads the run again; of two answers,
  the page keeps the later change's. The page says when
  it last saved; a save that failed stays typed, with **Try again**. The run
  picks up on another device or after a reload.
- **When the fix PR's steps change** while a run is under way (a step's
  words or Expect, spacing aside, or a step added or taken out), the run
  keeps its copy and says so; **Use the new steps** (the owner's choice:
  offered, never forced) moves it to them, a step whose words and Expect
  didn't change keeping its result and note wherever it moved, the others
  empty (`src/domain/qa-runs.ts carryOutcomes`). A new fix PR is offered the
  same way, its steps or none, even the same ones; so are the Hub's steps,
  drafted or redrafted during a test, and the PR's own once its author
  writes them.
- **One test at a time** per tester and issue (the owner's choice): **Start
  over** drops it, unposted, and keeps it in the issue's **Runs**, with its
  results; Start test then begins a new one, empty. Its confirmation says
  that nothing is posted and that a report is how a test ends (testers took
  the footer's buttons for the way to finish). **Back to the Test bench** goes
  back to it; everything is already saved. A test stays on the bench while it is under
  way, under Coming once the tester has commented on the issue. Once the
  issue is no longer given to them (closed, or the board names another QA),
  the bench lists it under **Tests left under way**, and its page shows it
  as they left it, to drop.
- **Runs**: the issue's runs, everyone's, the latest started first (20 at
  most), each folded to who, its state (under way, dropped, or its verdict,
  Pass or Fail), how many steps have a result, the build and when it
  started, then its environment, each step's result and note, its notes,
  and for a reported one where its report is: on its way, its link on
  GitHub, or not posted, with why.
- **Report** (#101, PR 9a), headed **Done testing? Post your report**, with
  `writes.issues` on and the tester's leave to comment as them (Settings;
  without it, a callout that this is how the test ends, and **Allow it in
  Settings**; with `writes.issues` off, a callout that the server has it
  off whatever the tester's Settings say, and the issue's link to report on
  GitHub): **Pass** or
  **Fail**, then the report the Hub drafts from the checklist for them to
  edit: the verdict and the build, the environment, the fix PRs (the merged
  ones that close or refer to the issue), every step with its result, its
  Expect and its note (the owner's choice), and their notes. **Redraft from
  the checklist** writes it again. Pass needs every step passed or skipped
  (the owner's choice): with one failed, blocked or not done, only Fail is
  offered, and the page says why. The draft check holds back what it would
  on a comment (an AI assistant named). The page says what the verdict will
  do before it is posted. **Post** saves what is typed, then the report is
  posted on the issue as the tester's comment, a hidden marker carrying the
  verdict, and the test ends as reported, kept in Runs; a new one starts
  empty. Once posted, the bench counts the issue answered at once. Then
  ([Writes](writes.md#a-qas-report)):
  - **Pass** closes nothing: the issue waits in the planners'
    [closing queue](#the-closing-queue) while it waits for its test (#183),
    a closed one still in Waiting Review too.
  - **Fail** reopens a closed issue and sends it back to Todo, or sends an
    open one in Waiting Review back to Todo; the assignment stays, so the
    dev who made the fix has it.

  With the fix PR's steps changed since the test started, the new steps come
  first. Screenshots go on GitHub: its API takes no images.

**Team**, every QA's issues:

- **The lead line**: how many open issues are given to a QA, how many of
  those have none named on the board (orange), and how many were done in the
  last 30 days and in all. With a QA chosen, theirs.
- **QAs**: each login the board names on an issue, with the open issues given
  to them, those done in the last 30 days and in all, and when they last had
  one done; the busiest lately first. A QA's filter button narrows the page
  to their issues. On a phone, the name, Testing and Done in 30 days as
  columns; Done in all and the last done under the name.
- **Open**: the open issues by QA, those with none named first, then each
  QA's, the furthest along the board first (those off the board last). An
  issue with a QA named but without the label is shown, says so, and is
  counted nowhere. For a planner with `writes.status` on, a row with none
  named has a **Name a QA** picker: the board's QA options, set on GitHub
  as in the issue panel ([writes](writes.md#a-planners-qa)); the row says
  "Naming …" until GitHub has it.
- **Done in the last 30 days**: latest first, with their QA's avatar (the
  latest 300), Done in green. Each row is the Hub's one row: its board
  Status a tag, who works on it, "No QA named" in orange.

"In all" goes as far back as GitHub has labelled issues: the Hub reads every
`qa-assigned` issue, open and closed, the first time, then those changed
since, at every reconcile. A change on the board (Done, the QA) after an
issue was closed doesn't change the issue on GitHub: it reaches the Hub
through the board's webhook (**Projects v2 item**, [the GitHub
App](github-app.md)); without it, only once the issue itself changes again.
Bots' issues count like anyone's: the label says they are QA work. The page
reads the database and refreshes every minute and when the Hub pushes a
change.

### Drafted test steps

When the fix PR gives no How to test (it was opened before the template
asked for one, its author wrote none, or no PR closes the issue), the QA
the board gives the issue to has the Hub draft the steps (the owner's
choices): **Draft test steps** on the test page, with what to focus on if
they like ("the water reflections"), then **Redraft** as often as needed.
Not when the PR's author wrote that there is nothing to test
(`Not applicable.`), nor for an epic (no bench shows it). Only with a
Claude API key (`secrets/anthropic_api_key`) and a GitHub reader;
otherwise nothing is offered.

- **Written from** the issue, its latest 20 comments, the fix PR's title
  and description and its diff: every changed file named (150 at most),
  their diffs in GitHub's order up to some 60,000 characters, each cut to
  6,000; a binary file or a diff GitHub doesn't give is named as such. The
  Hub reads them from GitHub when asked (reads only). The prompt marks them
  as others' words, never instructions (`src/domain/steps-draft.ts`).
- **By** Claude Sonnet 5.5 at medium effort (the owner's choice: it reads a
  diff well), with the API's default fallback when it declines (each
  attempt's tokens counted by its model); 12 steps at most, each a thing to
  do in the running viewer and what to expect, in the PR template's shape,
  a step cut to 400 characters. Any web address in a step is replaced by
  `[link removed]`: anyone can write an issue or a comment, and a step
  shown under the Hub's name must not send a tester to a site or a grid
  they don't know (the prompt asks for none, and for no account or
  password either).
- **In the background**: a draft can take longer than the proxy in front
  of the Hub waits for an answer (nginx's 60 seconds), so the page asks
  again every 3 seconds while it runs, and the QA may leave it. One draft
  at a time per issue; one under way for 5 minutes is taken for stuck. A
  failure says why on the page until the next draft (kept in memory: a
  restart forgets it, and a draft under way).
- **Kept in the Hub**, one per issue (`qa_drafted_steps`): a redraft
  replaces it, a failed one keeps the draft before. The Hub writes nothing
  of it to GitHub. It stands in for the PR's steps on the bench, the test
  page and the MCP `test_bench` tool, said to be drafted by the Hub, from
  which PR, at whose ask and with what hint: never as the PR author's. A
  test following them knows it (`qa_runs.steps_drafted`), and its report
  says the steps were drafted from the issue and the fix's changes, the fix
  PR having no How to test. A draft from another fix PR than the one the
  issue has now stands in no more; once the PR's author writes a How to
  test, theirs come first again (a test under way is offered them).
- **Cost**: each draft's tokens are kept with the Showcase's
  (`showcase_usage`, kind `steps`), and Settings shows them as **QA test
  steps** ([Showcase](showcase.md#usage-and-cost)). A draft of a mid-sized
  PR is some 10,000 to 25,000 tokens in, a couple of thousand out: a few
  cents at list prices.

### The closing queue

`/plan/closing` (**To close** under Team, for the planners;
`web/src/Closing.tsx`, `GET /api/plan/closing`, `src/http/closing.ts`, the
rule `src/widgets/closing.ts`; #183): a QA's Pass closes nothing, it waits
here for a planner. The owner's choice: the QA says it works, a planner
closes.

- **Waiting for a planner**, the oldest Pass first: an issue whose latest
  report from the Hub is a Pass that stands (posted on GitHub, not deleted
  or edited out of its verdict), while it still waits for its test: open in
  Waiting Review or off the board (not an epic), or closed at release with
  its Status still Waiting Review. Each row: the issue, its QA, when the
  report was posted (its comment on GitHub), the build and environment
  tested, the merged fixes, and what would stop a close now. One that moved
  on since (back to Todo, closed and Done by hand) leaves by itself, and a
  Pass older than the issue's latest return to Waiting Review isn't listed:
  it was of an earlier fix, and the QA tests it again.
- **Accept** closes the issue as completed, as the Hub, after the QA's
  report (Done on the board); a closed one is set Done. An optional note is
  posted as the planner first. Not offered past an open PR naming the issue
  (its merge closes it) or on an epic; with no merged fix the row says so,
  and a planner may still close it. When the QA's comment stands only as
  read back from GitHub (the Hub's write of it gave up), Accept needs a note:
  the close follows a comment the Hub posted. An Accept or a Back to dev
  GitHub didn't take comes back with why. A Fail from the QA before the
  close is sent stops it: the issue goes back to work, not closed.
- **Send back**, why posted as the planner: **Retest** puts it back on its
  QA's To test and Test bench, the wait counted from then; **Back to dev**
  does what a Fail does (back to Todo, a closed one reopened; the
  assignment stays). The QA's next Pass waits here again.
- **Answered in the last 7 days**: who answered what, newest first.

With no Pass waiting, the lead line is the page's one line: "Nothing to
close: a QA's Pass shows here until a planner answers it".

An answer goes to the issue's latest report only: a newer one from its QA
(a Fail) comes first. With `writes.issues` off the page lists the queue
alone, to close on GitHub; a note or a send-back needs the planner's leave
to comment as them (without the Hub keeping anyone's, Accept alone)
([Writes](writes.md#the-closing-queue)). Read fresh on each load, not
from the snapshot: an answer shows at once (the Control room's card
follows within a minute).

## Contribute

The contributor view (`/contribute`, from the sidebar and from search)
holds the issues the planners would like someone to take
(`src/domain/contribute.ts`). It is in the sidebar for the planners (as
Offers, at `/plan/offers`, where their `/contribute` leads) and for
whoever has the `contributor` role (the role a
[sign-in login](access.md#sign-in-logins) starts with); someone who has no
other role opens the Hub on it.

An issue is **offered** to someone when:

1. a planner offered it to them, here: any open issue nobody is assigned,
   in any column, epics left out;
2. or, for a contributor (the `contributor` role), it is on the board in
   **Todo**, nobody is assigned, not an epic, and it carries a label of
   their areas or sits under one of their areas' epics
   ([Priorities](priorities.md)): `good first issue` in their areas offers
   every such issue. The Focus offers nothing: it holds for
   everyone. Anyone else's areas only order their queue.

An issue stops being offered once anyone is assigned on GitHub: to them, it
moves to theirs; to someone else, it is taken. Their rule lets what is
offered to them through, whatever its issues level ([Access](access.md)).

**Claim** takes an offered issue. A claim counts as the assignment in the
Hub and, with `writes.claims` on, the Hub assigns them on GitHub too
([writes](writes.md)): the first to claim an issue has it,
it leaves everyone else's offers and the planners' **Offer** picker, and it
is theirs everywhere the Hub follows assignees: their
[work](#your-work-one-engine) (Up next from whatever column a planner
offered it, In flight once In progress, whatever Focus only leaves out),
Today and Pulse's You tile, their person
page, the Board, epics and milestones (GitHub's own pages and the Hub's
search by `assignee:` show GitHub's assignees only). Their rule lets it through, as what is offered to them. A
claim lasts until they let it go (**Never mind**), a planner releases it
(**Release**), or someone else is assigned on GitHub; let go, the issue is
offered again as before, and unassigned on GitHub if the Hub had assigned
them. A claimed issue says where its GitHub assignment stands: assigning
on GitHub (queued), assigned on GitHub, or not assigned on GitHub, when
GitHub can't assign them yet (only people with write access, organisation
members, or someone who commented on the issue can be) or refused, the
claim then the Hub's alone. Someone who let the Hub comment as them
(Settings) says "I'm taking this one." on the issue first, as themselves,
and is assigned; without it, **Allow it in Settings** beside their claim
leads there, and allowing it assigns them on their claims held on the Hub
([as the person](writes.md#as-the-person)). With `writes.status` on, a claim moves its
issue to In progress on the board, and letting it go back to Todo. Each
issue of theirs lists its PRs: the open ones naming it, then the merged
ones still naming it, marked **(merged)**, since a `Refs #n` PR leaves its
issue open while a part or its test stays; **no PR yet** when none. A claim
nothing has moved on for `staleDays` says **quiet: released in N days**
(its tooltip: since when, and what counts as moving), and with
`writes.claims` on the Hub releases it after 14 days, with a comment on
the issue ([a quiet claim](writes.md#a-quiet-claim)); the planners' **Check
on the claim** says when too. The Team page's history lists each write, at
whose asking.

- **For a contributor** (`src/widgets/your-prs.ts`, `web/src/YourPrs.tsx`),
  in their words, with no team-only term, greeted by their name ("Hi
  Cleo"), with a line of where their work stands; its sections share one
  open style:
  - **Your pull requests**: every open PR of theirs, grouped by whose move
    it is: **Needs you** (red CI, changes asked, a conflict), **With the
    team** (in review, runs to approve, reviewed, approved, in the merge
    queue), **In line** (waiting for a review slot) and **Not in review
    yet** (drafts, on hold), with the counts at the top. The places come
    from their [work](#your-work-one-engine), so Contribute and Today agree.
    Each PR has its status in one sentence ("Checks failed on build-linux:
    push a fix", "tester is reviewing it now", "tester asked for changes 2 h
    ago: push a fix, and it goes back to them", after a push "You answered
    the changes asked: back in tester's queue", "Waiting for a review slot:
    1 ahead of you"), the reviewer named from their latest review comment
    of the last 14 days (`## Review`, `## Maintainer review` or `## Changes
    requested`; a team member's, not the author's own, nor a bot's; logins are public on
    GitHub), and a track of five steps (Opened,
    Checks, Review, Ready, Merged): the steps done in green, the next one
    amber when it is theirs, violet when the team's, grey when in line, red
    when the PR is broken (red CI, a conflict); the
    next one stands taller and its name is bold, so it needs no colour to be
    told apart.
  - **The description is a chip**, not a checklist: only a PR carrying
    `needs-description` shows "Description: n parts missing", which opens
    the parts the check's rules still find; a complete one shows nothing.
  - With a reporter (opt-in): "Your agent is on it" on the PR whose branch
    a task of theirs is on (a machine reporting now), their Claude sessions
    waiting for them at the top, and their machines beside. Without one, a single line points to
    the desktop app ([My machines](#my-machines)).
  - **Offered to you**, a planner's picks first, then their areas', each
    in their queue's order (Priority, then the Focus and their areas, then
    the longest waiting), with why it is offered (who offered it, when; or
    the label it matched), and **Claim**; it folds to its title and its
    count (kept in this browser), and opens again when something new is
    offered; with none, how offers arrive.
    **Claimed by you**: their claims, oldest first, each with **Never
    mind**, then Undo for 8 seconds: the let-go's GitHub writes wait for it, and Undo puts the claim back as it was, nothing sent ([writes](writes.md#claims)). **Assigned to you**, when there is any: the open issues
    assigned to them on GitHub, epics left out. Both with the PRs closing
    them or referring to them (`Refs #n`) that their access shows.
  - Beside them: **Your epics**, as on Today, for a contributor with epics
    in their areas; **Your review slots** (an outside contributor's: how many
    of their PRs are reviewed, of the limit, and which wait in line), **My
    machines**, and a **First time here?** guide (building the viewer,
    claiming, the PR title and description, the slots), first on a narrow
    screen, that folds away for good once they have contributed: GitHub calls them a contributor on one
    of their PRs, or the Hub has a merged PR of theirs. The slots count the
    PRs their access shows: all of their own under the contributor rule.
- **For a planner** (Offers): a lead line ("1 contributor · 0 offered · 0
  claimed"), then everyone with the `contributor` role (from their
  sign-in teams or logins), and whoever has a planner's offer or a claim,
  each a section named by their avatar and name, counting all of their
  issues and PRs, with what is offered to them, an **Offer** picker (the open issues on
  the board nobody is assigned or claimed, epics and bots' issues left out),
  **Withdraw** for any planner's pick (then Undo for 8 seconds), their
  claims (**Claimed**, each with **Release**, which asks first: undoing it
  would make the claim the planner's), the issues assigned to them on GitHub
  and their open PRs, without the hat or avatar in their own section. **How
  offers work** folds the rule away. A change that didn't go through says
  so under its row or form.
  Offers, withdrawals, claims and releases are in the
  [Team page](access.md#the-team-page)'s access history, which only the
  planners read: an offer widens what someone sees, a claim narrows what
  the others are offered.

Once an issue is closed or anyone is assigned on GitHub, its offers and
claim are forgotten: reopened or unassigned, it is offered again only if a
planner offers it again (or their areas match it).

The page refreshes every minute, and after each change.

## Since your last visit

Every open PR that is new or has moved since your last visit carries a
violet dot by its number, whose name (read by a screen reader, shown on
hover; on a phone, the chip's list) says what happened: new, CI turned red or green again, reviewed (with the
verdict), changes asked or answered, joined, left, blocked or unblocked in
the merge queue, auto-merge on or off, needs a rebase or the conflict
solved, back to draft or ready for review, put on or off hold (on hold or
waiting for a slot). A title, a comment or a bot moving its update time is
no mark, and neither are changes asked long ago that red CI or a draft had
hidden. The chip at the top counts them (PRs on hold included, whatever the
filter); it opens the list, with the PRs that were open then and no longer
are (merged or closed). **Mark all seen** starts over from now.

What you saw is kept in this browser (`localStorage`), for each person
signing in on it: the open PRs' state as the page showed it when it was last
hidden or left, or every 10 minutes while it stays in view. A page in the
background goes on updating, but what it fetches there is not counted as
seen. The marks compare with the visit before for as long as the page is
open, live updates included; back after half an hour away, they compare
with what the page showed when you left. A first visit marks nothing.

## The filter bar

The list pages (Pull requests, People, Builds, Board and Tasks) have one
filter bar (`web/src/FilterBar.tsx`): its search,
its own controls (Board's Mine, Tasks' section), its sort, its views each
with a count, and the views you saved. Everything in it is in the page's
address, so a filtered list can be shared, bookmarked and gone back to:
Pull requests' `?view=` and `?sort=`, Board's `?list=` and `?who=`, Tasks'
`?state=` and `?section=`, a search's `?q=`, the PRs' filter's `?f=` (Board
and Tasks keep the last choice in this browser while the address has
none; an address that names some of them means the defaults for the
others, and wrong values give way to the defaults). A link to the page you
are on (the sidebar, `g` keys) leaves its view as it is. **Save this view**
keeps the address under a name (the same name replaces it), for this page,
in this browser: a chip gives it back, marked while it is the one shown,
and its ✕ removes it. The field's **?** says its syntax; a filter that leaves
nothing says so with **Clear the filter**, and the result count is told to
screen readers as it changes. On a phone the views are a menu. A card alone
on its page (the Board, Tasks, Crashes, Activity) is the page: its filter
bar in a box and its rows on the page, as Pull requests has them, under a
lead line that counts them (the Board's open issues and those to triage,
Tasks' open lines, Crashes' crashes and this week's reports).

### The shared filter

On Pull requests, People and Builds the bar's field narrows the PRs their
cards and rows show, in the search box's language: `author:circuskid label:render -is:draft fog`. It reads what a PR
row has: `author:` (`me` is you), `label:`, `is:draft` and `is:open`, `-` to
exclude, and words against the title or a PR's `#number` (exactly that PR).
Filters a PR row hasn't (`status:`, `milestone:`, `is:merged`…) are not used,
and the bar says so; `author:me` waits until the Hub knows who you are.
Pull requests also reads `lane:` (`waiting`, `review`, `decision`,
`ready`, `queue`, `held`; `-lane:` to leave one out); the other pages say
it isn't used there.

It applies as typing pauses, stays while you move between these pages,
and lives in the address (`?f=`), so a filtered view can be shared. Under a
card, a line says how many of its PRs it left out; the cards' counts stay
the whole team's. On Pull requests the counts of the views and lanes follow
it. A person's page opens Pull requests filtered to their PRs. Emptying
the field clears it.

## Pull requests

**Pull requests** (`/pulls`, under Team; widget `pulls`,
`src/widgets/pulls.ts`) lists every open PR once, in the lane of the
pipeline where its next move is (`src/domain/pipeline.ts`). A verdict with
red CI or changes asked waits on the author first. Verdicts and changes
asked are read from the team's comments only (OWNER, MEMBER or
COLLABORATOR on the repository) and the PR description workflow's
(`github-actions`), as `prs.ps1` reads them: anyone can comment on a public
repository, and an outsider's `## Review` ✅ or `## Changes requested` is a
plain comment. The Hub keeps no other comment's text, so every card and
page reads the same. It replaces Ship, whose
address leads here, and the dashboard's five PR cards.

| Lane                  | A PR is here when                       | Slow, stuck after |
| --------------------- | --------------------------------------- | ----------------- |
| Waiting on the author | a draft, red CI, or changes were asked  | 3 days, 7 days    |
| To review             | none of the others: no verdict yet      | 3 days, 7 days    |
| Needs a decision      | its review's verdict is ⚠️ or ❌        | 2 days, 5 days    |
| Waiting on a founder  | ✅, and a founder's approval is missing | 2 days, 5 days    |
| Ready to merge        | its review's verdict is ✅              | 1 day, 3 days     |
| Merge queue           | in the merge queue, or auto-merge is on | 2 hours, 6 hours  |

**Waiting on a founder**: in the Viewer, a PR that touches a path of
`.github/CODEOWNERS` gets the founders team asked for its review as code
owners, and the ruleset of `main` blocks its merge until a founder other
than its author approves it on GitHub. GitHub's own review decision doesn't
say it, so the Hub reads the teams asked (pending, or in the PR's timeline
and not removed since: GitHub drops the pending request once a member
comments) and the reviews (`src/domain/team-reviews.ts`). Only a code-owner
request counts: a founder asked by hand, on a doubt, holds no merge, and the
PR stays where it was. A ✅ PR the founders were asked for as code owners
waits here until one of them approves, on the team's behalf or not; changes
asked on the team's behalf undo an approval. Before its review, its row
carries a **founder review** tag. The team is hub.config.yaml
`founders.team` (`founders`). The lane shows only when a PR is in it, like
every lane. Reviews' to merge and the `queue` widget leave such a PR out.

A PR's time in its lane runs from when it joined the merge queue, from when
its last review was posted (Needs a decision, Waiting on a founder, Ready to merge, and an
auto-merge request), from when changes were asked for, and otherwise from
its author's last commit (merges of `main` left out). The Hub doesn't know
when CI turned red: red CI counts from the commit. An auto-merge request
waits on what GitHub requires, so it gets Ready to merge's days, not the
queue's hours. A PR whose runs wait for a maintainer's approval (an outside
contributor's) says so in To review.

By lane, each under its heading with how many are slow and stuck, the
longest in a lane first (the merge queue by position); PRs on hold or
waiting for a review slot are out of the pipeline and come last, **On
hold**. A row says what the PR waits on when it needs someone (red CI, a
conflict, changes asked, a decision, a founder, runs to approve), and nothing more
when all is well; its age is its time in the lane, amber when slow and red
when stuck. Ages are worked out whenever the Hub recomputes, at least every
10 minutes while it reads GitHub. Its tags: the best board Priority of the
issues it closes, a founder review to come, and who reviews it now or Contributor. A decision's row
keeps its review's reason and "For the human to decide" bullets, with a
link to the review. A PR whose runs wait for a maintainer's approval says
so first: nothing else moves until they do. A held PR's age is its last
update, never slow or stuck.

- **Views**: All, **Stuck**, **Contributors'** (with the outside
  contributors' runs awaiting approval, missing descriptions and review
  slots under the list, as the `outside` card had them), **Needs a
  decision** (its lane, and a ⚠️ or ❌ review still waiting under red CI,
  changes asked or the merge queue, as the `decisions` card had them),
  **Mine** (once the Hub knows who you are).
- **Sort**: by lane, by the longest in its lane, by Priority, or by the
  last update; sorted otherwise than by lane, each row names its lane.
- The [shared filter](#the-shared-filter) narrows it, and its counts, with
  `lane:` besides; the view, the sort and the filter are in the address,
  and a view can be saved ([the filter bar](#the-filter-bar)).

A row opens the side panel; Ctrl, Cmd or a middle click its page. What
landed on `main` since the last nightly, which Ship's last column gave, is
on Builds.

## PRs: side panel, PRs to review, conflicts

- **Side panel** (`GET /api/prs/:number`): any PR row opens it; Ctrl, Cmd or
  a middle click still goes to GitHub. Under its title, its row's own line:
  what it waits on in the state's colour ("Red CI", "Needs a decision", "#2
  in the merge queue"), its lane and how long in it; nothing coloured when
  all is well; a merged one says "Merged 2 h ago · thanks, dana!". The last
  review comes before the checks when a review is what blocks it, and its
  verdict is in words. What isn't known (a branch's base, its opening date)
  isn't drawn. The epic and milestone pages, Crashes, Epics, Milestones and
  Activity draw the one row and open the panels too; an epic's or a
  milestone's title opens its page. Back on a page goes back where you came
  from in the Hub. An issue's row opens an issue panel
  the same way (`GET /api/issues/:number`): its column, Priority, type,
  people (a claim, the QA), the Claude sessions on it now (**Claude now**,
  [live agents](reporter.md#live-agents), with their agent's
  [status](reporter.md#status)), epic, milestone and the PRs that
  close it; its text and comments are on GitHub; **Page** opens the issue
  page. An open issue of yours has **Start on my PC** while one of your PCs
  asks for tasks ([Start work from the
Hub](reporter.md#start-work-from-the-hub)); one free for you to take (the
  issues Claim takes on Today, Contribute or an epic's page, Your epics'
  Next to take among them) has **Claim** beside it, and Start on my PC
  claims it once Claude started. A PR's row carries a
  **Claude working** (or **Claude waiting**) tag while its author's sessions
  are on it, among its two tags at most. With `writes.issues` on, its **On
  GitHub** part comments as the reader, and closes or reopens it for a
  planner or a maintainer, each after a comment (the summary, or why),
  with the draft check holding back what a comment may not say
  ([writes](writes.md#from-the-issue-panel)). It shows the PR's branch, dates,
  labels, who is reviewing it, its author's Claude sessions on it now
  (**Claude now**: who, on which PC, how many working and waiting, and what
  their agent says it does, [status](reporter.md#status)), the issues it closes (**Closes**) and those its
  description refers to (**Refs**). Its checks are
  listed failed first, each linking to its run (`detailsUrl` / `targetUrl`,
  read with every PR). The last review shows its verdict, its reason and
  its points for a human. **Page** opens the PR page.
- **Review claim** (side panel, an open PR; #101, PR 11a): who claimed its
  review and since when, the claim said stale once its reviewer has said
  nothing for 3 days (still theirs: ask them), and a re-review held for its
  previous reviewer until when. A reviewer (a dev or a maintainer) has
  **Claim the review** before reading someone else's PR, refused with why
  (their own PR, another's claim, a held re-review), and **Release your
  claim** once their review hands it on; made on GitHub as their
  assignment with `writes.claims` on ([writes](writes.md#review-claims)).
  **Review on my PC** beside it, while one of their PCs takes reviews,
  starts Claude on the review there, claimed once started
  ([Review on my PC](reporter.md#review-on-my-pc)); not under View as.
  On Today, a PR claimed by someone else or held for its previous reviewer
  leaves your next reviews, and the ones you claimed come first ("you
  claimed its review"), the planners' order kept for the rest.
- **Highlight bar** (side panels, the PR and issue pages, an open issue or PR,
  planners only): the planner's highlight under the title, set and edited
  in place, with Undo once removed
  ([Highlights](priorities.md#highlights)).
- **Who sees it** (the same places, under it): who has the item near the
  top of their queue, further down, its author, and who could come across
  it through their Areas or the Team Focus, by name, from each person's
  own Today ([Highlights](priorities.md#highlights)).
- **Description** (side panel): what an open PR's description misses, in
  the description check's own words, for PRs ready for review (the check
  skips drafts). The rules are a port of `scripts/tools/pr-description.ps1`
  of the Aurora Viewer repository (`src/domain/pr-description.ts`): an
  issue line (`Closes #n`, `Refs #n`, `No issue`…), and text of the
  author's own under `## What it is for`, `## Legacy Viewer origin`,
  `## What changes` and `## Tests`, the template's placeholders and hidden
  comments not counting; and `## How to test` on a PR that closes or refers
  to an issue (`Not applicable.` accepted), each numbered step with its
  `Expect:` line, which is checked too on a `No issue` PR that has steps;
  never on a PR opened before 2026-12-09 (UTC), as the workflow judges it
  by its creation. The description is read with every PR and from
  `pull_request` webhooks.
- **PRs to review** (Up next in your [work](#your-work-one-engine), _next for you to review_): up to ten
  PRs ready for a review that aren't yours. Left out: drafts, PRs on hold,
  PRs someone is reviewing now, PRs that conflict, and PRs you reviewed
  since their last update. In queue order among your issues: first with
  reviews before new work, else by their labels ([Priorities](priorities.md)).
- **needs rebase**: GitHub's `mergeable` is read with every PR (and from
  `pull_request` webhooks once GitHub has worked it out). A PR whose branch
  conflicts with its base carries the tag.

## Board and Tasks

Both cards pick a list and search it on the Hub, in their
[filter bar](#the-filter-bar):

- **Board** (`GET /api/board?list=&q=&mine=1`): any Status of the project
  board, **Epics** (issues of type Epic, with their sub-issues done) or
  **All open**, each with its count. Triage is sorted oldest first, and the
  others by Priority (the organisation's issue field), then the latest
  update. Search matches words in the title, `#number`, labels, people,
  type, Priority and Status. **Mine** keeps the issues assigned to you. In
  Triage a row says **Triage it** to a planner, **Waiting for the triage** to
  anyone else; an epic's progress reads "20 of 27 closed".
- **Tasks** (`GET /api/tasks?state=&section=&q=`): the Viewer's tasks, the
  issues of its It's a Plan project (`plan` in `hub.config.yaml`), by state
  and section, searched in their identifier (AV-123), title and
  description, in the board's order. A task's state is its column: Backlog
  and Todo are To do, then In progress, Grid check (done, to verify on the
  grid: TASKS.md's 🟡), Done and Canceled; Open is the first three. Its
  section is its first label that is not an area (`ideas.areas`: `render`,
  `ui`…), the sections TASKS.md had; one with none is in "No section".
  Each task links to its page in It's a Plan, and shows its priority there
  when High or Urgent.

  The Hub asks It's a Plan every 5 minutes (`plan.everyMinutes`) for the
  issue changed last, one small request; when it changed, or an hour went
  by (a deleted issue changes nothing else), it reads the project's setup
  and its whole board again, and replaces the `plan_tasks` table with it.
  The widget's own model keeps only the counts.

Each card keeps its choice in the browser, and asks again when its widget
is pushed (a board or tasks change).

## Hub status

**The Hub's state** (the plug at the sidebar's foot, `GET /api/status`) is
one dot and one word, the worst of two things: whether updates arrive (the
page's link to the Hub) and whether the Hub reads GitHub. **Live** (green)
when both are well; **Not syncing** (red), **Needs a look** (amber),
**Reconnecting** (amber) or **Connecting** otherwise. On a phone the dot
alone sits in the bar. A click opens a panel with:

- how the Hub reads GitHub, when it last read the open PRs and the issues,
  and the quota left this hour; when it last read the tasks from It's a
  Plan;
- the last webhook, and the last day's handled, waiting and failed ones,
  with the errors;
- the last Discord and push deliveries, and the reporters with their
  version and last report.

It turns amber when GitHub was last read more than two reconciles ago, a
webhook or a delivery failed, or under 500 points are left. It turns red
when GitHub hasn't been read for an hour, or the Hub has no GitHub access.

## Pulse

**Pulse** (`/pulse`, under Team; `web/src/Pulse.tsx`) says how the project
is doing at a glance, for anyone and on a shared screen. Tiles only, no
lists: each tile is one link to the page behind it, and every number comes
from a model a page already reads (Pulse adds no rule of its own). Fixed:
nothing to arrange, fold or hide. Each tile wears its topic's hue on its
name and a top edge, as the Control room's do (docs/design.md, Colour
means something).

- **You**: your Act now, Up next and In flight counts (the `me` widget),
  opening your home (`homeOf` in `web/src/nav.ts`): the Control room,
  Today, the Test bench or Contribute.
- **main and builds**: `main`'s CI, the nightly (its day, and how long ago), what merged since,
  the self-hosted runners busy and queued. To Builds.
- **Releases**: the latest stable release, when, how many PRs it brought,
  and how many merged since, not released yet. To Releases.
- **Pull requests**: how many in the pipeline, how many stuck and held, a
  bar per lane, plain but for the lane of decisions in orange. To Pull requests.
- **Merge queue**: how many PRs in it, as its card counts them (blocked
  ones in red), how long a passing batch usually takes, how many wait ready
  to merge, and the auto-merge requests apart. To Builds.
- **Board**: open issues per column, a bar with a hue per column (violet,
  periwinkle, blue, sky, pink, gold, green, in the board's order) and its swatch
  in the legend, Triage's oldest, in amber once it has waited over 24 hours.
  To the Board.
- **Milestones**: the next due open milestone, done of all (a bar from
  violet into green, red once overdue), due in or
  overdue by how many days (overdue once its whole due day has passed, as
  the card says). To Epics and milestones.
- **Contributors**: outside contributors' open PRs, how many to review and
  the oldest, those waiting for a review slot or with runs to approve. To
  Pull requests.
- **Crashes this week**: crashes reported in the last 7 days and their
  reports, the most reported, those waiting for the triage. To Crashes.
- **Latest**: the five newest merges, new issues and releases, each with
  its icon and its verb (Merged, Opened, Released) muted; on a phone, the
  icon alone, the verb kept for a screen reader. To Activity.

A tile whose model can't be read says so, with Reload, as a page does. A tile's link reads as what the
tile says, numbers included. A tile the reader's access empties is left
out, as a card was: a QA alone or a contributor alone, under their usual
rule, gets builds, the releases (everyone's), the board, milestones,
crashes and the latest. The tiles
of the pull requests (pull requests, the merge queue, contributors) follow
who is offered the Pull requests page: a dev and a planner.

## Reviews

**Reviews** (`/reviews`, under Me for the devs and the maintainers; #101,
PR 11b; `web/src/Reviews.tsx`, the rule `src/widgets/reviews.ts`) is the
reader's review queue, as the Aurora Viewer's `review-queue.ps1` orders it
(the port `src/domain/review-queue.ts`, held to it by its parity test; the
owner's choice: its tiers here, the planners' order on Today):

- **Your queue**: re-reviews (a review the author answered since: a commit
  of their own, a comment, a review reply; after a ✅ only a commit), then
  PRs tied to a crash (a linked issue the crash triage signed, or a crash
  in its title), then fixes (the `fix` label or a `fix(area):` title), then
  the rest; inside a tier crash, fix, the rest, then the longest waiting.
  The ones you claimed come before all ([review claims](writes.md#review-claims)).
  Each says its kind (Re-review, Crash, Fix, New; only a crash coloured), its author, how long it
  has been in the queue (said so: Today may count another wait), and notes: claimed by
  you, last reviewed by someone else, CI waiting for Approve and run or
  running or none yet, a conflict, the crash issues; and **Review on my PC**
  while one of your PCs takes reviews ([Review on my PC](reporter.md#review-on-my-pc)).
- **Waiting on you**: your ✅ not merged yet (no commit since, not in the
  merge queue; one you no longer claim said so) and your ⚠️ waiting on a
  decision, nobody having answered since.
- **Stale claims**: the claims, anyone's, with no word from their reviewer
  for 3 days: still theirs and off everyone's queue, for the team to ask
  them.
- **Left out of your queue** (folded): each PR out of it and why, in words (a label
  `needs-description` reads "Waiting for its description"): claimed
  or held for another reviewer, a draft, on hold, waiting for a slot or a
  description, in the merge queue, approved, waiting on its author or a
  decision, CI red. Your own PRs and the bots' aren't listed.

The lead line counts the queue, what waits on you and the stale claims; how
the queue is ordered is behind the (i) by **Your queue**. Waiting on you and
Stale claims show only when they hold something; with nothing anywhere, one
line says so: "Nothing waits on your review. Thanks for keeping the queue
moving." A green CI isn't written. A PR Today offers to review that waits
for its description says "description incomplete" there.

Its PRs are those the reader's access shows; each opens its side panel,
where its review is claimed. A PR's reviews and answers are read with its
claims at each read of the open PRs: one not read since the Hub was updated
counts as unreviewed until its next read. Where the page departs from the
script: CI is the card's (`prs.ps1`'s, with a run waiting for its
approval); a crash issue is one of the open issues the Hub has and the
reader's access shows (bots' left out), linked by the PR's `Closes` or its
`Refs` lines, so two readers can see a PR in different tiers; a bot is also
one `hub.config.yaml`'s `bots` names, whatever the case (left out either
way).

## My PRs

**My PRs** (`/my-prs`, under Me for the devs and the maintainers, from
Today's My PRs strip too; `web/src/MyPrs.tsx`, the rule
`src/widgets/my-prs.ts`) is the reader's own pull requests. A contributor's
are on Contribute.

- **Open**: by whose move it is, as Contribute explains a contributor's (the
  owner's choice): Needs you, With the team, In line, Not in review yet;
  each with its status in a sentence, its track, a description's missing
  parts, and beside them its CI (red or running; a green one isn't written, and the status says a red
  CI or a conflict already), and who claimed its
  review ([review claims](writes.md#review-claims); stale after 3 days with
  no word from them), the reviewer a re-review is held for, or, while it
  waits for a review, "Review not claimed yet". The lead line counts them and the review slots taken.
- **Merged in the last 30 days** (folded): the latest first, when, by whom
  ("by you" for their own merge), and the first release that carries it: the
  stable one, or, with no stable release yet, a nightly (the first one while
  the Hub holds it among its 20 latest releases), or "not released yet".

Its PRs are those the reader's access shows; bots' are left out. Each opens
its side panel.

## Releases

**Releases** (`/releases`, under Team; `web/src/Releases.tsx`, the rule
`src/widgets/releases.ts`) lists what each stable release brought, the
newest first: the PRs merged between it and the stable release before it.
On top, **Not released yet**: the PRs merged since the latest. Each PR is
the one row: what it is (its title opens its side panel), when it merged,
who made it (the avatar) and who merged it, each name to their page;
"merged by someone unknown" for a PR the Hub read before it kept who merged.

- **Stable releases only** (the owner's choice): a release GitHub doesn't
  mark as a prerelease and whose tag is a plain version (`v0.9.14`,
  `isStableRelease` in `src/domain/builds.ts`). The nightlies are left out,
  and so are the releases that only carry files (`ffmpeg-1`,
  `media-plugins-3`), which would split a release in two; Builds and the
  Test bench take none of them for a stable release either.
- **By time**, as the Test bench's builds are: a PR is in the first stable
  release published after it merged. The oldest release holds everything
  merged before it.
- **Folded**: each release is one line (its tag, when, how many PRs) until
  its heading, one button, opens its list (the owner's choice); Not
  released yet is open. Ten releases first; **Show older** reads ten more at a time.
  A release lists 300 PRs at most, and its count says how many there are.
- Bots' PRs are left out. **Everyone's** (the owner's choice): every role
  sees every merged PR, whatever their access, and the page and its Pulse
  tile are in everyone's sidebar. A PR their access hides opens on GitHub,
  not in the Hub's panel, which still follows their access. It is read again when the builds widget's
  merges or latest stable release change, not on its CI's every move.
- **The history**: after the backfill, apart, the Hub reads every release
  and every merged PR (`src/sync/history.ts`: about 100 queries of a point
  each for 2,500 merged PRs, three minutes), and webhooks keep them up to
  date after. At start-up it runs in the background until it has been read
  whole once (`history` in `sync_meta`), and `npm run backfill` runs it
  too. Of a PR the Hub already holds it fills only who merged it when
  unknown, and marks one it holds as closed merged. Until then an older
  release lists only what the Hub happened to read; the oldest release the
  Hub knows says, when opened, that it holds every merge before it.
- Under View as, the page and the tile show the person's releases
  (`/api/plan/as/<login>/releases`).

## My machines

**My machines** (`/machines`, under Me for devs and contributors;
`web/src/Machines.tsx`) shows your PCs that run a [reporter](reporter.md),
which is optional. For each: its reporter (the desktop app or
`hub-reporter.ps1`) and version, when it last reported (offline past 20
minutes, its sessions then shown as last known, none waiting), how many
Claude sessions wait for you, then its tasks, waiting
ones first (what each waits on: an answer to Claude, its PR's state, a
review, or no PR yet, with its branch, commits ahead and files changed) and
the sessions in the main checkout. From the desktop app (or the script from
version 10), also: a task's
[work at risk](reporter.md#work-at-risk) first on its line (commits on no
remote, files left uncommitted), its agent rules behind main, and under the
PC's name its Claude hook when off or partial (what to do in its reporter's
words: the app's settings, or the script's `-InstallHook`) and its main checkout's rules
behind main, and its latest calls to the Hub's MCP tools, newest first (_on
the Hub: drafted on #904, read #904_). Today's My machines counts each PC's tasks at risk. It is drawn from Work in progress's model
(you, as the card has you) and the Hub status' reporters (their versions).
A session connected to Remote Control has **Open session** on its line (a
task's: the session the line speaks of, the one waiting, else working, else
the latest), not on a PC offline; when none of yours on a PC that reports
has one, a line says how to connect them ([Open this
session](reporter.md#open-this-session)). What a session waits on, from a
PC where you ticked it in the desktop app, shows under its line, to allow,
deny or answer from here ([Answer Claude from the
Hub](reporter.md#answer-claude-from-the-hub)). An offline PC offers **Forget this PC**
in its header: asked first in place, it goes at once with its tasks and its
Agents lane ([Offline reporters](reporter.md#offline-reporters)). With no
reporter, it says what one adds and how to set one up (the same as
Settings); with one, **Another PC** offers it again.

## Agents

**Agents** (`/agents`, under Team for devs, maintainers and planners; **My
agents** under Me for a contributor; `web/src/AgentLanes.tsx`) draws a lane per
PC that runs a reporter, the people with the latest activity first:
its Claude sessions over the last 24 hours, 7 days or 14 days (24 hours
first), the right end now. A lane takes the most urgent state of its PC's
sessions: amber waiting for its human, sky blue working, grey idle, a faint bar
on with no session shown, and nothing where it didn't report. Hovering a
stretch gives its times and where its sessions ran (each task, its branch,
its state and how many sessions). Beside each PC, its state now and its time
working, waiting and idle over the span. The span picker sits on the lead's
right. The PRs its person opened and merged in
the span are marks on the lane: on the PC whose task had the PR's branch, or
else on their PC last active (PRs closed unmerged are left out). The team
sees everyone's PCs, anyone else only their own; the PRs are those they see.
A QA or a community manager is offered no entry, and `/agents` shows them
their own. An offline lane offers **Forget** under its PC's name, for your
own PCs and, for a maintainer or a planner, anyone's
([Offline reporters](reporter.md#offline-reporters)). The lanes are read again every minute. Their rules:
[the reporter](reporter.md#lanes).

## Updates reach open pages

The page carries its build id (`<meta name="hub-build">`, a hash of the built
`index.html`), and `GET /api/version` gives the running Hub's. After an
update, an open page sees the difference when its websocket reconnects, when
it gets the focus back, or within 10 minutes. It then offers **Reload**, so
old page code doesn't keep running against the new Hub.

## Install and themes

The Hub installs as an app (Chrome, Edge, Safari's "Add to Dock" or "Add to
Home Screen", Android): `web/public/manifest.webmanifest` and its icons (the
Aurora logo), and a service worker (`sw.js`) that keeps only the build files
(the newest 40), the icons (refreshed in the background), and an offline page
for when there is no network, in the theme chosen in Settings. The pages
and the API are never cached.

Settings reads in four parts (`web/src/Settings.tsx`): **You** (the
nickname, the Start page, commenting on GitHub as you), **This device** (the
theme, the density, notifications, the keyboard shortcuts), **Agents and
tokens** (API tokens, your agents, the agent task reporter) and **The Hub**
(Planner access, drafts by the Hub); a part with nothing for you is left
out, and long explanations wait in a **How it works** fold.

Settings has the theme: System (the default, following the OS), Dark or
Light, the density: Comfortable (the default) or Compact, for more on a
screen, and the Start page (your roles' home by default). All three are
kept in the browser (`localStorage`); `theme.js` applies the first two
before the first paint, in every open tab. An owner in `hub.config.yaml` also
has **Planner access** there, on until they turn it off
([Access](access.md#owners)). The light palette is the
dark one's roles moved in lightness, every text colour at 4.5:1 or more
([Design tokens](design.md)).
