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
| 6    | MVP widgets and websocket push                             | next  |
| 7    | Phase 2 widgets, calendar feed, Discord notifications      |       |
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
```

## Layout

| Path            | What                                                             |
| --------------- | ---------------------------------------------------------------- |
| `src/domain/`   | Pure rules: PR classification (port of `prs.ps1`), CI rollup     |
| `src/webhooks/` | Signature check, intake route, payload handlers                  |
| `src/worker/`   | The webhook queue worker                                         |
| `src/github/`   | GitHub client (App token, or replay) and the GraphQL queries     |
| `src/auth/`     | GitHub sign-in, the team gate, sessions                          |
| `src/sync/`     | Backfill, per-PR refresh, 10-minute reconcile, redelivery        |
| `src/state/`    | Rebuilds each PR's rule input from the tables, stores `pr_state` |
| `src/db/`       | Drizzle schema and client; migrations in `drizzle/`              |
| `src/config/`   | `hub.config.yaml` and environment loading                        |
| `test/parity/`  | Runs the real `prs.ps1` on the same fixtures as the port         |

## Deploy

`docker compose up -d` with `.env`, `hub.config.yaml` and `./secrets/`
(see `.env.example`, `hub.config.example.yaml`, `scripts/init-secrets.sh`).
Full guide: `docs/deploy.md` (step 7); App registration: `docs/github-app.md`.
