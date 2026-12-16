# Maintaining the repository

The GitHub settings that go with the files of this repository
(`.github/`, `CONTRIBUTING.md`, `SECURITY.md`). They are set by hand, by
the repository's owner.

## Before making it public

- [ ] History scanned for secrets: `gitleaks git .` reports no leak.
- [ ] Commit e-mails: every commit of the history is public, author and
      e-mail included. Check `git log --format='%ae' | sort -u`.
- [ ] No real deployment address, token or recorded payload in the tree
      (`hub.example.org` in the docs; recordings in `.scratch/`).
- [ ] The images on the `pr-screenshots` branch show fixture data only:
      they become public too, and its ruleset keeps them there.
- [ ] Settings › General › Danger zone › **Change visibility** › Public.

## Settings › General

- Pull requests: allow **squash merging** only, default message "Pull request
  title and description"; **Always suggest updating pull request branches**;
  **Automatically delete head branches**.

## Settings › Rules › Rulesets: `main`

New branch ruleset, target the default branch, enforcement Active:

- **Restrict deletions** and **Block force pushes**.
- **Require a pull request before merging**: 1 approval, dismiss stale
  approvals on new commits, **require review from Code Owners**, require
  conversation resolution.
- **Require status checks to pass**: `check`, `e2e`, `image` and
  `title-and-description` (they appear once CI and the PR conventions check
  have run on a pull request), and require branches to be up to date.
- **Require linear history**.
- Bypass list: **Repository admin**, "For pull requests only". Until a
  second maintainer can approve, this lets the owner merge their own pull
  request once CI is green; the merge still goes through a pull request.
  The bypass skips every rule above, open review threads and CI included:
  `scripts/merge-pr.sh <n> --admin` checks them first
  ([Reviewing](reviewing.md#8-approve-and-merge)). It compares the branch
  with `main` again right before the merge, but GitHub's merge takes no
  base commit to match: a push to `main` in the second between the two
  gets through, and the pull request lands on a `main` its CI never ran
  with (`main`'s own CI then catches what breaks).

The required checks are named by their job, from any workflow: every job's
name stays unique across `.github/workflows/` (the desktop workflow's is
`desktop-check`, not `check`), or another workflow's job could stand in for
a required one.

No merge queue: GitHub offers one only to repositories owned by an
organization. "Require branches to be up to date" gives the same guarantee,
that what merges is what CI tested. Should the repository move to an
organization and use one, `ci.yml` and `codeql.yml` need a `merge_group:`
trigger, and the queue must not wait for `title-and-description`, which only
runs on a pull request.

## CodeRabbit

The [CodeRabbit](https://coderabbit.ai) GitHub App is installed on the
repository (its free plan for open-source repositories) and reviews every
pull request that is not a draft. Its settings are `.coderabbit.yaml`, a
code owner's to change (`.github/CODEOWNERS`); on a pull request from a
fork, it reads them from `main`, so a pull request can't loosen its own
review. "Require conversation resolution" above makes its threads hold the
merge; `scripts/merge-pr.sh` also waits for its review of the head
([Reviewing](reviewing.md#coderabbit)).

Anyone can talk with it in a thread, outside contributors included, and
what they say can teach it a learning that steers every later review. A
new learning waits 7 days (`knowledge_base.learnings.approval_delay`):
a maintainer approves or rejects it in CodeRabbit's dashboard
(Learnings) in that time, else it applies on its own. Reject one that
states a one-off preference or loosens a rule of AGENTS.md.

## Settings › Rules › Rulesets: release tags

New tag ruleset, target the tags `v*` and `desktop-v*`, enforcement Active:
**Restrict creations**, **Restrict updates**, **Restrict deletions**.
Bypass list: **Repository admin**. A `v*` tag publishes the image to
ghcr.io and a `desktop-v*` tag drafts the installers' release (see
Releases): only the owner tags a release, and a published tag never moves.

## Settings › Rules › Rulesets: `pr-screenshots`

New branch ruleset, target `pr-screenshots`, enforcement Active:
**Restrict deletions** and **Block force pushes**. The branch holds the
images of pull request descriptions (CONTRIBUTING.md, "Screenshots"), and
their links name its commits: a deleted branch or a rewritten history
breaks every description that shows one.

Rulesets need a public repository or GitHub Pro, for this one and `main`'s:
until then, only the rules in CONTRIBUTING.md and AGENTS.md protect the
branch.

## Settings › Actions › General

- Actions permissions: allow GitHub's actions and **select non-GitHub
  actions**: `docker/*`.
- **Require actions to be pinned to a full-length commit SHA**: on. Every
  workflow already pins its actions, and Dependabot moves the pins.
- **Fork pull request workflows from outside collaborators**: "Require
  approval for all outside collaborators".
- Workflow permissions: **Read repository contents and packages**, and do
  not allow Actions to create or approve pull requests. The release
  workflow asks for its own `contents` and `packages` rights, and the PR
  conventions check for `pull-requests: write` (it sets the type and area
  labels).

## Labels

The PR conventions check sets these from each title
(`scripts/pr-conventions.mjs`), and the release notes group by them
(`.github/release.yml`). They must exist: Dependabot skips a label that
doesn't (it asks for `dependencies` and `maintenance`), and the check would
create a missing one in a default colour.

- Types: `feature`, `fix`, `performance`, `docs`, `maintenance`, and
  `breaking` for a title with `!`.
- Areas: `web`, `server`, `auth`, `sync`, `widgets`, `priorities`, `notify`,
  `reporter`, `db`, `deploy`, `tooling`, `dependencies`.

A new type or area goes into the script, CONTRIBUTING.md's tables and this
list; then `scripts/setup-labels.sh` creates its label (`--dry-run` lists
what it would create). It creates only the missing ones, with the colours
of `scripts/labels.mjs`, and never changes or deletes a label. On a new
repository, it creates them all.

## Settings › Code security

- **Private vulnerability reporting**: on (SECURITY.md points to it).
- **Dependabot alerts** and **Dependabot security updates**: on.
  `.github/dependabot.yml` opens the weekly version updates.
- **Secret scanning** and **Push protection**: on (free on public
  repositories).
- **Code scanning**: the CodeQL workflow (`.github/workflows/codeql.yml`)
  runs once the repository is public; leave the default setup off.

## Releases

1. `main` green; bump `version` in `package.json` in a pull request if
   needed.
2. Tag from `main`: `git tag -a v0.2.0 -m "Aurora Hub 0.2.0"` then
   `git push origin v0.2.0`.
3. The Release workflow runs the CI checks, publishes
   `ghcr.io/<owner>/aurora-hub:0.2.0` (and `0.2`, `latest`) for amd64 and
   arm64, with an SBOM and a signed build provenance, and creates
   the GitHub release with notes from the pull requests merged since the
   previous `v*` release (a `desktop-v*` release in between doesn't count). A tag with a
   suffix (`v0.3.0-rc.1`) is a pre-release and does not move `latest`.
4. After the first release: the package's page (your profile › Packages ›
   aurora-hub) › Package settings › link it to this repository and, once
   the repository is public, make the package public.
5. On the server: `HUB_IMAGE=ghcr.io/<owner>/aurora-hub:0.2.0` in `.env`,
   then `docker compose pull hub && docker compose up -d`
   (`docs/deploy.md`, "Updating").
6. Archive the finished tasks of `TASKS.md` in a `docs` pull request:
   `scripts/npm.sh run archive-tasks -- --apply` (AGENTS.md, "TASKS.md").

The desktop app has its own tags (`desktop-v0.1.0`) and workflow, and its
release is a draft to publish: [Desktop › Releases](desktop.md#releases).

## The image

The image is about 260 MB: the server is bundled into one file
(`scripts/bundle.mjs`), so it carries no `node_modules`, on Google's
distroless Node image (no shell, no package manager, a non-root user).

`dist/web/THIRD-PARTY-LICENSES.txt`, served at `/THIRD-PARTY-LICENSES.txt`,
gives the bundled packages with their licence texts (names only, no
versions); the image also records each package and version under
`dist/sbom/`, where its SBOM scanner finds them.

`scripts/smoke-image.sh <image>` starts an image with Postgres and Redis and
checks that it runs; CI runs it on every pull request.
