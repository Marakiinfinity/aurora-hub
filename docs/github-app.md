# GitHub App

The Hub reads GitHub through its own GitHub App: webhooks push changes, and
its installation token (rate limit of its own, not the agents' shared 5,000
an hour) runs the backfill, the per-PR refresh and the 10-minute reconcile.
The App never writes to the repository.

## 1. Register the App

Organisation settings of **Aurora-Viewer** › Developer settings › GitHub Apps
› **New GitHub App** (an organisation owner, or a member the owners allowed
to manage Apps). Registering it under a personal account also works, but the
org owner then installs it from there.

| Field                                                  | Value                                                                                  |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| GitHub App name                                        | `Aurora Hub` (must be unique on GitHub; add a suffix if taken)                         |
| Homepage URL                                           | `https://hub.maraki-infinity.com`                                                      |
| Callback URL                                           | `https://hub.maraki-infinity.com/auth/callback`                                        |
| Expire user authorization tokens                       | on                                                                                     |
| Request user authorization (OAuth) during installation | off                                                                                    |
| Webhook › Active                                       | on                                                                                     |
| Webhook URL                                            | `https://hub.maraki-infinity.com/api/github/webhook`                                   |
| Webhook secret                                         | a long random value (`openssl rand -hex 32`), kept for `secrets/github_webhook_secret` |
| Where can this GitHub App be installed?                | Only on this account                                                                   |

### Permissions (all read-only)

Repository:

| Permission      | Access        | Why                                                                                    |
| --------------- | ------------- | -------------------------------------------------------------------------------------- |
| Metadata        | Read          | required by GitHub                                                                     |
| Contents        | Read          | `TASKS.md`, `push` events                                                              |
| Pull requests   | Read          | PRs, reviews, merge queue                                                              |
| Issues          | Read          | issues, PR comments, milestones                                                        |
| Checks          | Read          | check runs and suites                                                                  |
| Actions         | Read          | workflow runs and jobs, fork runs awaiting approval                                    |
| Commit statuses | Read          | status contexts                                                                        |
| Administration  | **No access** | only needed for self-hosted runner status; not granted, so the runner rows stay hidden |

Organisation:

| Permission | Access | Why                                |
| ---------- | ------ | ---------------------------------- |
| Projects   | Read   | the **Aurora Team Planning** board |
| Members    | Read   | `Devs` team membership at sign-in  |

### Events

Subscribe to: Pull request, Pull request review, Issue comment, Issues,
Check run, Check suite, Status, Workflow run, Workflow job, Merge group,
Milestone, Push, Release, Label. With organisation Projects read, also
**Projects v2 item** if GitHub offers it; if it doesn't, the Hub polls the
board every 5 minutes instead (step 7).

## 2. Keys and IDs

On the App's page after creating it:

- **App ID** → `GITHUB_APP_ID` in `.env`.
- **Client ID** → `GITHUB_CLIENT_ID` in `.env`.
- **Generate a new client secret** → `secrets/github_client_secret`.
- **Generate a private key** (downloads a `.pem`) → `secrets/github_app_private_key.pem`.
  Copy it to the server only, never into git.

## 3. Install it on the repository

An organisation owner of Aurora-Viewer: the App's page › **Install App** ›
Aurora-Viewer › **Only select repositories** › `Aurora-Viewer` › Install.

The Hub finds the installation by itself (`GET /repos/{owner}/{repo}/installation`).

## 4. Check it

After `docker compose up -d` on the server:

- the App's page › Advanced › **Recent deliveries**: the `ping` sent on
  creation, and new events, answered `202` (or `200` for a repeat);
- `docker compose logs hub | grep backfill`: `backfill done` with the open
  PR and issue counts, on the first start;
- a delivery answered `401` means the webhook secret on the server differs
  from the App's.

- open `https://hub.maraki-infinity.com`, **Sign in with GitHub**, and
  authorise the App: a member of `Devs` lands on the Hub; anyone else gets
  "Not a team member" and no session. `docker compose logs hub | grep sign`
  shows `signed in` or `sign-in refused` with the login.

On every start the Hub asks GitHub to redeliver what failed in its newest
100 deliveries and never reached it (set `REDELIVER_ON_START=false` to skip).

## Sign-in

The App's user authorization (OAuth web flow, with PKCE) only tells the Hub
who signed in: the user token is dropped right after, never stored. Team
membership (`signIn.org` / `signIn.team` in `hub.config.yaml`, `Devs` of
`Aurora-Viewer` by default) is asked with the installation token, so the App
needs organisation **Members: Read**. An invitation not yet accepted does not
count.

- The session cookie (`__Host-hub_session`) is `HttpOnly`, `Secure`,
  `SameSite=Lax`, and lasts 30 days; the database keeps only its SHA-256.
- Membership is checked again every hour while a session is used: someone
  removed from the team is signed out within the hour. If GitHub can't
  answer, the session goes on and the check is retried 5 minutes later; at
  sign-in, no answer means no session.
- Sign-in stays off (every page and API refuses) until the App, its client ID,
  its client secret and `SESSION_SECRET` (32 characters or more) are all set.

## Without the App (development)

`scripts/record-github.sh <dir>` records the backfill queries with your own
`gh` login (a few points of your quota, once), and
`npm run backfill -- --replay <dir>` fills a database from them.
