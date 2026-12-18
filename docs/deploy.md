# Deploying Aurora Hub

One VM runs three containers: `hub` (API, background jobs, web app),
`postgres` and `redis`. Nginx Proxy Manager (NPM) in front gives it HTTPS.
`hub.example.org` stands for your own address throughout this guide.

## 1. The VM

- Ubuntu LTS on Proxmox: 2 vCPU, 4 GB RAM, 20 GB disk.
- Docker Engine and its Compose plugin, from Docker's own apt repository
  (docs.docker.com/engine/install/ubuntu).
- A static address NPM can reach. Only port 8080 needs to be open to NPM.
  Set `HUB_BIND` in `.env` to that address, so the port listens there and
  not on every interface the VM has. Docker's published ports go around
  `ufw`: the bind, or the Proxmox firewall, is what keeps them closed.

## 2. The files

A public repository clones over HTTPS
(`git clone https://github.com/Marakiinfinity/aurora-hub.git`). A private
one, or a private fork, needs a read-only deploy key:

```bash
ssh-keygen -t ed25519 -f ~/.ssh/aurora-hub -N "" -C "aurora-hub VM"
cat ~/.ssh/aurora-hub.pub   # GitHub: aurora-hub › Settings › Deploy keys › Add, write access off
cat >> ~/.ssh/config <<'CFG'
Host github-aurora-hub
  HostName github.com
  User git
  IdentityFile ~/.ssh/aurora-hub
  IdentitiesOnly yes
CFG
```

```bash
git clone git@github-aurora-hub:Marakiinfinity/aurora-hub.git
cd aurora-hub
cp .env.example .env                       # PUBLIC_URL, GITHUB_APP_ID, GITHUB_CLIENT_ID
cp hub.config.example.yaml hub.config.yaml # repo, sign-in teams, bots, rules
scripts/init-secrets.sh                    # random values; empty files for GitHub's
```

Then fill in `secrets/` (each a file, never in git):

| File                         | What                                                                    |
| ---------------------------- | ----------------------------------------------------------------------- |
| `github_webhook_secret`      | made by `init-secrets.sh`: paste it into the App's or webhook's form    |
| `github_app_private_key.pem` | the App's private key; or leave it empty and use `github_token` instead |
| `github_token`               | only without an App: a read-only token ("Without the App" in the guide) |
| `github_client_secret`       | the App's (or OAuth App's) client secret, for sign-in                   |
| `notify_webhook_urls`        | the Discord webhook URL(s), one per line (section 5)                    |
| `user_token_key`             | a random key, made below: keeps the authorizations people give the Hub  |
| `anthropic_api_key`          | a Claude API key, for the Hub's drafts; empty: none (below)             |
| `plan_api_key`               | an It's a Plan API key, for the Viewer's tasks; empty: none (below)     |

`session_secret`, `calendar_token`, `github_webhook_secret` and the
database password are random values `init-secrets.sh` made: keep them.

`user_token_key` encrypts the GitHub authorizations people give the Hub to
comment as them ([writes](writes.md#as-the-person)). Make it once, on the
server, and keep it: a new key loses every authorization (each person
gives theirs again in Settings). Compose won't start without the file, so
an existing deployment makes it before updating:

```bash
(umask 022; openssl rand -base64 32 > secrets/user_token_key)
```

`anthropic_api_key` lets the Showcase draft short entries for its editors
([Showcase](showcase.md#drafted-entries)), and an owner draft the older
releases' in one batch from Settings, and a QA have test steps drafted
when a fix PR gives none ([Drafted test steps](dashboard.md#drafted-test-steps));
an empty file turns it off.
Settings shows the owners and the editors what the drafts cost.
Compose won't start without the file: an existing deployment makes it
before updating, then puts the key in with `nano` if it wants drafts:

```bash
(umask 022; touch secrets/anthropic_api_key)
```

`plan_api_key` lets the Hub read the Viewer's tasks from its It's a Plan
project for the Tasks card and the search
([Tasks](dashboard.md#board-and-tasks)). The Hub only reads:
make the key in It's a Plan (Account settings, API keys) on an account
that can read the project, and nothing more. With it, `hub.config.yaml`
names the project (`plan`, as in `hub.config.example.yaml`). Compose won't
start without the file: an existing deployment makes it before updating,
then puts the key in with `nano`:

```bash
(umask 022; touch secrets/plan_api_key)
```

The hub container runs as uid 65532, not as your user: each file in
`secrets/`, and `hub.config.yaml`, must stay readable by others (mode 644,
as `init-secrets.sh` sets them; `nano` keeps the mode). The `secrets/`
folder itself stays private (700). A file copied in from elsewhere may be
600: `chmod 644 secrets/*` fixes it, and `stat -c '%a %n' secrets/*
hub.config.yaml` shows the modes.

Edit them with `nano secrets/<file>`: a value never goes through a chat,
a ticket or the shell history.

## 3. Start

```bash
docker compose up -d --build
docker compose ps                 # three services, healthy
curl -s <vm address>:8080/healthz # {"ok":true,"checks":{"db":"ok","redis":"ok"}}
docker compose logs -f hub        # "backfill done" on the first start
```

A part that isn't answering shows `down` there (`503`), and `docker compose logs hub` says why.

Migrations run on every start. The first start fills the database from
GitHub (about a minute); a restart catches up on what changed while down.

## 4. Nginx Proxy Manager

Proxy host `hub.example.org` → `http://<vm address>:8080`:

- **Websockets Support: on** (the live updates).
- Nothing to set for the agents' stream (`/api/v1/today/events`): it asks
  nginx not to buffer it (`X-Accel-Buffering: no`), and its ping every 30
  seconds stays under nginx's 60-second read timeout.
- Block Common Exploits: on.
- SSL tab: a Let's Encrypt certificate, Force SSL, HTTP/2.

**The visitor's address.** NPM adds the address it saw at the end of the
`X-Forwarded-For` the visitor sent. The Hub believes that header only from
the proxies `TRUST_PROXY` names, and takes the first address from the right
that isn't one of them: the sign-in and OAuth limits count per that
address ([API](api.md#tokens)), and the log shows it. Unset, it is the
private ranges (`loopback,uniquelocal`): NPM on the private network, or
Docker's bridge if Docker's proxy stands in between. A visitor on the
internet can't change their address that way; one on the private network
still can. To believe NPM alone, set `TRUST_PROXY` to NPM's address, then
`docker compose up -d`. Either way, check the `remoteAddress` of `incoming
request` in `docker compose logs hub` after a visit through NPM: it is the
visitor's public address. If every visitor shows NPM's address, or Docker's
bridge (`172.x`, when Docker's proxy stands in between: add it to
`TRUST_PROXY` too), the Hub doesn't believe the proxy and they all share
one limit.

**Webhook endpoint, GitHub only.** Custom location `/api/github/webhook`,
same forward host and port, and in its gear (advanced) box the `hooks`
address ranges from GitHub's meta API, then `deny all;`:

```bash
curl -s https://api.github.com/meta | jq -r '.hooks[] | "allow \(.);"'; echo 'deny all;'
```

GitHub changes these ranges rarely; run it again if deliveries start being
refused with 403. The signature check stays the Hub's main protection.

## 5. Discord

Channel settings › Integrations › Webhooks › **New Webhook** › copy its URL
into `secrets/notify_webhook_urls`, then `docker compose up -d`. Any
Slack-compatible URL works too (a Discord URL ending in `/slack` included).

Which messages go out is `notifications.rules` in `hub.config.yaml`:

| Rule                         | Message when                                               |
| ---------------------------- | ---------------------------------------------------------- |
| `verdict-warn-fail`          | a PR's review verdict becomes ⚠️ or ❌                     |
| `main-ci-red`                | `main` CI fails (from the first failed check)              |
| `main-ci-recovered`          | `main` CI is green again (from GitHub's own rollup)        |
| `queue-unmergeable`          | a merge queue entry becomes unmergeable                    |
| `release-published`          | a release or nightly is published                          |
| `fork-run-awaiting-approval` | new workflow runs on a PR wait for a maintainer's approval |

One message per change: the Hub remembers the last state of each rule per
PR. Its first run only records what it finds, so nothing old is announced.

## 6. Nextcloud calendar

The feed's address holds the calendar token:

```bash
echo "https://hub.example.org/calendar/$(cat secrets/calendar_token).ics"
```

Nextcloud Calendar › **New subscription** › that address. Milestones with a
due date and stable releases appear as all-day events (nightlies too with
`calendar.includeNightlies: true`). Nextcloud reads subscriptions once a day
by default; for hourly:

```bash
sudo -u www-data php occ config:app:set dav calendarSubscriptionRefreshRate --value "PT1H"
```

Anyone with the address can read the feed (milestones and releases are
public anyway). To change the address, put a new value in
`secrets/calendar_token` and restart.

## 7. Updating

Either build from the checkout:

```bash
git pull
docker compose up -d --build
```

or run a released image (every `v*` tag publishes one to
`ghcr.io/marakiinfinity/aurora-hub`): set `HUB_IMAGE` in `.env` to the
version, for example `HUB_IMAGE=ghcr.io/marakiinfinity/aurora-hub:0.2.0`,
then

```bash
git pull                     # docker-compose.yml and the example files of that version
docker compose pull hub
docker compose up -d
```

Released images exist for `linux/amd64` and `linux/arm64`, and carry their
SBOM and a signed record of the commit and workflow that built them. To check
one before running it:

```bash
gh attestation verify oci://ghcr.io/marakiinfinity/aurora-hub:0.2.0 --repo Marakiinfinity/aurora-hub
```

A released image only changes when you change `HUB_IMAGE`, so what reaches
the VM is a version you chose, never whatever was merged last. Keep the
checkout at the same tag (`git checkout v0.2.0`) when the compose file
changed between versions. A package is private until its owner makes it
public (`docs/maintaining.md`, "Releases"); until then, `docker login
ghcr.io` with a token that can only read packages, typed on the VM.

Migrations run on start. The image never needs the database emptied.

A version whose pull request has `!` in its title needs a step of yours
first (the release notes list them under their `breaking` label). Since the
Hub comments as the person (#101, PR 5), compose needs
`secrets/user_token_key`, made once before updating to it (section 2):

```bash
(umask 022; openssl rand -base64 32 > secrets/user_token_key)
```

Since the Showcase drafts its entries (#146), compose needs
`secrets/anthropic_api_key`, empty or holding a Claude API key (section 2):

```bash
(umask 022; touch secrets/anthropic_api_key)
```

Since the Tasks card reads the Viewer's tasks from It's a Plan instead of
its `TASKS.md`, compose needs `secrets/plan_api_key`, empty or holding an
It's a Plan API key, and `hub.config.yaml` the `plan` block of
`hub.config.example.yaml` (section 2):

```bash
(umask 022; touch secrets/plan_api_key)
```

## 8. Backups

Proxmox Backup Server backs the VM up nightly. Everything in the database
also lives on GitHub: to rebuild it, remove the volume and start again, and
the first start fills it (only the notification states are lost, and the
first run records them again without sending anything). The Hub's own
data is lost with it too: the planners' settings, the claims, the
history, and the GitHub authorizations people gave it (each allows it again
in Settings).

```bash
docker compose down
docker volume rm aurora-hub_pgdata
docker compose up -d
```

`docker compose run --rm hub --enable-source-maps dist/backfill-cli.js` fills it
again in place, then reads the history of merged PRs and releases (about
three minutes; its last line gives their counts).

The database keeps each webhook delivery GitHub sends, with its payload: a
handled one for 7 days (to tell a redelivery from a new event), a failed one
for 30. A daily purge deletes older ones, and expired sessions, the comments
and checks of PRs closed over 30 days ago, and check results nothing points
to, so it stays small. Postgres reuses the freed space but keeps the file's size. To give it
back to the disk once (after the first purge of a Hub that ran for months),
stop the Hub first: `VACUUM FULL` locks the table, so webhooks would fail
meanwhile, and it needs free disk for what it keeps.

```bash
docker compose stop hub
docker compose exec postgres psql -U hub -d hub -c 'VACUUM FULL webhook_deliveries'
docker compose start hub
```

With the App, webhooks GitHub sent meanwhile are asked for again on start
([github-app.md](github-app.md)); either way the next reconcile, within 10
minutes, reads what they would have changed.

## GitHub quota

With the App, everything runs on the App's own rate limit, roughly:

| Job                                     | Cost                                                                 |
| --------------------------------------- | -------------------------------------------------------------------- |
| Reconcile, every 10 minutes             | 4 points (open PRs) + 1 (repo state)                                 |
| Crash reports, with each reconcile      | 1 point per 100 changed since the last read                          |
| QA issues, with each reconcile          | 6 points per 100 changed since the last read; about 6 even with none |
| Open issues and the board, every 10 min | 3 points per 100 open issues (about 24)                              |
| Refresh after webhooks                  | 1 point per 25 PRs or main's CI; 3 per 50 issues                     |
| Merge-queue runs                        | 1 REST request per reconcile                                         |

With a token instead of the App, the issues are read every 30 minutes, and
all of it comes out of that account's 5,000 points an hour.

When GitHub rate-limits the Hub (the hour's quota used up, or a secondary
limit), the Hub stops asking until the time GitHub gives (`retry-after`, or
the quota's reset). A secondary limit that gives no time is waited out a
minute, then 2, 4… up to 15 minutes. GraphQL and REST have quotas of their
own: an empty one pauses only its requests. The sync's log says so once
(`grep paused`); other uses of GitHub log their own failures.
Meanwhile the dashboard shows what it last read, webhooks are still stored,
and sign-in checks count as GitHub not answering ([sign-in](github-app.md#sign-in)).
