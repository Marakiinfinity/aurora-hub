<div align="center">

<img src="web/public/icons/favicon.svg" width="72" alt="">

# Aurora Hub

**A live dashboard of the Aurora Viewer team's GitHub work.**

[![Licence: GPL-3.0-or-later](https://img.shields.io/badge/licence-GPL--3.0--or--later-blue)](LICENSE)
[![Image: amd64 | arm64](https://img.shields.io/badge/image-amd64%20%7C%20arm64-informational)](docs/maintaining.md#releases)

</div>

![Pulse, with fixture data](docs/images/dashboard.png)

Aurora Hub puts the team's open PRs and their reviews, the merge queue, CI
and builds, the project board, milestones and the Viewer's tasks on one
self-hosted page that updates as things happen.

It reads GitHub: webhooks keep it current, and a GraphQL reconcile every
10 minutes catches anything missed, on the GitHub App's own quota (or a
read-only token's, without an App: [GitHub App](docs/github-app.md)). It
writes only the few things [docs/writes.md](docs/writes.md) lists, each
switched on by whoever runs it (for now, a claim made the claimer's
assignment and their issue In progress on the board, with their "I'm taking
this one." first, as them, when GitHub asks for it and they allowed it; a
quiet claim released after 14 days; and from an issue's panel, a comment
as its writer, and a planner's or maintainer's close or reopen).

## Features

- **A sidebar for your role**: Me, Team and Project, offering the pages a
  dev, a QA, a contributor or a planner uses; the cards have pages of
  their own (`/board`, `/builds`…). The Hub opens on your role's home
  (Today, the QA page, Contribute), or a Start page of your choice. With
  several roles, a role selector shows one role's pages and work at a
  time (a planner's apart from a dev's), or All, each role's button
  counting what waits on you there. An icon rail on a narrower
  screen, a tab bar on a phone
  ([the dashboard](docs/dashboard.md#pages-and-the-sidebar)).
- **Pulse**: how the project is doing at a glance, in tiles, each opening
  the page behind it: your counts, `main` and the builds, the latest
  release, the pull requests by lane, the merge queue, the board, the next
  milestone, contributors, crashes this week and the latest
  ([the dashboard](docs/dashboard.md#pulse)).
- **My machines**: your PCs that run a reporter, opt-in: each one's tasks
  and Claude sessions, waiting ones first, its reporter's version and last
  report; a session connected to Remote Control opens at claude.ai from
  there and Today, and a waiting one from the tray or its notification;
  what a session waits on (a permission, Claude's question) can be
  answered from there and Today, from a PC where you ticked it; and an
  issue of yours starts on one of them, confirmed there: the task made,
  Claude started on it in a terminal window, Claude Desktop or the
  background (the PC's choice); a PR's review too, in its own
  worktree, claimed for you once started, Claude waiting for your word
  before posting ([the dashboard](docs/dashboard.md#my-machines)).
- **Agents**: a lane per PC running a reporter, its Claude sessions
  working, waiting and idle over a day, a week or two, with the PRs opened
  and merged on it: the team's for the team, a contributor's own
  ([the dashboard](docs/dashboard.md#agents)).
- **Every PR, sorted**: ready to merge, waiting on its author, ready for
  review, needing a decision, or from an outside contributor. Any row opens
  a side panel with its checks and its last review, and each PR has its own
  page to share.
- **Search everything** (Ctrl+K): PRs, issues, milestones, the Viewer's tasks
  and the pages, by number or words, narrowed with GitHub-style filters
  (`author:me label:render -is:draft`) that the box suggests as you type,
  and its actions (Settings, the theme, sign out…); the keyboard besides:
  `j`/`k` along the rows, Enter, `o` for GitHub, `g t`/`g s`/`g b`
  ([the dashboard](docs/dashboard.md#search-and-pages)).
- **The merge queue, live**: each PR's stage, with timers for its time in
  the queue and its merge group's CI.
- **Today**: your work in five stages (Act now, Up next, In
  flight, Waiting on others, Parked), one engine for every personal view,
  ordered by board Priority, the Team Focus (up to three labels,
  milestones or epics, time-boxed), your assigned labels and epics, and time
  waiting; Team Focus only keeps only what matches it ([Priorities](docs/priorities.md)). Pulse's You tile sums it up.
- **Builds**: `main`'s CI, merge-queue runs, nightly and stable releases, and
  the self-hosted runners with their queues.
- **Reviews**: a reviewer's review queue, as the Aurora Viewer's
  `review-queue.ps1` orders it (re-reviews, crashes, fixes, the rest, the
  ones they claimed first), what waits on them to merge or decide, and the
  claims gone stale ([the dashboard](docs/dashboard.md#reviews)).
- **My PRs**: a dev's own pull requests by whose move it is, as Contribute
  explains a contributor's, each with its CI and who claimed its review;
  and, folded, the ones merged in the last 30 days, by whom, with the
  builds that carry them ([the dashboard](docs/dashboard.md#my-prs)).
- **Releases**: what each stable release brought, the newest first, and
  what has merged since the latest: each PR, when it merged, who made it
  and who merged it ([the dashboard](docs/dashboard.md#releases)).
- **Showcase**: what is coming in the next release and what each one
  brought, in words a user reads, in the sections of the Viewer's release
  notes: every merged PR starts as an auto entry (its title and its "What
  it is for"), with a shorter title and blurb drafted for its editors to
  accept, one by one or a release's at once (the older releases in one batch at an owner's click, what it all
  costs in Settings), and each release planned on a click (a headline, its highlights,
  an order, folds); the community managers edit them, fold a
  project's PRs into one, leave the internal ones out, hold a security fix
  back until it is released, and copy a release as a Markdown changelog
  with its authors credited; a roadmap of the issues they pick, planned,
  not promised, whose words move to their release once a PR for them
  merges, and the open PRs they pick, In the works, whose words become
  their entry once merged; a Feature idea linked where an issue came from
  one; a planner, a dev or a maintainer highlights an entry or a
  roadmap item manually, with a note, for them to write about, until one
  marks it written; a To do on top of their page lists
  what waits on them (those highlights first, drafts to accept, entries
  with no words, roadmap items to settle, a release to plan), counted in
  their sidebar; everyone signed in reads it, with the
  blurbs or titles only ([Showcase](docs/showcase.md)).
- **Ideas**: the team proposes feature ideas (their agents too) and votes
  them up or down; one a planner approves, named on it, gets its
  Feature issue opened on GitHub, with its area labels, as the Aurora
  Viewer's issue rules want, and is followed through its PRs to the merge
  ([Ideas](docs/ideas.md)).
- **The board, milestones, epics and the Viewer's tasks** (its It's a Plan
  project, AV, which replaced its `TASKS.md`), the board and the tasks
  searchable. Epics are landmarks, not work: each shows how many
  of its sub-issues are closed and open.
- **Crashes**: the viewer's crash reports grouped by the signature the crash
  triage wrote, each under its lowest-numbered open report, with how many
  came, how many this week, versions and systems; and the reports the triage
  hasn't reached ([the dashboard](docs/dashboard.md)).
- **Today** at `/today`: only what needs you now, in the order the planners
  set (Priority, then the Team Focus and your assigned labels and epics,
  within Team Focus only): your sessions and PRs waiting on
  you, your reviews, the issues waiting for your test as a QA, your fixes
  that failed the QA's test, a
  maintainer's decisions and merges, the issues you are working on, urgent
  or stalled ones flagged; the next action on top, and beside them what you
  did today, your PRs through the pipeline, your machines and `main`
  ([the dashboard](docs/dashboard.md#today)).
- **A page for each person, epic and milestone**: someone's PRs and where
  each stands, their reviews, issues and agents; an epic's or a milestone's
  issues by board column, with the PRs closing them; on an epic's page a
  dev, a maintainer or a contributor claims a sub-issue nobody holds
  ([the dashboard](docs/dashboard.md#people-epics-and-milestones)).
- **The Test bench** at `/qa`: a QA's issues ready to test, each with the
  PR that fixes it and the nightly and release that carry it (by time), those
  not in a build yet and those coming, the latest nightly to download and the
  crashes since. **A test** of each: the fix PR's How to test steps as a
  checklist (passed, failed, blocked or skipped, with a note), or, when the
  PR gives none, steps the Hub drafts from the issue and the diff at the QA's
  ask (with a Claude API key; kept in the Hub, said to be its own); the build
  and the environment, saved as the tester goes and picked up on another device,
  then **the report**, Pass or Fail, drafted from the checklist and posted as
  the tester: Pass puts the issue in the planners' closing queue, Fail
  sends it back to Todo; issues
  closed at release and still waiting for their test included;
  and the team's tab, the issues given to each QA, those with
  none named or missing the label flagged, and how many each has done
  ([the dashboard](docs/dashboard.md#qa)); a planner names an issue's QA
  there or from its panel, set on the board's QA field and labelled
  `qa-assigned` on GitHub ([writes](docs/writes.md#a-planners-qa)).
- **The Control room** at `/plan`, the planners' home: seven cards (where
  the time goes, review wait, QA queue, bugs in vs out, crash health, what
  the next release would ship, the QAs' Passes to close), the project manager's items with filters
  by what each waits on and the Hub's own moves (offer, withdraw, release),
  the Triage inbox with GitHub's links and offers, the steering pages
  (the Team page, Offers), the team's load by Devs, QA and
  Contributors, and View as: someone's home as they see it, read only
  ([the dashboard](docs/dashboard.md#control-room)).
- **The closing queue** at `/plan/closing`, the planners': a QA's Pass
  closes nothing; a planner accepts it (the issue closed, Done on the
  board) or sends it back, why posted as them, to test again or to the dev
  ([the dashboard](docs/dashboard.md#the-closing-queue),
  [writes](docs/writes.md#the-closing-queue)).
- **Contribute** at `/contribute`: the issues the planners offer a
  contributor to take (their picks, then the Todo issues carrying one of
  their assigned labels), in their queue's order. A claim makes an issue theirs in
  the Hub (in their Today, offered to no one else), and on GitHub with
  `writes.claims` on (In progress on the board with `writes.status`),
  until they or a planner let it go, or it is quiet for 14 days; their own issues with the PRs closing them or referring to them
  (`Refs #n`). Their open PRs,
  grouped by whose move it is, each in a plain sentence with a progress
  track, the description shown only when incomplete, their review slots and
  a first-time guide. The planners offer issues there
  ([the dashboard](docs/dashboard.md#contribute)).
- **The Team page** at `/plan/team`, the planners': one roster of everyone
  who may sign in, from the sign-in teams (each giving one of six roles:
  Planner, Maintainer, Dev, QA, Community, Contributor), the people let in by their
  GitHub login (contributors), and the config's owners, grouped by role; a
  row opens a sheet for that person's nickname (shown in place of their
  login across the Hub; they can set their own in Settings), access,
  assigned labels and epics, reviews and custom role (a title and an icon
  shown beside their roles). Its People tab opens on the Highlighted tile and the Priorities (the
  Team Focus, Reviews first, Suggest open issues); tabs for access (each role's level
  for PRs, issues and QA work: all, their own (for PRs and issues also with
  their labels, or their labels and the Team Focus) or none, plus labels;
  the server leaves out the rest everywhere), sign-in, and the history
  ([Access](docs/access.md), [Priorities](docs/priorities.md)).
- **What changed since your last visit**: a dot on each PR that is new or
  moved, named with what happened (CI red, reviewed, queued…), and a list of them with what was merged
  ([the dashboard](docs/dashboard.md#since-your-last-visit)).
- **One filter bar on the list pages** (Pull requests, People, Builds, Board, Tasks): its search, views and sort kept in
  the address to share, and views saved by name; `author:me label:render
  -is:draft lane:review` narrows the PRs on Pull requests, People and
  Builds ([the dashboard](docs/dashboard.md#the-filter-bar)).
- **Pull requests** at `/pulls`: each open PR once, in its lane from
  waiting on its author to the merge queue, the slow and stuck ones
  flagged, with views (stuck, contributors', needing a decision, yours), a
  sort (lane, time in lane, Priority, last update), a decision's notes under
  its row, and the outside contributors' runs, descriptions and review
  slots. It replaces Ship (`/ship` leads there) and the five PR cards
  ([the dashboard](docs/dashboard.md#pull-requests)).
- **Who works on what**: open PRs, In progress issues and, opt-in, each
  person's agent tasks and Claude Code sessions ([the reporter](docs/reporter.md)).
- **Notifications**: a Web Push when something enters your Act now for the
  reasons you pick: a Claude session waiting for you, red CI, changes asked,
  a conflict, an issue to test, your fix failing the QA's test, a decision as
  a maintainer, a task of yours running into someone else's work
  ([the reporter](docs/reporter.md#notifications)).
- **A tray app for Windows, macOS and Linux** that reports those tasks,
  tells you on your PC when a Claude session waits for you, browser closed
  or not, shows your Act now count, and tells you when something enters it
  for a reason you picked ([the desktop app](docs/desktop.md)).
- **Notifications and feeds**: Discord messages, an iCalendar feed and Web
  Push.
- **An API for scripts**, with personal tokens ([API](docs/api.md)).
- **Installs as an app**, with dark and light themes.

Bots' PRs and issues appear nowhere.

## Widgets

Each card and page is drawn from a widget: a model computed on the server
(`src/widgets/model.ts`) and pushed whole over the websocket; the browser
only draws it. `decisions`, `queue`, `waiting`, `review` and `outside` no
longer have a card (Pull requests shows those PRs, with the decisions'
notes and the outside contributors' slots) and are still served over the
API. The rules for each are in [the dashboard](docs/dashboard.md).

| ID           | Shows                                                                                     |
| ------------ | ----------------------------------------------------------------------------------------- |
| `decisions`  | Reviews with a ⚠️ or ❌ verdict, and what they leave to a human                           |
| `mergequeue` | The merge queue and auto-merge requests, with live timers                                 |
| `queue`      | ✅ PRs ready to merge                                                                     |
| `waiting`    | PRs waiting on their author: draft, CI failed, changes asked                              |
| `review`     | PRs waiting for a review                                                                  |
| `outside`    | Outside contributors' PRs: runs to approve, descriptions, review slots                    |
| `me`         | My queue: a summary of your work (counts by stage): Pulse's You tile                      |
| `builds`     | `main`'s CI, merge-queue runs, merged since the nightly, releases, runners                |
| `board`      | Open issues per Status of the project board                                               |
| `milestones` | Open milestones, and those closed in the last 30 days                                     |
| `epics`      | Open epics, with their sub-issues closed, open and in progress                            |
| `crashes`    | Crash reports by the triage's signature, and those waiting for it                         |
| `tasks`      | The Viewer's tasks (It's a Plan) per section and state, and Priority's                    |
| `activity`   | The last 50 merges, new issues and releases                                               |
| `work`       | Who works on what: agent tasks, their PRs, In progress issues (no epic)                   |
| `pulls`      | Pull requests: each open PR in its lane, slow and stuck, its Priority                     |
| `today`      | Today: your work by stage, and what you did lately (yours: built for each signed-in user) |

## Deploy

One VM runs three containers (`hub`, `postgres`, `redis`) behind a reverse
proxy for HTTPS:

```bash
cp .env.example .env                       # PUBLIC_URL, GITHUB_APP_ID, GITHUB_CLIENT_ID
cp hub.config.example.yaml hub.config.yaml # repo, sign-in teams, bots, rules
scripts/init-secrets.sh                    # then fill in GitHub's values in secrets/
docker compose up -d --build
```

- [Deploying](docs/deploy.md): the VM, secrets, Nginx Proxy Manager,
  Discord, Nextcloud, updates and backups.
- [GitHub App](docs/github-app.md): registering the App, or running with a
  read-only token instead.
- Version tags publish an image to `ghcr.io/marakiinfinity/aurora-hub` for
  amd64 and arm64 ([Releases](docs/maintaining.md#releases),
  [the image](docs/maintaining.md#the-image)).

## API

Scripts, tools and agents read the Hub with a personal token (Settings, the
gear at the top right; it expires when you choose) instead of spending GitHub
quota. An agent reads its owner's Today with `GET /api/v1/today`, in JSON
or Markdown, each item with its next step (`/api/v1/openapi.json` describes
it) and is told when it changes (`/api/v1/today/events`), or takes the Hub
as an MCP server at `/mcp`, with read-only tools for Today, issues, PRs,
search, the issues offered to them, the team's ideas, the Test bench, the
releases and the board, one that
proposes a feature idea for the team to vote on, and two that draft a
comment, a close, a reopen or a QA report for its person to read and post
from the Hub (nothing reaches GitHub until they do), answered as Markdown, and
prompts that start a work session, pick what to take next, say where a PR
stands or draft a feature idea. An MCP client signs in
through the browser, with no token to paste
(`claude mcp add --transport http aurora-hub https://hub.example.org/mcp`,
or a custom connector in claude.ai):

```bash
curl -H "Authorization: Bearer hub_…" https://hub.example.org/api/prs
```

The requests, the two kinds of token and the websocket: [API](docs/api.md).

## Develop

The web app's type, spacing and surfaces come from a few tokens:
[Design tokens](docs/design.md).

Only Docker is needed: `scripts/npm.sh` runs npm in a `node:26` container
(and mounts the host's `pwsh`, when there is one, for the parity tests).

```bash
scripts/npm.sh ci
scripts/npm.sh test
scripts/npm.sh run lint
scripts/npm.sh run typecheck
scripts/npm.sh run db:generate   # after changing src/db/schema.ts
scripts/npm.sh run build         # web app in dist/web, then the bundled server in dist/
```

The UI smoke test (Playwright) runs against `test/e2e/serve.ts`, which
serves fixture data and needs no GitHub:

```bash
scripts/npm.sh run build:web
NODE_IMAGE=mcr.microsoft.com/playwright:v1.65.1-noble scripts/npm.sh run test:e2e
```

`scripts/npm.sh run web:dev` serves the web app with hot reload on :5173 and
sends the rest to a hub on :8080 (`HUB_URL` to change it).

Each task gets a worktree of its own, next to the checkout, so several can
go on at once (`end-task.sh` also needs `gh`, signed in, and `jq`):

```bash
scripts/new-task.sh fix merge-queue-timer   # ../aurora-hub-work/merge-queue-timer, branch fix/merge-queue-timer
scripts/end-task.sh --list                  # every task, and which can end
scripts/end-task.sh merge-queue-timer       # once its pull request is merged
```

### Layout

| Path              | What                                                                                                                                                |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/access/`     | Who sees what: the roles' and people's rules, and the snapshot as a rule scopes it                                                                  |
| `src/auth/`       | GitHub sign-in, the teams gate and their roles, sessions, personal API tokens                                                                       |
| `src/calendar/`   | The iCalendar feed (`/calendar/<token>.ics`)                                                                                                        |
| `src/contribute/` | The planners' offers of issues to take, and the contributors' claims of them (the rule itself: `src/domain/contribute.ts`)                          |
| `src/config/`     | `hub.config.yaml` and environment loading                                                                                                           |
| `src/db/`         | Drizzle schema and client; migrations in `drizzle/`                                                                                                 |
| `src/domain/`     | Pure rules: PR classification, description check, crash reports, review slots (ports of the viewer's scripts), queue order, the PR pipeline's lanes |
| `src/github/`     | GitHub client (App token, or replay), the GraphQL queries, and the write path (`writes.ts`, `write-queue.ts`: [writes](docs/writes.md))             |
| `src/http/`       | Server, read API and websocket, the built web app                                                                                                   |
| `src/ideas/`      | The team's feature ideas and their votes; an approved one's issue (the rules: `src/domain/ideas.ts`)                                                |
| `src/jobs/`       | `npm run backfill`: fills the database from GitHub, or from recorded responses                                                                      |
| `src/notify/`     | Chat notification rules (pure), Discord/Slack payloads, sending                                                                                     |
| `src/priorities/` | The Focus, reviews first and each person's areas, and their history (the order itself: `src/domain/priorities.ts`)                                  |
| `src/push/`       | Web Push: the VAPID key, subscriptions, the reasons each person picks, the Act now pushes                                                           |
| `src/state/`      | Rebuilds each PR's rule input from the tables, stores `pr_state`                                                                                    |
| `src/sync/`       | Backfill and the history, refreshes, 10-minute reconcile, redelivery; `repo-*`: issues and the board, milestones, releases, main's CI               |
| `src/webhooks/`   | Signature check, intake route, payload handlers                                                                                                     |
| `src/widgets/`    | Widget view models (pure), their snapshot of the database, push; `my-work.ts`: a person's work, the one engine of the personal views                |
| `src/work/`       | The reporters' endpoints and what a report holds                                                                                                    |
| `src/worker/`     | The webhook queue worker                                                                                                                            |
| `src/paths.ts`    | The folders read at run time (migrations, GraphQL documents, the web app), from one root                                                            |
| `desktop/`        | The tray app (Rust, Tauri): the reporter, its Claude Code hook and notifications ([Desktop](docs/desktop.md))                                       |
| `web/`            | The web app: React, Vite and TanStack Query; draws the models. `web/public/`: manifest, icons, service worker, theme script                         |
| `test/e2e/`       | Playwright smoke test of the UI, and its fixture server                                                                                             |
| `test/parity/`    | Runs the real `prs.ps1`, `pr-description.ps1`, `crash-triage.ps1` and `pr-slots.ps1` on their ports' fixtures                                       |

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md); AI agents also read
[AGENTS.md](AGENTS.md). This repository's own work is followed in the
maintainers' plan (AGENTS.md, "The Plan"), into which the retired
`TASKS.md` was imported on 2026-12-16 (the Tasks card reads the Viewer's
tasks from its own It's a Plan project, `plan` in `hub.config.yaml`). Security problems go to
[SECURITY.md](SECURITY.md), never a public issue. Reviewing a pull request:
[Reviewing](docs/reviewing.md). Repository settings:
[Maintaining](docs/maintaining.md).

## Licence

Copyright (C) 2026 the Aurora Hub contributors.

Aurora Hub is free software: you can redistribute it and/or modify it under
the terms of the GNU General Public License as published by the Free
Software Foundation, either version 3 of the License, or (at your option)
any later version. It is distributed in the hope that it will be useful, but
WITHOUT ANY WARRANTY; see [LICENSE](LICENSE) for details.
