# The desktop app

![The desktop app's settings, with stand-in data](images/desktop-settings.png)

`desktop/` is a small tray app for Windows, macOS and Linux. It does what
[the reporter script](reporter.md) does, without PowerShell:

- **Reports this PC's tasks** to the Hub every minute: the worktrees of your
  Aurora checkout, exactly as `hub-reporter.ps1` sends them (same request,
  same fields, a report token). The Hub needs no change for it.
- **Installs the Claude Code hook** in your own Claude Code settings, so your
  sessions show under their task. The hook is the app itself
  (`aurora-hub claude-hook`): it writes one small file per session and
  exits, in about 25 ms (measured on Linux). Its path follows the app when an
  update moves it; an AppImage's hook runs the AppImage file itself, which
  mounts itself each time: about 100 ms an event.
- **Notifies you on this PC** when one of your Claude sessions has waited
  for you a while (1 minute by default; Settings › Notify me), saying whether
  Claude asks a question, an approval or your reply, where and on which PR. It reads the
  hook's files directly, so it works with the browser closed and needs
  nothing from the Hub. Sessions on your other PCs still reach you by
  [Web Push](reporter.md#notifications).
- **Sits in the tray**: the last report, the sessions waiting for you, Open
  the Hub, Report now, Settings. The dashboard itself stays the web app.
- **Starts with your session** (a login item), if you leave that ticked.

It sends nothing that the script doesn't: names, times and counts, no paths,
no file names, no code. **What it sends** in its settings shows the report.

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
   report token**, and paste it. It can only send your tasks.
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

| File              | What                                                                          |
| ----------------- | ----------------------------------------------------------------------------- |
| `src/main.rs`     | `claude-hook` runs the hook and exits; otherwise the tray app                 |
| `src/app.rs`      | The tray, the report every minute, the waiting watcher, the settings commands |
| `src/report.rs`   | What a report holds (the Hub reads it in `src/work/report.ts`)                |
| `src/git.rs`      | Worktrees and each task's branch, commit, changes: read-only git              |
| `src/hook.rs`     | The Claude Code hook, and adding it to or removing it from Claude's settings  |
| `src/sessions.rs` | The hook's session files                                                      |
| `src/hub.rs`      | The two requests: the repository to report, and the report                    |
| `src/config.rs`   | `reporter.json`, shared with the script                                       |
| `src/token.rs`    | The token in the credential store                                             |
| `src/legacy.rs`   | Finding and stopping the script's service                                     |
| `ui/`             | The settings window (plain HTML, no build step)                               |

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
- **Privacy:** the app sends data only to the Hub address you give it: your
  tasks' names, branches, commit subjects, times and counts, and your Claude
  sessions' states and times. It sends no paths, file names, code, prompts or
  transcripts, and nothing to anyone else.
