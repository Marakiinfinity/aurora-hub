# Access: who sees what

Who may sign in, and what each person sees once they have, follow two
things: the **roles** the [roster](#the-roster) gives them, and the **rule**
the planners set for each role (with a few **exceptions** for one person). The Hub applies the rule on
the server, to everything it sends: the cards and their live updates, Today,
the pages, search, the board, a PR's or an issue's side panel (an issue
they may not see is a 404 there; its QA is named only to who sees QA work,
and the PRs that close it only as their rule shows PRs). What a rule leaves
out never reaches the page (`src/access/`).

## The roster

Everyone who may sign in is on one roster (`src/auth/roster.ts`), each
person once, with their roles and how they get in. There are three ways in:

- a **sign-in team**: the members of a team of `signIn.org`, with the role
  the planners give the team;
- a **sign-in login**: someone the planners let in by their GitHub login,
  with a role ([below](#sign-in-logins));
- an **owner**: a login listed under `owners` in `hub.config.yaml`.

Someone in several ways has the roles of all of them. Every page that names
the team's people (Access, Priorities, the Control room's team load, View
as) lists the roster.

The roles are fixed, six of them; two teams can give the same one:

| Role          | Who                     | What it gives                                                                                      |
| ------------- | ----------------------- | -------------------------------------------------------------------------------------------------- |
| `planner`     | the project managers    | sees everything, steers the Hub (the Control room, Access, Priorities); no rule to set             |
| `maintainer`  | devs with write access  | a dev who also decides after reviews and merges ([below](#the-maintainer-role))                    |
| `dev`         | the developers          | writes and reviews the PRs                                                                         |
| `qa`          | the testers             | the Test bench is their home                                                                       |
| `community`   | the community managers  | every PR and issue to read, writes the [Showcase](showcase.md), their home; no review, QA or claim |
| `contributor` | outside the team, often | takes the issues offered to them ([Contribute](dashboard.md#contribute))                           |

A role is given by a team or a login like any other, `planner` too.

### Owners

```yaml
owners: [pat]
```

The owners are let in even on no sign-in team, and are planners whatever
the teams and logins say, with the planner role on top of their other
roles, unless they turn it off. Nobody can take them off in the Hub, so
whoever runs the server always has a way back in, even if the Team page has
locked everyone else out. The planner role is added on each request, never
stored: taking someone out of `owners` holds from the next start. Their
other roles follow their teams, as for everyone. `planners:`, the older
name of the list, is read as owners too.

**Planner access**, in Settings, is each owner's own switch, on until they
turn it off: an owner who works as a dev day to day sees what their other
roles show, and turns it on again when they need to steer. It holds at once
(the page reloads), for that owner only; nobody else sees the switch or can
change it, and an API token can't. Off, they stay an owner, let in and
offered the switch again; a planner role a sign-in team or their login
gives stays whatever it says. The Team page's ways in show it ("owner,
planner off"). The choice is kept in `sync_meta`
(`owner-planner-off:<login>`, with the account that made it): a pin moved
to another account starts with it on.

Each owner is pinned to the GitHub account that first signs in with their
login through GitHub, as the sign-in logins are kept by account: someone
who later takes up a login an owner gave up is not an owner. An owner who
renames their GitHub account stops being one until `owners` names the new
login. To move a pin (a login an owner gave up, now someone else's who
signed in first), delete its row in `sync_meta` (`owner-id:<login>`, lower
case): it holds at once.

### Sign-in teams

The planners list the sign-in teams in the [Team page](#the-team-page),
each with the role it gives its members. `signIn.teams` in
`hub.config.yaml` seeds that list:

```yaml
signIn:
  org: Aurora-Viewer
  teams:
    - team: Devs
      role: dev
    - team: QA
      role: qa
```

Each of its teams is added at start when the list lacks it ("added by
hub.config.yaml"), then changed or removed in the page like any other: a
team a planner removes doesn't come back at the next start (until a planner
adds it again), and a change of its role in the config afterwards does
nothing. The older form,
`signIn: {org, team}`, still works: its one team gives `dev`.

- Only the organisation's visible teams can be added, not secret ones: the
  sign-in page, which anyone can open, names every sign-in team.
- Removing a team signs out its members who have no other way in, planners
  included; the owners stay in.

Membership and roles are read from GitHub at sign-in and again every hour
([GitHub App](github-app.md#sign-in)). Someone moved to another team gets its
role at that recheck; an open page is sent its cards again with the new
role. Someone with no way in left is signed out. A planner adding, changing
or removing a team makes everyone's recheck due at once: it reaches those
signed in at their next request, and an open page within a minute.

### The maintainer role

A dev who approves runs, decides after a review and merges has the
`maintainer` role as well as `dev`: from a sign-in team that gives it, or
their login on the Team page. Give it only to people with write access
to the repository: those moves need it. It shows them no more data: it puts
the maintainer's moves on the team's PRs into their own work
([dashboard](dashboard.md#your-work-one-engine)). Planners (the `planner`
role) are the project managers: they see everything, but a maintainer's
moves are theirs only if they have the role too.

The Hub reads the roles as six hats, for the homes, the role selector and
the tags of the pages: `qa` is a QA, `community` a community manager,
`contributor` a contributor, `planner`
a planner, `dev` a dev (and someone with no role, too), and `maintainer` a
dev who also wears the maintainer's hat: their moves on the team's PRs
carry it, and the role selector gives them a **Maintainer** button.

### Sign-in logins

Someone outside the teams (a contributor outside the organisation, say)
can be let in by their GitHub login, with a role: the planners add them in
the [Team page](#the-team-page). The Hub can't invite anyone to a
team (it writes nothing to GitHub); this is how they sign in without one.

- The login is looked up on GitHub when it is added, and the person is kept
  by their GitHub user id. A rename doesn't lock them out (the Access
  page shows their new login at their next sign-in), and whoever takes
  up a login they gave up is not let in.
- The role starts as `contributor`, whose rule the Hub seeds: PRs their
  own, issues their own (and those offered to them), QA none (unless the role already had a rule, or a
  team the planners added gives it: its members keep what they saw). Its
  rule can be edited before anyone has the role. A planner can give the
  role another rule, the person another role or exceptions, like any other.
- Someone listed and on a team has the roles of both.
- The sign-in page says the planners list people, without naming them.
- Taking someone off signs them out at once and revokes their API tokens,
  without waiting on GitHub; a sign-in team that still lets them in lets
  them sign in again. A change of their role reaches them at their next
  request.

## Rules

A rule gives each kind a level:

| Kind   | All                                    | Their own                                                                  | None                        |
| ------ | -------------------------------------- | -------------------------------------------------------------------------- | --------------------------- |
| PRs    | every PR                               | the PRs they wrote, are reviewing now or posted a review on lately         | no PR                       |
| Issues | every issue                            | the issues assigned to them or opened by them                              | no issue                    |
| QA     | the QA page, every issue given to a QA | the issues given to them (`qa-assigned`, the board's QA field naming them) | no QA page, nothing to test |

PRs and issues have two levels more, between all and their own:

- **Their own and labels**: their own, and those carrying one of their
  [assigned labels](priorities.md#assigned-labels-and-epics), or under one
  of their assigned epics. A PR counts its own labels and those of the
  issues it closes or refers to, and those issues' epics (or an epic it
  closes itself).
- **Their own, labels and Team Focus**: the same, and those the
  [Team Focus](priorities.md#the-team-focus) names while it holds: a label,
  a milestone or an epic, matched as the Team Focus orders the work (a PR
  by its issues' milestones and epics too). An ended Team Focus names
  nothing.

An epic assigned to someone is shown to them whatever their level, as an
issue offered to them is: a planner gave it to them, and their "Your epics"
names it. What sits under it still follows their level.

A planner changing someone's assigned labels and epics, or the Team Focus,
changes what they see at the next update of the pages.

"Reviewing now" is what their reporter or Claude Code hook says
([Work in progress](dashboard.md)); "lately" is the last 14 days of review
comments. A founder (hub.config.yaml `founders.team`) also sees the PRs that
wait on the founders' approval, at any PR level but none: GitHub asks them
for it, as a review asked of them, and it is a move of theirs in Today. An issue to test that their QA level shows is shown as an issue
too, and so is an issue offered to them to take, or one they claimed
([Contribute](dashboard.md#contribute)), whatever their issues level. A
claim keeps showing them its issue until it ends (a planner's **Release**
ends it at once), even once their role or profile would no longer offer it.

PRs and issues can also list **labels**: an item carrying one shows whatever
the level. A PR counts its own labels and those of the issues it closes or
refers to (`Refs #n`, [the dashboard](dashboard.md)). So
"the QAs see only their QA reviews, and one of them the mac issues too" is
the `qa` role at PRs none, issues none, QA their own, and that person's
exception: the `mac` label on issues.

- **Several roles**: the widest of their rules, kind by kind (their labels
  added up).
- **A person's exceptions** change their roles' rule for them alone: another
  level for PRs, issues or QA (wider or narrower), labels they also see.
  What they don't set follows their roles.
- **A role without a rule** sees only their own (PRs, issues and QA at
  "their own"), until a planner sets one.
- **Planners** (the `planner` role, and the owners who leave it on) see everything,
  whatever the rules; their role has no rule to set.

The Hub starts with two rules: `dev` sees their own PRs, those of their
assigned labels and epics and the Team Focus's, their own issues and those
of their assigned labels and epics, and no QA
work (the QA page and Today's To test are the QAs' and the planners');
`maintainer` sees every PR and issue, as merging anyone's PR needs, and no
QA work. Someone with both roles has the widest: everything but QA work. An
issue given to a QA still shows as an issue to whoever sees it, without its
QA.

What each kind holds:

- **PRs**: Pull requests, the PR rows, the merge queue's runs (their
  branches name the PRs; shown only with every PR), merges in Activity (by
  their author only: Activity doesn't keep their labels), on a person's
  page, a PR's
  panel and page (as if there were no such PR otherwise), the PRs closing an
  issue (on the board, an epic's or milestone's page, Today).
- **Issues**: the board, epics, crashes, the issues on a person's, epic's or
  milestone's page, Today's issues, opened issues in Activity, the issues a
  PR closes. Crash reports and opened issues follow the open issues the
  rule shows: with only some issues, closed ones and bots' are left out.
- **QA**: the QA page and its Test bench, Today's To test, an issue's QA on
  the board. On their Test bench, a QA sees the PRs that close an issue
  given to them (the board's QA field naming them, with the `qa-assigned`
  label), whatever their PRs level, but only as the bench shows them:
  number, title, link, open or merged and when, and the steps of their How
  to test section, written for the testers (the owner's choice). The rest
  of their description, their CI, reviews and comments, and the PR
  anywhere else, still follow their PRs level. A QA lead who sees all QA work gets this only for their own.
  The test page follows the QA level: the QA the board gives an issue to
  runs its test, with its fix and steps; anyone whose QA level shows the
  issue reads its runs, the steps the testers copied included, but not the
  fix. A closed issue still in Waiting Review (closed at release, before
  the QA's check) is given to its QA as an open one is, its fix included.
  The report is posted only by the QA given the issue, as them.

Milestones (their counts), releases, CI, the runners, the Viewer's tasks
(It's a Plan) and the
reporters' tasks (Work in progress: each person's task, branch and last
commit) are none of these: everyone signed in sees them. Releases (and its
Pulse tile) lists every merged PR of each release, whatever the reader's
PRs level (the owner's choice); a row their level hides opens the PR on
GitHub, not in the Hub's panel. The page
also leaves out the views and cards a rule empties (Pull requests without PRs, QA
without QA work, the cards of PRs and of issues).

## The Team page

The planners steer the team on the **Team** page (`/plan/team`), from the
foot of the sidebar, Today's order line or the Control room's steering,
shown to planners only (the old `/plan/access` and `/plan/priorities` lead
to it). A lead line with how many people and how many have signed in, and
**Find a person** through the roster; then four tabs, each with its own
address:

- **People** (`/plan/team`): the **Highlighted** tile (which opens its
  list); the **Priorities** (the [Team Focus](priorities.md#the-team-focus),
  **Reviews first** and **Suggest open issues**); then the
  [roster](#the-roster) (the teams' members
  read from GitHub every 10 minutes, the sign-in logins and the owners),
  whether or not they have signed in yet, and anyone else with exceptions
  or assigned labels and epics, grouped by their highest role (Planners,
  Maintainers, Devs, QA, Contributors), with chips to show one group. A
  row shows their name (with the Aurora wolf for devs and above), roles
  (and Reviewer), how they get in, Full access or Custom access when not
  their roles', their reviewer of record, their
  [assigned labels and epics](priorities.md#assigned-labels-and-epics) (one
  someone else has too in amber), their weekly reviews (a reviewer's only)
  and their last sign-in ("Signed in 19 min ago", or "Never signed in"). A
  row opens their **sheet**: their roles, when they were last seen and how
  they get in ("via the Devs team"), links to their page
  and to View as; their **Access** (Role default, or Customized with their
  exceptions as tags: **Customize** sets them, each level "As their roles"
  or another, and labels they also see; the bin removes them), their role
  when they are let in by their login (**Change role**); their assigned
  labels and epics (edited with a preview of the order); and their
  **Reviews**. Their [nickname](#nicknames-and-custom-roles) opens the
  sheet and their custom role closes it.
- **Access** (`/plan/team/access`): the access table, a row per
  role (the teams and logins giving it beside its name), a column each for
  PRs, issues and QA, under one sentence (**How levels work** unfolds the
  rest). Each cell is a menu (All, Their own, None), saved as it changes,
  then **Saved** with **Undo** for 8 seconds; the pencil sets the labels a
  role sees whatever its levels (its Save, as a person's exceptions', stays
  off until something changed). A role without a rule shows Their own
  everywhere; the Planner row is locked to everything.
- **Sign-in** (`/plan/team/sources`), each part under one sentence (**How
  sign-in works** unfolds the rest): the sign-in teams (who added it,
  hub.config.yaml for the config's, and when), each with its role: **Add a
  team** picks one of the organisation's teams (read from GitHub) and gives
  it one of the roles (Planner makes its members planners), the pencil
  changes a team's role and the bin removes it. Then the sign-in logins
  (who added them, when), each with its role: **Add a login** takes a
  GitHub login and a role (`contributor` to start with), the pencil changes
  the role and the bin takes them off.
- **History** (`/plan/team/history`): every change to access and to the
  priorities (who, what, when; the Hub's own as "The Hub"), newest first,
  each tagged with which, a write's link named by what it opens ("#937 on
  GitHub").

A rule's change applies at once: every open page is sent its cards again,
and its views follow. A team's change reaches those signed in at their next
membership check (an open page: within a minute), while GitHub answers.
Nothing is written to GitHub.

## Nicknames and custom roles

Someone may go by a **nickname** on the Hub: it shows in place of their
login wherever a page names them (the roster and their sheet, people's
names on Today, Pull requests, the Board, their page, the Highlighted card,
the search), their login kept on hover and as "@login" beside it where it
helps (a roster row, their sheet, their page, a search result). Up to 32
characters, no hidden or control characters. They set it in **Settings**,
and a planner in their sheet; empty clears it. It may not be someone
else's login (on the roster, anyone who has signed in, and the authors
and assignees of the PRs and issues the Hub holds, outside contributors
included) nor their nickname, case, spaces and a leading "@" ignored, so
that nobody passes for someone else.
The search of the Team page and the Hub's search find people by either
name. GitHub keeps the login, and so do the sentences the server writes
(the history, notifications) and the API.

A planner may give someone a **custom role**: up to 24 characters and an
icon from a searchable picker of 210, shown before their roles on the
roster and in their sheet (Project Manager, Founder…). It names, nothing
more: access comes from their roles and exceptions. Clear removes it.

Both are kept in `person_profiles`, a row per person who has either, and
each change goes to the History tab (tagged Priorities) with who made it.

## Upgrading

### To devs' areas

The first start with the areas levels (drizzle/0034):

- A `dev` rule still as the Hub seeded it (PRs all, issues all, QA none)
  becomes PRs their own, areas and Focus, issues their own and areas, QA
  none. One a planner changed stays as it is. The history says so.
- The `maintainer` role gets the rule PRs all, issues all, QA none, unless
  a planner gave it one already.
- A dev with no areas sees only their own work: give each dev their areas
  on the Team page, or widen the dev rule, before upgrading.
- "Their own" issues now include those they opened, at every level.
- Rolling back to an image before them reads the new levels as none (only
  the labelled ones show): the devs would see almost nothing. Set those
  rules back to all or their own first.

### To the fixed roles

The first start with the fixed roles:

- A sign-in team or login with any other role (`mac-testers`, say) becomes
  `contributor`: they see their own work and what is offered to them until
  a planner gives the team or the person another role, or widens the
  contributor rule. The history names each one and its old role.
- The rules of those other roles are removed (said in the history), the
  rule kept for the planner role too. Everyone signed in is given the same
  roles at once, not at their next recheck.
- A person's own rule from before becomes their exceptions, every level
  set: what they saw stays, but their roles' labels now add up with theirs.
- A team in `signIn.teams` with another role is added as `contributor`, the
  history says so; fix the config, or the team's role on the Team page.
- Rolling back to an image before the fixed roles keeps the new roles. It
  reads exceptions that set every level as a person's own rule, as before,
  but exceptions setting only some levels as a rule missing the others: that
  person then sees less than they should. Remove those, or set every level,
  before rolling back.

### To the roster

The first start with the roster:

- `planners:` in `hub.config.yaml` is read as `owners:`: the same people
  stay planners, with their way back in. Rename it when convenient. Owners
  are let in even off every team: take anyone who left out of the list
  before upgrading.
- A role already named `planner` (a team's or a login's) makes its people
  planners from then on, and a rule it had is no longer used.
- `signIn.teams` is added to the Team page's ways in: the history says so.
  From then on, change the teams in the page; the config's list only adds
  back a team the page lacks that no planner removed.
- Rolling back to an image before the roster needs `planners:` in the
  config (an older image doesn't read `owners:`) and at least one team in
  `signIn.teams`.
- Everyone's membership recheck is made due, so the roles follow at each
  person's next request.

### To roles

The first start with roles changes what the devs see:

- Everyone who signed in before becomes `dev` (the one team they signed in
  through) until the hourly recheck reads their teams. A config that names
  the Devs team's role otherwise (`developer`, say) gives them that role
  within the hour.
- `dev` starts with QA none: the QA page and Today's To test go to the
  planners until the QA team is added. Set `owners:` before upgrading:
  without a planner, nobody can open the access page to change it.

The endpoints behind the page are in the [API](api.md#access).
