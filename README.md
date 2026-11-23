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
| 7    | Phase 2 widgets, calendar feed, Discord notifications      | next  |
| 8    | PWA, personal API tokens, themes                           |       |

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
scripts/npm.sh run build         # server in dist/, web app in dist/web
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

| Path            | What                                                             |
| --------------- | ---------------------------------------------------------------- |
| `src/domain/`   | Pure rules: PR classification (port of `prs.ps1`), CI rollup     |
| `src/webhooks/` | Signature check, intake route, payload handlers                  |
| `src/worker/`   | The webhook queue worker                                         |
| `src/github/`   | GitHub client (App token, or replay) and the GraphQL queries     |
| `src/auth/`     | GitHub sign-in, the team gate, sessions                          |
| `src/widgets/`  | Widget view models (pure), their snapshot of the database, push  |
| `src/http/`     | Server, read API and websocket, the built web app                |
| `web/`          | The web app: React, Vite and TanStack Query; draws the models    |
| `src/sync/`     | Backfill, per-PR refresh, 10-minute reconcile, redelivery        |
| `src/state/`    | Rebuilds each PR's rule input from the tables, stores `pr_state` |
| `src/db/`       | Drizzle schema and client; migrations in `drizzle/`              |
| `src/config/`   | `hub.config.yaml` and environment loading                        |
| `test/parity/`  | Runs the real `prs.ps1` on the same fixtures as the port         |
| `test/e2e/`     | Playwright smoke test of the UI, and its fixture server          |

## Widgets

Each widget is a model computed on the server (`src/widgets/model.ts`) and
pushed whole; the browser only draws it. Bots' PRs and issues appear nowhere.

| ID          | Shows                                                                                                                                                         |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `decisions` | Verdict ⚠️ or ❌, not hidden; the reason after the verdict and the Findings bullets "For the human to decide" or "For a maintainer"                           |
| `queue`     | The merge queue by position (auto-merge last), then ✅ PRs not waiting                                                                                        |
| `waiting`   | PRs waiting on their author: DRAFT, CI FAIL, CHANGES ASKED                                                                                                    |
| `review`    | Not waiting, not queued, verdict pending or reviewed without one                                                                                              |
| `outside`   | PRs whose runs await a maintainer's approval (check suites `ACTION_REQUIRED` on the head commit), outside PRs needing a description, how many wait for a slot |
| `me`        | The signed-in user's PRs in the same groups, their hidden ones, and issues assigned to them                                                                   |

Outside contributors are authors whose association is not OWNER, MEMBER or
COLLABORATOR, as `scripts/tools/pr-slots.ps1` decides.

**Against the aurora-tools panel** (the one-week comparison): its MERGE
QUEUE is `queue`'s queued rows; WAITING ON THE AUTHOR is `waiting`; READY TO
REVIEW / MERGE is `review`, plus `queue`'s ✅ rows not in the queue, plus
`decisions`' rows not waiting. The panel also lists bots' PRs; the Hub
doesn't.

## API

Everything needs a session (personal API tokens: step 8).

| Request                   | Returns                                                |
| ------------------------- | ------------------------------------------------------ |
| `GET /api/widgets/:id`    | One widget's model (`me` is the signed-in user's)      |
| `GET /api/prs`            | Every open PR, bots left out: panel order, hidden last |
| `GET /api/me/queue`       | The `me` model                                         |
| `GET /api/me`             | Who is signed in                                       |
| `GET /api/ws` (websocket) | Live models, below                                     |

The websocket only accepts the Hub's own origin. The client sends
`{"type":"subscribe","widgets":["decisions","me"]}`; the server answers with
`{"type":"widget","id":"decisions","data":<model>}` for each, then again
whenever a model changes (after a webhook, a refresh or the reconcile, in a
150 ms debounce), through Redis channel `widget:<id>`.

## Deploy

`docker compose up -d` with `.env`, `hub.config.yaml` and `./secrets/`
(see `.env.example`, `hub.config.example.yaml`, `scripts/init-secrets.sh`).
Full guide: `docs/deploy.md` (step 7); App registration: `docs/github-app.md`.
