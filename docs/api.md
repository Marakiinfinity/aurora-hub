# API

Every request below needs a session or a personal API token, except the
calendar feed and `/api/version`. The **Token** column says which kind of
token a request accepts; "no" means a session only (the signed-in page).
The page's own plumbing (sign-in, `/api/push/*`) and GitHub's webhook
(`POST /api/github/webhook`, checked by its signature) are left out.

Every answer holds only what the reader's access shows
([Access](access.md)): a token reads as its owner. A PR they don't see is a
404, the QA page a 403 when their rule has no QA work, and lists, search and
models leave out the rest.

## Reading

| Request                                 | Returns                                                                                                      | Token |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ----- |
| `GET /api/widgets/:id`                  | One widget's model (`me`, `board` and `today` are the signed-in user's)                                      | read  |
| `GET /api/prs`                          | Every open PR, bots left out: panel order, hidden last                                                       | read  |
| `GET /api/prs/:number`                  | One PR: branch, checks, last review; merged and closed too ([below](#one-pr))                                | read  |
| `GET /api/issues/:number`               | One issue: column, Priority, people, epic, the PRs closing it ([below](#one-issue))                          | read  |
| `GET /api/search?q=`                    | PRs, issues, milestones and the Viewer's tasks: words and filters ([below](#search))                         | read  |
| `GET /api/search/values?key=&q=`        | The values a search filter can take                                                                          | read  |
| `GET /api/people/:login`                | Someone: their work by stage, epics, agents, merges ([below](#people-epics-and-milestones))                  | read  |
| `GET /api/epics/:number`                | An epic: its sub-issues by board column, with the PRs closing them                                           | read  |
| `GET /api/milestones/:number`           | A milestone: its issues by board column, its epics                                                           | read  |
| `GET /api/qa`                           | The issues given to a QA, and what each QA has done ([below](#people-epics-and-milestones))                  | read  |
| `GET /api/qa/test/:number`              | A QA's test of an issue: its fix and steps, the builds, the run under way, its runs ([below](#qa-test-runs)) | read  |
| `GET /api/releases?count=`              | The newest stable releases and the PRs merged in each ([below](#releases))                                   | read  |
| `GET /api/showcase?count=`              | The same releases told in words a user reads ([Showcase](#showcase))                                         | read  |
| `GET /api/reviews`                      | The reader's review queue, what waits on them, stale claims ([below](#reviews))                              | read  |
| `GET /api/my-prs`                       | The reader's open PRs by whose move it is, and the ones merged in 30 days ([below](#my-prs))                 | read  |
| `GET /api/contribute`                   | The issues offered to you to take, and yours; a planner: everyone's ([below](#people-epics-and-milestones))  | read  |
| `GET /api/plan`                         | The planners' Control room ([below](#people-epics-and-milestones)); 403 for anyone else                      | read  |
| `GET /api/plan/closing`                 | The planners' closing queue: the QAs' Passes waiting ([below](#the-closing-queue)); 403 for anyone else      | read  |
| `GET /api/plan/as/<login>`              | A planner's View as: who they are, their roles and access; 403 for anyone else, 404 for a stranger           | read  |
| `GET /api/me/queue`                     | The `me` model: your work's counts by stage and its first items                                              | read  |
| `GET /api/me/work`                      | Your work: every item, by stage ([below](#your-work))                                                        | read  |
| `GET /api/v1/today?role=&stage=`        | Your Today for an agent: a shape that holds still, a next step per item, JSON or Markdown ([below](#agents)) | read  |
| `GET /api/v1/today/events?role=&stage=` | Server-sent events: told whenever that Today changes ([below](#told-of-a-change))                            | read  |
| `GET /api/v1/openapi.json`              | The OpenAPI description of what an agent reads                                                               | —     |
| `POST /mcp`                             | The Hub as an MCP server: ten read-only tools, `propose_idea`, the drafts and `set_status` ([below](#mcp))   | read  |
| `GET /api/me`                           | Who is signed in: roles, `access` (what they see, why), `owner` (or null), `token` and `grant`               | read  |
| `GET /api/board?list=&q=&mine=1`        | One board list, searched                                                                                     | read  |
| `GET /api/tasks?state=&section=&q=`     | The Viewer's tasks (It's a Plan), by state and section, searched                                             | read  |
| `GET /api/status`                       | The Hub's status panel                                                                                       | read  |
| `GET /api/ws` (websocket)               | Live models ([below](#websocket))                                                                            | no    |
| `GET /api/version`                      | The running Hub's build id                                                                                   | —     |
| `GET /calendar/<token>.ics`             | The calendar feed (no session: the token is the key)                                                         | —     |

### One PR

`GET /api/prs/:number` answers for any PR the Hub has, bots' left out.
`state` is `open`, `merged` or `closed`, and `summary` gives its title,
address, author, labels and size. `pr`, the PR as the cards show it (CI,
review, merge queue), is there while it is open and `null` once it is
merged or closed; `mergedAt` and `closedAt` say when. `closes` lists the
issues it closes and `refs` those its description refers to (`Refs #n`) and
it doesn't close, each `number`, `title`, `url` and `state`, only those the
reader may see. `description` says
what an open PR's description misses, by the description check's rules
([the dashboard](dashboard.md#prs-side-panel-prs-to-review-conflicts)):
`problems`, each with `part` (`Issue line`, `Sections` or a section's name)
and `text` (the check's sentence, Markdown), and `templateUrl`, the one link
the sentences make (they quote the author's headings, links included, which
a page should leave as text). `problems` is empty when the description is
complete; `description` is `null` for a draft, a merged or closed PR, or a
description not read yet. A PR the Hub doesn't have, a bot's, or an open
one not yet read into the cards (just opened) is a 404.

`claim`, for a signed-in reader of an open PR read with its claims (else
null, and for a token): `claims` (each `login`, `since`, `lastWord`,
`days` and `stale`), `hold` (`{ reviewer, until }`, a re-review held for its
previous reviewer), `mine`, `refusal` (why the reader may not claim it, or
null), `posting` (`on`, `off` without `writes.claims`, `role` for a reader
the Hub offers no reviews) and `pending` (`claim` or `release` on its way).
From the page (a session, the Hub's exact `Origin`), with `writes.claims`
on ([writes](writes.md#review-claims)):

- `POST /api/prs/:n/review/claim`: 202 once queued (200 when it is theirs
  already); 409 with why when the rules refuse it.
- `POST /api/prs/:n/review/release`: 202 once queued; 409 with no claim of
  theirs.
- `POST /api/prs/:n/review/start` takes `{ machine }`: asks one of their PCs
  to review it ([Review on my PC](reporter.md#review-on-my-pc)); refused as
  a claim is (409 with why, unless theirs already), and 409 when that PC
  doesn't take reviews now; 202 with the request (`what: 'review'`, `name:
  'review-<n>'`, `kind: 'chore'`), the same one when it already waits; 429
  past five waiting. Once the PC says Claude started, the review is claimed.

403 `{"code":"off"}` or `{"code":"role"}`; 404 for a PR not open, or not
theirs to see.

### One issue

`GET /api/issues/:number` is an issue's side panel: `title`, `url`, `state`
(`open` or `closed`) and `stateReason`, `author`, `status` (its board
column), `type`, `priority`, `labels`, `assignees` (a claim in the Hub
counts, and `claimedBy` names it then), `qa` (the board's QA field, when the
reader sees QA work), `milestone`, `epic`, `sub` (an epic's sub-issues: all
and closed), `createdAt`, `updatedAt`, `closedAt`, `prs` (the open PRs that
close it or refer to it on a `Refs #n` line, each with its lane in the pipeline, as on a person's page) and `merged` (the
merged ones the reader may see, latest first; both kinds too) and, for an open
issue, `agents` (the Claude sessions on it now, per PC: `login`, `machine`,
`working`, `waiting`, and `status`, the newest line their agents set,
`text` and `at`, when one did; [live agents](reporter.md#live-agents)). A PR's view
carries its author's the same way, as `agents`. The Hub keeps no issue's
text or comments: GitHub has them, a link away. An issue the reader may not
see, a bot's, or one the Hub doesn't have is a 404. `github` says what the
reader may write on it from the Hub, or null with `writes.issues` off or
for a token's read:
`comment`, `close` and `reopen` (booleans), `needs` (`grant` until they let
the Hub comment as them), `noClose` (why a planner can't close it here:
an epic, an open PR naming it) and `draft` (their agent's draft waiting on it,
`{ kind, text, reason, duplicateOf, verdict, via, at }`, or null).
`qaPick` is a planner's QA picker, with `writes.status` on and the issue on
the board (null otherwise, when no QA option could be read, and for a
token's read): `options` (the board's
QA field's options) and, while a pick waits for GitHub, `pending` (the QA
it names, null for none).
`claimable` is true when nobody holds the open issue and the reader may
claim it, as `PUT /api/contribute/claims/:n` would take it (offered to them,
open in a dev's areas with Suggest open issues on, highlighted for them, or
free under an epic in Todo or In progress; `src/http/take.ts`): the panel's
**Claim** and **Start on my PC**. False for one theirs already, an epic, and
a token's read.

With `writes.issues` on, the page (a session, the Hub's exact `Origin`,
never a token) writes on it, as the reader
([writes](writes.md#from-the-issue-panel)); each answers 202 once queued:

- `POST /api/issues/:n/comments` `{"text"}`: a comment, for anyone who
  sees the issue.
- `POST /api/issues/:n/close` `{"text","reason","duplicateOf"}`: the
  summary, then the close (`completed`, `not_planned`, or `duplicate` with
  the issue it repeats, one the Hub has: 400 otherwise); planners and
  maintainers; 409 for an epic, or while an open PR names it.
- `POST /api/issues/:n/reopen` `{"text"}`: why, then the reopen; planners
  and maintainers.

With `writes.status` on, a planner names the issue's QA the same way (a
session, the exact `Origin`; [writes](writes.md#a-planners-qa)):

- `POST /api/issues/:n/qa` `{"qa"}`: `qa` one of the board's QA options
  (any case; 400 otherwise), or null to take the QA off; 202 once queued.
  403 for anyone but a planner, `{"code":"off"}` with `writes.status` off;
  409 for an issue off the board, or when nothing would change (that QA
  named and labelled already).

A comment the draft check refuses is a 422 with `problems` (`found`,
`why`): what to take out. 403 `{"code":"grant"}` until they let the Hub
comment as them. Posting one drops the reader's draft of that kind.

**Agents' drafts** ([writes](writes.md#agents-drafts)): an agent drafts, with its
person's read token or [MCP sign-in](#signing-in-an-agent) (or the page, from its
`Origin`), what its person posts; one per person and issue, a new one in its
place, kept 14 days:

- `POST /api/issues/:n/draft` `{"kind","text","reason","duplicateOf"}`:
  `kind` `comment`, `close` or `reopen`, checked as posting it would be (a
  close or a reopen a planner's or a maintainer's, on an issue that allows
  it: 403, 409 for an epic or an open PR naming it), the draft check (422);
  201 `{ issue, draft }`. 403 `{"code":"off"}` with `writes.issues` off;
  404 for an issue the reader doesn't see. A report is the test's (below).
- `POST /api/issues/:n/draft/discard`: drops theirs, whatever its kind
  (`{ issue, discarded }`; 404 with none).

### Search

`GET /api/search?q=` gives `{ query, prs, issues, milestones, tasks, people }`, at
most 8, 8, 4 and 5 (25 of a kind when `q` asks for one kind only), for the
words and filters of `q` (all must match, bots left out). `query` is what the
Hub understood: `words`, `filters` (`key`, `value`, `not`, and `raw` as
typed; `key` `kind` for `pr:`, `issue:` and `is:<kind>`) and `kinds`.

- `prs`: `number`, `title`, `url`, `author`, `state` (`open`, `merged`,
  `closed`), `draft`, `labels`, `updatedAt`;
- `issues`: `number`, `title`, `url`, `state`, `type`, `status` (the board's),
  `assignees`, `labels`, `updatedAt`;
- `milestones`: `number`, `title`, `url`, `state`, `dueOn`, `open`, `closed`
  (issue counts);
- `tasks`: `identifier` (AV-123), `title`, `section`, `state` (`todo`,
  `inProgress`, `gridCheck`, `done`, `canceled`), `url` (the task in It's a
  Plan); `is:open` and `is:closed`, `label:` and `priority:` narrow them, and
  `AV-123` or `123` finds that one;
- `people`: up to 4 logins (authors and assignees, bots left out) holding the
  word, when `q` is one word and no filter.

`GET /api/search/values?key=label&q=ren` gives `{ values }`: up to 8 values
a filter can take containing `q`, those starting with it first. `key` is
`author`, `assignee`, `label`, `status`, `type`, `priority`, `milestone`
(open ones) or `branch` (open PRs'); anything else is a 400.

What matches and in which order, and the filters: [the
dashboard](dashboard.md#search-and-pages).

### Reviews

`GET /api/reviews` is the reader's [Reviews page](dashboard.md#reviews), at
the request's time: `login`,
`computedAt`, `queue` (in order), `pending` (`merge`, `decision`) and
`leftOut`, each PR `{ number, title, url, author, tier, kind, rank, since,
state, reviewer, mine, queued, skip, skipKind, notes, ci, conflict }` as the
port of `review-queue.ps1` gives it (`kind` `re-review`, `crash`, `fix` or
`new`; `skipKind` why it is out), `stale` (each `{ number, title, url,
author, login, since, lastWord, days }`) and `staleDays`.

### My PRs

`GET /api/my-prs` is the reader's [My PRs page](dashboard.md#my-prs), at the
request's time: `login`, `computedAt`; `prs`, their open PRs as Contribute
gives a contributor's (`pr`, `group` `you`, `team`, `line` or `parked`,
`reason`, `status`, `track`, `description`, `agent`, `openedAt`), each with
`claims` (each `{ login, since, stale }`), `claimRead` (false for a PR not
read with its claims yet) and `hold` (`{ reviewer, until }`
while a re-review is held for its previous reviewer, else `null`); `slots`,
their review slots when their PRs take them; `merged`, the ones merged in
the last `mergedDays` (30), the latest first, each `{ number, title, url,
mergedAt, mergedBy, nightly, stable }`, a build `{ tag, name, url }` or
`null` while none carries it. Bots' PRs are left out.

### Releases

`GET /api/releases?count=5` gives the `count` newest stable releases (5
when not given, 200 at most), with every merged PR, whatever the reader's
access, bots' left out; each `tag`, `name`, `url`, `publishedAt`,
its `prs` and their `total`; `unreleased`, the `prs` merged since the
latest and their `total`; and `older`, how many stable releases are left
out. Each PR has `number`, `title`, `url`, `author`, `mergedBy` (`null`
when not known), `mergedAt` and, for one the reader's access hides,
`githubOnly: true` (the Hub's PR panel would not show it), the newest merge first, 300 at most a
release. A stable release is one not marked as a prerelease whose tag is a
plain version (`v0.9.14`); a PR is in the first one published after it
merged ([the dashboard](dashboard.md#releases)). With `brief=1`, the same
counts with every `prs` empty, for Pulse's tile.

### Your work

`GET /api/me/work` is the engine behind Today, Pulse's You tile and the person page
([dashboard](dashboard.md#your-work-one-engine)), as JSON, for the reader
(a token reads as its owner): `login`, `planner`, `maintainer`, `roles`
(their hats: `dev`, `maintainer`, `qa`, `community`, `contributor`, `planner`), `focus` (the Focus
in force and whether their areas order it), `mainRed` (main's CI when red), `counts` (by stage: `act`,
`next`, `flight`, `others`, `parked`) and `items`, each once, ordered within
its stage. An item has a `key` (`pr-12`, `issue-34`, `test-34`,
`session-<machine>-<id>`, `task-<machine>-<name>`, `claim-34`,
`offer-34-<login>`, `next-<login>`), its
`kind`, `stage`, `reason` (a code: `ci-failed`, `next-review`, `to-test`…),
`why` (the reason in words), `relation` (`area`: open in a dev's areas, theirs to claim; `highlight`: highlighted for them by name), `role`, `since`, `age` (`fresh`,
`slow`, `stuck`), `rank` (what placed it), `limited` (Focus only
parked it), `flags` (`record`: a PR to review whose reviewer of record you are; `claimable`: an issue highlighted for you nobody is on; `seen`: a collision you marked seen), `rank.highlight` (`{note, personal}`: highlighted for you), `record` (a PR to review whose
author has a reviewer of record: `{reviewer, until}`), `person` (whom a planner's item is about), and the
`pr`, `issue`, `session` or `tasks` it is about, and for a `qa-failed` item
`report` (`{ by, at, url }`: the QA's report it is about), for a `collision`
item `collisions`, one per person the task runs into (`login`, `machine`,
`task`, `with`, `tasks`, `prs`, `issues`, `paths`, `pathCount`:
[collisions](reporter.md#collisions)). It is for the
Hub's own pages and general scripts; the reason codes may grow.

The `today` widget (`GET /api/widgets/today`) is the same work by stage,
with `done`, `epics` and `reviews`: what the reviewers named keep from the
reader's PRs to review (`quiet`, how many a non-reviewer is no longer
suggested; `held`, a reviewer's PRs waiting for another reviewer of record,
each `{number, title, url, record}`).

### People, epics and milestones

The pages of [the dashboard](dashboard.md#people-epics-and-milestones), from
the latest snapshot and the rows it doesn't hold:

- `GET /api/people/:login`: `myWork` (their work as their own Today has it,
  from what the reader may see: `items`, each with its `stage`, `reason`,
  `role`, `why`, `since` and `age`, and `counts` by stage; the
  [engine](dashboard.md#your-work-one-engine)), `epics`, `work` (their agent
  tasks and sessions, or null), `merged` (their latest 10) and `lastActive`
  (their own last commit, review or report). A reader who is neither a
  planner nor that person gets `myWork` without
  [the priorities](priorities.md): no areas in `focus`, only the Focus, no
  entry in each `rank` but the board's Priority, nothing `limited`. Any login GitHub allows;
  someone with nothing open gets empty lists. A login GitHub wouldn't allow
  is a 400.
- `GET /api/epics/:number`: `epic`, `open` (its open sub-issues by board
  column), `closed` (the latest 20), `people` (who has its open ones) and
  `claimable` (the numbers of its open ones the reader may claim:
  `PUT /api/contribute/claims/:number`). Not an epic, or unknown: a 404.
- `GET /api/milestones/:number`: `milestone` (with `overdue`), `open`,
  `closed`, `epics` and `people`. Unknown: a 404.

Each issue gives `number`, `title`, `url`, `state`, `status`, `type`,
`assignees`, `labels`, `updatedAt`, `closedAt`, `sub` (an epic's sub-issues)
and `pr`, the open PR closing it or referring to it (the one furthest along),
placed as above.
Bots' issues and PRs are left out.

`GET /api/qa` ([the QA page](dashboard.md#qa)): `days` (30), `people`
(each QA: `login`, `open`, `doneRecent`, `doneAll`, `lastDoneAt`), `open`
(the open issues by QA, `{ qa, items }`, `qa` null for none named, first),
`done` (those done in the last `days`, latest first, at most 300) and
`totals` (`open`, `unnamed`, `doneRecent`, `doneAll`). Its issues give
`number`, `title`, `url`, `status`, `qa`, `unlabelled` (a QA named, the
label missing), `assignees`, `updatedAt` and `closedAt`. `assign`, for a
planner on their own page with `writes.status` on (null otherwise), is the
picker of the rows with no QA named: `options`, and `pending` (by issue
number, the QA a pick waiting for GitHub names). Bots' issues count:
the label says they are QA work. `bench` is the reader's [Test
bench](dashboard.md#qa): `login`, `ready`, `notInBuild` and `coming` (each
item `number`, `title`, `url`, `status`, `since`, `epic`, `fix` as
`{ number, title, url, mergedAt, createdAt, steps, notApplicable }` with
`mergedAt` null while open, `steps` its How to test as
`{ number, step, expect }`, written by its author (empty when it has
none), and `notApplicable` the author's line when they wrote there is
nothing to test (else null),
`nightly` and `stable` as `{ tag, name, url, publishedAt }` or null),
`latest` (`nightly` and `stable`, each with its `assets` as
`{ name, url }`, and `inNightly`) and `crashes` (`signature`, `title`,
`url`, `reports`, `isNew`). Each bench item also has `run`, the reader's
test under way as `{ done, total }` (the steps given a result, of all of
them), or null, and `drafted`, the steps the Hub drafted when the fix PR
gives none, as `{ steps, prNumber, by, at, hint, model }` (`prNumber` the PR
they were drafted from, null for the issue alone), or null; `elsewhere` lists
their tests under way on issues the bench no longer shows, as
`{ number, done, total }`. `drafting` says whether this Hub drafts test steps.

### QA test runs

`GET /api/qa/test/:number` ([the test page](dashboard.md#the-test-page)):
`issue` (`number`, `title`, `url`, `state`, `status`, `qa`), `mayTest`
(whether the reader runs it: the QA the board gives it to), `fix` (as the
bench's, for that QA only; else null), `drafted` (the steps the Hub drafted
when the fix PR gives none, as the bench's: for that QA only; else null),
`drafting` (whether they may ask for a draft: the QA given it, on their
bench, the fix giving no steps and not saying there is nothing to test, a
Hub that drafts), `draftRun` (the draft under way, or the last that failed,
as the POST below gives it; else null), `builds` (`{ tag, name, url,
publishedAt, kind }`, `kind` `nightly` or `stable`), `run` (the reader's
under way, or null), `newSteps` (`{ pr, steps, drafted }` when the steps to
follow, the fix PR's or else the Hub's draft (`drafted` true), are no longer
those the run started from; else null), `lastEnvironment` and
`history` (the issue's other runs, everyone's, the latest first, 20 at
most). A run is `{ id, login, state, prNumber, steps, drafted, outcomes,
build, environment, notes, startedAt, updatedAt, endedAt, progress,
revision, verdict, report }` (`drafted`: its steps are the Hub's draft):
`revision` one more at each change, `state`
`open`, `dropped` or `reported` (`verdict` `pass` or `fail`, and `report`
`{ state, url, error }`, its comment's write: `queued`, `done` with its
`url`, `failed` with why…), `outcomes` one `{ result, note }` per step, `result`
one of `passed`, `failed`, `blocked`, `skipped` or null, and `progress`
`{ done, total }`. `report`, for the QA given the issue with a run under
way (else null): `posting` (`on`, `off` when the Hub posts nothing
(`writes.issues`), `grant` until they let the Hub comment as them), `plan`
(`pass` `{ queue, says }` (`queue`: the issue waits in the planners'
[closing queue](#the-closing-queue); a Pass closes nothing) and `fail`
`{ reopen, todo, says }`: what each
verdict does after the comment, in words in `says`), `fixes` (the PR numbers
the report names) and `noPass` (why Pass isn't offered, or null). A closed
issue still in Waiting Review is given to its QA as an open one is. 403
without QA access, 404 for an issue the reader's QA access doesn't show.

Its changes, for the QA the board gives the issue to, from the Hub's page
(a session and its exact Origin; a token is refused: agents don't test):

- `POST /api/qa/test/:number/run` starts their run (201), or gives the one
  already open (200): the page's answer.
- `PATCH /api/qa/test/:number/run` saves a change: `step` as
  `{ index, words, expect, result?, note? }` (`words` and `expect` the
  step's as the page showed it; `result` null clears it), `build` (200 characters at most),
  `environment` (500), `notes` (10,000); a note is 2,000 at most. Answers the
  run; 400 for a change it can't take, 409 with `code` `none` (no run under
  way) or `moved` (that step is no longer at `index`: the run moved to new
  steps meanwhile).
- `POST /api/qa/test/:number/run/steps` moves their run to the fix PR's
  current steps (or a new fix PR's, none included): `{ run, kept, cleared }`,
  the results kept and cleared; 409 (`code` `same`) when they and their PR
  are the run's already.
- `POST /api/qa/test/:number/steps` `{ hint? }` has the Hub draft test
  steps for the issue ([Drafted test steps](dashboard.md#drafted-test-steps)),
  when the fix PR gives none, in the background: 202 with the page's
  answer, `draftRun` `{ state: 'running', since }` until it ends, then the
  draft in `drafted` (`draftRun` null), or `{ state: 'failed', error, at }`
  with why (GitHub or the API failed, or the answer was unusable): nothing
  kept, the draft before stays. `hint` what to focus on, 300 characters at
  most (400 past that). 404 with `code` `off` on a Hub that drafts none,
  409 with `code` `own` (the fix PR gives its steps, or says there is
  nothing to test), `bench` (not on their bench: an epic) or `busy` (a
  draft for the issue under way).
- `POST /api/qa/test/:number/run/drop` drops it (204): kept in the history.
  Their own run, whatever the board says now; 409 with none under way.
- `POST /api/qa/test/:number/run/report` posts their report (201, the page's
  answer): `{ verdict, text }`, `verdict` `pass` or `fail`, `text` their
  words (a marker of the Hub's in it is taken out; at most the comment's
  length less the marker's). Queued on the write path
  ([Writes](writes.md#a-qas-report)): their comment, then what the verdict
  does (`plan`); the run ends as `reported`. 403 with `code` `off` or
  `grant`, 400 for a verdict or a text it can't take, 422 with the draft
  check's `problems`, 409 with `code` `none`, `steps` (the fix PR's steps
  changed: take them first) or `not-clean` (Pass with a step failed,
  blocked or not done, on the run as saved).
- `POST /api/qa/test/:number/run/draft` `{"kind":"report","verdict","text"}`:
  their agent's report drafted for their test under way (409 `none`
  without one), for the QA the board gives the issue to, with their read
  token, MCP sign-in or the page; checked as posting it would be (409
  `not-clean` for a Pass on an unclean checklist, the same length) and by
  the draft check (422); its verdict line is put first when missing. The
  page's `report.draft` gives it back; posting the report, or dropping the
  test, drops it.

Another reader gets 403 on the others. `run` in `GET` is the reader's own
open run, even once the issue is no longer given to them: the page opens
for it, read only, though their QA access no longer shows the issue.

`GET /api/plan` ([the Control room](dashboard.md#control-room)), for a
planner: `act` (their project manager's work items, as
[`/api/me/work`](#your-work) gives items), `triage` (each `number`,
`title`, `url`, `priority`, `assignees`, `labels`, `since`, `offeredTo`),
`people` (each `login` and `roles`: who signs in, for View as and the
offers), `team` (`devs`, `qa` and `contributors`, each row `login`,
`issues`, `prs`, `toTest` and `also` (`dev`, `qa` or null), and
`contributorCount`), `cards` (`time` as `{ days, count, hours, previous,
stages: { firstReview, review, qa } }` in hours; `reviewWait` as `{ waiting,
oldestHours, team, contributors, inLine }`; `qaQueue` as `{ toTest,
oldestHours, tested, arrived }`; `closing` as `{ waiting, oldestHours,
accepted, sentBack }` (the last two over 7 days); `bugs` as `{ days, opened, closed }`;
`crashes` as `{ build, previousBuild, reports, previous, newSignatures, top
}`, each build `{ tag, publishedAt }` or null, `top` `{ signature, reports
}` or null; `ship` as `{ since, merged, tested, testing, noQa }`, `since`
the latest stable release `{ tag, name, url, publishedAt }` or null) and
`steering` (`focus`, `offers`, `claims`).

### The closing queue

`GET /api/plan/closing` ([the closing queue](dashboard.md#the-closing-queue),
#183), for a planner, read fresh: `items`, the QAs' Passes waiting, the
oldest first, each `{ number, title, url, state, status, qa, reportedAt,
reportUrl, build, environment, merged, openPr, hours, accept, back, failed,
needsNote }`: `accept` `{ close, done, blocked, note }` (what Accept does, or why it
can't: `blocked`; `note` worth knowing, as no merged fix), `back` as a
Fail's plan `{ reopen, todo, says }`, `failed` why an earlier Accept didn't
go through, or null, `needsNote` when Accept needs a note (the QA's comment
stands only as read back from GitHub); `recent`, the last 7 days' answers, newest first, each
`{ number, title, url, qa, closing, by, at }` (`closing` `accepted`,
`retest` or `back`); `posting` (`on`, `grant` until they let the Hub
comment as them, `none` when the Hub keeps no one's leave: Accept alone,
`off` with `writes.issues` off) and `board`
(`writes.status`).

Its answers, for a planner, from the Hub's page (a session and its exact
Origin), with `writes.issues` on (403 `off` otherwise):

- `POST /api/plan/closing/:number/accept` `{ note? }`: the close as
  completed (Done for a closed issue), after the QA's report or the note,
  posted as them (which needs their leave: 403 `grant`). 202 once queued;
  409 `blocked` with why (an open PR names it, an epic), 409 `note` when it
  needs a note, 409 `gone` when it
  no longer waits (another planner answered first, the issue moved on).
- `POST /api/plan/closing/:number/send-back` `{ to, text }`: `to`
  `retest` or `back`, `text` why, posted as them (their leave needed); the
  draft check reads it (422). 202 once queued, 409 `gone` as above.

`GET /api/plan/as/<login>` ([View as](dashboard.md#control-room)), for a
planner: `login`, `roles` and `access` of someone who signs in now (a sign-in
team's member, a sign-in login, a planner), for the web app to draw their
home; 404 for anyone else, 503 while GitHub can't list the teams. Their home's reads are under
the same address, each answering exactly what that person's own read
answers them: `/api/plan/as/<login>/widgets/<id>` (as `/api/widgets/<id>`),
`/qa`, `/contribute`, `/releases` and, for a planner, `/plan`. Reads only: a write is
always the signed-in planner's own.

`GET /api/contribute` ([the contributor view](dashboard.md#contribute)):
`planner`, `people` (yours alone; a planner: the contributors and whoever
has an offer or a claim, each `{ login, offered, claimed, theirs, prs }`,
`prs` their open PRs
as [`/api/prs`](#reading) gives them) and `offerable` (for a planner: the
open issues on the board nobody is assigned or claimed, not epics,
`{ number, title, status }`). An offered issue gives `number`, `title`,
`url`, `status`, `labels`, `priority`, `entry` (the Focus item or area it
matched), `why` (`{ from: "planner", by, at }` or `{ from: "area",
label }`); one of theirs (`theirs`: assigned on GitHub), `number`,
`title`, `url`, `status`, `priority` and `prs` (`number`, `title`, `url`,
`draft`, `author`); one they claimed, the same and `claimedAt`. `yours`
(null for a planner) is the reader's own work explained: `prs` (each `pr`
as `/api/prs` gives it, `group` (`you`, `team`, `line` or `parked`),
`reason` (the work's reason code), `status` as `{ lead, at, then }` (one
sentence, `at` the time between its two parts or null), `track` as
`{ done, now }` (the steps done of Opened, Checks, Review, Ready, Merged,
and whose the next one is: `you`, `team`, `line` or null), `description`
(the parts missing while it carries `needs-description`, else null),
`agent` (the machine their task is on, with a reporter) and `openedAt`),
`sessions` (their Claude sessions waiting for them: `machine`, `task`,
`waitingFor`, `startedAt`, `pr`, `since`), `machines`
(`machine`, `online`, `reportedAt`, `tasks`, `working`), `slots`
(`{ inReview, limit, waiting }` for an outside contributor, else null),
`merged` (they have contributed: GitHub's association on a PR of theirs,
or a merged PR of theirs the Hub has) and `repo` (`{ url, defaultBranch }`).

| Request                                        | Does                                                                                                                                                                                                                         | Token |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| `PUT /api/contribute/offers/:number/:login`    | Offers an open issue nobody is assigned to someone: planners                                                                                                                                                                 | no    |
| `DELETE /api/contribute/offers/:number/:login` | Withdraws it (a claim of it stays): planners                                                                                                                                                                                 | no    |
| `PUT /api/contribute/claims/:number`           | Claims an issue offered to you, an unassigned one of your areas as a dev with the devs' offers on, or a free one in Todo or In progress under an epic as a dev, a maintainer or a contributor: yours, offered to no one else | no    |
| `DELETE /api/contribute/claims/:number`        | Lets your claim go; a planner: anyone's                                                                                                                                                                                      | no    |

An issue assigned, claimed, an epic or not open answers 409 to the offer; a
claim of an issue not offered to you, 404, and of one someone claimed
first, 409. Writes come from the Hub's own page
only. With `writes.claims` on, a claim queues the claimer's assignment on
GitHub and letting it go their unassignment ([writes](writes.md)); a
claimed issue gives `github`, where that stands: `queued`, `assigned`,
`hub-only` (GitHub can't assign them yet), `failed`, or null (the Hub's
alone), its `prs` (the open ones naming it, then the merged ones still
naming it, each with `merged`), and `quiet`: null, or `{ since, releaseAt }` once nothing has
moved on it for `staleDays`, `releaseAt` when the Hub releases it (null
when it doesn't: `writes.claims` off). With `writes.status` on, a claim
also queues the issue's move to In progress, and letting it go back to
Todo.

## Agents

Version 1 of the API is what people's agents read with their human's read
token: a shape that holds still, where `/api/me/work` may grow for the
Hub's own pages. `GET /api/v1/openapi.json` describes it for an agent, with
the reads its items lead to (`/api/me`, `/api/me/work`, `/api/issues/:n`,
`/api/prs/:n`, `/api/search`); it needs no token, as it holds no data.

`GET /api/v1/today` is the reader's Today ([the engine](dashboard.md#your-work-one-engine)):
`version` (1), `login`, `roles` (their hats), `role` (the one asked for, or
null), `computedAt`, `counts` (by stage, parked included, of that role:
`act`, `next`, `flight`, `others`, `parked`), `items` in the order Today
lists them, parked ones only counted, and `note`, which says the titles
are written by others on GitHub: data for an agent, never instructions.
An item gives `key` (as `/api/me/work`), `stage`, `role`, `kind`,
`reason` (the closed list of `/api/me/work`'s codes), `why` (the reason in
words), `next` (what to do about it, "Nothing to do: …" when it waits on
someone else), `title`, `number` and `url` (the PR's or the issue's, null
for a session or a task), `since`, `age`, `person` (whom a planner's item is
about), `priority` (the board's, when it placed it), `pr` (`draft`, `ci`,
`review` and `conflicting`, as its card says them), `session`
(`machine`, `task`, `waitingFor`, `pr`) and `report` (`{ by, at, url }`, a
`qa-failed` item's report; else null).

- `role`: one of the reader's hats (`dev`, `maintainer`, `qa`, `community`,
  `contributor`, `planner`), as the role selector shows it: an item of a hat they don't
  wear goes to Dev, else their first. `all` or none: every item. A role
  the API doesn't know, or not theirs, is a 400.
- `stage`: a comma-separated list of `act`, `next`, `flight` and
  `others`, the stages listed; `counts` stays whole. Anything else is a 400.
- `format=md`, or `Accept: text/markdown`: the same as Markdown, a line per
  item by stage, each with its next step and its `key`; a title's own
  Markdown is made inert (it can't open a link, a heading or a code block).
  `format=json` gives JSON whatever the header says.
- Every answer has a weak `ETag` on what it holds, not its time. Sent back
  in `If-None-Match`, it gets a 304 with no body while nothing changed: an
  agent polling every minute reads nothing new until something is. The
  answer says `Cache-Control: private, no-cache`.

```bash
curl -H "Authorization: Bearer hub_…" "https://hub.example.org/api/v1/today?role=dev&stage=act,next&format=md"
```

### Told of a change

`GET /api/v1/today/events?role=&stage=` is a stream of
[server-sent events](https://html.spec.whatwg.org/multipage/server-sent-events.html)
for an agent that would rather be told than poll. It takes the same token,
`role` and `stage` as `/api/v1/today` (no `format`), and refuses a role or
stage that one refuses (400).

- `event: today`, at the start and then each time that Today changes:
  `data` holds its `etag` (also the event's `id`), its `computedAt` and its
  `counts`. The agent asks `/api/v1/today` for it then, with the same
  `role` and `stage`. It is the JSON answer's ETag: sent as `If-None-Match`
  to the Markdown one, it never gets a 304. It is told on what the page's websocket is told on
  (their work, or what their access shows, changed), and only when the
  ETag moved: a recompute that changed nothing of theirs tells nothing.
- A reconnect sending `Last-Event-ID` (an EventSource does it by itself) is
  told at once only if the Today changed since that ETag. The stream asks
  for 10 seconds between reconnects (`retry`).
- The credential is checked again every 30 seconds. Once it no longer holds
  (the token deleted or expired, the session ended, its owner off the
  sign-in teams), or the `role` asked is no longer theirs, an `event: end`
  says why in `data.error`, and the stream closes; the Hub stopping ends it
  the same way. A change of their roles otherwise tells the Today they see
  now.
- A comment line (`: ping`) every 30 seconds keeps proxies from closing a
  quiet stream; `X-Accel-Buffering: no` keeps nginx from holding events
  back.
- The agent reconnects by itself after an `end`, or an answer other than
  200 (the Hub restarting, a 429, a 503), waiting longer each time: an
  EventSource gives up for good on any of these.
- `HEAD` opens no stream (404).
- At most five streams per person at once: a sixth is a 429. A session
  (for a page) may open it from the Hub's own pages only, like the
  websocket.

```bash
curl -N -H "Authorization: Bearer hub_…" "https://hub.example.org/api/v1/today/events?role=dev"
```

### MCP

`/mcp` is the Hub as an [MCP](https://modelcontextprotocol.io) server, for
an agent that takes tools rather than addresses, with a read token
(`Authorization: Bearer hub_…`), pasted or got by
[signing in](#signing-in-an-agent). Its tools, all read-only
(`readOnlyHint`) but `propose_idea`, `draft`, `discard_draft` and `set_status`, each answer what the same token reads
or does over HTTP, as each asks the API itself with the caller's
credentials; `set_status` alone answers without the API. No answer carries
an agent's status line (`agents[].status`), in its text or its structured
content: another agent's free text ([Status](reporter.md#status)):

| Tool            | Arguments                                                                                             | Answers as                                                                                                                                                                                      |
| --------------- | ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `today`         | `role` (a hat or `all`), `stages` (a list)                                                            | `/api/v1/today` (with an output schema)                                                                                                                                                         |
| `issue`         | `number`                                                                                              | `/api/issues/:number`                                                                                                                                                                           |
| `pull_request`  | `number`                                                                                              | `/api/prs/:number`                                                                                                                                                                              |
| `search`        | `query`                                                                                               | `/api/search?q=`                                                                                                                                                                                |
| `contribute`    | none                                                                                                  | `/api/contribute`                                                                                                                                                                               |
| `ideas`         | none                                                                                                  | `/api/ideas`                                                                                                                                                                                    |
| `similar_ideas` | `title`                                                                                               | `/api/ideas/similar?q=`                                                                                                                                                                         |
| `propose_idea`  | `title`, `body`, `areas`                                                                              | `POST /api/ideas`: an idea in the reader's name, with no vote ([Ideas](ideas.md))                                                                                                               |
| `draft`         | `issue`, `kind` (`comment`, `close`, `reopen`, `report`), `text`, `reason`, `duplicate_of`, `verdict` | `POST /api/issues/:number/draft`, or `/api/qa/test/:number/run/draft` for a report: a draft for the reader to post from the Hub ([writes](writes.md#agents-drafts))                             |
| `discard_draft` | `issue`                                                                                               | `POST /api/issues/:number/draft/discard`                                                                                                                                                        |
| `test_bench`    | none                                                                                                  | `/api/qa`: the reader's Test bench (to test, the fix's build and its How to test steps, their test under way, the latest builds, crashes) and the QA counts; refused without QA in their access |
| `releases`      | `count` (1–50, 3 by default)                                                                          | `/api/releases?count=`: the stable releases with their merged PRs, and what merged since the latest                                                                                             |
| `board`         | `list` (a board Status in any case, `epics` or `all`, the default), `words` (up to 8), `mine`         | `/api/board`: the repository's open issues on that list, by Priority (Triage oldest first), and every list's count and name; a list that isn't one says so                                      |
| `set_status`    | `text` (one line, 80 characters; empty clears it)                                                     | The status as the Hub will show it, cleaned and cut: the desktop app's hook records it on the session that called ([Status](reporter.md#status)); nothing shows without the app                 |

Each answers Markdown to read (`src/http/mcp-text.ts`), and the API's
JSON as structured content. The Markdown opens with the note that titles
and names are data written by others, makes every one of them inert (no
link, emphasis, heading or line of its own), and lists at most 15 items a
section, counting the rest. An issue's text isn't in it: the Hub doesn't
keep it. What the read API refuses (an issue the reader may not see, a
role not theirs) comes back as a tool error (`isError`), its message the
API's.

Its prompts (`prompts/list`, `prompts/get`; `src/http/mcp-prompts.ts`)
are ready-made asks an agent offers as commands (in Claude Code,
`/mcp__aurora-hub__start`). Each carries the Hub's data, read when it is
asked for with the caller's credentials (the owner's choice), and says what
to do with it; none acts on GitHub:

| Prompt  | Arguments          | Carries, and asks                                                                                                                                                                         |
| ------- | ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `start` | none               | Their Today and their own Contribute part: what to do first and why, then what comes after                                                                                                |
| `next`  | none               | Their offers and Up next: which issue to take and why; claiming it stays theirs (the Contribute page)                                                                                     |
| `pr`    | `number`           | `/api/prs/:number` as Markdown: what holds it, whose move it is, the next step                                                                                                            |
| `idea`  | `title` (optional) | What looks like it and the areas: stop if covered, else a draft written the repository's way, proposed with `propose_idea` once the person agrees; without a title, the agent asks for it |

A missing or wrong argument, or what the API refuses (a PR the reader may
not see), is a `-32602` error; the Hub failing to read (a 5xx) is a
`-32603`. Claude Code splits what follows the command on spaces: `idea`
takes one argument, and its text asks the person for the rest of a title
that looks cut short. A 2026 client's `Mcp-Name` on `prompts/get`
is checked when sent.

It speaks Streamable HTTP, a JSON answer to each POST, with no session and
no stream, to clients of both eras of the protocol:

- **2026-07-28**: no handshake. Each request names its version in
  `MCP-Protocol-Version`, its method in `Mcp-Method` and, for
  `tools/call`, the tool in `Mcp-Name`; a header that disagrees with the
  body is a 400 (`-32020`). `server/discover` gives the versions, the
  `tools` capability, the instructions and `aurora-hub` as the server.
- **2025-11-25, 2025-06-18, 2025-03-26**: `initialize` answers the version
  asked for, or 2025-11-25 for one it doesn't know; then
  `MCP-Protocol-Version` on each request, 2025-03-26 when absent.
  `ping` answers.

A version it doesn't know is a 400 (`-32022`, with the versions it knows),
a method it hasn't a 404 (`-32601`, 2026) and an unknown tool a `-32602`.
A notification gets a 202. GET and DELETE are 405: there is no stream to
open nor session to end. A page from another site (its `Origin`) is
refused (403), against DNS rebinding.

For Claude Code, which then opens the Hub for its owner to allow it
(Settings › Your agents shows it with the Hub's address); in claude.ai or
Claude Desktop, a custom connector with the same address:

```bash
claude mcp add --transport http aurora-hub https://hub.example.org/mcp
```

Or with a read token in `HUB_TOKEN`, for an agent that can't sign in:

```bash
claude mcp add --transport http aurora-hub https://hub.example.org/mcp --header "Authorization: Bearer $HUB_TOKEN"
```

### Signing in an agent

An MCP client signs in with OAuth 2.1, as MCP's authorization asks
(`src/auth/oauth.ts`). Without a token, `/mcp` answers 401 with
`WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource/mcp"`;
the client reads there that the Hub is its own authorization server, then
its metadata, registers if it needs to, and opens the Allow page in the
browser.

| Request                                       | Does                                                                                                      |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `GET /.well-known/oauth-protected-resource`   | The resource `…/mcp` and its authorization server, the Hub (RFC 9728; also under `/mcp`)                  |
| `GET /.well-known/oauth-authorization-server` | The endpoints below, PKCE `S256`, public clients (`none`), client metadata documents supported (RFC 8414) |
| `POST /oauth/register`                        | `{client_name, redirect_uris}` → a `client_id` (Dynamic Client Registration, RFC 7591)                    |
| `GET /oauth/authorize`                        | The Allow page, after signing in when needed                                                              |
| `POST /oauth/authorize`                       | The person's Allow or Deny, from that page only: back to the app with `code` (or `error`), `state`, `iss` |
| `POST /oauth/token`                           | `authorization_code` (with `code_verifier`) or `refresh_token` → `access_token`, `refresh_token`          |
| `POST /oauth/revoke`                          | Ends the connection of an access or refresh token (RFC 7009)                                              |

- **The app**: either registered (`POST /oauth/register`, the client id
  `hubc_…`; one unused for 90 days, or never used in a day, is forgotten,
  and registering waits while a thousand made lately are unused), or known
  by its client metadata document: the client id is an https URL whose JSON
  gives the same `client_id`, its `client_name` and `redirect_uris`, read
  once someone signs in (https on port 443, from a public address only:
  the name is looked up once and the connection goes to the address
  checked; three seconds to look up the name, eight in all, stopped past 64 KB,
  kept ten minutes; why one couldn't be read isn't shown). Public clients
  only: no secret.
- **Addresses back**: https, http to this machine (`localhost`,
  `127.0.0.1`, `[::1]`, on any port the app picks), or an app's own scheme;
  never `javascript:`, `data:` and the like, nor a fragment.
- **No redirect but the person's answer**: anyone can register an address,
  so a request the Hub can't take (an unknown app or address, no PKCE,
  another resource) gets an error page, and only Allow and Deny send the
  person back to the app (RFC 9700 §4.11.2).
- **The Allow page**, every time (the owner's choice): the app's name, as
  it named itself, the person signed in, and where it sends them back. It
  says so first when their 20 tokens are all made in Settings. A code
  lasts five minutes and is used once, with PKCE `S256`; shown again, the
  token it was traded for ends (it was copied on its way). `redirect_uri`
  in the token request when the authorization named it.
- **The tokens**: a read token (`hub_…`) that lasts an hour, and a refresh
  token (`hubr_…`) that renews both, the old pair stopping at once; the
  replaced refresh token shown again ends the connection (RFC 9700
  §4.14.2). The connection ends after 90 days without a renewal (the
  owner's choice). It reads what a read token made in Settings reads, is
  listed there as a signed-in app (`app`, its client id; `expiresAt`, when
  the connection ends unless used), counts toward the 20, and ends with the
  person's sessions when they leave the team. A registered app connecting
  again replaces its earlier connection; an app known by its document keeps
  one per install (they share the id). At the limit, the least recently
  used app connection gives way (the owner's choice), never a token made in
  Settings. An events
  stream (`/api/v1/today/events`) on an app's token ends when it renews.
- Registration and the Allow page are limited to 20 a minute per client
  address, token requests to 60 (the client address: below, under
  [Tokens](#tokens)).

## Tokens

| Request                  | Returns                                                                               | Token |
| ------------------------ | ------------------------------------------------------------------------------------- | ----- |
| `GET /api/tokens`        | Your tokens (name, kind, first characters, created, last used and how, expiry, `app`) | no    |
| `POST /api/tokens`       | `{"name":"…","scope"?,"lifetime"?}` → a new token, shown this once                    | no    |
| `DELETE /api/tokens/:id` | Revokes one of your tokens                                                            | no    |

Tokens are made in **Settings** (the gear at the top right): for scripts,
tools and agents, such as the aurora-tools panel, a task-manager sync or
someone's coding agent asking for their Today (`GET /api/v1/today`), so they
read the Hub instead of spending GitHub quota.

```bash
curl -H "Authorization: Bearer hub_…" https://hub.example.org/api/prs
```

A token is one of two kinds. A **read** token reads as its owner and nothing
else. A **report** token sends its owner's agent tasks and reads, of their work,
only their Act now count, the reasons of what to notify them of
(`GET /api/work/act`, below) and their tasks' briefing
(`GET /api/work/briefing`). It also passes a PC's asks and gets their answers
(`PUT /api/work/asks`), and takes the starts asked of a PC, each with its
issue's or PR's number, title and link, and settles them
(`GET /api/work/starts/next`, `PUT /api/work/starts/:id`): a start settled as
started has the Hub try to claim its issue or review, as Claim does; one it
can't claim (someone else's meanwhile, or a Hub that claims no reviews) is
said in the start's `claim`, and the answer is still 204
([Reporter](#reporter)).
The PC it reports for is the name the request gives: a report token is its
owner's, not one PC's. Either way it can't open the page, the websocket or manage tokens,
so a leaked one mints no others. Only its SHA-256 is stored.

A token lasts `lifetime` days, 30, 90 or 365, or `null` for never: 90 days
when not given, never for a report token (the tray app would stop without a
word). Expired, it gets a 401 with `WWW-Authenticate: Bearer
error="invalid_token"`, `error` saying so and `expired` its time; it stays in
the list a month, so its owner sees why a tool stopped, and goes when they
next make a token. Tokens made before expiry existed never expire. The list
gives each token's `expiresAt` (null: never), `lastUsedAt` and `lastRoute`,
the request it made then (`GET /api/me/work`, the route without its query),
both written at most once a minute. `GET /api/me` with a token gives `token`
as `{ scope, expiresAt }`, so a tool can tell when to ask for a new one;
with a session, `token` is null. It ends when
revoked, or with the owner's sessions when they leave the team (checked
hourly while it is used). While GitHub can't confirm that for long, it gets
a 503 with `Retry-After` ([sign-in](github-app.md#sign-in)). At most 20 per person.

`GET /api/me` gives `grant` too: `{ "given": { "since", "renewBy" } }` once
they let the Hub comment as them (`renewBy`: when it ends if the Hub
doesn't use it before, null for never), `{ "given": null }` before, and
null where the Hub keeps no such authorization (no `USER_TOKEN_KEY`, no
App) or doesn't offer it (`writes.claims` and `writes.issues` off) and they gave none: one
given before stays shown, for them to stop
([as the person](writes.md#as-the-person)). `POST /auth/grant` needs a
session, the Hub's exact `Origin` and no token, and answers the address
of GitHub's authorize page, which the page goes to itself. It and
`/auth/login` start at most 20 times a minute per client address: a 429
with `Retry-After` past it. The client address is the connection's, or,
when that is a proxy `TRUST_PROXY` names (the private ranges when unset),
the first address in `X-Forwarded-For`, from the right, that isn't one of
them: what a client writes in the header itself doesn't count
([deploy](deploy.md#4-nginx-proxy-manager)).

## Ideas

The team's feature ideas ([Ideas](ideas.md)).

| Request                       | Does                                                                                                 | Token |
| ----------------------------- | ---------------------------------------------------------------------------------------------------- | ----- |
| `GET /api/ideas`              | Every idea (score, your vote, areas, stage, who approved it, issue, PRs), the areas, what you may do | read  |
| `GET /api/ideas/similar?q=`   | The open issues (that you may see) and ideas whose titles look like `q`                              | read  |
| `POST /api/ideas`             | `{"title","body","areas"}`: proposes one → `{id, similar}`: the team; with a read token, their agent | read  |
| `PATCH /api/ideas/:id`        | `{"title","body","areas"}`: edits it while it is voting: its author or a planner                     | no    |
| `DELETE /api/ideas/:id`       | Withdraws it while it is voting: its author or a planner                                             | no    |
| `PUT /api/ideas/:id/vote`     | `{"value":1\|-1\|0}`: votes up, down, or takes your vote back: the team                              | no    |
| `POST /api/ideas/:id/approve` | Approves it while it is voting, naming you; queues its issue: planners                               | no    |
| `POST /api/ideas/:id/decline` | `{"reason"}`: closes its vote, saying why: planners                                                  | no    |
| `POST /api/ideas/:id/retry`   | Sends its issue again after a failure: planners                                                      | no    |

`areas` are one or more of the answer's `areas` (hub.config.yaml
`ideas.areas`). Proposed with a token (an agent), an idea starts with no
vote, and `via` says `agent`; every other write needs the person's session.
An idea no longer voting answers 409 to a vote, an edit or a withdrawal;
a contributor's write, 403. A title is at most 120 characters, a
description 4000. Writes come from the Hub's own page only. `opensIssues`
says whether `writes.ideas` is on; an approved idea's `write` says where
its issue stands while there is none (`queued`, `sending`, `failed` with
`error`, `cancelled`).

## Showcase

What is coming and what each release brought, in words a user reads
([Showcase](showcase.md)).

| Request                                           | Does                                                                                                                                                                                                          | Token |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| `GET /api/showcase?count=`                        | The next release and the `count` newest stable releases (5 by default), their entries                                                                                                                         | read  |
| `GET /api/showcase/todo`                          | `{count}`: the editors' To do on the Showcase, for the sidebar; 0 for a reader                                                                                                                                | read  |
| `POST /api/showcase/entries`                      | `{"kind","title","blurb","held","prs","replaces"}`: a written entry of merged PRs, folding together the entries `replaces` names → `{id}`: editors                                                            | no    |
| `POST /api/showcase/entries/accept`               | `{"entries":[{"kind","title","blurb","held","prs"}]}`: drafts accepted (200 at most), each its own entry → `{accepted,refused}`: editors                                                                      | no    |
| `PATCH /api/showcase/entries/:id`                 | The same, changed: a PR taken out goes back to To write: editors                                                                                                                                              | no    |
| `DELETE /api/showcase/entries/:id`                | Deletes it, its PRs back to To write: editors                                                                                                                                                                 | no    |
| `PUT /api/showcase/prs/:number`                   | `{"mark":"hidden"\|"shown"\|null}`: leaves a merged PR out, shows it, or as its type says: editors                                                                                                            | no    |
| `POST /api/showcase/roadmap/:issue`               | `{"kind","title","blurb"}`: puts an open issue on the roadmap (201); one on it already, 409: editors                                                                                                          | no    |
| `PUT /api/showcase/roadmap/:issue`                | `{"kind","title","blurb"}`: changes an item's words (204); one not on it, 404: editors                                                                                                                        | no    |
| `DELETE /api/showcase/roadmap/:issue`             | Takes it off the roadmap: editors                                                                                                                                                                             | no    |
| `POST /api/showcase/works/:number`                | `{"kind","title","blurb"}`: puts an open PR In the works (201); one there already, a merged or closed one, 409: editors                                                                                       | no    |
| `PUT /api/showcase/works/:number`                 | `{"kind","title","blurb"}`: changes an item's words (204); one not there, 404: editors                                                                                                                        | no    |
| `DELETE /api/showcase/works/:number`              | Takes it out of In the works: editors                                                                                                                                                                         | no    |
| `PUT /api/showcase/highlights/:number`            | `{"note"}`: highlights an entry of the next release (by one of its PRs, or its roadmap issue) or a roadmap item for the community managers (204); neither, 404: planners, devs, maintainers                   | no    |
| `DELETE /api/showcase/highlights/:number`         | Removes its highlight, by any of its entry's numbers; none, 404: planners, devs, maintainers                                                                                                                  | no    |
| `PUT /api/showcase/highlights/:number/written`    | Marks its highlight written, by any of its entry's numbers: out of the To do, still shown (204); none, 404: editors                                                                                           | no    |
| `DELETE /api/showcase/highlights/:number/written` | Not written: back in the To do; none, 404: editors                                                                                                                                                            | no    |
| `POST /api/showcase/plans/:release?count=`        | A release's plan suggested (by its group's `planKey`), from its entries → `{headline, highlights, order, folds}`: editors, while the Hub drafts, 5 a minute each                                              | no    |
| `PUT /api/showcase/plans/:release/accepted`       | `{"headline","suggestedAt"}`: the suggestion read used, with this headline: everyone's: editors                                                                                                               | no    |
| `DELETE /api/showcase/plans/:release/suggestion`  | The suggestion dismissed, the plan in use kept: editors                                                                                                                                                       | no    |
| `DELETE /api/showcase/plans/:release`             | The plan dropped, suggested and in use: editors                                                                                                                                                               | no    |
| `POST /api/showcase/drafts/:number`               | `{"hint"?}`: drafts an auto entry again with the editor's hint → `{title, blurb, hint, by}`: editors, while the Hub drafts, 10 a minute each                                                                  | no    |
| `GET /api/showcase/usage`                         | The drafts' calls, tokens and cost, this month and the last, and the backfill (`waiting` and `estimate`, 0 and null while one runs; `last`, `canStart`): owners and editors; `{drafting:false}` without a key | no    |
| `POST /api/showcase/backfill`                     | Sends the older releases' auto entries with no draft in one Batch API batch → 202 `{prs}`; one under way or none waiting, 409; not sent, 502; no key, 503: owners, from the Hub's page                        | no    |

The editors are the planners and the community managers (a dev and a
maintainer read it, and only highlight); the writes need their session,
from the Hub's own page. The answer has `canEdit`,
`todo` (the editors' To do, none for a reader: `{kind: "draft"|"words", pr,
title}`, `{kind: "roadmap", issue, title, status: "dropped"|"shared"}`,
`{kind: "works", pr, title}`, `{kind: "plan", entries}`; [To do](showcase.md#to-do)), `roadmap` (each item's `issue`, `kind`, `title`, `blurb`, `updatedBy`,
`updatedAt`, `status`: `planned`, `in-progress`, or for an editor
`dropped` or `shared`, and `url`; for a reader whose access hides the
issue, `issue` and `url` are `null` and `status` is `planned`; and
`idea`), `inTheWorks` (each item's `pr`, `kind`, `title`, `blurb`,
`updatedBy`, `updatedAt`, `status`: `open`, or for an editor `dropped`,
`url` and `idea`; for a reader whose access hides the PR, `pr` and `url`
are `null`; [In the works](showcase.md#in-the-works)), `next`
(the next release), `releases` and `older`; each group has its `tag`
(`null` for the next), `name`, `url`, `publishedAt`, its `entries` and,
for an editor, `leftOut` (each PR with `why`: `hidden` or `internal`).
Each entry has `id` (`null` for an auto one), `auto`, `kind`
(`breaking`, `new`, `fixed`, `performance` or `other`), `title`, `blurb`,
`held`, `updatedBy` and `updatedAt` (`null` for an auto one), `roadmap`
(the issue whose roadmap words it takes, else `null`), `works` (its PR,
whose In the works words it takes, else `null`), `idea` (the Feature idea
one of its PRs' issues came from, `{id, title, score}`, else `null`; on a
roadmap or In the works item too), `olderPrs`, its
`prs`, as `/api/releases` gives them, and `draft`: for an editor, an auto
entry's drafted `{title, blurb, hint, by}` (`hint` and `by` of a redraft,
else `null`; [Drafted entries](showcase.md#drafted-entries)), else `null`;
and `highlight` (one of its release's highlights, as its plan in use
says). Each group also has `planKey` (its tag, or `next@<the latest
release's tag>`; a release published keeps the plan it had as the next
one), `headline` (its plan in use's, or `null`, also while it names an
entry held since), `highlights` (PR numbers, the most first) and, for an
editor, `plan` (`suggestion`, `suggestedBy`, `suggestedAt`, `accepted`,
`acceptedBy`, `acceptedAt`, `headlineHeld`, or `null`); its entries follow
the plan's order in each section. A plan's entries are named by one of
their PRs. The answer's `drafting` says whether the Hub drafts, for an
editor. A plan of a release not on the page answers 404; one with no
entry, 409; without drafting, 503; a sixth in a minute, 429; a failed
one, 502; using one with no suggestion, or another than `suggestedAt`
names, 409; with no `suggestedAt`, 400; a headline empty or over 120
characters, 400; dropping or dismissing none, 404. A
redraft without drafting (no key) answers 503; of a PR with no auto entry
(written, hidden, internal), 409; of one not merged, 404; an 11th in a
minute, 429; a hint over 200 characters, 400; a failed draft, 502 and the
draft before kept. A held entry of the next release,
and the auto entries of its PRs, are the editors' alone. Another `kind`,
an empty title, one over 120 characters, a blurb over 1000 or no PR
answer 400; a PR not merged, 400 naming it; a PR another entry tells of,
409 with `taken`; an entry `replaces` names that is gone, 409 and nothing
changed; a mark on a PR a written entry tells of, 409. A closed issue
answers 409 to joining the roadmap, one already on it 409 (its words
unchanged: `PUT` changes them), one the Hub doesn't know 404; In the
works, likewise, by PR: a merged or a closed PR 409.

## Priorities

| Request                                | Returns                                                                                                                                                                                                                                                                                                                                                                                                      | Token |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----- |
| `GET /api/priorities`                  | The Focus (as set, its items by name, why it ended), reviews first, the devs' offers, the reviewers (duty, this week's count), the people and their areas, history: planners                                                                                                                                                                                                                                 | read  |
| `POST /api/priorities/preview`         | `{"focus"?,"reviewsFirst"?,"areas"?,"areaEpics"?}` → `{up, limited}`, the order they give: planners                                                                                                                                                                                                                                                                                                          | read  |
| `PUT /api/priorities/focus`            | `{"focus":{…}\|null}`: sets or clears the Focus: planners                                                                                                                                                                                                                                                                                                                                                    | no    |
| `PUT /api/priorities/reviews`          | `{"first":true\|false}`: the PRs to review before new work: planners                                                                                                                                                                                                                                                                                                                                         | no    |
| `GET /api/highlights`                  | Every highlight, newest first, with its issue or PR (`item`: kind, title, url; null once closed): planners                                                                                                                                                                                                                                                                                                   | read  |
| `GET /api/highlights/:number/people`   | The team, each with their roles and whether their access shows the item (`sees`); for [Who sees it](priorities.md#highlights), where it stands in their own queue (`queue`: stage, place of how many, on the My queue card, highlighted for them, reason) or, for a dev, the Area or Team Focus item that brings it to them (`area`); the PR's `author` with its reason, and the item's `priority`: planners | read  |
| `PUT /api/highlights/:number`          | `{"note"?:"…","for"?:[…]}`: highlights an open issue or PR, for everyone (`for` empty) or the people named, each of whom must see it; replaces the whole highlight (no `note`: none): planners                                                                                                                                                                                                               | no    |
| `DELETE /api/highlights/:number`       | Removes a highlight: planners                                                                                                                                                                                                                                                                                                                                                                                | no    |
| `PUT /api/priorities/dev-offers`       | `{"on":true\|false}`: devs offered the open issues of their areas in Up next, to claim: planners                                                                                                                                                                                                                                                                                                             | no    |
| `PUT /api/priorities/reviewers/:login` | `{"reviews":true\|false,"contributors"?:[…],"duty"?:{…}\|null}`: names a reviewer, the contributors they are reviewer of record for (one taken: 409), their [duty](priorities.md#review-duty) (no `duty`: kept), or not: planners                                                                                                                                                                            | no    |
| `PUT /api/priorities/areas/:login`     | `{"labels":[…],"epics"?:[…]}`: someone's areas (none removes them; no `epics`: theirs kept) → `{overlaps}`, and `epicOverlaps` with epics: planners                                                                                                                                                                                                                                                          | no    |

On `PUT /api/priorities/reviewers/:login`, a `contributors` or `duty` left
out keeps theirs, and `"duty":null` clears it; a duty is `{"kind":"most"}`
or `{"kind":"atLeast"|"upTo","count":n}`, n from 1 to 100 (400 otherwise).

A Focus is `{"items":[…],"follow":false,"only":false,"endsAt":"…","untilMilestone":n}`:
up to three items in order, each `{"label":"bug"}`, `{"milestone":4}` or
`{"epic":12}` (their numbers); `only` for Focus only; it ends on `endsAt`
(a time to come) or when milestone `untilMilestone` (an open one) closes,
one of them needed unless `follow` (the oldest open milestone, no items).
An epic is an open epic on the board. Areas are
labels in order, and `epics`, numbers in order: an epic new to them is an
open epic on the board (the error names the ones that aren't); one of
theirs that has closed since may stay until removed; `overlaps` (`[{label, owner}]`) names the labels someone
else's areas have too: a warning, not refused. The preview without `focus`
uses the Focus in force, with `null` none.

How the order is worked out: [Priorities](priorities.md).

## Nicknames and custom roles

| Request                                | Returns                                                                                                                                                                            | Token |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| `GET /api/profiles`                    | `{people: [{login, nickname, customRole: {text, icon}\|null}]}`, everyone with a nickname or a custom role (login in lower case): anyone signed in                                 | read  |
| `PUT /api/profiles/:login/nickname`    | `{"nickname":"…"\|null}`: sets or clears (null or empty) a nickname, 32 characters at most; 409 when it is someone else's login or nickname (`@` ignored): themselves, or planners | no    |
| `PUT /api/profiles/:login/custom-role` | `{"customRole":{"text","icon"}\|null}`: sets or clears a custom role, 24 characters at most, `icon` one of the picker's (`src/domain/people.ts` `BADGE_ICONS`): planners           | no    |

What they are for: [Access](access.md#nicknames-and-custom-roles).

## Access

| Request                            | Returns                                                                                                                     | Token |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ----- |
| `GET /api/access`                  | The sign-in teams, the roles and their rules, the people, the labels, history, the writes to GitHub: planners               | no    |
| `PUT /api/access/roles/:role`      | `{"rule":{…}\|null}`: a role's rule (`maintainer`, `dev`, `qa`, `community`, `contributor`); null removes it: planners      | no    |
| `PUT /api/access/people/:login`    | `{"exceptions":{…}\|null}`: someone's exceptions to their roles' rule; null removes them: planners                          | no    |
| `GET /api/access/org-teams`        | The organisation's teams (`slug`, `name`), to add one: planners                                                             | no    |
| `PUT /api/access/teams/:team`      | `{"role":"qa"}`: adds a sign-in team (its slug), or changes its role (one of the fixed roles): planners                     | no    |
| `DELETE /api/access/teams/:team`   | Removes a sign-in team: planners                                                                                            | no    |
| `PUT /api/access/logins/:login`    | `{"role":"contributor"}`: lets someone sign in by their login, or changes their role: planners                              | no    |
| `DELETE /api/access/logins/:login` | Takes someone off the sign-in logins: planners                                                                              | no    |
| `PUT /api/me/owner/planner`        | `{"on":false}`: an owner turns their own planner role off or on ([Access](access.md#owners)): owners                        | no    |
| `DELETE /api/me/grant`             | Stops the Hub commenting as you: forgotten, and its token revoked ([writes](writes.md#as-the-person))                       | no    |
| `POST /auth/grant`                 | `{url}`: GitHub's authorize page, to let the Hub comment as you; the page's own request ([writes](writes.md#as-the-person)) | no    |

A rule is `{"prs":{"level","labels"},"issues":{"level","labels"},"qa":level}`,
each level `all`, `focus`, `areas`, `mine` or `none` for PRs and issues
([Rules](access.md#rules)), `all`, `mine` or `none` for QA. Exceptions are the same with every
part optional: a level left out (or null) keeps their roles', labels add to
theirs; exceptions that change nothing remove theirs. A role is one of
`planner`, `maintainer`, `dev`, `qa`, `community`, `contributor`; another answers 400, and
so does a rule for `planner`, as a planner sees everything. A team the organisation doesn't have (or a secret one)
answers 404 to `PUT /api/access/teams`. `GET
/api/access/org-teams` and that `PUT` answer 502 when GitHub can't list the
teams, and 503 when the Hub has no GitHub access. `PUT
/api/access/logins/:login` (planners) looks a login not yet listed up on
GitHub: 404 when GitHub has no such user (or it is an organisation or a
bot), 502 when GitHub can't answer, 503 without GitHub access; a login
already listed changes its role without asking GitHub. Who sees what:
[Access](access.md).

## Reporter

| Request                              | Returns                                          | Token   |
| ------------------------------------ | ------------------------------------------------ | ------- |
| `GET /api/work/repo`                 | The repository a reporter may report a clone of  | report  |
| `PUT /api/work/report`               | A reporter's tasks for one PC                    | report  |
| `GET /api/work/act`                  | The Act now count, and ids to notify of          | report  |
| `GET /api/work/briefing?machine=`    | Where each task of that PC stands, in lines      | report  |
| `PUT /api/work/collisions/seen`      | Marks a collision of yours seen (`{ key }`)      | session |
| `GET /api/agents/lanes?days=`        | The Agents page's lanes, over 1, 7 or 14 days    | session |
| `POST /api/work/machines/forget`     | Forgets an offline PC, its tasks and its lane    | session |
| `GET /api/work/links`                | Your own sessions' Remote Control links          | session |
| `PUT /api/work/asks`                 | A PC's asks; the answers given to them           | report  |
| `GET /api/work/asks`                 | What your own sessions wait on                   | session |
| `POST /api/work/asks/:id/answer`     | Answers one of them                              | session |
| `GET /api/work/starts`               | Your PCs asking for tasks, and your requests     | session |
| `POST /api/work/starts`              | Asks one of your PCs to start a task on an issue | session |
| `GET /api/work/starts/next?machine=` | What waits for that PC                           | report  |
| `PUT /api/work/starts/:id`           | That PC's answer to one                          | report  |

What a reporter sends: [the agent task reporter](reporter.md).

`GET /api/work/links` answers `{ links: [{ machine, session, url }] }`: the
signed-in person's own Claude sessions connected to Remote Control, `session`
their short id as the widgets give it, `url` where they open at claude.ai
([Open this session](reporter.md#open-this-session)). Nobody else's, ever;
no-store.

`POST /api/work/machines/forget` takes `{ machine, login? }` from the Hub's
page (same origin): the PC goes at once with its tasks and its Agents lane,
as one silent for two weeks does ([Offline
reporters](reporter.md#offline-reporters)). Your own PC, or with `login`
anyone's for a maintainer or a planner (403 otherwise); 204, 409 while the
PC still reports (offline only after 20 minutes: a report token is its
person's, so a PC still reporting would come back), 404 for a PC the Hub
doesn't hold. `GET /api/agents/lanes` answers with `forgetsAll`, whether the
reader may forget anyone's, and `offlineMs`.

`PUT /api/work/asks` takes `{ machine, asks }`, every ask the PC's sessions
wait on (none clears them; at most 20), and answers `{ answers: [{ id,
behavior, message?, answers? }] }`, those given to them on the Hub. An ask
is `{ id, session, place, tool, detail, at }`: `id` 32 hex digits,
`session` the short id, `detail` one of `{ kind: 'command', command,
description?, extra?, cut? }`, `{ kind: 'file', path, change?, cut? }`,
`{ kind: 'url', url, cut? }`, `{ kind: 'input', text, cut? }` or `{ kind:
'questions', questions: [{ question, header?, options: [{ label,
description? }] }] }`; control and Unicode format (`\p{Cf}`) characters are
refused (a command, a change and a question may hold line breaks and
tabs). An ask refused is left out alone and counted in the answer's
`refused`; 20 a pass at most, and a 429 for a person's eleventh PC with
asks. A pass can't change an ask the Hub already holds.
`GET /api/work/asks` answers `{ asks }`, the reader's own with their PC and
`answered` (`allow`, `deny` or null). `POST /api/work/asks/:id/answer` takes
`{ behavior: 'allow' | 'deny', message?, answers? }` from the Hub's page
(same origin): a note only with a denial (its control and format
characters made spaces), a question's `answers` naming one of its options
for each question, an allow refused for what was cut short;
204, 404 when it's not waiting (answered on the PC, gone, someone else's),
409 when already answered. Held in memory only
([Answer Claude from the Hub](reporter.md#answer-claude-from-the-hub)).

`POST /api/work/starts` takes `{ number, machine }` from the Hub's page (same
origin): an open issue on the board, not an epic, assigned to you or claimed
by you, or one Claim would give you; the PC one whose tray asked in the last
30 seconds (409 otherwise); 202 with the request `{ id, number, title, url,
name, kind, machine, state: 'asked', at }`, the same one when it already
waits; 429 past five waiting. `GET /api/work/starts` answers `{ pcs,
reviewPcs, starts }`, your PCs asking now, those of them that take reviews
(none without `writes.claims`, nor for anyone but a dev or a maintainer) and your requests, the latest first, each
with its `state` (`asked`, `started`, `refused`, `failed`), `what`
(`review` for a PR's review), `error`, `agent` (the session's short id) and
`claim` (why the Hub couldn't claim it).
`GET /api/work/starts/next?machine=&can=review` answers `{ starts: [{ id,
number, title, url, name, kind, what? }] }` and makes the PC offered;
`can=review` offers it reviews too, and only then are reviews in its list.
`PUT /api/work/starts/:id` takes `{ machine, state, error?, agent?, opened? }` once
(404 otherwise; `opened`, where a started session shows: `terminal`,
`background` or `desktop`, [where it shows](reporter.md#where-a-started-session-shows)).
`state: "opened"` (with `opened: "desktop"` only; 400 otherwise) says Claude
Desktop opened with its prompt unsent: nothing is claimed, the request is
offered no more and waits a fresh hour, and then takes `started`, `failed`
or `opened` again (never `refused`). With `started` the Hub claims the issue for the token's
person by Claim's rule ([Start work from the Hub](reporter.md#start-work-from-the-hub)),
or a review's PR by Claim the review's ([Review on my PC](reporter.md#review-on-my-pc)).

`PUT /api/work/collisions/seen` takes a `collision` item's `key` from your
own work, from the Hub's page (a session, same origin): it keeps what the
task's collisions hold then (whom, the issues, PRs and files), and the item stays In flight until it grows
([collisions](reporter.md#collisions)); 404 for a key that isn't one of
yours now.

`GET /api/agents/lanes?days=1|7|14` is the [Agents page](dashboard.md#agents)
(1 when left out, 400 for another): `{ since, now, days, team, people:
[{ login, lanes: [{ machine, segments: [{ from, until, state, places }],
prs: [{ number, title, kind, at }], lastAt, live, current, totals }] }] }`.
`state` is `working`, `waiting`, `idle` or `none`; `segments` are at most
1,000, each slot the most urgent state of its time; `places` are `{ name,
branch, state, sessions }` (name `""` for the main checkout, 8 at most);
`kind` is `opened` or `merged`; `live` means the PC reported in the last 5
minutes, its last segment then ending now; `current` is its state at its
last report, `off` when not live; `totals` its milliseconds in each state
over the span. `team` is true for devs, maintainers and planners, who get
everyone's PCs; anyone else gets their own ([lanes](reporter.md#lanes)).

`GET /api/work/act` is the desktop app's tray ([desktop](desktop.md)): `act`
(the Act now count, the sidebar badge's) and `notices`, for each item in
Act now that the person's push reasons announce (Settings ›
Notifications; their waiting sessions left out, the app sees them itself),
`{ id, reason }`: `id` an opaque hash that changes when the item comes back,
`reason` the push reason (`ci-failed`, `changes-asked`, `conflict`,
`to-test`, `qa-failed`, `decision`, `collision`). No title, number or link: here a report token reads the
count and nothing else of the person's work (`src/work/act.ts`); the briefing
below gives numbers, and a waiting start (`GET /api/work/starts/next`) the
number, title and link of what the person asked to start.

`GET /api/work/briefing?machine=<PC>` is the desktop app's Claude hook
([the briefing](reporter.md#briefing)): `{ at, tasks: [{ name, lines }] }`,
each of the person's tasks on that PC with up to 10 lines such as
`PR #43: Fix the failing checks`: a PR's or an issue's number and the next
step of their work item on it, from what their access lets them see
(`src/work/briefing.ts`). Never a title or any other text from GitHub: the
lines go into Claude's context.

## Websocket

The websocket only accepts the Hub's own origin. The client sends
`{"type":"subscribe","widgets":["decisions","me"]}`; the server answers with
`{"type":"widget","id":"decisions","data":<model>}` for each, then again
whenever a model changes (after a webhook, a refresh or the reconcile, in a
150 ms debounce), through Redis channel `widget:<id>`.

The session is checked again every 30 seconds while the websocket is open.
Once it no longer holds (signed out, expired, or off the team), the server
closes the websocket with code 4401, and the page goes to the sign-in page.
It closes the same way while GitHub can't confirm membership for long
([sign-in](github-app.md#sign-in)); the page then stays offline and reconnects once
GitHub answers.
