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
- 🟡 PR 3: your work over the API, the Act now count, and pushes for what enters Act now ([PR #67](https://github.com/Marakiinfinity/aurora-hub/pull/67), 2026-11-29; task `act-now-badge-and-pushes`): `GET /api/me/work`; the count on Today's link, the tab title and the app icon; Settings › Notifications picks the reasons (a waiting session by default), each item announced once; migration `0026_push-reasons`.
  - To check once deployed: turn on a reason besides sessions on a device, make a PR of yours go red: one notification, opening Today; the installed app's icon shows the count.
  - ⬜ Later: an item whose time moves while it stays in Act now (a conflicting PR then reviewed) is announced again.
  - ⬜ Later: the pushes are sent within the widget recompute; with many subscribers the next refresh waits on them.
- 🟡 PR 4: design tokens for type, spacing, surfaces and density ([PR #70](https://github.com/Marakiinfinity/aurora-hub/pull/70), 2026-11-29; task `design-tokens`): every rule of `style.css` on six sizes, six steps and four surfaces (`docs/design.md`), the dark theme's navy, Settings › Density; `test/web/contrast.test.ts` keeps 4.5:1 in both themes.
  - To check once deployed: both themes and Compact on the real data; the bar on the widths people use.
  - ⬜ Later: the phone layout at 720 px was not looked at.
- 🟡 PR 5: one row for every list and a side panel for issues ([PR #72](https://github.com/Marakiinfinity/aurora-hub/pull/72), 2026-11-29; task `work-row-and-issue-panel`): `web/src/WorkRow.tsx` in Today, My queue, a person's page, the PR cards and the Board, a reason in words, at most two tags, an avatar, an age coloured only when slow or stuck; `GET /api/issues/:number` and its panel.
  - To check once deployed: an issue's panel on real issues (claims, QA, epics, merged PRs).
  - ⬜ Later: the Reviews page doesn't exist yet: it takes the row in PR 14.
- 🟡 PR 6a: a sidebar with Me, Team and Project, and a page per card ([PR #73](https://github.com/Marakiinfinity/aurora-hub/pull/73), 2026-11-29; task `sidebar-and-pages`): `web/src/nav.ts` holds which pages each role is offered (`test/web/nav.test.ts`), read by the sidebar, the phone's tab bar and search; an icon rail under 1200 px; `/people`, `/builds`, `/board`, `/epics`, `/crashes`, `/tasks` and `/activity`; the old addresses unchanged.
  - To check once deployed: each role's sidebar on the real teams (a QA alone, a contributor, a planner); the rail and the tab bar on the devices people use.
  - ⬜ Later: My PRs and Reviews pages come with PR 14 (Today has a My PRs strip since PR 7).
  - ⬜ Later: the rail names its pages on hover only; a keyboard user tabbing through it sees no name.
  - ✅ Beside the sidebar the dashboard fitted a column fewer: Pulse replaced it in PR 6c.
  - ⬜ Later: the page's title in the bar repeats the heading under it on Today and the QA page.
- 🟡 PR 6b: a Pull requests page replaces Ship and the five PR cards ([PR #74](https://github.com/Marakiinfinity/aurora-hub/pull/74), 2026-11-29; task `pull-requests-page`; done before Pulse, so that no card is left without a page): every open PR once in its lane (`src/widgets/pulls.ts`, widget `pulls` in place of `ship`), held ones last, the Priority of the issues it closes; views (All, Stuck, Contributors', Needs a decision, Mine) and a sort; `/ship` leads there; what landed since the nightly moves to Builds.
  - To check once deployed: the lanes and the stuck ones against what the team knows of its PRs; a decision's notes; the Contributors' view with real outside PRs.
  - ✅ The views and the sort are in the address, with a `lane:` filter term and saved views, since PR 12b.
  - ⬜ Later: a PR's review claim (Claimed by) comes with PR 14.
  - ⬜ Later: a PR held by another configured label (`hiddenLabels`) reads "On hold", not its label.
- 🟡 PR 6c: Pulse in place of the dashboard, and a My machines page ([PR #75](https://github.com/Marakiinfinity/aurora-hub/pull/75), 2026-11-29; task `pulse-and-machines`): `/pulse` (`web/src/Pulse.tsx`), fixed tiles each opening its page, from the models the pages read (You, main and builds, pull requests by lane, merge queue, board, milestones, contributors, crashes this week, latest), the team's tiles a dev's and a planner's; the layout editor, the masonry and My queue's card removed; `/` opens Pulse (Contribute for a contributor alone); `/machines` (`web/src/Machines.tsx`): each PC's reporter and version, last report, tasks and sessions, waiting first, or how to set one up.
  - To check once deployed: Pulse's numbers against the pages behind them; My machines with the desktop app and with the script, one PC offline.
  - ⬜ Later: Pulse's builds tile has no strip of the last 7 nightlies (no model holds them), and a lane's bar doesn't open Pull requests on that lane (`lane:` exists since PR 12b, but each bar sits inside the tile's one link).
  - ✅ `/` became each role's home in PR 8; Pulse stays at `/pulse`.
- 🟡 PR 7: Today as a focus page ([PR #76](https://github.com/Marakiinfinity/aurora-hub/pull/76), 2026-11-29; task `today-focus`): a next action card on top; Act now and Up next under headings kept in view, hints behind info icons, an empty stage one line; In flight, Waiting on others and Parked folded to a line each; beside them Done today (reviews posted and PRs merged since your midnight: `done` in the `today` model), My PRs through the pipeline's steps, My machines (one line without a reporter) and main.
  - To check once deployed: Done today across midnight in your timezone; the next action for a dev, a QA and a planner; the side column on a phone.
  - ⬜ Later: the next action of a session or a task says which PC, with no way to answer from the Hub.
  - ⬜ Later: Done today counts a PR reviewed once however many reviews; a reader whose access shows only some PRs loses a review once its PR is merged (the scoped snapshot keeps open PRs' reviews).
- 🟡 PR 8: a home for each role ([PR #77](https://github.com/Marakiinfinity/aurora-hub/pull/77), 2026-11-29; task `role-homes`): `/` and the logo lead to your roles' home (`homeOf` in `web/src/nav.ts`: a contributor alone to Contribute, a QA alone to the QA page, anyone else and a planner to Today); Settings › Start page chooses another for this browser; a switcher under the logo opens each home of a person whose roles lead to two or more; the sidebar's Me zone already follows the roles (PR 6a).
  - To check once deployed: each kind of person landing on their home; the switcher for a dev who is also a QA.
  - ✅ A planner's home is the Control room (`/plan`) since PR 11a.
- 🟡 PR 9: the Test bench for QA ([#78](https://github.com/Marakiinfinity/aurora-hub/pull/78), 2026-11-29; task `test-bench`): the QA page's Mine tab (`web/src/Bench.tsx`, `src/widgets/bench.ts`): ready to test with the fix's PR, its first nightly and stable release by time (`src/domain/builds.ts`), not in a build yet, coming your way, the latest nightly to download, crashes since it, the last 30 days; the Team tab is the page as it was; on the bench only, a QA sees the PRs that close an issue given to them, as number, title, state and merged at (`fixesGiven` in `src/access/access.ts`).
  - To check once deployed: a QA's bench against the real board and releases (the nightly named for each fix); the downloads.
  - ⬜ Later: builds are matched by time, not by commit (a build cut without the fix would still be named).
  - ⬜ Later: no median time to test yet (the mockup's second figure).
  - ⬜ Later: `GET /api/qa` reads the merged fixes of the last 120 days on each call, with no index on `merged_at`: cheap at a few thousand PRs, an index or the snapshot if it grows.
  - ⬜ Later: Today's To test also counts issues whose fix is open or in no build yet; the bench's Ready to test doesn't. Align them if the owner wants.
- 🟡 PR 10: Contribute explains itself ([#79](https://github.com/Marakiinfinity/aurora-hub/pull/79), 2026-11-29; task `contribute-explained`): a contributor's open PRs grouped by whose move it is (`src/widgets/your-prs.ts`, from the work engine's reasons), each with its status in one plain sentence, the reviewer named from their side, and a five-step track (`web/src/YourPrs.tsx`); the description as a chip while `needs-description`; with a reporter, the PR their agent is on, their waiting sessions and machines; their review slots; a first-time guide that folds after their first merge; no team-only term.
  - ⬜ Later: the guide's "build the viewer" link is the repository's README; a link of its own if the viewer gets a build page.
  - ⬜ Later: who will review an outside PR next is unknown until the review queue (PR 14): "Waiting for a review" names nobody yet.
  - ⬜ Later: `GET /api/contribute` asks the database for a merged PR of theirs while GitHub hasn't called them a contributor, with no index on the author: cheap at today's size.
- 🟡 PR 11a: the planners' Control room ([#80](https://github.com/Marakiinfinity/aurora-hub/pull/80), 2026-11-29; task `control-room`): `/plan`, their home (`web/src/ControlRoom.tsx`, `GET /api/plan`, `src/widgets/control-room.ts`): the flow (the wait for a first review, contributors' against the team's; the merge queue; stuck PRs; outside PRs in line), the project manager's items and never a maintainer's, the Triage inbox with GitHub's links and Offer, steering links to the windows, and each person's load from their own work (cached per snapshot); the Act now count stays on Today's entry.
  - To check once deployed: the team load against each person's Today; the first-review medians on the real PRs.
  - ⬜ Later: a person's load runs their work on the whole snapshot, not the one their access scopes: a little more than their own Today when their rule hides some.
- 🟡 PR 11b: the steering as pages ([#81](https://github.com/Marakiinfinity/aurora-hub/pull/81), 2026-11-29; task `steering-pages`): Priorities (`/plan/priorities`), Access (`/plan/access`) and Offers (`/plan/offers`, the planners' Contribute; their `/contribute` leads there) are pages under the Control room instead of windows; the sidebar's foot, Today's focus line and the Control room's steering link to them; search offers them to whoever they are for.
  - ⬜ Later: an edit left open (a profile, own labels, a rule) is dropped without a word when leaving the page, as closing the window did.
  - ⬜ Later: `/api/priorities` answers anyone signed in (as before): a contributor or a QA who types `/plan/priorities` reads the profiles and the people listed. Narrow it if the owner wants.
- 🟡 PR 11c: View as ([#83](https://github.com/Marakiinfinity/aurora-hub/pull/83), 2026-11-29; task `view-as`): `/plan/as/<login>` draws that person's home (as their roles lead them to it) with their data as their access scopes it, read only (`web/src/ViewAsPage.tsx`, `web/src/viewAs.tsx`); their reads under `/api/plan/as/<login>/...` answer exactly what their own do (`src/http/viewer.ts` `viewAsOf`, planners only, whoever signs in now); no write is offered (`data-writes` marks the controls left out); a picker at the top of the Control room.
  - ⬜ Later: a viewed home refreshes every minute, not live as the person's own.
  - ⬜ Later: the side panels a row opens (a PR, an issue) are the planner's own, who sees everything: not scoped to the person viewed.
- 🟡 PR 12a: the keyboard, the search's actions and a dot for what's new ([#84](https://github.com/Marakiinfinity/aurora-hub/pull/84), 2026-11-29; task `keyboard`): j/k along a list's rows, Enter opens the row's side panel, o GitHub, g t / g s / g b to Today, Pull requests and the Board, ? Settings at the keys (`web/src/keys.tsx`, one `SHORTCUTS` table for both); the search's actions (`web/src/actions.tsx`: Settings, keys, theme, density, copy link, reload, sign out); a violet dot, named with what changed, instead of the change tag; the single-letter keys can be turned off in Settings (WCAG 2.1.4).
  - ⬜ Later: on a phone, what changed on a PR is in the header chip's list only (the dot's name shows on hover).
- 🟡 PR 12b: one filter bar on the list pages ([#85](https://github.com/Marakiinfinity/aurora-hub/pull/85), 2026-11-29; task `filter-bar`): `web/src/FilterBar.tsx` on Pull requests, People, Builds, Board and Tasks: the search, the page's controls, its views with counts and its sort, all in the address (`setParams`/`useParam` in `web/src/route.ts`), and views saved by name in this browser; the PRs' filter reads `lane:` on Pull requests; the header's filter button gives way to the bar.
  - ⬜ Later: saved views stay in one browser; across devices they would need the server.
- 🟡 PR 13: the tray app shows the Act now count and notifies for the same reasons as Web Push ([#87](https://github.com/Marakiinfinity/aurora-hub/pull/87), 2026-11-29; task `tray-count`): `GET /api/work/act` on the report token (`src/work/act.ts`): the sidebar badge's count and, for the person's push reasons, opaque ids with their reason, no title or number (the owner's choice); the app shows the count in the tooltip, the menu and next to the icon (macOS, Linux), and notifies new ones by reason as Web Push does (the first answer from a Hub and a reason just picked silent, ids remembered two days in `notices.json`).
  - ⬜ Later: a notice opens nothing when clicked (its text says to open the Hub).
  - To check once deployed: the count against the badge, a notification on Windows, macOS and Linux; a desktop release (`desktop-v*`) to ship it.
- 🟡 The Priorities are the planners' alone ([#89](https://github.com/Marakiinfinity/aurora-hub/pull/89), 2026-11-29; task `priorities-planners`), the owner's decision after PR 11b: `GET /api/priorities` and its preview refuse anyone else; the sidebar's foot, Today's order line and search offer the page to the planners only, and the page tells anyone else so; a person's page leaves their profile, the entry that placed each item and the limits off for a reader who is neither a planner nor them.
  - To check once deployed: a dev refused at `/plan/priorities` and on the API; their own Today still saying how it is ordered.
- ⬜ PR 14: review claims and the review queue, ports of the Aurora Viewer's `review-claim.ps1` and `review-queue.ps1` with parity tests.
- ⬜ PR 15, later, once PR 14 has run a while: the review queue over the API for the agents, in the JSON of `review-queue.ps1 -Json`.
- 🟡 A role selector in place of PR 8's switcher (No issue, [PR #91](https://github.com/Marakiinfinity/aurora-hub/pull/91), 2026-11-30; task `role-selector`): someone with several roles picks Planner, Dev, QA… or All (the default) under the logo, kept in the browser (`web/src/roleView.ts`); the sidebar, the tab bar, the footer, the homes, Today (its items, stages and Parked, `parkedBy` in the `today` model) and Pulse's You tile follow the role picked; each button counts its role's Act now; search has the choices for the rail; the server's answers, the tab title's count, the pushes and the tray don't change.
  - To check once deployed: a dev planner's Planner and Dev views against the real board (no dev item in Planner, no planner item in Dev); the counts on the buttons against Today in each view; the choice kept after a reload.
  - ⬜ Later: the rail (under 1200 px) has no buttons; the role is picked from search there.
  - ⬜ Later: a person's page and the Control room's load still show all of someone's roles together.
- 🟡 The Control room updated: the forgotten work, the team's load by group and six cards ([PR #93](https://github.com/Marakiinfinity/aurora-hub/pull/93); task `control-room-update`): Needs you gains a QA quiet 3 days, no QA named, the reporter answered or not for 14 days, Todo assigned and untouched, an offer not taken for 7 days, and a contributor free since their merge with an issue to offer them, with filters (All, QA, Users, Contributors, Stalled, Blocked) and the Hub's moves on the rows (Offer, Withdraw, Release); no milestone item any more. Team load in a narrow column: Devs (Issues, PRs), QA (To test) and Contributors (eight with work on, the rest on Offers), each piece of work once. Six cards instead of the four tiles: where the time goes, review wait, QA queue, bugs in vs out, crash health, waiting to ship (the Releases page's rule). The reporter's latest comment on an issue waiting for them is read (migration `0029_reporter-commented-at`, which asks those issues to be read again once).
  - To check once deployed: after the first sync, an issue in Waiting for user response its reporter commented on shows under Users as "Move it on"; Team load lists every dev and QA; Waiting to ship counts what `/releases` shows on top, and its split adds up to it.
  - ⬜ Later: Review wait and the QA queue have no trend: the Hub keeps no history of open PRs or of the queue.
  - ⬜ Later: Where the time goes has no coding stage (the Hub knows no time work on an issue started), and its first review stage covers 30 days only (a closed PR's comments are kept 30 days).
  - ⬜ Later: a bug closed by the list sync rather than a webhook has no close date, and Bugs in vs out misses it.
  - ⬜ Later: "the reporter answered" reads the issue's author: an issue a team member opened for a user counts that member's own comment as the answer. And "QA quiet" counts from the issue's last change too, as the Hub keeps no time a QA was named: any comment on it restarts the 3 days.

## Priorities

- ⬜ After the next release is deployed, drop `queue_profiles.labels` with a migration: it is still written from the entries for one release so that a rollback to the previous image works ([PR #46](https://github.com/Marakiinfinity/aurora-hub/pull/46)). `MeModel.next` and `MeModel.issues`, kept for the same reason, went with PR #66.

## Issues and PRs

- 🟡 A PR's `Refs #n` line links it to the issue (task `claimed-issue-prs`, 2026-11-30): GitHub links only `Closes #n`, so an issue whose PR says `Refs #n` (the Viewer template's line while a part or a validation stays open) showed no PR, its claim on Contribute included. The Hub reads those lines (`src/domain/issue-refs.ts`, column `refs_issues`, migration `0027_pr-refs-issues` backfilling the stored descriptions) and counts them wherever it ties issues to PRs; the PR panel lists them under Refs.
  - To check once deployed: #1859 shows #5175 under Claimed on Contribute, and #5175's panel lists #1859 under Refs.
  - ⬜ Later: merged and closed PRs keep the migration's simpler reading (the first `#n` of each `Refs` line); only open PRs are read again. Reading them again would cost a backfill of the merged PRs.
  - ⬜ Later: a `Refs` line inside a code block counts; `- Refs #n`, `**Refs** #n` and `Refs #1 #2` (no separator) don't.
- 🟡 Done today counts the PRs you merged, not only those you wrote (task `done-today-merged-by`, 2026-11-30): a contributor's PR a maintainer merged counted for no one but its author. The Hub keeps who merged each PR (`mergedBy` in the PR query and the `pull_request` webhook, column `merged_by`, migration `0028_pr-merged-by`); the count is your PRs merged plus anyone's you merged, each once.
  - To check once deployed: run the backfill once (`docker compose run --rm hub --enable-source-maps dist/backfill-cli.js`) so the last 30 merged PRs get who merged them; then merge a contributor's PR: Done today's merged count goes up by one.
  - ⬜ Later: a reader whose access shows only their own PRs doesn't count a PR of someone else's they merged: the snapshot's merges are scoped by author.
  - ⬜ Later: a bot's PR you merged (Dependabot) doesn't count: the snapshot's merges leave bots out, for Pulse.
- 🟡 Releases: the PRs merged between stable releases ([PR #92](https://github.com/Marakiinfinity/aurora-hub/pull/92), 2026-11-30; task `release-changes`): `/releases` (under Team, `web/src/Releases.tsx`, `GET /api/releases`, the rule `src/widgets/releases.ts`) lists each stable release, the newest first and each folded to its line until opened (the owner's choice), with the PRs merged since the one before (when each merged, who made it, who merged it), and on top what has merged since the latest; Pulse has a Releases tile. Stable releases only (the owner's choice): not a prerelease, and a plain version tag, so the nightlies and the file packs (`ffmpeg-1`, `media-plugins-3`) split nothing (Builds and the Test bench now take no file pack for a stable release either); a PR is in the first one published after it merged, as the Test bench has it. After the backfill, apart, the Hub reads the whole history (`src/sync/history.ts`: every release and merged PR, ~100 points, ~3 minutes; at start-up in the background until read once, and in `npm run backfill`), filling only who merged a PR the Hub already holds, and marking merged one it holds as closed.
  - To check once deployed: nothing to run, the first start after the update reads the history in the background (`history read` in the log about three minutes after start-up, about 53 releases and 2,450 merged PRs; on `history not read`, restart or run the backfill); then `/releases` lists 37 stable releases back to v0.1.0, v0.9.14 with the PRs merged after v0.9.13 and who merged each, and Pulse's tile the same count.
  - Expect: the calendar feed gains the older releases as events (it lists up to 200); search, a person's page and an issue's panel find the old merged PRs too.
  - ⬜ Later: the issue panel's merged PRs and a scoped reader's search take their SQL limit before the access filter; with the whole history a contributor may get fewer of their own matches.

## Access

- ⬜ Later: with several Hub processes, only the one that saved a sign-in team re-reads the members at once; the others list the old teams under People and Priorities for up to 10 minutes ([PR #53](https://github.com/Marakiinfinity/aurora-hub/pull/53)).
- ⬜ Later: rolling the image back past PR #53 signs out the people who are only on a team added in the browser.
- 🟡 Pulse, Builds and the Project zone for QAs and contributors ([PR #86](https://github.com/Marakiinfinity/aurora-hub/pull/86), 2026-11-29; task `contributor-qa-project-pulse`): the sidebar offers Pulse, Builds, the Board, Epics and milestones, Crashes and Tasks to every role (`everyone` in `web/src/nav.ts`); Pulse's board tile follows the Board; what each shows stays the Access rule's.
  - To check once deployed: a contributor's and a QA alone's sidebar and phone tab bar; their Board and Pulse against their Access rule (a contributor's own issues, a QA's crash label).
- ✅ Owners turn their planner access on or off ([PR #102](https://github.com/Marakiinfinity/aurora-hub/pull/102), 2026-12-04; task `owner-planner-switch`): Settings › Planner access is each owner's own switch, on until they turn it off (the owner's choice: their switch, not the config's); off, they see what their other roles show and stay an owner, let in and offered the switch again; a planner role from a team or login stays; `PUT /api/me/owner/planner` (session only, owners only), kept in `sync_meta` with the account, so a moved pin starts on; the Team page's ways in say "owner, planner off".
  - ⬜ Later: the Team page's "owner, planner off" goes by login, like the roster's other owner marks (display only: the server checks the pinned account).
  - ⬜ Later: a page left open in another tab keeps its planner cards until its socket's next session check (up to 30 seconds) and its next read of `/api/me`.
- ✅ Sign out works from the page ([PR #103](https://github.com/Marakiinfinity/aurora-hub/pull/103), 2026-12-04; task `sign-out-form`): the sidebar's Sign out button (and the search's action) posts a form, which the Hub answered with a 415 since its first version, so the session never ended; `/auth/logout` now takes the form's content type, in a scope of its own (every other route still refuses form posts), and refuses a post from another origin, so no other site can sign people out; a unit test and a browser test sign out as a browser does.

## Team page

One Team page in place of Access and Priorities: one roster of who signs in,
fixed roles, and Focus + Areas for the order of the work
([#94](https://github.com/Marakiinfinity/aurora-hub/issues/94)). Four pull
requests, in this order.

- 🟡 PR 1: one roster, and planners as a role ([#94](https://github.com/Marakiinfinity/aurora-hub/issues/94), [PR #95](https://github.com/Marakiinfinity/aurora-hub/pull/95); task `team-roster`): `src/auth/roster.ts` lists everyone who may sign in (the sign-in teams, the sign-in logins, the config's `owners`) with how they get in, for every People list; `planner` is a role like any other; `owners:` (the older `planners:` read as it) are planners whatever the teams, each pinned to the GitHub account that first signs in with the login; `signIn.teams` is added to the Access page unless a planner removed it, then edited there.
  - To check once deployed: the history says the config's teams were added; the planners still open the Control room, Access and Priorities; the Access page's People list names each person once, the owners marked.
  - ⬜ Later: rolling back to an image before this PR needs `planners:` in hub.config.yaml again if it was renamed to `owners:`.
  - ⬜ Later: when the roster can't be read, the Control room's team load is empty rather than listing the planners.
  - ⬜ Later: the roster marks an owner's login as a planner before anyone signs in with it, and even when the account holding it now isn't the pinned one (display only: the server checks the pin).
- 🟡 PR 2: fixed roles and the access table, with a person's exceptions ([#94](https://github.com/Marakiinfinity/aurora-hub/issues/94), [PR #98](https://github.com/Marakiinfinity/aurora-hub/pull/98); task `team-roles`): the roles are Planner, Maintainer, Dev, QA and Contributor (`ROLES`), the only ones a team or login can give; the Access page's role table has a row per role and a menu per cell, saved as it changes (the Planner row locked); a person's own rule becomes exceptions on top of their roles' rule (another level, or labels they also see), shown as tags; migration 0030 turns any other role into `contributor` (the owner's choice), drops its rule and says so in the history; a config team with another role is added as `contributor`.
  - To check once deployed: the history lists each team or login that became a contributor (none if every role was one of the five); the access table shows the five roles with the levels the rules had; a person who had their own rule shows it as exception tags and sees what they saw (plus their roles' labels, if a role has some).
  - ⬜ Later: an exception's labels apply to PRs or to issues, set apart; the issue asked for one "also sees label X" for both.
  - ⬜ Later: rolling back to an image before this PR reads exceptions that set only some levels as a rule missing the others (docs/access.md, Upgrading).
- 🟡 PR 3: Focus + Areas in place of the profiles ([#94](https://github.com/Marakiinfinity/aurora-hub/issues/94), [PR #99](https://github.com/Marakiinfinity/aurora-hub/pull/99); task `team-focus`): the team's Focus (up to three labels, milestones or epics, ending on a date or when a milestone ships, or following the oldest open milestone; Focus first or Focus only) orders everyone's work after the board Priority, then each person's areas (labels, shared with a warning), then time waiting; "reviews before new work" is one team switch; an ended Focus orders nothing and the Control room asks a planner to renew it; a contributor's areas offer them issues; migration 0031 turns the team focus into the Focus with no end and each profile in use into its person's areas (the owner's choices); the Priorities page is rebuilt for them.
  - To check once deployed: the Priorities page shows the Focus from the team focus and each person's areas, the history says so; the Control room asks for the Focus's end; Today's order line names the Focus.
  - ⬜ Later: drop `queue_profiles` and `queue_choices` (kept, unread, so a rollback finds them) after the next release, with the `queue_profiles.labels` line above.
  - ⬜ Later: an ended Focus stops ordering at the next recompute (within 10 minutes, with GitHub sync running), not at its exact time; a PR's own milestone isn't read, only its issues'.
  - ⬜ Later: the Control room asks about the Focus in a line at its top, not as a Needs you item; renewing opens the Team page, whose Focus card edits it.
- 🟡 PR 4: the Team page ([#94](https://github.com/Marakiinfinity/aurora-hub/issues/94), [PR #100](https://github.com/Marakiinfinity/aurora-hub/pull/100); task `team-page`): one page at `/plan/team` in place of Access and Priorities (their addresses lead to it): the Focus and reviews first at the top; tabs, each at its own address, for People (the roster as a table: roles, areas, access, ways in, last seen; a row opens a side panel with that person's exceptions, role by login and areas), Who sees what, Ways in and one History; one Team link at the sidebar's foot, Today's order line and the Control room's steering lead to it.
  - To check once deployed: the sidebar's foot shows Team, not Priorities and Access; an old bookmark to `/plan/access` or `/plan/priorities` opens the Team page; the roster lists everyone once, with their last sign-in.
  - ⬜ Later: the roster has no filter or sort; with a large team, a search box or sorting by a column.

## Agents and GitHub writes

Agents read the Hub without a session, a narrow write path to GitHub
(assign, unassign, comment, close, reopen, the board's Status), claims as
GitHub assignments and the QA suite ([#101](https://github.com/Marakiinfinity/aurora-hub/issues/101)),
in eleven pull requests; 1 to 3 don't depend on the writes.

- 🟡 PR 1: tokens expire, and say how they were last used ([#101](https://github.com/Marakiinfinity/aurora-hub/issues/101); task `agent-tokens`): a new token lasts 30, 90 or 365 days or never, picked in Settings (90 by default, never for a report token, the owner's choice), and an expired one gets a 401 that says so; it stays listed a month, then goes when its owner makes another; tokens made before stay as they were (never); the list shows when each expires (a warning in its last week) and the request it last made (`last_route`, at most once a minute, the owner's choice over a history of daily counts); `GET /api/me` with a token gives `token` (`{ scope, expiresAt }`); an agent's token is a read token (the owner's choice: no narrower kind). Migration `0032_token-expiry`.
  - To check once deployed: the tokens made before still work and show no expiry; a new read token shows "expires in 90 d", and its last request shows once it is used.
  - ⬜ Later: rolling the image back past this PR lets expired tokens work again until they are revoked (the older image doesn't read `expires_at`).
- 🟡 PR 2: Today for agents, `GET /api/v1/today` ([#101](https://github.com/Marakiinfinity/aurora-hub/issues/101); task `agent-api-v1`): the reader's Today in a shape that holds still (version 1), each item with its next step in words (`NEXT_STEP`, one per reason code, `src/widgets/agent-today.ts`); `role=` narrows it as the role selector does (`viewOfRole`, now one rule in `src/access/access.ts` for both), `stage=` lists some stages; Markdown on `Accept: text/markdown` or `format=md`, a title's Markdown made inert; a weak ETag on what it holds, so polling gets a 304 while nothing changed; every answer says the titles are data written by others; `GET /api/v1/openapi.json` (no token: no data) describes it and the reads its items lead to (the owner's choice: no copies of those under `/v1`).
  - To check once deployed: `curl -H "Authorization: Bearer hub_…" "https://<the Hub>/api/v1/today?format=md"` with your read token gives your Today, the items Today shows; sent again with the ETag it got, a 304.
- ⬜ PR 2b: a stream of changes for agents (server-sent events: "your Today changed"), its token checked again every 30 seconds (the owner's choice: apart from PR 2).
- ⬜ PR 3: an MCP endpoint, reads only.
- ⬜ PR 4 to 11: the write path, writing as the person, comment and close, QA steps, test runs and reports, agents' drafts, review claims ([#101](https://github.com/Marakiinfinity/aurora-hub/issues/101)).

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
- 🟡 Ready to go public (task `public-repo-safety`, 2026-11-29): the desktop workflow's job is `desktop-check`, so no second `check` can stand in for CI's required one; `docs/maintaining.md` adds the release tags' ruleset, SHA-pinned actions, and why there is no merge queue (GitHub offers none to a personal account's repository). History, PR refs, issues and `pr-screenshots` scanned: no secret; the e-mails are GitHub's noreply ones.
  - Check once public: the settings of `docs/maintaining.md` applied (the three rulesets, fork approval, code security), and a pull request touching `desktop/` shows `desktop-check`.
