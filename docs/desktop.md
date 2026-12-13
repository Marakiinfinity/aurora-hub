# The desktop app

![The desktop app's settings, with stand-in data](images/desktop-settings.png)

`desktop/` is a small tray app for Windows, macOS and Linux. It does what
[the reporter script](reporter.md) does, without PowerShell:

- **Reports this PC's tasks** to the Hub every minute: the worktrees of your
  Aurora checkout, as `hub-reporter.ps1` sends them (same request, a report
  token), and more than the script: each task's remote branch and commits
  not pushed, the agent rule files main changed since it, and whether the
  hook is on ([what only the app sends](reporter.md#what-only-the-desktop-app-sends)).
  My machines shows from it the work only this PC holds.
- **Installs the Claude Code hook** in your own Claude Code settings, so your
  sessions show under their task. The hook is the app itself
  (`aurora-hub claude-hook`): it writes one small file per session and
  exits, in about 25 ms (measured on Linux). Its path follows the app when an
  update moves it, and an update that listens to more events adds them when
  it starts. It also notes each call a session makes to the Hub's MCP tools,
  the tool and the issue or PR it named ([Hub calls](reporter.md#hub-calls)),
  and the status an agent sets with `set_status` ([Status](reporter.md#status)), and a session's
  Remote Control id while it is connected ([Open this session](reporter.md#open-this-session)); an AppImage's hook runs the AppImage file itself, which
  mounts itself each time: about 100 ms an event. The app knows its hook
  by its name however the file spells it (`aurora-hub`, `Aurora.Hub_…`,
  `Aurora Hub_…`), so a new AppImage replaces the old one's hook. Before 0.3.3
  it missed an AppImage's: the hook read as off once saved, and each save
  and update added a set beside the last; 0.3.3's first start clears them.
- **Lets you answer Claude from the Hub**, if you tick it (off by default):
  on `PermissionRequest` the hook waits, beside Claude's own dialog, for an
  answer you give on the Hub, which the tray passes both ways every 2
  seconds; it steps aside once the terminal answers, the session ends or an
  hour passes ([Answer Claude from the Hub](reporter.md#answer-claude-from-the-hub)).
- **Starts a task the Hub asks for**, if you tick it (off by default): it
  asks the Hub every 5 seconds, puts each request to you in a dialog, then
  makes the task with the Viewer's `scripts/new-task.ps1` and starts a
  Claude session on the issue in it ([Start work from the
Hub](reporter.md#start-work-from-the-hub)); or, for a PR's review, in the
  review's own worktree `../work/review-<n>`, made once and used again
  ([Review on my PC](reporter.md#review-on-my-pc)). Settings › Open a
  session started from the Hub says where it shows: in a terminal window
  attached to it (the default; `claude --bg`, then `claude attach`), in
  Claude Desktop, or only in the background (`claude --bg`)
  ([where it shows](reporter.md#where-a-started-session-shows)).
- **Notifies you on this PC** when one of your Claude sessions has waited
  for you a while (1 minute by default; Settings › Notify me), saying whether
  Claude asks a question, an approval or your reply, where and on which PR. It reads the
  hook's files directly, so it works with the browser closed and needs
  nothing from the Hub. Sessions on your other PCs still reach you by
  [Web Push](reporter.md#notifications).
- **Shows your Act now count** in the tray, the same as the Hub's sidebar
  badge (your waiting sessions included): in its tooltip and menu (_3 to
  act on: open the Hub_), and next to the icon on macOS, and on Linux where
  the panel shows a tray icon's label (not Windows, nor KDE Plasma or GNOME
  without the AppIndicator extension). It asks the Hub every minute, after
  the report (`GET /api/work/act`, with the same report token). If the Hub
  can't say (the token refused, a Hub too old, or no answer three times in
  a row), the count goes rather than stay old.
- **Notifies you when something enters your Act now** for a reason you
  picked in the Hub's Settings › Notifications, the same as Web Push's: CI
  failed or changes were asked on your PR, a conflict, an issue to test,
  your fix failing the QA's test, a decision as a maintainer, a task of yours running into someone else's
  work ([collisions](reporter.md#collisions); an app older than 0.3.0 says _Something needs you_) (with none picked, nothing; the choice needs Web
  Push set up on the Hub). The token reads the count and, for those, an id
  that names nothing (keyed with a secret of the Hub's) and the reason: so
  the notification says why (_CI failed on your PR_) and not which; open the
  Hub to see it. As Web Push: the first answer from a Hub tells nothing
  (what it holds was there before), nor does a reason just picked; each
  item is told once, and again only once it has been gone two days or comes
  back another time. What was told is kept in `notices.json`, so a restart
  tells nothing again, and anything that came while the app was off is told
  when it starts. Your waiting sessions stay the app's own notifications
  (above).
- **Briefs Claude when a session starts** in one of your tasks (Settings ›
  Brief Claude, on by default): where the task's PR and issues stand on the
  Hub, as lines the hook adds to the session's context, and at each prompt
  the lines that are new. It reads them after each report
  (`GET /api/work/briefing`) and keeps one small file per task; one older
  than 10 minutes (the app stopped, the Hub not answering) is not printed
  ([the briefing](reporter.md#briefing)).
- **Sits in the tray**: the last report, your Act now count, the sessions
  waiting for you (one connected to Remote Control opens the session itself
  at claude.ai, any other the Hub), Open the Hub, Report now, Settings. The pages themselves
  stay the web app.
- **Starts with your session** (a login item), if you leave that ticked.

It sends names, times and counts, each task's commit ids, the names of the
agent rule files behind main, and the files each task changes that main has
(for [collisions](reporter.md#collisions)); for each session, the Hub tools
it called with the issue or PR each named, the status its agent set, and its
Remote Control id while it is connected. No other path, no new file's name,
no code. **What it sends** in its settings shows the report. With **Let me
answer Claude from the Hub** ticked, it also sends what each permission or
question would run ([Answer Claude from the Hub](reporter.md#answer-claude-from-the-hub)),
which can be code. What it reads back is your Act now count, the reasons of
its notices, the briefing of this PC's tasks (below), and, with their boxes
ticked, the answers to its asks and the starts asked of this PC: a report
token reaches no other part of the API ([Reporter](api.md#reporter)).

## Installing

Download the installer for your system from the repository's releases
(`desktop-v…` tags):

| System  | File                         | Notes                                                                                                     |
| ------- | ---------------------------- | --------------------------------------------------------------------------------------------------------- |
| Windows | `Aurora Hub_…_x64-setup.exe` | Installs for your user only. Not signed yet: SmartScreen asks; **More info › Run anyway**                 |
| macOS   | `Aurora Hub_…_universal.dmg` | Not notarized yet: the first time, right-click the app › **Open**                                         |
| Linux   | `.AppImage`, or `.deb`       | Needs `git`. The tray needs a panel with StatusNotifier (most do; GNOME needs the AppIndicator extension) |

Then, in the window that opens:

1. **Hub address**: your Hub's `https://` address.
2. **Your Aurora Viewer folder**: the main checkout (any folder of it, or of
   one of its worktrees, works).
3. **Report token**: in the Hub, Settings › Agent task reporter › **Create a
   report token**, and paste it. It sends your tasks, reads your Act now
   count and your tasks' briefing, and passes asks and starts once you tick
   them; nothing else.
4. **Check and save**. The app sends one report and keeps the settings only
   if the Hub took it, as `-Setup` does.

The token goes to the system's credential store (Windows Credential
Manager, the macOS Keychain, the Secret Service on Linux). Where none
answers, it is kept in a file only you can read, as the script kept it.

## Moving from the script

The app uses the script's own settings folder (`%APPDATA%\aurora-hub` or
`~/.config/aurora-hub`), so it starts with your address, folder and PC name
filled in, and reads the session files of the script's hook.

Until you press **Check and save** in the app, the app sends nothing: those
settings are still the script's, and the script may still be reporting with
them.

When the script is set up on the PC, the settings window says so, and
**Check and save** stops it (its scheduled task, systemd user service or
launch agent) and replaces its Claude Code hook with the app's. Two
reporters would otherwise send for the same PC in turn. The token moves from
`reporter.json` to the credential store.

`hub-reporter.ps1` stays served by the Hub for anyone who prefers it.

## Removing it

Settings › **Remove from this PC** sends an empty report (your tasks leave
the Hub at once), takes the hook out of your Claude Code settings, turns off
the start at login and deletes the token, then quits. Revoke the token in
the Hub too. Then uninstall the app as any other. `reporter.json`, the
session files and the log stay in the settings folder: delete it by hand if
you want them gone.

Uninstall without **Remove** first and the hook stays in your Claude Code
settings, pointing at a program that is gone: each Claude session then shows
a hook error until you take the `aurora-hub claude-hook` entries out of
`~/.claude/settings.json` (a copy of the file from before the app is next to
it, `settings.json.bak-aurora-hub`).

If you set `CLAUDE_CONFIG_DIR` in your shell, the app (started from the
desktop, without your shell's variables) edits `~/.claude/settings.json`
instead: set it for your session (systemd `environment.d`, `launchctl
setenv`, Windows' user variables) so both see the same folder.

## Developing

The app is Rust, with [Tauri 2](https://tauri.app). It needs Rust and, on
Linux, `libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev
libdbus-1-dev libxdo-dev`.

```bash
cd desktop
cargo test
cargo clippy --all-targets -- -D warnings
cargo fmt --check
cargo run                      # the tray app
```

To try it without touching your own setup, point it at other folders and a
Hub on your PC (`test/e2e/serve.ts` serves fixture data on :18087):

```bash
AURORA_HUB_REPORTER_DIR=/tmp/hub-app CLAUDE_CONFIG_DIR=/tmp/hub-claude cargo run
```

| File              | What                                                                                    |
| ----------------- | --------------------------------------------------------------------------------------- |
| `src/main.rs`     | `claude-hook` runs the hook and exits; otherwise the tray app                           |
| `src/app.rs`      | The tray, the report and the count every minute, the waiting watcher, notices, settings |
| `src/report.rs`   | What a report holds (the Hub reads it in `src/work/report.ts`)                          |
| `src/git.rs`      | Worktrees and each task's branch, commit, changes: read-only git                        |
| `src/hook.rs`     | The Claude Code hook, and adding it to or removing it from Claude's settings            |
| `src/briefing.rs` | Each task's briefing, kept for the hook, and what it prints into a session              |
| `src/sessions.rs` | The hook's session files                                                                |
| `src/hub.rs`      | The requests: the repository to report, the report, the Act now count, the briefing     |
| `src/config.rs`   | `reporter.json`, shared with the script                                                 |
| `src/token.rs`    | The token in the credential store                                                       |
| `src/legacy.rs`   | Finding and stopping the script's service                                               |
| `ui/`             | The settings window (plain HTML, no build step)                                         |

A change to the report's fields goes with the Hub's schema
(`src/work/report.ts`) and the script, so all three stay in step.

## Releases

1. Bump `version` in `desktop/Cargo.toml` in a pull request (the installers
   take it from there).
2. Tag from `main`: `git tag -a desktop-v0.2.0 -m "Aurora Hub desktop 0.2.0"`
   then `git push origin desktop-v0.2.0`.
3. The Desktop workflow runs the checks, builds the installers on Windows,
   macOS and Linux, and makes a **draft** release with them. Read it, then
   publish it.

Actions › Desktop › **Run workflow** builds the installers as workflow
artifacts, without a release, to try a change.

## Code signing policy

The Windows installers are meant to be signed through the
[SignPath Foundation](https://signpath.org), once it accepts the project;
until then they are not signed. Once they are: free code signing provided by
[SignPath.io](https://signpath.io), certificate by
[SignPath Foundation](https://signpath.org).

- **Committers and reviewers:** the repository's maintainers; every change
  reaches `main` through a reviewed pull request.
- **Approvers:** the repository's owner approves each signing request.
- **Builds:** only from this repository's Desktop workflow on GitHub-hosted
  runners, from a `desktop-v…` tag on `main`.
- **Privacy:** the app sends data only to the Hub address you give it: this
  PC's name; your tasks' names, branches, commit ids and subjects, times and
  counts, the names of the agent rule files main changed since a task, the
  files a task changes that main has, and whether Claude's hook is on; your
  Claude sessions' states and times, the Hub tools they called with the
  issue or PR each named, the status their agent set, and their Remote
  Control id while connected. With **Let me answer Claude from the Hub**
  ticked, it sends what each permission or question would run: a command, or
  what a file would get (up to 8,000 characters), and a path, an address or
  any other tool's whole input, MCP tools included (up to 2,000), which can
  hold code or secrets. With **Let the Hub ask this PC to start a task**
  ticked, a start that fails sends the last line its program said (300
  characters). It sends no other path or file name, no other code, no
  prompts or transcripts, and nothing to anyone else.
