// Where a session the Hub started shows (crate::starts), the person's choice in
// the settings window: a terminal window attached to it (the default), only in
// the background as before, or Claude Desktop. A terminal window runs
// `claude attach <id>` on the background session: closing it leaves the
// session running, and everything that reads a background session (its short
// id on the Hub, `claude agents`) stays as it was.

use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

/// Where a started session shows.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OpenIn {
    /// A terminal window attached to the background session.
    #[default]
    Terminal,
    /// Only in the background (`claude attach <id>` opens it).
    Background,
    /// A new session in Claude Desktop, in the task's folder, its prompt filled in.
    Desktop,
}

impl OpenIn {
    /// From the settings file; anything unknown is the default.
    pub fn parse(s: Option<&str>) -> Self {
        match s {
            Some("background") => Self::Background,
            Some("desktop") => Self::Desktop,
            _ => Self::Terminal,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Terminal => "terminal",
            Self::Background => "background",
            Self::Desktop => "desktop",
        }
    }
}

/// Linux terminals, in the order tried after $TERMINAL: the desktop's own
/// chooser first, then the usual desktops' terminals, xterm last. Only those
/// whose way of running a program with its arguments is known (run_args).
#[cfg(target_os = "linux")]
const LINUX_TERMINALS: [&str; 13] = [
    "xdg-terminal-exec",
    "x-terminal-emulator",
    "konsole",
    "gnome-terminal",
    "ptyxis",
    "xfce4-terminal",
    "kitty",
    "alacritty",
    "foot",
    "wezterm",
    "ghostty",
    "terminator",
    "xterm",
];

/// How long a launcher is watched for failing at once (no display, no terminal behind
/// xdg-terminal-exec, a broken gnome-terminal server): past it, it is taken as opened.
const FAILS_WITHIN: Duration = Duration::from_millis(600);

/// How a terminal is told to run a program: what goes between its name and the
/// program. Most take `-e`; a terminal not known here gets `-e`, the usual one.
pub fn run_args(terminal: &str) -> &'static [&'static str] {
    let name = Path::new(terminal)
        .file_stem()
        .and_then(|n| n.to_str())
        .unwrap_or(terminal);
    match name {
        "xdg-terminal-exec" | "kitty" | "foot" => &[],
        "gnome-terminal" | "ptyxis" => &["--"],
        "wezterm" => &["start", "--"],
        "xfce4-terminal" | "terminator" => &["-x"],
        _ => &["-e"],
    }
}

/// The terminals to try, in order: $TERMINAL first when it names a program (with arguments, it
/// is left out: they can't be told apart from the program's own).
#[cfg(target_os = "linux")]
fn linux_candidates() -> Vec<String> {
    let mut list: Vec<String> = std::env::var("TERMINAL")
        .ok()
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty() && !t.contains(char::is_whitespace))
        .into_iter()
        .collect();
    list.extend(LINUX_TERMINALS.iter().map(|t| t.to_string()));
    list
}

/// Whether a path can go, in double quotes, on cmd's line as it is: no quote to end it early, and
/// no `%` cmd would expand (`%NAME%` is expanded even in quotes).
#[cfg_attr(not(windows), allow(dead_code))]
pub fn cmd_safe(path: &str) -> bool {
    !path.contains('"') && !path.contains('%')
}

/// A string for a POSIX shell, in single quotes.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn sh_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', r"'\''"))
}

/// A string for AppleScript, in double quotes.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn applescript_quote(s: &str) -> String {
    format!("\"{}\"", s.replace('\\', r"\\").replace('"', "\\\""))
}

/// Starts `cmd` on its own, with the session's environment (crate::child): its window outlives
/// nothing of the app's. It is watched for `within`: ended with a failure, why; ended well or
/// still running (a terminal holds its window, a dialog waits), opened, and a thread reaps it.
pub fn launch(mut cmd: Command, within: Duration) -> Result<(), String> {
    crate::child::plain(&mut cmd);
    cmd.env("PATH", crate::starts::child_path())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    let start = Instant::now();
    while start.elapsed() < within {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => return Ok(()),
            Ok(Some(status)) => return Err(format!("it ended at once ({status})")),
            Ok(None) => std::thread::sleep(Duration::from_millis(50)),
            Err(e) => return Err(e.to_string()),
        }
    }
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

/// Opens a terminal window attached to the background session `agent` (its short id, or its
/// name): the terminal's name, or why none opened.
pub fn attach(claude: &Path, agent: &str) -> Result<String, String> {
    // The id is the app's own reading of what `claude --bg` printed (starts::agent_of), or the
    // task's checked name: neither carries a quote, a space or a shell character, nor starts
    // with a dash `claude attach` would read as an option.
    if agent.is_empty()
        || agent.starts_with('-')
        || !agent
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.')
    {
        return Err(format!("not a session id: {agent}"));
    }
    open_attached(claude, agent)
}

#[cfg(target_os = "linux")]
fn open_attached(claude: &Path, agent: &str) -> Result<String, String> {
    let mut failed = Vec::new();
    for terminal in linux_candidates() {
        let Some(program) = crate::starts::find(&terminal) else {
            continue;
        };
        let mut cmd = Command::new(&program);
        cmd.args(run_args(&terminal))
            .arg(claude)
            .args(["attach", agent]);
        match launch(cmd, FAILS_WITHIN) {
            Ok(()) => return Ok(terminal),
            Err(e) => failed.push(format!("{terminal}: {e}")),
        }
    }
    if failed.is_empty() {
        Err("no terminal found (set $TERMINAL to yours)".into())
    } else {
        Err(format!("no terminal opened ({})", failed.join("; ")))
    }
}

#[cfg(target_os = "macos")]
fn open_attached(claude: &Path, agent: &str) -> Result<String, String> {
    let line = format!(
        "{} attach {}",
        sh_quote(&claude.to_string_lossy()),
        sh_quote(agent)
    );
    let mut cmd = Command::new("osascript");
    cmd.args([
        "-e",
        "tell application \"Terminal\"",
        "-e",
        "activate",
        "-e",
        &format!("do script {}", applescript_quote(&line)),
        "-e",
        "end tell",
    ]);
    // osascript ends once Terminal has the script; it fails when this app may not drive
    // Terminal (macOS's Automation setting). Its first-time question may keep it waiting.
    launch(cmd, Duration::from_secs(5))
        .map(|()| "Terminal".into())
        .map_err(|e| format!("Terminal: {e}"))
}

#[cfg(windows)]
fn open_attached(claude: &Path, agent: &str) -> Result<String, String> {
    use std::os::windows::process::CommandExt;
    let path = claude.to_string_lossy();
    if !cmd_safe(&path) {
        return Err(format!("can't start {path} from a window"));
    }
    // `start` opens it in a console of its own (Windows Terminal where it is the default), with
    // that console's input and output, which Claude needs; cmd itself shows none, and ends once
    // `start` has started it, with a failure when it couldn't.
    let mut cmd = Command::new("cmd");
    cmd.raw_arg(format!("/C start \"Claude\" \"{path}\" attach {agent}"))
        .creation_flags(0x0800_0000);
    launch(cmd, Duration::from_secs(5))
        .map(|()| "a console window".into())
        .map_err(|e| format!("cmd: {e}"))
}

#[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
fn open_attached(_claude: &Path, _agent: &str) -> Result<String, String> {
    Err("no terminal on this system".into())
}

/// Whether this PC opens Claude Desktop's links: on Linux, opening a link nothing takes still
/// succeeds, so its handler is asked for first (as `claude --desktop` does); elsewhere the opener
/// says.
pub fn desktop_installed() -> bool {
    if !cfg!(target_os = "linux") {
        return true;
    }
    let mut cmd = Command::new("xdg-mime");
    cmd.args(["query", "default", "x-scheme-handler/claude"]);
    crate::child::plain(&mut cmd);
    cmd.env("PATH", crate::starts::child_path())
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .is_ok_and(|o| o.status.success() && !o.stdout.trim_ascii().is_empty())
}

/// Opens a link on Linux with xdg-open, given the session's environment: the app's opener passes
/// it the AppImage's own (its libraries), which broke programs the app started (crate::child).
#[cfg(target_os = "linux")]
pub fn xdg_open(url: &str) -> Result<(), String> {
    let mut cmd = Command::new("xdg-open");
    cmd.arg(url);
    launch(cmd, Duration::from_secs(3)).map_err(|e| format!("xdg-open: {e}"))
}

/// The Claude Desktop link that opens a new Code session in `folder` with `prompt` filled in
/// (`claude --desktop` opens `claude://code/new?folder=`; `q` is the prompt).
pub fn desktop_link(folder: &Path, prompt: &str) -> String {
    let enc = |s: &str| -> String {
        s.bytes()
            .map(|b| match b {
                b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                    (b as char).to_string()
                }
                _ => format!("%{b:02X}"),
            })
            .collect()
    };
    format!(
        "claude://code/new?folder={}&q={}",
        enc(&folder.to_string_lossy()),
        enc(prompt)
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_choice_with_the_terminal_by_default() {
        assert_eq!(OpenIn::parse(None), OpenIn::Terminal);
        assert_eq!(OpenIn::parse(Some("background")), OpenIn::Background);
        assert_eq!(OpenIn::parse(Some("desktop")), OpenIn::Desktop);
        assert_eq!(OpenIn::parse(Some("tmux")), OpenIn::Terminal);
        for o in [OpenIn::Terminal, OpenIn::Background, OpenIn::Desktop] {
            assert_eq!(OpenIn::parse(Some(o.as_str())), o);
        }
    }

    #[test]
    fn tells_each_terminal_to_run_a_program_its_own_way() {
        assert_eq!(run_args("konsole"), ["-e"]);
        assert_eq!(run_args("/usr/bin/alacritty"), ["-e"]);
        assert_eq!(run_args("gnome-terminal"), ["--"]);
        assert_eq!(run_args("wezterm"), ["start", "--"]);
        assert_eq!(run_args("kitty"), [] as [&str; 0]);
        assert_eq!(run_args("xfce4-terminal"), ["-x"]);
        assert_eq!(run_args("some-new-terminal"), ["-e"]);
    }

    #[test]
    fn attaches_only_to_an_id_or_a_task_name() {
        let claude = Path::new("/nowhere/claude");
        assert!(attach(claude, "").is_err());
        assert!(attach(claude, "7c5d; rm -rf ~").is_err());
        assert!(attach(claude, "a'b").is_err());
        assert!(attach(claude, "-x").is_err());
    }

    #[test]
    fn leaves_off_cmd_a_path_it_would_change() {
        assert!(cmd_safe(r"C:\Users\me\AppData\Roaming\npm\claude.cmd"));
        assert!(cmd_safe(r"C:\Program Files\R&D\claude.exe"));
        assert!(!cmd_safe(r"C:\Users\100%me%\claude.exe"));
        assert!(!cmd_safe(r#"C:\a"b\claude.exe"#));
    }

    #[test]
    fn quotes_for_the_shell_and_applescript() {
        assert_eq!(sh_quote("/a b/claude"), "'/a b/claude'");
        assert_eq!(sh_quote("it's"), r"'it'\''s'");
        assert_eq!(
            applescript_quote(r#"say "hi" \ there"#),
            r#""say \"hi\" \\ there""#
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_launcher_that_fails_at_once_is_said() {
        let quick = Duration::from_millis(300);
        assert!(launch(Command::new("true"), quick).is_ok());
        assert!(launch(Command::new("false"), quick).is_err());
        assert!(launch(Command::new("/nowhere/terminal"), quick).is_err());
        let mut waits = Command::new("sleep");
        waits.arg("2");
        assert!(launch(waits, quick).is_ok());
    }

    #[test]
    fn links_claude_desktop_to_a_folder_of_any_letters() {
        assert_eq!(
            desktop_link(Path::new("/home/zoë/work/a b"), "x"),
            "claude://code/new?folder=%2Fhome%2Fzo%C3%AB%2Fwork%2Fa%20b&q=x"
        );
    }

    #[test]
    fn links_claude_desktop_to_the_folder_and_the_prompt() {
        assert_eq!(
            desktop_link(
                Path::new("/home/me/work/fog-901"),
                "Work on issue #901 (https://x.org/i/901). Read AGENTS.md first & go"
            ),
            "claude://code/new?folder=%2Fhome%2Fme%2Fwork%2Ffog-901&q=Work%20on%20issue%20%23901%20%28https%3A%2F%2Fx.org%2Fi%2F901%29.%20Read%20AGENTS.md%20first%20%26%20go"
        );
    }
}
