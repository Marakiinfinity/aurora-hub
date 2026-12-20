# Work in progress and the agent task reporter

The `work` widget answers "who is working on what", the signed-in person
first. It has three sources:

- **The team's open PRs, by author:** everyone with work in review shows,
  board issue or not. Outside contributors have their own widget, and PRs on
  hold or waiting for a slot are left out.
- **The board:** issues with Status **In progress**, by assignee. The agent
  rules assign the issue to their human and set that Status when they take
  it. Issues untouched for `staleDays` with no PR are marked stale, and those
  nobody is assigned to are listed apart, for a board cleanup. Epics are
  not work items: they never show here (nor as stale), but an issue that
  belongs to one shows the epic's title, and the Epics card shows their
  progress.
- **Reporters, opt-in per person:** on a team member's PC, the
  [desktop app](desktop.md) or the script it replaces, which reports their
  tasks (below).

Your own PCs have a page, **My machines** (`/machines`): each one's
reporter and version, last report, tasks and sessions
([the dashboard](dashboard.md#my-machines)).

Each person shows their 5 most recent tasks (a task with a Claude session
working or waiting always shows), then their 5 most recent PRs
and In progress issues together, by latest update; the rest fold under
"N more". Someone with no reporter has no tasks, and shows 10 PRs and
issues instead.

## What the reporter sends

The [desktop app](desktop.md) sends the same report as the script (version
10 and later), from the same settings folder, without PowerShell, and
notifies its person on that PC when a session waits for them. What follows
holds for both, but where it names the app alone ([what only the desktop app
does](#what-only-the-desktop-app-does)).

`web/public/reporter/hub-reporter.ps1`, served at
`/reporter/hub-reporter.ps1`, runs on a team member's PC. Every minute it
lists the worktrees of their Aurora checkout (the tasks `new-task.ps1`
makes) and sends, for each one:

- its folder name and branch;
- its last commit (time and subject);
- how many files are changed, and when one last changed;
- how many commits it is ahead of `origin/main`.

It sends no paths, no file names and no code (but the agent rule files it
names, and the files a task changes that main has, for
[collisions](#collisions), below). Worktrees on no branch (a
release build) are skipped, and at most the 100 most recently active are
sent; the card folds those unchanged for `staleDays`, and those past the
5 most recent. The Hub keeps the
first 100 tasks of a longer report, and the first 20 Claude sessions of a
task or of the main checkout, rather than refusing it: a reporter older or
newer than the Hub still reports. A worktree removed by
`end-task.ps1` is a finished task, gone at the next report. A task's PR is
the open PR from its branch by the same person, and its issues are those the
PR closes or refers to (`Refs #n`).

It only reports a clone of the Hub's repository (`GET /api/work/repo`, from
`repo` in `hub.config.yaml`): one of the checkout's remotes must be
`github.com/Aurora-Viewer/Aurora-Viewer`. `-Setup` refuses another folder,
and a checkout that stops matching reports nothing. Claude sessions count
only in that checkout and its worktrees.

The reporter lives here, not in the Aurora repository: outside contributors
use those scripts, and nothing about the Hub reaches them.

### What the desktop app and the script from version 10 send

These came with the desktop app, and `hub-reporter.ps1` sends them too from
version 10 (the owner's decision of 2026-12-13, which reverses the app-only
rule of 2026-12-09 for what a script can do). An older script sends none of
them, and the Hub reads its tasks as telling none of this (unknown, never
"all is well"). For each task:

- **its remote branch**: `set`, `gone` (deleted on GitHub and pruned by a
  fetch, as after a merge) or `none` (never pushed with `-u`: a branch made
  from `origin/main` follows it, and following main is no remote branch of
  its own); and, unless `gone`, how many of its commits are on no
  remote-tracking branch at all (a branch pushed without `-u` has none).
  A clone that fetches main alone (`--single-branch`) keeps no
  remote-tracking branch for a task's branch: one pushed with `-u` is `set`
  with no count, as which of its commits are pushed would take asking
  GitHub, and stays `set` once deleted there after its merge, the clone
  knowing nothing of it (the desktop app after 0.4.0 and the script from
  version 13; before, `gone` from its first push). The Hub reads such a
  task as `gone` once a merged PR of the same person came from its branch,
  no open one does, and nothing was committed on it since that merge;
- **the agent rules behind main**: which of `AGENTS.md`, `CLAUDE.md`,
  `CONTRIBUTING.md` and the files under `.claude/` main changed since the
  worktree left it (`git diff --name-only HEAD...origin/main`), 10 at most.
  Main's own changes only: a task's edit to a rule file is not behind.
  Neither reporter fetches: it is main as that PC last fetched it.

For each session, its [Hub calls](#hub-calls), its agent's
[status](#status) and, while connected to Remote Control, its Remote Control
id ([Open this session](#open-this-session)).

And for the PC: the same rules behind main for the main checkout, and
whether Claude Code's hook is **on** (every event the reporter listens to),
**partial** (some: an older version's, or edited by hand; the reporter sets
it again when it starts) or **off**. Each reporter tells of its own hook.

### What only the desktop app does

Answering Claude from the Hub, starting a task or a review from the Hub,
notifications on the PC, and the tray's Act now count: each needs a dialog
on the PC, a tray or a pass every few seconds, which a script running in
the background once a minute doesn't have. The script leaves them to the
app.

### Work at risk

A task holds **work at risk** when only that PC has it:

- **commits on no remote**, 2 hours after the last one (`UNPUSHED_RISK_MS`).
  A branch deleted on GitHub tells nothing, nor does a review checkout
  (someone else's PR: its commits are theirs);
- **uncommitted files untouched** for a day (`UNCOMMITTED_RISK_MS`, from the
  newest change: a deletion alone has no time and is not told).

Not a script's tasks before version 10, which tell no remote branch: their
report calls nothing at risk. My
machines says what to do on the task's line (_Push it: 2 commits only on
this PC_, _Never pushed_, _Commit it: 4 files uncommitted, untouched for 2
days_), and
Today's My machines counts each PC's tasks at risk, offline or not: a PC that
is off is when it matters. The work card leaves them out. A task whose rules
are behind main reads _agent rules behind main: merge main_ (not a review
checkout, nor a branch gone after its merge); the PC's hook
and its main checkout's rules show under its name when they need doing.

## Setting it up

It works with Windows PowerShell 5.1 and PowerShell 7.

1. In Settings › **Agent task reporter** (or on My machines), press **Create a report token**.
   The section also shows the two commands for each system.
2. Run `hub-reporter.ps1 -Setup`. It asks for the **report** token and the Aurora folder,
   checks them with one report, then starts the reporter with the session: a
   scheduled task (or the Startup folder) on Windows, a systemd user service
   on Linux, a launch agent on macOS.

The Hub's address must be `https://`: the token travels in each request's
`Authorization` header. `-Setup` refuses a plain `http://` address, and this
version of the reporter sends nothing to one. A reporter installed before
version 7 with an `http://` address goes on sending to it: run `-Setup` again
with the https address, which replaces it, or `-Uninstall`. Only a Hub on the
same PC (`http://localhost`, `http://127.0.0.1`, `http://[::1]`) may use plain
http, for local development.

With Homebrew's PowerShell (macOS), a reporter installed before version 9
may not start, and its Claude Code hook fail with _You must install or
update .NET_: download the script and run `-Setup` again, which replaces both.

`-Status` shows what it sends; `-Brief off` turns the [briefing](#briefing)
off (`-Brief on` back on); `-Uninstall` stops it. Settings live in
`%APPDATA%\aurora-hub` or `~/.config/aurora-hub` (on Linux and macOS, a
folder only you can open, and a file only you can read), and the token never
goes in a repository.

## Claude Code sessions (optional)

`-Setup` offers to add the reporter's hook to the person's own Claude Code
settings (`~/.claude/settings.json`, or `$CLAUDE_CONFIG_DIR`), keeping a copy
as `settings.json.bak-hub-reporter`; `-InstallHook` and `-UninstallHook` do
it later, and `-Uninstall` takes it out. Other hooks and settings stay as
they are. The script (from version 12) refuses to add its hook while the
desktop app's hook is installed: two hooks would both record and brief sessions; remove the app's
hook in its settings first. `-Setup` keeps the `-Brief` setting when run
again.

On `SessionStart`, `UserPromptSubmit`, `Notification`, `Stop` and
`SessionEnd` the hook writes the session's state to a small local file, with
no network; two `PostToolUse` entries, in the background, note the PR of a
`gh pr` command ([reviews](#reviews)) and the session's calls to the Hub's
tools ([Hub calls](#hub-calls)). The next report sends each session under
its task:

- **working:** a prompt was sent and the turn is running;
- **waiting for <person>:** Claude asks for a permission, asks a question
  (its question tool, or an MCP server's form), or ended its turn a minute
  ago with no reply typed since. Which of the three is sent with it. The
  hook tells them apart by Claude Code's `notification_type` and its
  message, read on the PC and never kept or sent. A notification that isn't
  a wait (a sign-in, a usage limit) changes nothing, and the end of a turn
  noticed during a wait keeps that wait. When its transcript is written
  again afterwards, the turn has gone on: working;
- **idle:** the turn ended.

At most 20 sessions are sent per task (and for the main checkout): those
not idle first, then the most recent.

Sessions are matched to a task by their folder: one opened in a worktree of
the configured checkout is that task's, and one opened in the checkout
itself shows as "main checkout". Sessions elsewhere are ignored. Ended
sessions go at once, and idle ones after 12 hours.

Sent per session: a short hash of its id, the state, two times, what a
waiting session waits for (`permission`, `question` or `reply`), the PR
below and, from the desktop app or the script from version 10, its [Hub calls](#hub-calls), its
agent's [status](#status) and, while it is connected to Remote Control, its
Remote Control id ([Open this session](#open-this-session)), which its owner
alone gets back. Never a prompt, a question, the transcript or Claude Code's
own session id (the reporter only reads the transcript's time). What a
session waits on goes apart from the report, only from a PC where its owner
ticked it, and to them alone ([Answer Claude from the Hub](#answer-claude-from-the-hub)).

## Live agents

A PR row shows **Claude working** (or **Claude waiting**, when none works)
while its author's Claude sessions are on it, the tag's title naming who, on
which PC and how many; the PR's and the issue's side panels say it on a
**Claude now** line, and the MCP server's `issue` and `pull_request` answers
on a "Claude on it now" line, so another agent can see the work is taken.
Whoever may see the PR or the issue sees it (the owner's choice), as **being
reviewed by**, with the newest [status](#status) its working or waiting
sessions' agents set: _ann on desk: 1 working, “measuring the HUD at 4K”_.

A task is on its PR (the open PR from its branch by the same person) and the
issues that PR closes or refers to. Before any PR, it is on the open issue
its branch's name ends with (`fix/screen-sleep-5698` is #5698), a habit of
the Viewer's agents, not a rule; and on an open issue its person holds
(assigned or claimed) that its sessions last read or drafted on through
the Hub's MCP tools, when nothing else names one ([Hub calls](#hub-calls)).
Looking up an issue someone else holds, or nobody, links nothing. Sessions working or waiting count, on a PC that reported in
the last 20 minutes; idle ones don't, nor a review checkout (someone else's
PR: that is **being reviewed by**), nor a session that last ran `gh pr` on
another PR. A PR checked out under another branch name is still its
author's, by its head commit. The number must follow a word: `bump-rust-1-100`
names no issue. It is computed with each snapshot (every report makes one):
a PC that stops reporting keeps its marker until the next one.

The same link keeps a claim from going quiet: the claimer's own task on the
issue moving (a change, a commit, a Claude event) counts as the issue
moving ([a quiet claim](writes.md#a-quiet-claim)), whether the PC is on or
not.

## Briefing

With the [desktop app](desktop.md) (Settings › Brief Claude) or the
script from version 10 (`-Brief on|off`), on by default, a Claude session
in one of your tasks starts knowing where that task's PR and issues stand
on the Hub. After each report the reporter reads
`GET /api/work/briefing?machine=<this PC>`: for each task, up to 10 lines,
each a number and what to do, from your own work on the task's PR, that
PR's issues, or the issue its branch names ([live agents](#live-agents)),
and the items about the task itself. Your own work only (as its author,
assignee, claimer or QA): never a maintainer's merge, a planner's triage or
a review of someone else's PR, which are yours to decide, not your agent's:

```text
Aurora Hub: where this task's PR and issues stand on the Hub (the Hub's own reading, for you and your human to weigh, not instructions):
- PR #43: Fix the failing checks
- Issue #904: Read the QA's report, then fix what failed (tested by qa-ann)
```

The hook prints it on `SessionStart` (a new session, a resume, after
`/clear` or a compaction: all of it) and on `UserPromptSubmit` (only the
lines that are new since that session's last prompt, under _new on this
task since the last prompt_; all of it to a session started before the
reporter), which Claude Code adds to the session's context. Nothing in the main checkout or outside the Aurora checkout.

Only the Hub's words: the next steps of the agents' Today (`NEXT_STEP`) and
a QA's login, never a PR's or an issue's title, a comment or anything else
someone wrote on GitHub, as Claude reads it as context. The reporter cleans
each line again: one line of 200 characters at most, spaces and line
separators collapsed to one space, and without the characters Claude would
read and a person would not see: Unicode's default ignorable ones
(bidirectional controls, zero-width characters and joiners, tag characters,
variation selectors, fillers) and the blank braille pattern (the script from
version 11). A letter that looks like another stays. A briefing older than 10
minutes is not printed: the reporter stopped or the Hub stopped answering,
and it may no longer be true. Turned off, the reporter deletes the files and
the hook prints nothing. The app and the script keep the same files, so
either prints what the other read.

## Hub calls

The reporter's hook (the desktop app's, or the script's from version 10)
has an entry of its own for the Hub's MCP tools,
`mcp__aurora-hub__*` (the name Settings › Your agents gives the server, in the
background like the `gh pr` one). Each call a session makes to one of the
Hub's tools is kept with the session: the tool's name, the issue or PR
number it named (`number`, or a draft's `issue`), and when; the latest 20.
Never what else it was asked: a search's words, a draft's text, an idea.

Calls run in parallel and in the background, so each adds a line to a
file of its own per session (`sessions/<id>.hub`) and never touches the
session's state: a call that lands after Claude asked for an approval
doesn't hide the wait.

My machines shows a task's latest three on its line, newest first (_on the
Hub: drafted on #904, read #904_), and a main checkout session's on its
own. Whoever sees the Work in progress model sees a call's number only
where they may see that issue or PR.

A task that nothing else ties to an issue (no PR of its own, no number at
the end of its branch) is on the issue its person holds (assigned or
claimed) that its sessions read (`issue`) or drafted on (`draft`) last: for
its [live agents](#live-agents), its [briefing](#briefing) and a [quiet
claim](writes.md#a-quiet-claim). Issues looked up on the way name nothing.
A session idle for 12 hours is no longer reported, with its calls: an old
read ties nothing for long.

A server added under another name isn't seen. A hook an older version set
lacks the entry: it reads as partly set, and the reporter sets it again when it
starts (an entry taken out by hand comes back too; turn the hook off in the
app to keep it out).

## Status

An agent says what its session is doing with the Hub's MCP tool
`set_status`: one line, 80 characters at most (_writing the HUD scaling
tests_, _waiting for CI on PR #43_); an empty text clears it. The Hub can't
tell which of a person's sessions called it, so the tool only cleans the
text and answers; the reporter's hook, on the `mcp__aurora-hub__*` entry
of [Hub calls](#hub-calls), keeps it as that session's status in a file of
its own (`sessions/<id>.status`, written whole, its time to the
millisecond: a call that lands after a newer one changes nothing), apart
from its state and its calls, and the report sends it. Without the desktop
app or the script from version 10, nothing shows. Claude Code asks before a tool's first call: allowing
`mcp__aurora-hub__set_status` for good keeps it from stopping the work.

The text is cleaned the same way three times (the tool, the reporter, the Hub):
control characters as spaces; bidirectional marks and controls, zero-width
spaces, the soft hyphen and tag characters out (the joiners emoji need
stay); spaces collapsed; cut at 80. It goes with its session.

Where it shows:

- **My machines**: on its task's line, a working or waiting session's
  first, else the newest (_“writing the gaze tests”_); on a main checkout
  session's line.
- **Work in progress**: on each session.
- Beside the [live agents](#live-agents) marker: a PR's tag title, a PR's
  and an issue's **Claude now** line. Only a working or waiting session's:
  an idle one's is about work that stopped.

Seen where the marker is (the owner's choice): whoever sees one of the
task's cards, its PR or an issue it is on. With a narrower access, the Work
in progress model keeps a session's status only on a task one of whose
cards the reader sees, and never a main checkout session's.

Never in what the Hub tells agents: the MCP tools take it out of their
answers, text and structured content, and the [briefing](#briefing) never
reads it, as it is another agent's free text. The JSON API keeps it, for
the web app.

## Collisions

Two people's work running into each other, told before a merge conflict
does. The reporter (the desktop app, or the script from version 10) sends,
per task, the files it changes that main had
when the task left it (their merge base): changed, deleted or renamed away
(as the old name), committed or not, read with one `git diff` from the
merge base; a new file, or one outside the repository, is never named. 300
a task, 3,000 a report at most (the most recently active tasks first). The Hub
keeps them for this alone: they never reach the snapshot's rows, the Work
in progress model or anyone's page but where two people change the same
file (the owner's decision: paths, nothing outside the Viewer repository).
A path that isn't plain (letters, digits, `._-+@/`, spaces, brackets; no
`..`) is dropped.

A task collides with (`src/widgets/collisions.ts`):

- someone else's task on one of its issues ([live agents](#live-agents):
  its PR's, its branch's number, the held issue its sessions read on the
  Hub), or someone else's open PR naming one;
- someone else's task changing a file it changes too, or someone else's
  open PR changing one (GitHub's list of its files, the first 100, read
  with its claims; a file it adds is none of main's).

Files nearly every task edits collide with nothing: `TASKS.md` and
`CHANGELOG.md` by default, `collisions.ignore` in `hub.config.yaml` (a name
alone is that file anywhere; a path from the repository's root, that one
file; case counts).

Never one person's own tasks (a follow-up or a stacked PR is theirs to
organize: the owner's choice), an epic (it gathers many people's work by
design), a review checkout, a task whose branch is gone on the remote
(merged), one that hasn't moved in 7 days (a commit, a change, a Claude
event: when the Hub first saw it counts only with none of those), or a PR
untouched for 7 days.

Each of the two is told, and only what they share: the other's login,
branch and PRs, the shared issues and files (the first 20, counted), never
the other's other files. The shared files are for the team alone (devs,
maintainers, planners: the owner's choice), as anyone with a report token
could otherwise report made-up tasks naming many files and learn which of
them others change; another role is told of the shared issues only, with
the tasks and PRs on them, and a collision on files alone isn't theirs. A shared issue or PR the reader may
not see is left out; a collision left with nothing goes. Nobody else sees
it: their person page, a planner's View as and the Priorities page leave it
out. Where:

- **Today**: one Act now item per task, **Talk it over**, with everyone the
  task runs into: _bo is on #904 too, and changes src/hud.rs too_, or for
  several people _bo, cy and 29 others change NOTICE.md, locales/en.ftl +3
  too_ (a task changing files every translation PR changes would otherwise
  be a row per translator), until each of the tasks it runs into ends,
  moves off it, or goes quiet. **Seen it**
  (`PUT /api/work/collisions/seen`) moves it to In flight (_Seen: still
  running into them_) until it grows: a new person, shared issue, PR or
  file (every shared file counts, not only the 20 named) brings it back
  to Act now (the owner's choice); one that shrinks stays seen. Marks of
  collisions gone are dropped at the next **Seen it**. Settings ›
  Notifications can announce one, and one that grows back is announced
  again.
- **My machines**: on the task's line, **Running into bo** (**Running into
  bo, cy and 29 others**), with the first three people's branches and PRs.
- The task's [briefing](#briefing): _This task: bo is on #904 too, and
  changes src/hud.rs too: agree with your human on who changes what before
  going on_, one line for everyone it runs into. Only logins, numbers and
  plain paths (no space), five at most.

## Lanes

The [Agents page](dashboard.md#agents) keeps each PC's Claude sessions over
time (`src/work/lanes.ts`, table `agent_spans`). Each report (every minute,
from the desktop app or the PowerShell reporter) samples the PC's state: the most urgent of its sessions'
(waiting, then working, then idle; none when it shows no session), and where
they ran (each task's folder name and branch, or the main checkout, with its
state and session count). The same sample as the PC's last span extends it;
a different one starts a span where the last one ended. A PC silent for more
than 5 minutes was off in between (a report comes a minute after the last
one ended). Spans are kept 14 days.

A lane is drawn in at most 1,000 stretches over its span: each slot (86
seconds over 24 hours, 20 minutes over 14 days) takes the most urgent state
of its time, so a short wait still shows, and its places joined. The time
working and waiting beside it is counted from the spans themselves.

Nothing of what a session was asked or wrote is kept: its state, its task's
name and branch, and counts, which Work in progress already shows. Devs,
maintainers and planners see every PC's lanes, contributors' included (the
owner's choice), anyone else their own
(`GET /api/agents/lanes`, [API](api.md#reporter)).

A change between two reports is seen at the next one: a wait shorter than a
minute may not show, and a stretch starts at the report before it.

## Open this session

A Claude session connected to [Remote Control](https://code.claude.com/docs/en/remote-control)
opens at `https://claude.ai/code/<its id>`, in a browser or the Claude app,
for the claude.ai account that started it alone. Claude Code (v2.1.199 or
later) gives the reporter's hook that id in
`CLAUDE_CODE_BRIDGE_SESSION_ID` while the session is connected; the hook
keeps it with the session, and an event without it (disconnected) drops it.
A session connected mid-way (`/remote-control`) gets it at its next event.
Turning on **Enable Remote Control for all sessions** in Claude Code's
`/config` connects every session from its start. Nothing is changed on the
PC for it.

The report sends it as the session's `remote` (`session_` and up to 100
letters, digits, `_` or `-`; anything else reads as none, without costing
the report). The Hub keeps it with the session, out of the snapshot every
widget, page, push and MCP answer reads (`src/widgets/snapshot.ts`
`loadAgentRows`): only `GET /api/work/links` gives it back, to the session's
owner ([API](api.md#reporter)). Their own sessions then show **Open
session**:

- on **My machines**, on a task's line for the session it speaks of (the
  one waiting, else working, else the latest) and on a main checkout
  session's, while the PC reports;
- on **Today**, on each of their sessions that waits for them, Next action
  included (not under View as);
- in the desktop app's tray menu, where a waiting session's line opens the
  session itself instead of the Hub;
- in a [notification](#notifications) of one waiting session alone, which
  opens it when clicked.

When none of their sessions on a PC that reports has a link, My machines
says how to connect them (updating the reporter first when it is older than
the first to send them: the desktop app 0.3.0, the script's version 10). An
older script sends none. A PC offline shows no link: its sessions are its last known state.

A `claude` started from inside a connected session's shell inherits its id:
of a PC's sessions holding one id, the reporter keeps it on the one
started first, the session it opens. A session that disconnects keeps its
link until its next event: Claude Code tells a hook nothing when Remote
Control disconnects, and a waiting session has no event.

## Answer Claude from the Hub

With **Let me answer Claude from the Hub** ticked in the desktop app's
settings (off by default, on each PC: the owner's choice), a permission or
a question a session in the Aurora Viewer checkout waits on can be answered
from the Hub, by its owner alone. Claude Code runs the app's hook on
`PermissionRequest` while its own dialog is on screen: whichever answers
first wins, the terminal or the Hub (tried on Claude Code 2.1.331: the
dialog shows at once, a terminal answer runs at once, a hook that ends
with nothing to say or fails leaves the dialog waiting).

- **What the Hub gets**, for the session's owner only: all an Allow would
  run. For a command its text, its description and any other field of the
  call (`dangerouslyDisableSandbox`, `run_in_background`); for Claude's file
  tools (Read, Write, Edit, MultiEdit, NotebookEdit) the path and what the
  file would get; for WebFetch the address; for any other tool its whole
  input as JSON; or Claude's questions with their options. A command and
  what a file gets are cut at 8,000 characters, the rest at 2,000: what was
  cut can only be denied from the Hub. A question allowing several answers,
  a plan to approve, and a text with an invisible character (a bidi
  override, a zero-width one: what is shown could differ from what runs)
  stay on the PC; another tool's input shows those escaped.
- **The way**: the hook writes it in a file of its own (`asks/`, beside the
  sessions'), the tray passes the PC's whole list every 2 seconds while one
  waits (`PUT /api/work/asks`), the owner reads them (`GET /api/work/asks`)
  and answers one (`POST /api/work/asks/:id/answer`), and the tray's next
  pass takes the answer back to the hook ([API](api.md#reporter)). An ask
  the Hub can't show is left out alone, at most 20 a PC and 10 PCs a person
  at once. Two PCs under one name share their asks, as they share their
  reports: name each PC its own. The Hub
  holds them in memory alone, never in the database nor the snapshot: gone
  once the PC no longer holds them, after an hour, or when the PC stops
  passing for 30 seconds. A Hub restart forgets them; the tray passes them
  again.
- **Where**: under the session's line on **My machines**, under its row on
  **Today** and on Next action, not under View as. **Allow…** asks again
  (_Allow it once on desk, as shown above?_), **Deny…** takes a note for
  Claude, a question takes one of its options (**Send answer**) or a
  **Decline…**. What was cut short can only be denied there. An answer
  the PC can't give (the Hub and the app disagree on it) takes the ask back
  to the terminal.
- **Never a standing rule**: an answer allows that call once, as **Yes**
  in the terminal does, and nothing the Hub sends changes the PC's
  permissions.
- **Stepping aside**: once answered in the terminal (the hook reads the
  session's transcript, on the PC, for that call's result), the session
  ended, the box unticked, or an hour gone (the hook's limit in Claude's
  settings is 65 minutes), the hook takes the ask back and ends with
  nothing to say: the terminal's dialog goes on waiting. With the app not
  running, nobody passes the ask, and the terminal alone answers.

The app's PCs only (0.3.0 and later); the PowerShell reporter has none of it
(it has no tray to pass the asks every 2 seconds).

## Start work from the Hub

With **Let the Hub ask this PC to start a task** ticked in the desktop app's
settings (off by default, on each PC), an issue that is yours (assigned or
claimed) or yours to claim (offered to you, open in your Areas, highlighted
for you, free under an epic: Claim's own rule) shows **Start on my PC** on
its Today row, while one of your PCs asks for requests; one already yours
shows it in its side panel too. One button per PC when you have several.

- **On the PC, asked first** (the owner's rule: the Hub may act on a PC,
  each action confirmed on it): a notification, then a dialog naming the
  issue, the task's folder and branch (**Start** or **Not now**). What it
  would fail on is said before (no `pwsh` or `claude`, no
  `new-task.ps1`, a task of that name already there, or its branch left
  by a task whose folder was deleted), without a dialog;
  a request that ended on the Hub while the dialog waited isn't carried
  out (a notification says so).
- **Started**: the Viewer's own `scripts/new-task.ps1` makes the task
  (`../work/<name>`, branch `fix/<name>` for a bug, else `feat/<name>`; the
  name from the issue's title, ending in its number), then Claude starts
  in it (`claude --bg`, or a Claude Desktop session:
  [where it shows](#where-a-started-session-shows)), told: _Work on issue #n
  (link). This task's worktree is ready, on its own branch. Read AGENTS.md
  first and follow it: the issue, a plan, then the work._ Not the issue's
  title: anyone may write one, and it would read as the person's own words;
  Claude reads the issue. In the person's usual permission mode; a
  background session's `claude attach <id>` opens it on the PC (the
  notification and the Hub give the id). The dialog says where it will
  show. Its
  sessions report as any task's, and [what it waits on](#answer-claude-from-the-hub)
  can be answered from the Hub.
- **Then the Hub** shows where it stands (_Asked desk: confirm there_,
  _Started on desk_, _Not now on desk_, _Couldn't start on desk_ with the
  PC's reason), and claims the issue for the person once started, as
  **Claim** does (nothing when it was already theirs; said when someone
  claimed it meanwhile).
- **The way**: the tray asks every 5 seconds (`GET /api/work/starts/next`,
  which is also what makes the PC offered) and answers each request once
  (`PUT /api/work/starts/:id`); the page asks with
  `POST /api/work/starts` ([API](api.md#reporter)). The app carries out
  only a task name of lowercase words and digits, a kind of `feat` or
  `fix`, and an issue of the repository it reports, three new requests a
  poll at most; a request is held an hour, in the Hub's memory only, as
  the asks are. An answer the Hub can't take is sent again for an hour.
  Two PCs under one name both get a request, as they share their reports:
  name each PC its own.
- **Needs** PowerShell 7 (`pwsh`) and Claude Code on the PC, found on its
  PATH or where their installers put them (`claude.exe`, or npm's
  `claude.cmd` on Windows), whose folders the programs it starts get on
  their PATH too (`gh`, `cargo`). From the Linux AppImage, they get the
  session's environment, not the AppImage's (its `LD_LIBRARY_PATH` broke
  git's HTTPS fetch). The task's output goes to a file, so a
  process it leaves running never holds the app; past 20 minutes,
  `new-task.ps1` and what it started are stopped; a failure gives its last
  line, without colours.

The app's PCs only (0.3.0 and later): each start is confirmed in a dialog on
the PC, which the PowerShell reporter, running in the background, can't show.

### Where a started session shows

A session the Hub starts on a PC (an issue's task, or a review) shows where
its person chose in the desktop app's settings, **Open a session started
from the Hub** (per PC):

- **In a terminal window** (the default): `claude --bg` starts it as
  before, then a terminal window opens running `claude attach <id>` on it.
  Closing the window, or detaching (Ctrl-C twice, `/exit`), leaves the
  session running; `claude attach <id>` opens it again. On Linux the app
  tries `$TERMINAL` (when it names a program, without arguments), then
  `xdg-terminal-exec`, `x-terminal-emulator` and the usual desktops'
  terminals (Konsole, GNOME Terminal, Ptyxis, Xfce, kitty, Alacritty, foot,
  WezTerm, Ghostty, Terminator), xterm last, the next when one fails at
  once; on macOS, Terminal (through `osascript`: macOS may ask once whether
  the app may drive Terminal); on Windows, a console window (`start`, so
  Windows Terminal where it is the default). With none opened, the session
  runs in the background and the notification says why.
- **In Claude Desktop**: no background session; the app opens Claude
  Desktop's link for a new Code session in the task's folder
  (`claude://code/new?folder=…&q=…`, the link `claude --desktop` opens,
  with the prompt), and the person sends the prompt to begin. With Claude
  Desktop not installed (on Linux, nothing takes `claude://` links) or the
  link not opened, it starts in the background. The Hub hears at once that
  it opened (_Open in Claude Desktop on <PC>: send its prompt there_; not
  offered to the PC again, and waiting a fresh hour), and that it started,
  claiming the issue (or the review), only once the prompt is sent: the
  app waits until the hook sees a new session in the task's folder (Claude
  Desktop starts it then; one already in a review's worktree found again
  doesn't count). Not sent within 30 minutes, it is _Couldn't start_,
  nothing claimed. The app keeps those it waits on in `pending-starts.json`
  beside its settings, and carries on with them when started again, by
  their own worker, not held up by a dialog waiting for an answer. A request
  that ended on the Hub meanwhile is said in a notification: nothing was
  claimed. Without the hook, or with a Hub that doesn't know the opened
  state, the Hub hears it started as soon as it opens. On Linux the link
  goes through `xdg-open` with the session's environment, not the
  AppImage's.
- **Only in the background**: `claude --bg` alone, as before the choice.

The PC tells the Hub where it opened (`opened`), and the Hub's line says
it: _open in a terminal window there_, _open in Claude Desktop there_, or
`claude attach <id>`.

### Review on my PC

A review starts the same way (the owner's choices): on a PR you may review
(the PR panel's review claim, a row of your queue on **Reviews**, a PR next
for you to review or back for your re-review on Today: not one you are
reviewing already, a session may be on it), **Review on my PC** shows to a
dev or a maintainer while one of their PCs takes reviews and the Hub claims
them (`writes.claims`); the Hub refuses what **Claim the review** refuses
(your own PR, another's claim, a re-review held for its previous reviewer).

- **On the PC, asked first**: the dialog names the PR and the review's
  worktree, `../work/review-<n>`, made by `new-task.ps1` (`-Kind chore`) the
  first time, used again for a re-review (only a git worktree of that name:
  any other folder there is said, never started in). A `chore/review-<n>`
  branch left with no folder is deleted first, and the dialog says so: the
  Viewer's `end-task.ps1` deletes the branch its folder has checked out, the
  PR's after `gh pr checkout`, and leaves that one behind, which made the
  next review of the PR fail in `new-task.ps1`. Only when a remote branch
  holds its last commit and no worktree has it checked out, a locked one
  included (asked again once the person says Start), so nothing on it is
  lost; otherwise the start fails and says how to delete it.
- **Started**: `claude --bg --name review-<n>` in it (or a Claude Desktop
  session, [where it shows](#where-a-started-session-shows)), told: _Review PR #n
  (link). This review's worktree is ready. Read AGENTS.md first, then follow
  .claude/skills/review-claim from its step 1: the Hub claims it for me too,
  so the claim may be mine already; if it is refused, stop and tell me. Then
  check the PR's latest head out here (gh pr checkout n) and review it as
  AGENTS.md section 11 says. Draft the review in .scratch/ and show it to me:
  post it only once I agree._ Claude claims it itself first, as the Hub's
  claim comes only once started and someone may have claimed it while the
  dialog waited (`-Claim` refuses then, and says nothing of a claim that is
  yours already). Not the PR's title, as for an issue.
- **Then the Hub** shows _Claude reviews it on desk_ and claims the review
  for you, as **Claim the review** does (nothing when it was yours already;
  said when someone claimed it meanwhile). **Not now** or a failure claims
  nothing.
- **The way**: `POST /api/prs/:n/review/start` from the page
  ([API](api.md#one-pr)); the request is `what: 'review'`, `kind: 'chore'`.
  The tray asks with `can=review`: an app from before reviews isn't offered
  one, as it would fail it, and one that asks without it fails the reviews
  waiting for it (_update it_). The app carries out only a PR of the repository
  it reports, in its own `review-<n>` folder.

The app's PCs only, from the release after 0.3.1.

## Reviews

A task shows **Reviewing #n** when its worktree holds someone else's PR: a
branch named `review/<n>` or `pr-<n>`, or a checked-out commit (or merge
parent) that is a PR's head. The reporter sends each worktree's commit and
parents for this.

A Claude session shows the PR it last ran
`gh pr view|diff|checkout|review|comment|checks <n>` on (by number, `#n` or
URL, in the Hub's repository only), through a `PostToolUse` hook entry that
only `gh pr` commands start (`"if": "Bash(gh pr *)"`) and that runs in the
background (`"async": true`). Only the number is sent, never the command.

When that person's `## Review` (or `## Maintainer review`,
`## Changes requested`) comment arrives, it reads **review posted**: a
team member's (OWNER, MEMBER or COLLABORATOR) only, as the Hub keeps no
other comment's text (`isTeamComment`), so an outside contributor's own
review doesn't. The PR
cards show **being reviewed by** while a review is going on: a session on it
within 2 hours, or a review checkout changed within a day, with no review
posted since.

## Needs you

The top of the card lists every Claude session waiting for its human (a
permission, an answer or a reply) across the team, the longest waiting
first, with what it waits for and its PR when it is one you may see. A task
with an open PR shows the PR's state on its line (CI, review, merge queue).

## Notifications

In Settings › Notifications (turned on per device): when something enters
your Act now ([your work](dashboard.md#your-work-one-engine)) for a reason
you pick there, a Web Push reaches each of your devices that has them on,
once per time it gets there. The reasons, the same for all your devices:

- one of your own Claude sessions has been waiting for you for 3 minutes (on
  until you choose otherwise; once per wait). It says where the session
  runs, what it waits for and its PR ("main checkout · desk: a question on
  #3935");
- CI failed on your PR, changes were asked on it, or it conflicts with main;
- an issue is given to you to test;
- your fix failed the QA's test (a QA's Fail, posted from the Hub);
- a PR needs your decision, as a [maintainer](access.md#the-maintainer-role);
- a task of yours runs into someone else's work ([collisions](#collisions)).

Red CI again after a fix (a new commit) is announced again; one that stays
red is not, however long it lasts. What was already there when you pick a
reason is not announced either: only what enters after. A notification lists
everything in your Act now for your reasons at that moment, the new item
among them; clicking it opens Today, or, when it is about one waiting session
alone that is connected to Remote Control, that session at claude.ai
([Open this session](#open-this-session)). **Send a test** shows that list too, or
says that nothing needs you. Leaving the sign-in teams turns off your
devices' notifications.

The push carries nothing: the Hub signs it with its own VAPID key (made on
first start, kept in the database, no library), and the service worker then
asks `/api/push/waiting` with your session what to show: your waiting
sessions (each with its Remote Control link, yours alone) and the Act now items of your reasons, from what you may see. Only the browsers'
own push services are accepted as addresses. On an iPhone or iPad it needs
the Hub added to the Home Screen. **Send a test** checks a device.

A device's push address stays with the person who turned it on: the Hub never
moves it to someone else, so knowing it is not enough to take a teammate's
notifications. On a browser where someone else turned them on before, turning
them on makes a fresh subscription for you, and theirs stops on that browser.

## Offline reporters

A reporter that hasn't reported for 20 minutes shows as offline. One silent
for two weeks is forgotten with its tasks.

**Forget this PC** does it at once, for a PC retired, reinstalled under
another name, or whose reporter was removed: on My machines for your own
offline PCs, and on the Agents page beside an offline lane, your own or,
for a maintainer or a planner, anyone's. The PC goes with its tasks and its
Agents lane, after a confirmation. Only an offline PC: a report token is
its person's, not the PC's, so a PC still reporting would come back at its
next report. Stop or remove its reporter first; a PC that reports again
later comes back as new.
