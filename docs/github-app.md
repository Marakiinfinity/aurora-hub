# GitHub App

The Hub reads GitHub through its own GitHub App: webhooks push changes, and
its installation token (rate limit of its own, not the agents' shared 5,000
an hour) runs the backfill, the per-PR refresh and the 10-minute reconcile.
The App writes only what [the write path](writes.md) allows: assigning
and unassigning someone on an issue, the Hub's comment on a quiet claim's
release, the board's Status, opening an approved feature idea's issue
([ideas](ideas.md)), and closing or reopening an issue from its panel,
each switched on in `hub.config.yaml`. A comment someone writes from the
Hub goes out as them, with the authorization they give in Settings
([as the person](writes.md#as-the-person)), not as the App.

## 1. Register the App

Two ways, the same App either way:

- **On the organisation**: organisation settings of **Aurora-Viewer** ›
  Developer settings › GitHub Apps › **New GitHub App** (an organisation
  owner, or a member the owners allowed to manage Apps).
- **On your own account**, when you are not an owner: your account ›
  Settings › Developer settings › GitHub Apps › **New GitHub App**, then ask
  for its installation on Aurora-Viewer (section 3) and an owner approves it.
  Such an App must be **public** to be installed on another account: anyone
  could install it, but it only gets what they grant it on their own
  repositories, and the Hub drops every delivery that is not about its
  repository (or, for the board, its organisation).

| Field                                                  | Value                                                                                  |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| GitHub App name                                        | `Aurora Hub` (must be unique on GitHub; add a suffix if taken)                         |
| Homepage URL                                           | `https://hub.example.org`                                                              |
| Callback URL                                           | `https://hub.example.org/auth/callback`                                                |
| Expire user authorization tokens                       | on                                                                                     |
| Request user authorization (OAuth) during installation | off                                                                                    |
| Webhook › Active                                       | on                                                                                     |
| Webhook URL                                            | `https://hub.example.org/api/github/webhook`                                           |
| Webhook secret                                         | a long random value (`openssl rand -hex 32`), kept for `secrets/github_webhook_secret` |
| Where can this GitHub App be installed?                | on the organisation: Only on this account; on your own account: Any account            |

### Permissions

Repository:

| Permission      | Access         | Why                                                                                                                                                                                                                                                                                                                                                                                                                          |
| --------------- | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Metadata        | Read           | required by GitHub                                                                                                                                                                                                                                                                                                                                                                                                           |
| Contents        | Read           | `TASKS.md`, `push` events                                                                                                                                                                                                                                                                                                                                                                                                    |
| Pull requests   | Read           | PRs, reviews, merge queue, an open PR's changed files ([collisions](reporter.md#collisions))                                                                                                                                                                                                                                                                                                                                 |
| Issues          | Read and write | issues, PR comments (and their author's association: only the team's review comments count), who commented on a QA's issue and when, milestones, crash reports (their body, read on arrival); write: a claim's assignment, a review claim's (a reviewer assigned to a PR, through the Issues API), a quiet claim's release comment, an approved idea's issue, a close or a reopen from the issue panel ([writes](writes.md)) |
| Checks          | Read           | check runs and suites                                                                                                                                                                                                                                                                                                                                                                                                        |
| Actions         | Read           | workflow runs and jobs, fork runs awaiting approval                                                                                                                                                                                                                                                                                                                                                                          |
| Commit statuses | Read           | status contexts                                                                                                                                                                                                                                                                                                                                                                                                              |
| Administration  | **No access**  | only needed for live runner status; not granted: the Build health card works runners out from their jobs (Workflow job events)                                                                                                                                                                                                                                                                                               |

Organisation:

| Permission | Access         | Why                                                                                                                                                                                                                                                                           |
| ---------- | -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Projects   | Read and write | the **Aurora Team Planning** board: its Status and QA fields; write: its Status, Todo ⇄ In progress for a claim, Done on a close from the issue panel and back to Todo on a reopen, never out of Triage; and the QA field a planner names ([writes](writes.md#a-planners-qa)) |
| Members    | Read           | the sign-in teams' membership at sign-in and hourly after, the People lists, and the organisation's teams for the planners to add one                                                                                                                                         |

### Events

Subscribe to: Pull request, Pull request review, Issue comment, Issues,
Check run, Check suite, Status, Workflow run, Workflow job, Merge group,
Milestone, Push, Release, Label. With organisation Projects read, also
**Projects v2 item**: a board change then reaches the Board widget within
seconds (the Hub reads that one issue again). Without it, the board's Status
comes with the open issues, read again every 10 minutes (3 points per 100
issues), and a closed issue's Status or QA set later (a QA's issue moved to
Done) is read only once the issue itself changes again. A comment on a QA's
issue (`qa-assigned`) has the Hub read that issue again too, for Today's To
test; a QA's report the Hub posted is read back from it (kept, or withdrawn
once deleted or its verdict edited out: [writes](writes.md#a-qas-report)).

## 2. Keys and IDs

On the App's page after creating it:

- **App ID** → `GITHUB_APP_ID` in `.env`.
- **Client ID** → `GITHUB_CLIENT_ID` in `.env`.
- **Generate a new client secret** → `secrets/github_client_secret`.
- **Generate a private key** (downloads a `.pem`) → `secrets/github_app_private_key.pem`.
  Copy it to the server only, never into git.

## 3. Install it on the repository

The App's page › **Install App** › Aurora-Viewer › **Only select
repositories** › `Aurora-Viewer`:

- an organisation owner clicks **Install**;
- a member clicks **Request**: GitHub asks the owners, and the App is
  installed once one of them approves it (organisation settings › GitHub
  Apps › Pending requests). The installation page lists the permissions
  above for them to check: all read-only but Issues and Projects.

An installation made before the write path (#101) has Issues: Read and
the organisation's Projects: Read. Once the App's settings ask for Read
and write, GitHub asks an organisation owner to accept the new
permissions (organisation settings › GitHub Apps › the App › Review
request); until then each write fails and the history says so. Switch
the writes on in `hub.config.yaml` once accepted: `writes.claims`,
`writes.ideas` and `writes.issues` need Issues, `writes.status` Projects (and Issues, for the `qa-assigned` label a planner's QA puts on).

The Hub finds the installation by itself (`GET /repos/{owner}/{repo}/installation`).

## 4. Check it

After `docker compose up -d` on the server:

- the App's page › Advanced › **Recent deliveries**: the `ping` sent on
  creation, and new events, answered `202` (or `200` for a repeat);
- `docker compose logs hub | grep backfill`: `backfill done` with the open
  PR and issue counts, on the first start; then, about three minutes later,
  `history read` with the merged PRs and releases (`history not read`: it
  is tried again at the next start, or run `npm run backfill`);
- a delivery answered `401` means the webhook secret on the server differs
  from the App's;
- `docker compose logs hub | grep "GitHub access"`: the permissions the
  organisation granted the installation (`"issues":"write"`…), and a
  warning for each write switched on whose permission it lacks (the App's
  settings ask for it, but no owner accepted it yet).

- open `https://hub.example.org`, **Sign in with GitHub**, and
  authorise the App: a member of `Devs` lands on the Hub; anyone else gets
  "Not a team member" and no session. `docker compose logs hub | grep sign`
  shows `signed in` or `sign-in refused` with the login.

On every start the Hub asks GitHub to redeliver what failed in its newest
100 deliveries and never reached it (set `REDELIVER_ON_START=false` to skip).

## Moving from a token to the App

A Hub already running on a token (below) keeps its data and its sessions:

1. Register the App (section 1) with the Hub's existing webhook secret
   (`cat secrets/github_webhook_secret` on the server), and get it installed
   (section 3).
2. On the server: the App ID and Client ID in `.env`; with `nano`, the
   private key in `secrets/github_app_private_key.pem` and the App's client
   secret in `secrets/github_client_secret` (it replaces the OAuth App's).
3. `docker compose up -d --force-recreate hub`. The log says the Hub reads
   GitHub through the App, and the status panel shows Access: GitHub App.
4. Once sign-in and the first reconcile work: empty `secrets/github_token`,
   delete the token on GitHub, and delete the OAuth App. Sessions already
   open stay; the next sign-in goes through the App.

## Sign-in

The App's user authorization (OAuth web flow, with PKCE) only tells the Hub
who signed in: the user token is revoked right after, never stored. The
same authorization, given again from Settings by someone who lets the Hub
comment as them, is kept, encrypted ([as the person](writes.md#as-the-person)):
it needs no other permission, callback or setting (Expire user
authorization tokens stays on, so the tokens it keeps last 8 hours and
are renewed), and does only what both the App and the person may.
Starting a sign-in (`/auth/login`) or a grant is limited to 20 a minute
per client address. Team
membership (the teams of `signIn.org` the planners list in the
[Team page](access.md#sign-in-teams), each with the role it gives;
`signIn.teams` in `hub.config.yaml` adds the first ones) is asked with the installation token, so the App needs
organisation **Members: Read** (without an App, with the token: below). An
invitation not yet accepted does not count. Each team is asked, and the
roles of all those someone is on decide what they see ([Access](access.md)).
The people the planners list by login ([Access](access.md#sign-in-logins))
are let in too, matched by their GitHub user id; their teams are still
asked, for the roles they give. Adding someone looks their login up
(`GET /users/{login}`, public: no permission needed).

- The session cookie (`__Host-hub_session`) is `HttpOnly`, `Secure`,
  `SameSite=Lax`, and lasts 30 days; the database keeps only its SHA-256.
- Membership is checked again every hour while a session is used, an open
  page's live updates included: someone removed from every team is signed
  out within the hour, and someone moved to another team gets its role. If
  GitHub can't answer, the session (and the user's API tokens) goes on and
  the check is retried every 5 minutes. Once GitHub's
  last answer for a session or token is a day old and its checks have been
  failing for an hour with none answered, the Hub answers 503 ("could not
  check team membership", `Retry-After: 300`) until GitHub answers again.
  Nothing is deleted, so the same session and tokens work again then. The
  log says why (`grep membership`): a lasting failure usually means the
  Hub's GitHub access can no longer read team membership (the App's
  **Members: Read**). At sign-in, no answer means no session.
- Sign-in stays off (every page and API refuses) until GitHub access (the
  App or a token), the client ID, the client secret and `SESSION_SECRET`
  (32 characters or more) are all set.

## Without the App: a personal token

When no organisation owner can install the App, three things replace it.

### 1. A read-only token

Put it in `secrets/github_token` and leave `GITHUB_APP_ID` empty: the Hub
uses the App when it is configured, the token otherwise.

- **Whose:** best a machine account (GitHub allows one per person) that is a
  member of Aurora-Viewer, and of the sign-in teams if they are secret. It has its
  own 5,000 points an hour. On your own account, the Hub shares your quota
  with the agents: about 12 points for the first fill and about 100 for the
  history of merged PRs and releases (the Releases page, once), then a few
  tens an hour for the reconcile and the refreshes.
- **Classic token** (Settings › Developer settings › Personal access tokens ›
  Tokens (classic)): scopes `read:org` and `read:project` only. The repo is
  public, so no `repo` scope is needed. **The Hub refuses to start with any
  scope that can write** (`repo`, `public_repo`, `workflow`, `project`,
  `admin:*`…), and logs the token's account and scopes when it starts.
- **Fine-grained token:** resource owner Aurora-Viewer, public repositories
  (read-only), organisation **Members: Read** and **Projects: Read**. The org
  may require an owner's approval. The Hub can't read its permissions back:
  give it nothing more.
- A token that expires stops the sync and sign-in: note its date.

### 2. A webhook on the repository

A repository admin: Aurora-Viewer › Settings › Webhooks › **Add webhook**.

| Field        | Value                                                                   |
| ------------ | ----------------------------------------------------------------------- |
| Payload URL  | `https://hub.example.org/api/github/webhook`                            |
| Content type | `application/json`                                                      |
| Secret       | the value of `secrets/github_webhook_secret`                            |
| Events       | "Let me select individual events": the same list as for the App (above) |

The Hub checks and stores these deliveries exactly like the App's. The
board's `projects_v2_item` event only exists as an organisation webhook (an
owner again); without it the board's Status comes with the open issues,
read again every 30 minutes with a token (to spare its quota).

Without any webhook the Hub still works, kept right by the 10-minute
reconcile alone: lists can then be up to 10 minutes late.

### 3. An OAuth App for sign-in

Your account › Settings › Developer settings › OAuth Apps › **New OAuth
App**: homepage `https://hub.example.org`, callback URL
`https://hub.example.org/auth/callback`. Its client ID goes to
`GITHUB_CLIENT_ID`, a generated client secret to
`secrets/github_client_secret`. The sign-in teams' check uses the token, so
its account must be able to see the teams.

### What is lost

- Asking GitHub to resend failed deliveries needs the App: the reconcile
  catches up instead.
- The App's own rate limit, unless the token belongs to a machine account.
- The writes ([the write path](writes.md)): a token never writes, so a
  claim stays the Hub's alone.

## Recorded data (development)

`scripts/record-github.sh <dir>` records the backfill queries with your own
`gh` login (a few points of your quota, once), and
`npm run backfill -- --replay <dir>` fills a database from them. Each query
is the one the Hub sends, with the fragments it spreads
(`scripts/graphql-doc.sh`, which `scripts/review-pr.sh` uses too).
