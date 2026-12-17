# Contributing to Aurora Hub

Thanks for helping. Aurora Hub is a small, self-hosted dashboard of the
Aurora Viewer team's GitHub work. These rules keep it safe to run on the open
internet and easy to review.

## Ground rules

- **A narrow write path to GitHub.** The Hub reads through its GitHub App
  (or a read-only token) and webhooks. It writes only through
  `src/github/writes.ts`, the kinds [docs/writes.md](docs/writes.md) lists
  (assigning and unassigning someone on an issue, for now), each queued,
  recorded and switched on in `hub.config.yaml`, and only with the App. It
  never labels, merges, runs a workflow or changes a pull request. A new
  kind of write, or a change that needs a write permission, is a design
  discussion first: open an issue. (This is about the Hub itself: this
  repository's own CI labels its pull requests, below.)
- **No secret in the repository.** Secrets are files in `./secrets/` or
  environment variables (`NAME` or `NAME_FILE`), never in code, tests,
  fixtures or docs. Recorded GitHub payloads are sanitised first (see
  `test/fixtures/webhooks/README.md`): placeholder logins, made-up ids, no
  installation, avatar or e-mail field.
- **No personal data.** No real e-mail addresses, names or private URLs in
  commits, fixtures or screenshots. `hub.example.org` stands for a real
  deployment's address.
- **The App's permissions stay minimal.** Do not add a permission or a
  webhook event without saying why in the PR, and update the permission table
  of `docs/github-app.md` in the same PR.

## Set up

Only Docker is needed: `scripts/npm.sh` runs npm in a Node container.

```bash
scripts/npm.sh ci
scripts/npm.sh test            # unit and integration tests (PGlite, no services needed)
scripts/npm.sh run lint        # Biome
scripts/npm.sh run typecheck
scripts/npm.sh run build:web
NODE_IMAGE=mcr.microsoft.com/playwright:v1.65.1-noble scripts/npm.sh run test:e2e
```

`scripts/check.sh` runs the checks as CI does (lint, typecheck, the tests,
the web build, the browser tests; not `npm ci`) and stops at the first that
fails (`--no-e2e` to leave out the browser tests). A draft title and
description can be checked before the pull request exists:
`scripts/npm.sh run --silent check-pr -- --title "<title>" --body-file <file>`,
with the file inside the repository (`.scratch/` is ignored by git): the
check runs in a container that sees only the repository.

`scripts/npm.sh run format` fixes formatting. After a change to
`src/db/schema.ts`, generate its migration with
`scripts/npm.sh run db:generate -- --name <what-changed>` and commit it.
The tests' databases are migrated once per run (`test/helpers/global-db.ts`),
never inside a test: to test what a migration does to existing rows, add its
tag to `BEFORE` there and start from `testDbBefore('<tag>')`.

The desktop app (`desktop/`) is Rust: its own checks and setup are in
[docs/desktop.md](docs/desktop.md#developing), and its CI runs only when it
changes.

The parity tests run the real `prs.ps1`, `pr-description.ps1`,
`crash-triage.ps1` and `pr-slots.ps1` of the Aurora Viewer repository against
the same fixtures as their TypeScript ports (`src/domain/pr-state.ts`,
`src/domain/pr-description.ts`, `src/domain/crash-report.ts`,
`src/domain/pr-slots.ts`). They need `pwsh` (CI has it). When the rules of
one change, its port, its fixtures and its commit (`PRS_PS1_COMMIT`,
`PR_DESCRIPTION_COMMIT`, `CRASH_TRIAGE_COMMIT`, `PR_SLOTS_COMMIT`) move
together.

## Pull requests

1. Fork the repository (or, with write access, make a branch), and keep one
   topic per pull request.
2. Write tests with the change: pure rules (`src/domain/`, `src/widgets/`,
   `src/notify/`) get unit tests; a visible change gets a look in the
   browser, and a Playwright test when it changes what a card shows.
3. Run the commands above. CI runs the same checks, the browser tests and a
   Docker build; all three must pass.
4. Open the pull request with a title and a description that follow the
   rules below, and the template filled in, with the
   [screenshots](#screenshots) of a UI change. What the change leaves
   undone (a follow-up, a known limit, a check once deployed) goes under
   the description's `## Limits and follow-up`; a maintainer files it in
   the project's plan when the pull request is merged (AGENTS.md,
   "The Plan").
5. CodeRabbit, an automated reviewer, comments on it first, one thread per
   finding; every thread is answered and resolved before the merge
   ([docs/reviewing.md](docs/reviewing.md#coderabbit)). A maintainer
   reviews it, the way [docs/reviewing.md](docs/reviewing.md)
   describes: reading it first shows what a review looks for. The review is
   a comment: `## Changes requested` when something must change (push a
   commit of your own, not only a merge of `main`, and the pull request
   comes back to the queue), or `## Review` with its verdict. `src/auth/`, `src/webhooks/`, `src/http/` and
   `.github/` always need a code owner's review.

The workflow runs of an outside contributor wait for a maintainer's
approval, given once they have read what the runs would do: that is
normal.

## Pull request titles and descriptions

Pull requests are squash-merged, so the title becomes the commit on `main`
and a line of the release notes. It is `type(area): summary`, in English, at
most 100 characters:

```text
feat(web): a live timer in the merge queue card
fix(sync, db): keep the board Priority of closed issues
feat(priorities)!: profiles live in the database
```

| Type       | For                                 | Label         |
| ---------- | ----------------------------------- | ------------- |
| `feat`     | a new feature or card               | `feature`     |
| `fix`      | a bug fix                           | `fix`         |
| `perf`     | faster or lighter, same behaviour   | `performance` |
| `docs`     | documentation only                  | `docs`        |
| `refactor` | code changed, behaviour the same    | `maintenance` |
| `test`     | tests only                          | `maintenance` |
| `ci`       | CI workflows                        | `maintenance` |
| `build`    | the build or the image              | `maintenance` |
| `chore`    | tooling, dependencies, housekeeping | `maintenance` |
| `revert`   | undoes an earlier change            | `maintenance` |

| Area         | What                                                    |
| ------------ | ------------------------------------------------------- |
| `web`        | the web app (`web/`)                                    |
| `server`     | the HTTP API and the websocket (`src/http`)             |
| `auth`       | sign-in, sessions and API tokens (`src/auth`)           |
| `sync`       | reading GitHub: webhooks, GraphQL, reconcile            |
| `widgets`    | the cards and their rules (`src/widgets`, `src/domain`) |
| `priorities` | My queue's order and profiles                           |
| `notify`     | Discord, Web Push and the calendar feed                 |
| `reporter`   | the agent task reporter                                 |
| `db`         | the schema and migrations                               |
| `deploy`     | Dockerfile, compose, releases and the deploy guide      |
| `tooling`    | CI, scripts and repository settings                     |
| `deps`       | dependencies (Dependabot's `deps` and `deps-dev`)       |

Several areas are separated by commas: `fix(sync, db): …`. A `!` after the
area (`feat(db)!: …`) marks a change that needs a step when updating
(settings, database, deployment): it gets the `breaking` label and leads the
release notes.

The area is required. GitHub's **Revert** button (`Revert "<title>"`, body
`Reverts owner/repo#n`) is accepted as it is, filed as maintenance.

The description starts with `Closes #n`, `Refs #n` or `No issue`, then the
template's sections: **What it is for** (2 or 3 sentences, from the user's
side) is filled in, **What changes** and **Tests** are there.

The **PR conventions** check (`.github/workflows/pr-conventions.yml`, rules
in `scripts/pr-conventions.mjs`) checks both on every change and sets the
type and area labels from the title. Editing the title or the description
runs it again. The release notes group the merged pull requests by those
labels (`.github/release.yml`).

## Screenshots

A UI change shows each state it changes in the description, in the light
and dark themes and at a phone's width when they differ. Take them against
fixture data (`test/e2e/serve.ts`), never a real deployment: no real login,
name, repository or address.

With write access, put them on the `pr-screenshots` branch, from the pull
request's branch:

```bash
scripts/pr-screenshots.sh .scratch/clash-light.png .scratch/clash-dark.png
```

It commits them to a folder named after your branch
(`feat/merge-queue-timer/`), pushes, and prints the Markdown to paste into
the description; write alt text that says what each one shows, and for a
phone-width image use `<img src="…" alt="…" width="300">` so it isn't
stretched. The links name the commit, so a later push never changes what an
older description shows; to change an image, run it again and replace the
link. Images are at most 2 MB: everyone who clones the repository
downloads the branch. Delete them from `.scratch/` once pushed, or
`scripts/end-task.sh` keeps the worktree.

`pr-screenshots` holds only these images and its README: it is never
merged, never a pull request's base, never branched from, and never
force-pushed. From a fork, drop the images into the description on GitHub
instead.

## Commits

Clear messages in the imperative (`Show the runner's labels`), in English.

## Licence

Aurora Hub is under the GNU General Public License v3.0 or later
([LICENSE](LICENSE)). By contributing, you agree that your contribution is
released under that licence.

## Security

Do not open a public issue for a vulnerability: see [SECURITY.md](SECURITY.md).
