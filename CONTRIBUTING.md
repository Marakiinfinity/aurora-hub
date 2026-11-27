# Contributing to Aurora Hub

Thanks for helping. Aurora Hub is a small, self-hosted dashboard of the
Aurora Viewer team's GitHub work. These rules keep it safe to run on the open
internet and easy to review.

## Ground rules

- **Read-only toward GitHub.** The Hub reads through its GitHub App (or a
  read-only token) and webhooks. It never comments, labels, merges or writes
  anything to GitHub. A change that needs a write permission is a design
  discussion first: open an issue.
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

`scripts/npm.sh run format` fixes formatting. After a change to
`src/db/schema.ts`, generate its migration with
`scripts/npm.sh run db:generate -- --name <what-changed>` and commit it.

The parity test runs the real `prs.ps1` of the Aurora Viewer repository
against the same fixtures as the TypeScript port (`src/domain/pr-state.ts`).
It needs `pwsh` (CI has it). When the rules of `prs.ps1` change, the port,
its fixtures and `PRS_PS1_COMMIT` move together.

## Pull requests

1. Fork the repository (or, with write access, make a branch), and keep one
   topic per pull request.
2. Write tests with the change: pure rules (`src/domain/`, `src/widgets/`,
   `src/notify/`) get unit tests; a visible change gets a look in the
   browser, and a Playwright test when it changes what a card shows.
3. Run the commands above. CI runs the same checks, the browser tests and a
   Docker build; all three must pass.
4. Open the pull request with the template filled in. Screenshots of a UI
   change use fixture data, never a real deployment.
5. A maintainer reviews it. `src/auth/`, `src/webhooks/`, `src/http/` and
   `.github/` always need a code owner's review.

The first workflow run of a new contributor waits for a maintainer's
approval: that is normal.

## Commits

Clear messages in the imperative (`Show the runner's labels`), in English.
Pull requests are squash-merged, so the title becomes the commit on `main`.

## Licence

Aurora Hub is under the GNU General Public License v3.0 or later
([LICENSE](LICENSE)). By contributing, you agree that your contribution is
released under that licence.

## Security

Do not open a public issue for a vulnerability: see [SECURITY.md](SECURITY.md).
