# Aurora Hub: tasks

The open work, and what was finished since the last release. How to keep
it: [AGENTS.md, "TASKS.md"](AGENTS.md#tasksmd). Older finished tasks are in
[docs/TASKS_ARCHIVE.md](docs/TASKS_ARCHIVE.md); the work before this file
is in the merged pull requests.

✅ done (and checked on a deployment when it depends on one) · 🟡 merged,
not checked on a deployment yet · 🔧 in progress · ⬜ to do

## UI overhaul

One engine for a person's work, a home for each role, and a new shell, in
fifteen pull requests in this order. PR 4 can run beside PRs 1 to 3; the
role homes (8 to 11) need the engine and the shell; PR 13 can follow PR 3.

- ✅ PR 1: one engine for a person's work ([PR #64](https://github.com/Marakiinfinity/aurora-hub/pull/64), 2026-11-29): `buildMyWork` in `src/widgets/my-work.ts`, on the pipeline's lane rules moved to `src/domain/pipeline.ts`; maintainer items to maintainers, project items to planners; unit tests for every stage, reason and dedupe rule. No view used it yet.
  - ⬜ Later: a worktree left on a squash-merged branch reads as "no PR yet": the snapshot keeps no head branch for merged PRs.
  - ⬜ Later: a contributor-only person's own PRs and reviews carry the `contributor` role, where the plan says `dev`.
  - ⬜ Later: re-review and with-author follow the posted reviews and the author's commits until review claims (PR 14) replace them.
  - ⬜ Later: the `maintainer` role is a role name only; nothing checks write access.
- 🟡 PR 2: Today, My queue and the person pages from one engine ([PR #66](https://github.com/Marakiinfinity/aurora-hub/pull/66), 2026-11-29; task `personal-views-one-engine`): the same fixture gives the same items in Today and My queue; the legacy `MeModel` fields are gone.
  - To check once deployed: reload the pages left open on the old build (they break until then), then Today, My queue and a person's page list the same work.
  - ⬜ Later: the planners' Priorities preview still orders the board's Todo issues and anyone's PRs to review, not a person's whole Up next.
- ⬜ PR 3: your work over the API (`GET /api/me/work`), a badge in the nav, the title and the app icon, and Web Push when an item enters Act now, for the reasons each person picks in Settings.
- ⬜ PR 4: design tokens for type, spacing, surfaces and density; every rule of `style.css` on them, 4.5:1 text contrast in both themes.
- ⬜ PR 5: one row for every list (`<WorkRow>`) and a side panel for issues (`GET /api/issues/:number`), in Today, Reviews, Pull requests, Board and People.
- ⬜ PR 6: a sidebar with Me, Team and Project, and a page per card; the dashboard becomes Pulse, a Pull requests page replaces Ship (`/ship` redirects), a My machines page; every old URL still works.
- ⬜ PR 7: Today as a focus page: a next action card, stage sections, a Done today strip, role tags.
- ⬜ PR 8: a home for each role: `/` by role, a Start page setting, a role-aware Me zone.
- ⬜ PR 9: the Test bench for QA, each ready item naming its nightly or its release.
- ⬜ PR 10: Contribute explains itself: a contributor's pull requests grouped by whose move it is, with no team-only term.
- ⬜ PR 11: the planners' Control room, with View as.
- ⬜ PR 12: the keyboard (j/k, Enter, o, g t / g s / g b), palette actions, one filter bar with saved views.
- ⬜ PR 13: the tray app shows the Act now count and notifies for the same reasons as Web Push.
- ⬜ PR 14: review claims and the review queue, ports of the Aurora Viewer's `review-claim.ps1` and `review-queue.ps1` with parity tests.
- ⬜ PR 15, later, once PR 14 has run a while: the review queue over the API for the agents, in the JSON of `review-queue.ps1 -Json`.

## Priorities

- ⬜ After the next release is deployed, drop `queue_profiles.labels` with a migration: it is still written from the entries for one release so that a rollback to the previous image works ([PR #46](https://github.com/Marakiinfinity/aurora-hub/pull/46)). `MeModel.next` and `MeModel.issues`, kept for the same reason, went with PR #66.

## Access

- ⬜ Later: with several Hub processes, only the one that saved a sign-in team re-reads the members at once; the others list the old teams under People and Priorities for up to 10 minutes ([PR #53](https://github.com/Marakiinfinity/aurora-hub/pull/53)).
- ⬜ Later: rolling the image back past PR #53 signs out the people who are only on a team added in the browser.

## Desktop app

- ⬜ Run the tray app on Windows and macOS: only the Linux AppImage was tried ([PR #34](https://github.com/Marakiinfinity/aurora-hub/pull/34)).
- ⬜ Sign the Windows installer, once SignPath accepts the project.
- ⬜ The updater.

## Tooling

- ⬜ The browser test `navigate.spec.ts` › "search brings a card into view" fails about once in ten slow runs, on its `toBeInViewport` check.
- ✅ The agents' rules ported from the Aurora Viewer ([PR #68](https://github.com/Marakiinfinity/aurora-hub/pull/68); task `agent-rules-and-tasks`, 2026-11-29): the start of a session, the life of a task, issues, releases, talking to your human, and this file with `scripts/archive-tasks.mjs`, a port of the Viewer's `archive-tasks.ps1` (the same output on the Viewer's own TASKS.md).
  - ⬜ Later: a parity test against the Viewer's `archive-tasks.ps1`, like the other ports'.
- ✅ Tooling ported from the Aurora Viewer ([PR #69](https://github.com/Marakiinfinity/aurora-hub/pull/69); task `tooling-from-viewer`, 2026-11-29): `scripts/check.sh` (every check in order), the PR conventions check on a draft (`check-pr`), `scripts/setup-labels.sh` (creates the missing type and area labels), `scripts/issue-board.sh` (reads the board, moves only the Status), and the agents' hook `.claude/hooks/agent-rules.sh` (refuses forced pushes, pushes to main, touching `pr-screenshots` or `secrets/`, printing gh's token, and Node on the machine itself).
  - ⬜ Later: the hook on bash 3.2 (macOS) was not run, only bash 5.
  - ⬜ Later: the board's Status move was tested against a stub `gh` only, not on the real board.
