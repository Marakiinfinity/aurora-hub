# Aurora Hub

A self-hosted, real-time dashboard of the Aurora Viewer team's GitHub work:
PRs and their review state, the merge queue, CI and builds, the project
board, milestones and `TASKS.md`. Read-only toward GitHub; state comes from
webhooks, with a GraphQL reconcile on the GitHub App's own quota (or a
read-only token's, without an App: `docs/github-app.md`).

## Status

| Step | What                                                       | State |
| ---- | ---------------------------------------------------------- | ----- |
| 1    | Skeleton: compose, `/healthz`, migrations, config, CI      | done  |
| 2    | Webhook intake: signature, dedupe, queue, PR event storage | done  |
| 3    | PR rules (`src/domain/pr-state.ts`), parity with `prs.ps1` | done  |
| 4    | Backfill and reconcile                                     | done  |
| 5    | Sign-in (OAuth, `Devs` team gate)                          | done  |
| 6    | MVP widgets and websocket push                             | done  |
| 7    | Phase 2 widgets, calendar feed, Discord notifications      | done  |
| 8    | PWA, personal API tokens, themes                           | done  |

## Develop

Only Docker is needed on a dev PC: `scripts/npm.sh` runs npm in a
`node:26` container (and mounts the host's `pwsh`, when there is one, for
the parity test).

```bash
scripts/npm.sh ci
scripts/npm.sh test
scripts/npm.sh run lint
scripts/npm.sh run typecheck
scripts/npm.sh run db:generate   # after changing src/db/schema.ts
scripts/npm.sh run build         # web app in dist/web, then the bundled server in dist/ (scripts/bundle.mjs)
```

The UI smoke test (Playwright) runs in its own image, against
`test/e2e/serve.ts` (fixture data, no GitHub):

```bash
scripts/npm.sh run build:web
docker run --rm -u "$(id -u):$(id -g)" -e HOME=/tmp -v "$PWD:/work" -w /work --ipc=host \
  mcr.microsoft.com/playwright:v1.65.1-noble npx playwright test
```

`scripts/npm.sh run web:dev` serves the web app with hot reload on :5173 and
sends the rest to a hub on :8080 (`HUB_URL` to change it).

## Layout

| Path              | What                                                                                                                            |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `src/domain/`     | Pure rules: PR classification (port of `prs.ps1`), CI rollup, `TASKS.md` summary                                                |
| `src/webhooks/`   | Signature check, intake route, payload handlers                                                                                 |
| `src/worker/`     | The webhook queue worker                                                                                                        |
| `src/github/`     | GitHub client (App token, or replay) and the GraphQL queries                                                                    |
| `src/auth/`       | GitHub sign-in, the team gate, sessions, personal API tokens                                                                    |
| `src/widgets/`    | Widget view models (pure), their snapshot of the database, push                                                                 |
| `src/calendar/`   | The iCalendar feed (`/calendar/<token>.ics`)                                                                                    |
| `src/notify/`     | Chat notification rules (pure), Discord/Slack payloads, sending                                                                 |
| `src/http/`       | Server, read API and websocket, the built web app                                                                               |
| `web/`            | The web app: React, Vite and TanStack Query; draws the models. `web/public/`: manifest, icons, service worker, theme script     |
| `src/sync/`       | Backfill, refreshes, 10-minute reconcile, redelivery; `repo-*`: issues and the board, milestones, releases, main's CI, TASKS.md |
| `src/state/`      | Rebuilds each PR's rule input from the tables, stores `pr_state`                                                                |
| `src/db/`         | Drizzle schema and client; migrations in `drizzle/`                                                                             |
| `src/priorities/` | Queue profiles, the team focus and each person's pick, and their history (the order itself: `src/domain/priorities.ts`)         |
| `src/paths.ts`    | The folders read at run time (migrations, GraphQL documents, the web app), from one root                                        |
| `src/config/`     | `hub.config.yaml` and environment loading                                                                                       |
| `test/parity/`    | Runs the real `prs.ps1` on the same fixtures as the port                                                                        |
| `test/e2e/`       | Playwright smoke test of the UI, and its fixture server                                                                         |

## Widgets

Each widget is a model computed on the server (`src/widgets/model.ts`) and
pushed whole; the browser only draws it. Bots' PRs and issues appear nowhere.

| ID           | Shows                                                                                                                                                                                                                                                                                                                                                          |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `decisions`  | Verdict ⚠️ or ❌, not hidden; the reason after the verdict and the Findings bullets "For the human to decide" or "For a maintainer"                                                                                                                                                                                                                            |
| `mergequeue` | The merge queue by position, then auto-merge requests: each PR's stage (merging, testing, waiting its turn, blocked) and live timers for its time in the queue and its merge group's CI, as the aurora-tools panel's MERGE QUEUE; how long a green group usually takes (median of the last 10)                                                                 |
| `queue`      | ✅ PRs not waiting and not in the merge queue ("Ready to merge")                                                                                                                                                                                                                                                                                               |
| `waiting`    | PRs waiting on their author: DRAFT, CI FAIL, CHANGES ASKED                                                                                                                                                                                                                                                                                                     |
| `review`     | Not waiting, not queued, verdict pending or reviewed without one                                                                                                                                                                                                                                                                                               |
| `outside`    | PRs whose runs await a maintainer's approval (check suites `ACTION_REQUIRED` on the head commit), outside PRs needing a description, how many wait for a slot                                                                                                                                                                                                  |
| `me`         | The signed-in user's PRs in the same groups, their hidden ones, Next to review and issues assigned to them, in queue order (Priorities, below)                                                                                                                                                                                                                 |
| `builds`     | `main`'s head and CI (failed checks named), the latest merge-queue runs, the latest nightly and stable release with downloads. Self-hosted runners worked out from their CI jobs (`workflow_job` webhooks, no Administration read): each runner's last job, busy or not, and the jobs queued for a runner's labels, amber past 15 minutes and red past an hour |
| `board`      | Open issues per Status of project **Aurora Team Planning**, Triage oldest first, Waiting Review assigned to the signed-in user                                                                                                                                                                                                                                 |
| `milestones` | Open milestones by due date (overdue flagged) and those closed in the last 30 days, with their progress                                                                                                                                                                                                                                                        |
| `tasks`      | `TASKS.md`: ⬜ 🔧 🟡 ✅ lines per `## ` section (sub-lines included) and the items of `## Priority`                                                                                                                                                                                                                                                            |
| `activity`   | Merges, new issues and releases, newest first, last 50                                                                                                                                                                                                                                                                                                         |
| `work`       | Who works on what: each person's agent tasks (from their reporter) with their PR, and their In progress issues; then In progress issues nobody is assigned to                                                                                                                                                                                                  |

Outside contributors are authors whose association is not OWNER, MEMBER or
COLLABORATOR, as `scripts/tools/pr-slots.ps1` decides.

**Against the aurora-tools panel** (the one-week comparison): its MERGE
QUEUE is `mergequeue`; WAITING ON THE AUTHOR is `waiting`; READY TO
REVIEW / MERGE is `review`, plus `queue`, plus
`decisions`' rows not waiting. The panel also lists bots' PRs; the Hub
doesn't.

## API

Everything but the calendar feed needs a session or a personal API token.

| Request                                                                      | Returns                                                                        | Token  |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------ |
| `GET /api/widgets/:id`                                                       | One widget's model (`me` and `board` are the signed-in user's)                 | yes    |
| `GET /api/prs`                                                               | Every open PR, bots left out: panel order, hidden last                         | yes    |
| `GET /api/me/queue`                                                          | The `me` model                                                                 | yes    |
| `GET /api/me`                                                                | Who is signed in                                                               | yes    |
| `GET /api/ws` (websocket)                                                    | Live models, below                                                             | no     |
| `GET /api/tokens`                                                            | Your tokens (name, first characters, created, last used)                       | no     |
| `POST /api/tokens`                                                           | `{"name":"…"}` → a new token, shown this once                                  | no     |
| `DELETE /api/tokens/:id`                                                     | Revokes one of your tokens                                                     | no     |
| `PUT /api/work/report`                                                       | A reporter's tasks for one PC (below)                                          | report |
| `GET /api/priorities`                                                        | Queue profiles, team focus, your pick, people, history                         | yes    |
| `POST /api/priorities/preview`                                               | `{"labels":[…]}` → the order those labels give                                 | yes    |
| `PUT /api/priorities/pick`                                                   | `{"profileId":n\|null,"login":…}`: someone's profile: planners                 | no     |
| `PUT /api/priorities/mine`, `DELETE /api/priorities/mine`                    | `{"labels":[…],"login":…}`: someone's own labels, made their profile: planners | no     |
| `POST/PUT/DELETE /api/priorities/profiles[/:id]`, `PUT /api/priorities/team` | Shared profiles and the team focus: planners only                              | no     |
| `GET /calendar/<token>.ics`                                                  | The calendar feed (no session: the token is the key)                           | —      |

Tokens are made in **Settings** (the gear at the top right): for scripts and
tools such as the aurora-tools panel or a task-manager sync, so they read the
Hub instead of spending GitHub quota.

```bash
curl -H "Authorization: Bearer hub_…" https://hub.example.org/api/prs
```

A token is one of two kinds. A **read** token reads as its owner and nothing
else. A **report** token only sends its owner's agent tasks (below) and reads
nothing. Either way: it can't open the page, the
websocket or manage tokens, so a leaked one mints no others. Only its SHA-256
is stored. It ends when revoked, or with the owner's sessions when they
leave the team (checked hourly while it is used). At most 20 per person.

The websocket only accepts the Hub's own origin. The client sends
`{"type":"subscribe","widgets":["decisions","me"]}`; the server answers with
`{"type":"widget","id":"decisions","data":<model>}` for each, then again
whenever a model changes (after a webhook, a refresh or the reconcile, in a
150 ms debounce), through Redis channel `widget:<id>`.

## PRs: side panel, next to review, conflicts

- **Side panel** (`GET /api/prs/:number`): any PR row opens it; Ctrl, Cmd or
  a middle click still goes to GitHub. It shows the PR's branch, dates,
  labels, who is reviewing it and the issues it closes. Its checks are
  listed failed first, each linking to its run (`detailsUrl` / `targetUrl`,
  now read with every PR). The last review shows its verdict, its reason and
  its points for a human.
- **Next to review** (My queue): up to three PRs ready for a review that
  aren't yours. Left out: drafts, PRs on hold, PRs someone is reviewing now,
  PRs that conflict, and PRs you reviewed since their last update. In queue
  order (below).

- **needs rebase**: GitHub's `mergeable` is read with every PR (and from
  `pull_request` webhooks once GitHub has worked it out). A PR whose branch
  conflicts with its base carries the tag.

## Priorities: the order of My queue

My queue's **Next to review** and **Issues assigned to me** follow three
keys, in this order (`src/domain/priorities.ts`):

1. the board's **Priority** field (Urgent, High, Medium, Low, then none). A
   PR is not on the board: it takes the best Priority of the issues it
   closes;
2. the **labels** of the profiles: your own profile's first, then the team
   focus's, each in its planner's order. An item takes the place of its best
   label; a PR counts its own labels and those of the issues it closes;
3. **how long it has waited** (opened), the longest first.

Each row shows what placed it: its Priority, the label it matched, and how
long it has waited. A line above Next to review names the profiles in use.

A **profile** is a name, what it is for, and labels in order. The
**planners** (`planners:` in `hub.config.yaml`, the project manager and
whoever else steers the work) make and change the **shared profiles** in the
**Priorities** window (the numbered-list icon in the top bar), set the
**team focus** that orders everyone's queue, and set each person's profile.

Each person's profile is set by a planner, under **People** in the same
window: a shared profile, or **their own labels**, an ordered list for that
person alone (the areas they work on, say), edited with a preview of the
order it gives. Their own labels come before the team focus, in their queue
only, and can't be the team focus. Developers see their profile and its
labels in the window, read-only. Someone appears under People once they have
signed in. Every change is kept in the window's history (who, what, when).
Nothing is written to GitHub: the Priority and labels are read as they are.

## Hub status and your layout

- **Status** (the pulse icon, `GET /api/status`): a dot that is green, amber
  or red, and a panel with:
  - how the Hub reads GitHub, when it last read the open PRs, the issues and
    TASKS.md, and the quota left this hour;
  - the last webhook, and the last day's handled, waiting and failed ones,
    with the errors;
  - the last Discord and push deliveries, and the reporters with their
    version and last report.

  It turns amber when GitHub was last read more than two reconciles ago, a
  webhook or a delivery failed, or under 500 points are left. It turns red
  when GitHub hasn't been read for an hour, or the Hub has no GitHub access.
- **Layout** (the grid icon): move or hide cards, and fold any card to its
  title with its chevron. Kept in the browser (`localStorage`), so a phone
  and a desktop each keep their own. **Reset** brings back the default.

## Board and Tasks

Both cards pick a list and search it on the Hub:

- **Board** (`GET /api/board?list=&q=&mine=1`): any Status of the project
  board, **Epics** (issues of type Epic, with their sub-issues done) or
  **All open**, each with its count. Triage is sorted oldest first, and the
  others by Priority (the organisation's issue field), then the latest
  update. Search matches words in the title, `#number`, labels, people,
  type, Priority and Status. **Mine** keeps the issues assigned to you.
- **Tasks** (`GET /api/tasks?marker=&section=&q=`): TASKS.md's task lines,
  by state (open, ⬜, 🔧, 🟡, ✅, all) and `## ` section, searched as
  text. Each line links to its place in the file. The file is megabytes,
  so its lines live in the `task_lines` table, replaced whenever it
  changes; the widget's own model keeps only the counts.

Each card keeps its choice in the browser, and asks again when its widget
is pushed (a board or TASKS.md change).

## Work in progress and the agent task reporter

The `work` widget answers "who is working on what", the signed-in
person first. It has three sources:

- **The team's open PRs, by author:** everyone with work in review shows,
  board issue or not. Outside contributors have their own widget, and PRs on
  hold or waiting for a slot are left out.

- **The board:** issues with Status **In progress**, by assignee. The agent
  rules assign the issue to their human and set that Status when they take
  it. Issues untouched for `staleDays` with no PR are marked stale, and those
  nobody is assigned to are listed apart, for a board cleanup.
- **Reporters, opt-in per person:** `web/public/reporter/hub-reporter.ps1`,
  served at `/reporter/hub-reporter.ps1`, runs on a team member's PC. Every
  minute it lists the worktrees of their Aurora checkout (the tasks
  `new-task.ps1` makes) and sends each one's folder name, branch, last
  commit (time and subject), how many files are changed and when one last
  changed, and how many commits are ahead of `origin/main`. It sends no
  paths, no file names and no code. Worktrees on no branch (a release
  build) are skipped, and at most the 100 most recently active are sent;
  the card folds those unchanged for `staleDays`. A worktree removed by
  `end-task.ps1` is a finished task, gone at the next report. A task's PR is the open PR from
  its branch by the same person, and its issues are those the PR closes.

It only reports a clone of the Hub's repository (`GET /api/work/repo`,
from `repo` in `hub.config.yaml`): one of the checkout's remotes must be
`github.com/Aurora-Viewer/Aurora-Viewer`. `-Setup` refuses another folder,
and a checkout that stops matching reports nothing. Claude sessions count
only in that checkout and its worktrees.

The reporter lives here, not in the Aurora repository: outside contributors
use those scripts, and nothing about the Hub reaches them. It works with
Windows PowerShell 5.1 and PowerShell 7. Settings › **Agent task reporter**
has a **Create a report token** button and the two commands for each system. `-Setup` asks for a **report** token
and the Aurora folder, checks them with one report, then starts it with the
session: a scheduled task (or the Startup folder) on Windows, a systemd user
service on Linux, a launch agent on macOS. `-Status` shows what it sends;
`-Uninstall` stops it. Settings live in `%APPDATA%\aurora-hub` or
`~/.config/aurora-hub`, and the token never goes in a repository.

**Claude Code sessions (optional).** `-Setup` offers to add the reporter's
hook to the person's own Claude Code settings (`~/.claude/settings.json`, or
`$CLAUDE_CONFIG_DIR`), keeping a copy as `settings.json.bak-hub-reporter`;
`-InstallHook` and `-UninstallHook` do it later, and `-Uninstall` takes it
out. Other hooks and settings stay as they are. On `SessionStart`,
`UserPromptSubmit`, `Notification`, `Stop` and `SessionEnd` the hook writes
the session's state to a small local file, with no network. The next report
sends each session under its task:

- **working:** a prompt was sent and the turn is running;
- **waiting for <person>:** Claude asked for a permission or for input. When
  its transcript is written again afterwards, the turn has gone on: working;
- **idle:** the turn ended.

Sessions are matched to a task by their folder: one opened in a worktree of
the configured checkout is that task's, and one opened in the checkout
itself shows as "main checkout". Sessions elsewhere are ignored. Ended
sessions go at once, and idle ones after 12 hours. Sent per session: a
short hash of its id, the state and two times. Never a prompt, the
transcript or the session id itself (the reporter only reads the
transcript's time).

**Reviews.** A task shows **Reviewing #n** when its worktree holds someone
else's PR: a branch named `review/<n>` or `pr-<n>`, or a checked-out commit
(or merge parent) that is a PR's head. The reporter sends each worktree's
commit and parents for this. A Claude session shows the PR it last ran
`gh pr view|diff|checkout|review|comment|checks <n>` on (by number, `#n` or
URL, in the Hub's repository only), through a `PostToolUse` hook entry
that only `gh pr` commands start (`"if": "Bash(gh pr *)"`) and that runs in
the background (`"async": true`). Only the number is sent, never the
command. When that person's `## Review` (or `## Maintainer review`,
`## Changes requested`) comment arrives, it reads **review posted**. The PR
cards show **being reviewed by** while a review is going on: a session on
it within 2 hours, or a review checkout changed within a day, with no
review posted since.

**Needs you.** The top of the card lists every Claude session waiting for
its human (a permission or an answer) across the team, the longest waiting
first. A task with an open PR shows the PR's state on its line (CI, review,
merge queue).

**Notifications** (Settings › Notifications, per device): when one of your
own sessions has been waiting for you for 3 minutes, a Web Push reaches that
browser or installed app, once per wait. The push carries nothing: the Hub
signs it with its own VAPID key (made on first start, kept in the database,
no library), and the service worker then asks `/api/push/waiting` with your
session what to show. Only the browsers' own push services are accepted as
addresses. On an iPhone or iPad it needs the Hub added to the Home Screen.
**Send a test** checks a device.

A reporter silent for two weeks is forgotten with its tasks. One that hasn't
reported for 20 minutes shows as offline.

## Updates reach open pages

The page carries its build id (`<meta name="hub-build">`, a hash of the built
`index.html`), and `GET /api/version` gives the running Hub's. After an
update, an open page sees the difference when its websocket reconnects, when
it gets the focus back, or within 10 minutes. It then offers **Reload**, so
old page code doesn't keep running against the new Hub.

## Install, themes

The Hub installs as an app (Chrome, Edge, Safari's "Add to Dock" or "Add to
Home Screen", Android): `web/public/manifest.webmanifest` and its icons (the
Aurora logo), and a service worker (`sw.js`) that keeps only the build files
and icons, and shows an offline page with no network. The dashboard and the
API are never cached.

Settings has the theme: System (the default, following the OS), Dark or
Light. The choice is kept in the browser (`localStorage`); `theme.js` applies
it before the first paint, in every open tab. The light palette is the dark
one's roles moved in lightness, every text colour at 4.5:1 or more.

## Deploy

`docker compose up -d` with `.env`, `hub.config.yaml` and `./secrets/`
(see `.env.example`, `hub.config.example.yaml`, `scripts/init-secrets.sh`).
Full guide: `docs/deploy.md` (NPM, Discord, Nextcloud, updates, backups); App registration: `docs/github-app.md`.
Version tags publish an image to `ghcr.io/marakiinfinity/aurora-hub`, for
amd64 and arm64 (`docs/maintaining.md`, "Releases").

The image is about 260 MB: the server is bundled into one file
(`scripts/bundle.mjs`), so it carries no `node_modules`, on Google's
distroless Node image (no shell, no package manager, a non-root user).
`dist/web/THIRD-PARTY-LICENSES.txt`, served at `/THIRD-PARTY-LICENSES.txt`,
gives the bundled packages with their licence texts (names only, no
versions); the image also records each package and version under
`dist/sbom/`, where its SBOM scanner finds them. `scripts/smoke-image.sh
<image>` starts an image with Postgres and Redis and checks that it runs; CI
runs it on every pull request.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md); AI agents also read
[AGENTS.md](AGENTS.md). Security problems: [SECURITY.md](SECURITY.md), never
a public issue. Repository settings: `docs/maintaining.md`.

## Licence

Copyright (C) 2026 the Aurora Hub contributors.

Aurora Hub is free software: you can redistribute it and/or modify it under
the terms of the GNU General Public License as published by the Free
Software Foundation, either version 3 of the License, or (at your option)
any later version. It is distributed in the hope that it will be useful, but
WITHOUT ANY WARRANTY; see [LICENSE](LICENSE) for details.
