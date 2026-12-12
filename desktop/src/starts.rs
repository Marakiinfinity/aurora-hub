// Start work from the Hub (C3): with "Let me start tasks from the Hub" ticked
// on this PC, the tray asks the Hub every few seconds what its person asked
// this PC to start (src/work/starts.ts). Each is put to them here first, in a
// dialog (the owner's rule: the Hub may act on a PC, each action confirmed on
// it). Started, the task's worktree is made by the Viewer's own
// scripts/new-task.ps1 (PowerShell 7), and a Claude session starts in the
// background in it (`claude --bg`), told to work on the issue by AGENTS.md.
// The Hub is then told how it went, and claims the issue once started.

use std::io::Read;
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
        return Err(format!("not a task name: {}", order.name));
    }
    if !matches!(order.kind.as_str(), "feat" | "fix") {
        return Err(format!("not a task kind: {}", order.kind));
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

/// What Claude is told first (the owner's choice): the issue, and AGENTS.md.
pub fn prompt(order: &Order) -> String {
    format!(
        "Work on issue #{}: {} ({}). This task's worktree is ready, on its own branch. Read AGENTS.md first and follow it: the issue, a plan, then the work.",
        order.number,
        one_line(&order.title, 200),
        order.url
    )
}

/// What the dialog asks.
pub fn question(order: &Order, work: &Path) -> String {
    format!(
        "Start work on #{} {}?\n\nThe app makes the task {} (branch {}/{}) with scripts/new-task.ps1, then starts Claude in the background on it. `claude attach {}` opens it.",
        order.number,
        one_line(&order.title, 200),
        work.join(&order.name).display(),
        order.kind,
        order.name,
        order.name
    )
}

/// The task's folder, as new-task.ps1 prints it (`  folder  <path>`).
pub fn folder_of(output: &str) -> Option<PathBuf> {
    output.lines().find_map(|l| {
        let rest = l.trim_start().strip_prefix("folder")?;
        rest.starts_with(char::is_whitespace)
            .then(|| PathBuf::from(rest.trim()))
            .filter(|p| p.is_absolute())
    })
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
    let exe = if cfg!(windows) {
        format!("{program}.exe")
    } else {
        program.to_string()
    };
    let on_path = std::env::var_os("PATH")
        .into_iter()
        .flat_map(|p| std::env::split_paths(&p).collect::<Vec<_>>());
    let home = crate::config::home_dir();
    let env = |v: &str| std::env::var_os(v).map(PathBuf::from).unwrap_or_default();
    let usual: Vec<PathBuf> = if cfg!(windows) {
        vec![
            env("ProgramFiles").join("PowerShell").join("7"),
            home.join(".local").join("bin"),
            env("LOCALAPPDATA").join("Microsoft").join("WindowsApps"),
        ]
    } else {
        vec![
            home.join(".local").join("bin"),
            home.join(".claude").join("local"),
            PathBuf::from("/usr/local/bin"),
            PathBuf::from("/opt/homebrew/bin"),
            PathBuf::from("/usr/bin"),
            PathBuf::from("/opt/microsoft/powershell/7"),
        ]
    };
    on_path
        .chain(usual)
        .map(|d| d.join(&exe))
        .find(|p| p.is_file())
}

/// Runs a program to its end, within `limit`, its output (both streams) gathered; no window on Windows.
fn run(mut cmd: Command, limit: Duration) -> Result<(bool, String), String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;
    // Read as it comes: a full pipe would hold the program back.
    let take = |r: Option<Box<dyn Read + Send>>| {
        std::thread::spawn(move || {
            let mut s = Vec::new();
            if let Some(mut r) = r {
                let _ = r.read_to_end(&mut s);
            }
            String::from_utf8_lossy(&s).into_owned()
        })
    };
    let out = take(
        child
            .stdout
            .take()
            .map(|r| Box::new(r) as Box<dyn Read + Send>),
    );
    let err = take(
        child
            .stderr
            .take()
            .map(|r| Box::new(r) as Box<dyn Read + Send>),
    );
    let start = Instant::now();
    let status = loop {
        if let Some(s) = child.try_wait().map_err(|e| e.to_string())? {
            break s;
        }
        if start.elapsed() > limit {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!(
                "still running after {} minutes: stopped",
                limit.as_secs() / 60
            ));
        }
        std::thread::sleep(Duration::from_millis(200));
    };
    let text = out.join().unwrap_or_default() + &err.join().unwrap_or_default();
    Ok((status.success(), text))
}

/// The last line a program said, for the Hub: why it failed.
fn last_words(output: &str) -> String {
    let line = output
        .lines()
        .rev()
        .find(|l| !l.trim().is_empty())
        .unwrap_or("no output");
    one_line(line, 300)
}

/// Makes the task and starts Claude on it; the session's short id, or why not.
pub fn carry_out(order: &Order, repo: &Path) -> Result<Option<String>, String> {
    let pwsh = find("pwsh").ok_or("PowerShell 7 (pwsh) isn't installed: new-task.ps1 needs it")?;
    let claude = find("claude").ok_or("Claude Code (claude) isn't installed or not found")?;
    let script = repo.join("scripts").join("new-task.ps1");
    if !script.is_file() {
        return Err(format!("{} not found", script.display()));
    }
    let mut new_task = Command::new(&pwsh);
    new_task
        .current_dir(repo)
        .args(["-NoProfile", "-NonInteractive", "-File"])
        .arg(&script)
        .args(["-Name", &order.name, "-Kind", &order.kind]);
    let (ok, out) = run(new_task, NEW_TASK_LIMIT)?;
    if !ok {
        return Err(format!("new-task.ps1: {}", last_words(&out)));
    }
    let folder = folder_of(&out).unwrap_or_else(|| work_dir(repo).join(&order.name));
    if !folder.join(".git").exists() {
        return Err(format!(
            "new-task.ps1 made no worktree at {}",
            folder.display()
        ));
    }
    let mut bg = Command::new(&claude);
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
        assert!(p.starts_with("Work on issue #901: Fog in busy regions (https://github.com/Aurora-Viewer/Aurora-Viewer/issues/901)."));
        assert!(p.contains("Read AGENTS.md first"));
        assert!(!p.contains('\n'));
    }

    #[test]
    fn reads_what_the_programs_print() {
        let out = "x: target freed (PR merged).\n\nTask ready:\n  folder  /home/me/work/fog-901\n  branch  fix/fog-901 (from origin/main)\n";
        assert_eq!(folder_of(out), Some(PathBuf::from("/home/me/work/fog-901")));
        assert_eq!(folder_of("folderless\n  folder  relative/path\n"), None);
        assert_eq!(
            agent_of(
                "Starting background service…\nbackgrounded · 7c5dcf5d · fog-901\n  claude attach 7c5dcf5d\n"
            ),
            Some("7c5dcf5d".into())
        );
        assert_eq!(agent_of("backgrounded · nothex! · x"), None);
        assert_eq!(last_words("one\ntwo \u{1b}[31mred\n\n"), "two [31mred");
        assert_eq!(
            work_dir(Path::new("/home/me/Aurora-Viewer")),
            PathBuf::from("/home/me/work")
        );
    }

    #[test]
    fn a_program_that_hangs_is_stopped() {
        if cfg!(windows) {
            return;
        }
        let mut cmd = Command::new("sleep");
        cmd.arg("5");
        assert!(run(cmd, Duration::from_millis(300)).is_err());
        let mut cmd = Command::new("sh");
        cmd.args(["-c", "echo out; echo err >&2; exit 3"]);
        let (ok, text) = run(cmd, Duration::from_secs(5)).unwrap();
        assert!(!ok && text.contains("out") && text.contains("err"));
    }
}
