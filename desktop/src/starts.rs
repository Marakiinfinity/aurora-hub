// Start work from the Hub (C3): with "Let me start tasks from the Hub" ticked
// on this PC, the tray asks the Hub every few seconds what its person asked
// this PC to start (src/work/starts.ts). Each is put to them here first, in a
// dialog (the owner's rule: the Hub may act on a PC, each action confirmed on
// it). Started, the task's worktree is made by the Viewer's own
// scripts/new-task.ps1 (PowerShell 7), and a Claude session starts in the
// background in it (`claude --bg`), told to work on the issue by AGENTS.md.
// The Hub is then told how it went, and claims the issue once started.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

/// How often the tray asks the Hub, while ticked.
pub const ASK_EVERY: Duration = Duration::from_secs(5);
/// How long new-task.ps1 may take (a fetch, the build cache), and `claude --bg` (it returns at once).
const NEW_TASK_LIMIT: Duration = Duration::from_secs(20 * 60);
const CLAUDE_LIMIT: Duration = Duration::from_secs(2 * 60);

/// What the Hub asks this PC to start.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Order {
    pub id: String,
    pub number: u64,
    pub title: String,
    pub url: String,
    /// The task's name for new-task.ps1: its folder `../work/<name>`, its branch `<kind>/<name>`.
    pub name: String,
    pub kind: String,
}

/// How it went, for the Hub.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Outcome {
    pub machine: String,
    /// "started", "refused" or "failed".
    pub state: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// The background session's short id (`claude attach <id>`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
}

/// An order the app would carry out as it is; why not, otherwise. The Hub is trusted to ask, not to
/// pass anything else to the programs it starts: a name for a folder, a kind, an issue of the
/// repository the app reports.
pub fn check(order: &Order, slug: &str) -> Result<(), String> {
    let id_ok = order.id.len() == 32
        && order
            .id
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
    let name_ok = !order.name.is_empty()
        && order.name.len() <= 60
        && order.name.split('-').all(|w| {
            !w.is_empty()
                && w.bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
        });
    let url = format!("https://github.com/{slug}/issues/{}", order.number);
    if !id_ok {
        return Err("not a request id".into());
    }
    if !name_ok {
        return Err(format!("not a task name: {}", one_line(&order.name, 80)));
    }
    if !matches!(order.kind.as_str(), "feat" | "fix") {
        return Err(format!("not a task kind: {}", one_line(&order.kind, 20)));
    }
    if order.number == 0 || !order.url.eq_ignore_ascii_case(&url) {
        return Err(format!("not an issue of {slug}"));
    }
    Ok(())
}

/// One line, at most `max` characters, nothing a terminal or a dialog would take for a command.
pub fn one_line(s: &str, max: usize) -> String {
    let flat: String = s
        .chars()
        .map(|c| {
            if c.is_control() || invisible(c) {
                ' '
            } else {
                c
            }
        })
        .collect();
    let words: Vec<&str> = flat.split_whitespace().collect();
    words.join(" ").chars().take(max).collect()
}

/// Bidi overrides and zero-width characters: a title could hide what it says.
fn invisible(c: char) -> bool {
    matches!(c, '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2060}'..='\u{2064}' | '\u{2066}'..='\u{2069}' | '\u{FEFF}')
}

/// What Claude is told first (the owner's choice): the issue, and AGENTS.md. Not its title:
/// anyone may write one, and here it would read as the person's own words. Claude reads the issue.
pub fn prompt(order: &Order) -> String {
    format!(
        "Work on issue #{} ({}). This task's worktree is ready, on its own branch. Read AGENTS.md first and follow it: the issue, a plan, then the work.",
        order.number, order.url
    )
}

/// What the dialog asks.
pub fn question(order: &Order, work: &Path) -> String {
    format!(
        "Start work on #{} {}?\n\nThe app makes the task {} (branch {}/{}) with scripts/new-task.ps1, then starts Claude in the background on it.",
        order.number,
        one_line(&order.title, 200),
        work.join(&order.name).display(),
        order.kind,
        order.name,
    )
}

/// The task's folder, as new-task.ps1 prints it last (`  folder  <path>`), and only the task's own.
pub fn folder_of(output: &str, name: &str) -> Option<PathBuf> {
    output
        .lines()
        .rev()
        .find_map(|l| {
            let rest = l.trim_start().strip_prefix("folder")?;
            rest.starts_with(char::is_whitespace)
                .then(|| PathBuf::from(rest.trim()))
        })
        .filter(|p| p.is_absolute() && p.file_name().is_some_and(|f| f == name))
}

/// The background session's short id, as `claude --bg` prints it (`backgrounded · 7c5dcf5d · name`).
pub fn agent_of(output: &str) -> Option<String> {
    output.lines().find_map(|l| {
        let rest = l.trim().strip_prefix("backgrounded")?;
        let id = rest
            .trim_start_matches([' ', '·'])
            .split([' ', '·'])
            .next()?;
        (id.len() == 8 && id.bytes().all(|b| b.is_ascii_hexdigit()))
            .then(|| id.to_ascii_lowercase())
    })
}

/// Where the tasks go: `work` beside the main checkout, as new-task.ps1 puts them.
pub fn work_dir(repo: &Path) -> PathBuf {
    repo.parent().unwrap_or(repo).join("work")
}

/// A program on PATH, or where its installers put it: a tray started at login may have a short PATH.
pub fn find(program: &str) -> Option<PathBuf> {
    // On Windows, an npm install of claude is a .cmd.
    let names: Vec<String> = if cfg!(windows) {
        vec![format!("{program}.exe"), format!("{program}.cmd")]
    } else {
        vec![program.to_string()]
    };
    let dirs: Vec<PathBuf> = std::env::split_paths(&child_path()).collect();
    names
        .iter()
        .find_map(|n| dirs.iter().map(|d| d.join(n)).find(|p| p.is_file()))
}

/// The folders a tray started at login may lack on its PATH: where installers put
/// pwsh, claude, gh, cargo. Its children get them too.
fn usual_dirs() -> Vec<PathBuf> {
    let home = crate::config::home_dir();
    let env = |v: &str| std::env::var_os(v).map(PathBuf::from).unwrap_or_default();
    if cfg!(windows) {
        vec![
            env("ProgramFiles").join("PowerShell").join("7"),
            home.join(".local").join("bin"),
            home.join(".cargo").join("bin"),
            env("APPDATA").join("npm"),
            env("ProgramFiles").join("GitHub CLI"),
            env("LOCALAPPDATA").join("Microsoft").join("WindowsApps"),
        ]
    } else {
        vec![
            home.join(".local").join("bin"),
            home.join(".claude").join("local"),
            home.join(".cargo").join("bin"),
            PathBuf::from("/usr/local/bin"),
            PathBuf::from("/opt/homebrew/bin"),
            PathBuf::from("/usr/bin"),
            PathBuf::from("/bin"),
            PathBuf::from("/opt/microsoft/powershell/7"),
        ]
    }
}

/// The tray's PATH with the usual folders after it, the AppImage's own out of it (crate::child).
fn child_path() -> std::ffi::OsString {
    let app = crate::child::app_dir();
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|p| std::env::split_paths(&p).collect())
        .unwrap_or_default();
    dirs.retain(|d| {
        !d.as_os_str().is_empty()
            && !app
                .as_deref()
                .is_some_and(|a| crate::child::in_app_dir(d, a))
    });
    for d in usual_dirs() {
        if !dirs.contains(&d) && d.is_dir() {
            dirs.push(d);
        }
    }
    std::env::join_paths(dirs).unwrap_or_default()
}

/// Runs a program to its end, within `limit`, its output (both streams) gathered in a file: a
/// process it leaves behind (claude's background service, git's ssh) never holds the app up.
/// Past the limit, it and what it started are stopped. No window on Windows.
fn run(mut cmd: Command, limit: Duration) -> Result<(bool, String), String> {
    let log = tempfile_for_output()?;
    let out = log.0.try_clone().map_err(|e| e.to_string())?;
    let err = log.0.try_clone().map_err(|e| e.to_string())?;
    crate::child::plain(&mut cmd);
    cmd.env("PATH", child_path())
        .stdin(Stdio::null())
        .stdout(Stdio::from(out))
        .stderr(Stdio::from(err));
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // Its own group: past the limit, its children are stopped with it.
        cmd.process_group(0);
    }
    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    let start = Instant::now();
    let status = loop {
        if let Some(s) = child.try_wait().map_err(|e| e.to_string())? {
            break s;
        }
        if start.elapsed() > limit {
            stop_tree(&mut child);
            return Err(format!(
                "still running after {} minutes: stopped",
                limit.as_secs().div_ceil(60)
            ));
        }
        std::thread::sleep(Duration::from_millis(200));
    };
    let text = std::fs::read(&log.1)
        .map(|b| String::from_utf8_lossy(&b).into_owned())
        .unwrap_or_default();
    let _ = std::fs::remove_file(&log.1);
    Ok((status.success(), text))
}

/// A file for a program's output, only its user can read.
fn tempfile_for_output() -> Result<(std::fs::File, PathBuf), String> {
    use std::sync::atomic::{AtomicU64, Ordering};
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let path = std::env::temp_dir().join(format!(
        "aurora-hub-start-{}-{nanos}-{}.log",
        std::process::id(),
        SEQ.fetch_add(1, Ordering::Relaxed)
    ));
    let mut o = std::fs::OpenOptions::new();
    o.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        o.mode(0o600);
    }
    let f = o.open(&path).map_err(|e| e.to_string())?;
    Ok((f, path))
}

/// Stops a program and every process it started.
fn stop_tree(child: &mut std::process::Child) {
    #[cfg(unix)]
    {
        let _ = Command::new("kill")
            .args(["-TERM", &format!("-{}", child.id())])
            .status();
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = Command::new("taskkill")
            .args(["/T", "/F", "/PID", &child.id().to_string()])
            .creation_flags(0x0800_0000)
            .status();
    }
    let _ = child.kill();
    let _ = child.wait();
}

/// The last line a program said, for the Hub: why it failed. Colour codes out, and a line of
/// nothing else skipped (a program may colour its output even to a file).
fn last_words(output: &str) -> String {
    output
        .lines()
        .rev()
        .map(|l| one_line(&without_colours(l), 300))
        .find(|l| !l.is_empty())
        .unwrap_or_else(|| "no output".into())
}

/// A line without its terminal escape sequences (`ESC [ … m` and the like).
fn without_colours(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '\u{1b}' {
            out.push(c);
            continue;
        }
        if chars.peek() == Some(&'[') {
            chars.next();
            // Parameters and intermediates up to the final byte, @ to ~.
            for c in chars.by_ref() {
                if ('@'..='~').contains(&c) {
                    break;
                }
            }
        }
    }
    out
}

/// What starting a task takes on this PC, found before the person is asked.
pub struct Tools {
    pwsh: PathBuf,
    claude: PathBuf,
    script: PathBuf,
}

/// The programs and the script, and no task of that name yet; why not, otherwise.
pub fn ready(order: &Order, repo: &Path) -> Result<Tools, String> {
    let pwsh = find("pwsh").ok_or("PowerShell 7 (pwsh) isn't installed: new-task.ps1 needs it")?;
    let claude = find("claude").ok_or("Claude Code (claude) isn't installed or not found")?;
    let script = repo.join("scripts").join("new-task.ps1");
    if repo.as_os_str().is_empty() || !script.is_file() {
        return Err(format!("{} not found", script.display()));
    }
    let folder = work_dir(repo).join(&order.name);
    if folder.exists() {
        return Err(format!(
            "the task {} exists already ({})",
            order.name,
            folder.display()
        ));
    }
    Ok(Tools {
        pwsh,
        claude,
        script,
    })
}

/// Makes the task and starts Claude on it; the session's short id, or why not.
pub fn carry_out(order: &Order, repo: &Path, tools: &Tools) -> Result<Option<String>, String> {
    let mut new_task = Command::new(&tools.pwsh);
    new_task
        .current_dir(repo)
        .args(["-NoProfile", "-NonInteractive", "-File"])
        .arg(&tools.script)
        .args(["-Name", &order.name, "-Kind", &order.kind])
        // Its output goes to a file: in colour, an error's last line is only colour codes.
        .env("NO_COLOR", "1");
    let (ok, out) = run(new_task, NEW_TASK_LIMIT)?;
    if !ok {
        return Err(format!("new-task.ps1: {}", last_words(&out)));
    }
    let folder = folder_of(&out, &order.name).unwrap_or_else(|| work_dir(repo).join(&order.name));
    if !folder.join(".git").exists() {
        return Err(format!(
            "new-task.ps1 made no worktree at {}",
            folder.display()
        ));
    }
    let mut bg = Command::new(&tools.claude);
    bg.current_dir(&folder)
        .args(["--bg", "--name", &order.name])
        .arg(prompt(order));
    let (ok, out) = run(bg, CLAUDE_LIMIT)?;
    if !ok {
        return Err(format!("claude --bg: {}", last_words(&out)));
    }
    Ok(agent_of(&out))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn order() -> Order {
        Order {
            id: "0123456789abcdef0123456789abcdef".into(),
            number: 901,
            title: "Fog in busy regions".into(),
            url: "https://github.com/Aurora-Viewer/Aurora-Viewer/issues/901".into(),
            name: "fog-in-busy-regions-901".into(),
            kind: "fix".into(),
        }
    }

    #[test]
    fn carries_out_only_a_folder_name_a_kind_and_an_issue_of_its_repository() {
        let slug = "Aurora-Viewer/Aurora-Viewer";
        assert_eq!(check(&order(), slug), Ok(()));
        for name in [
            "",
            "../evil",
            "a b",
            "-a",
            "a--b",
            "A",
            "a;rm",
            &"a".repeat(61),
        ] {
            let mut o = order();
            o.name = name.into();
            assert!(check(&o, slug).is_err(), "{name}");
        }
        let mut o = order();
        o.kind = "chore; rm".into();
        assert!(check(&o, slug).is_err());
        let mut o = order();
        o.url = "https://evil.example/Aurora-Viewer/Aurora-Viewer/issues/901".into();
        assert!(check(&o, slug).is_err());
        let mut o = order();
        o.url = "https://github.com/Aurora-Viewer/Aurora-Viewer/issues/902".into();
        assert!(check(&o, slug).is_err());
        let mut o = order();
        o.id = "../x".into();
        assert!(check(&o, slug).is_err());
    }

    #[test]
    fn tells_claude_the_issue_and_agents_md_on_one_line() {
        let mut o = order();
        o.title = "Fog\n\u{202E}in busy\tregions".into();
        let p = prompt(&o);
        // Not its title: anyone may write one, and it would read as the person's own words.
        assert!(p.starts_with(
            "Work on issue #901 (https://github.com/Aurora-Viewer/Aurora-Viewer/issues/901)."
        ));
        assert!(!p.contains("Fog"));
        assert!(p.contains("Read AGENTS.md first"));
        assert!(!p.contains('\n'));
    }

    #[test]
    fn reads_what_the_programs_print() {
        let out = "x: target freed (PR merged).\n\nTask ready:\n  folder  /home/me/work/fog-901\n  branch  fix/fog-901 (from origin/main)\n";
        assert_eq!(
            folder_of(out, "fog-901"),
            Some(PathBuf::from("/home/me/work/fog-901"))
        );
        // Only the task's own: another worktree's line, or a relative one, is none.
        assert_eq!(folder_of(out, "other-7"), None);
        assert_eq!(
            folder_of("folderless\n  folder  relative/fog-901\n", "fog-901"),
            None
        );
        assert_eq!(
            agent_of(
                "Starting background service…\nbackgrounded · 7c5dcf5d · fog-901\n  claude attach 7c5dcf5d\n"
            ),
            Some("7c5dcf5d".into())
        );
        assert_eq!(agent_of("backgrounded · nothex! · x"), None);
        assert_eq!(last_words("one\ntwo \u{1b}[31mred\n\n"), "two red");
        // pwsh's error, coloured into a file: its last line is only colour codes.
        let pwsh = "\u{1b}[31;1mException: \u{1b}[0m/w/scripts/new-task.ps1:31\n\u{1b}[36;1m\u{1b}[31;1m\u{1b}[31;1m\u{1b}[36;1m     | \u{1b}[31;1mThe folder /w/x already exists.\u{1b}[0m\n\u{1b}[36;1m\u{1b}[31;1m\u{1b}[31;1m\u{1b}[36;1m\u{1b}[31;1m\u{1b}[0m\n";
        assert_eq!(last_words(pwsh), "| The folder /w/x already exists.");
        assert_eq!(last_words("\u{1b}[0m\n\n"), "no output");
        assert_eq!(
            work_dir(Path::new("/home/me/Aurora-Viewer")),
            PathBuf::from("/home/me/work")
        );
    }

    #[test]
    fn a_task_that_exists_or_a_missing_script_is_said_before_asking() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().join("Aurora-Viewer");
        std::fs::create_dir_all(repo.join("scripts")).unwrap();
        let o = order();
        // No script: said, whatever is installed.
        assert!(
            ready(&o, &repo)
                .err()
                .is_some_and(|e| e.contains("not found") || e.contains("isn't installed"))
        );
        std::fs::write(repo.join("scripts").join("new-task.ps1"), "").unwrap();
        std::fs::create_dir_all(dir.path().join("work").join(&o.name)).unwrap();
        if find("pwsh").is_some() && find("claude").is_some() {
            assert!(
                ready(&o, &repo)
                    .err()
                    .is_some_and(|e| e.contains("exists already"))
            );
        }
    }

    #[test]
    fn a_program_that_hangs_is_stopped() {
        if cfg!(windows) {
            return;
        }
        let mut cmd = Command::new("sleep");
        cmd.arg("5");
        assert!(run(cmd, Duration::from_millis(300)).is_err());
        // A process it leaves behind holding its output doesn't hold the app up.
        let mut cmd = Command::new("sh");
        cmd.args(["-c", "echo started; (sleep 5 &) ; exit 0"]);
        let t = Instant::now();
        let (ok, text) = run(cmd, Duration::from_secs(10)).unwrap();
        assert!(ok && text.contains("started") && t.elapsed() < Duration::from_secs(3));
        let mut cmd = Command::new("sh");
        cmd.args(["-c", "echo out; echo err >&2; exit 3"]);
        let (ok, text) = run(cmd, Duration::from_secs(5)).unwrap();
        assert!(!ok && text.contains("out") && text.contains("err"));
    }
}
