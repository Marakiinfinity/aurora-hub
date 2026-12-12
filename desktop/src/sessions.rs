// The Claude Code sessions the hook recorded, one file each in `sessions/`,
// in the same format as hub-reporter.ps1's hook: either one's files are read.

use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};

use crate::git::modified;
use crate::text::{iso, parse_time};

/// A session idle this long is no longer shown; its file goes after a week.
pub const HIDE_AFTER_HOURS: i64 = 12;
/// The Hub takes at most this many sessions per task (and in the main checkout).
pub const MAX_SESSIONS: usize = 20;

/// A call the session made to the Hub's MCP server: the tool, and the issue
/// or PR it was about. Never its other arguments (a search, a draft's text).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct HubCall {
    pub tool: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub number: Option<u64>,
    pub at: String,
}

/// What the hook writes.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    pub id: String,
    /// The task's folder name, or "" for the main checkout.
    #[serde(default, rename = "where")]
    pub place: String,
    pub state: String,
    /// While waiting: "permission", "question" or "reply"; none when unclear.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub waiting_for: Option<String>,
    #[serde(default)]
    pub started_at: Option<String>,
    pub at: String,
    #[serde(default)]
    pub pr: Option<u64>,
    /// Kept here only: its time is read, never its content.
    #[serde(default)]
    pub transcript: Option<String>,
    /// Its Remote Control session id (`session_…`), while connected at its last event.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote: Option<String>,
}

/// The variable Claude Code (v2.1.199+) sets in a hook's process while the
/// session is connected to Remote Control: its id at claude.ai/code.
pub const REMOTE_VAR: &str = "CLAUDE_CODE_BRIDGE_SESSION_ID";

/// A Remote Control session id as kept and sent: `session_` and up to 100
/// letters, digits, `_` or `-`; anything else is none. The Hub checks the same
/// (src/work/report.ts `REMOTE_ID`, web/src/sessionLinks.tsx `SAFE`).
pub fn remote_id(v: &str) -> Option<String> {
    let rest = v.trim().strip_prefix("session_")?;
    let ok = !rest.is_empty()
        && rest.len() <= 100
        && rest
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    ok.then(|| format!("session_{rest}"))
}

/// Where its owner opens the session: in a browser, or the Claude app (the
/// Hub's is src/work/links.ts `remoteUrl`).
pub fn remote_url(id: &str) -> String {
    format!("https://claude.ai/code/{id}")
}

/// A session's Hub calls kept: the latest. The Hub takes as many.
pub const MAX_HUB_CALLS: usize = 20;
/// Past this many lines, the calls file is cut back to the latest.
const HUB_FILE_LINES: usize = 100;

/// Where a session's Hub calls go: one JSON line each, only ever appended
/// to (calls run in parallel, in the background, and each hook adds its
/// own line), apart from the session's state file, which they never touch.
pub fn hub_file(dir: &Path, id: &str) -> std::path::PathBuf {
    dir.join(format!("{id}.hub"))
}

/// Adds one call to the session's file.
pub fn append_hub_call(dir: &Path, id: &str, call: &HubCall) -> std::io::Result<()> {
    use std::io::Write;
    fs::create_dir_all(dir)?;
    let mut line = serde_json::to_string(call)?;
    line.push('\n');
    // One write of one short line, opened to append: lines from hooks running at once don't mix.
    fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(hub_file(dir, id))?
        .write_all(line.as_bytes())
}

/// The session's latest calls, oldest first; a long file is cut back.
fn hub_calls(dir: &Path, id: &str) -> Vec<HubCall> {
    let file = hub_file(dir, id);
    let Ok(text) = fs::read_to_string(&file) else {
        return Vec::new();
    };
    let lines: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
    let calls: Vec<HubCall> = lines
        .iter()
        .filter_map(|l| serde_json::from_str(l).ok())
        .collect();
    let keep = calls[calls.len().saturating_sub(MAX_HUB_CALLS)..].to_vec();
    if lines.len() > HUB_FILE_LINES {
        let text: String = keep
            .iter()
            .filter_map(|c| serde_json::to_string(c).ok())
            .map(|l| l + "\n")
            .collect();
        let _ = crate::config::write_atomic(&file, text.as_bytes());
    }
    keep
}

/// The status line a session's agent set with the Hub's `set_status` tool.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Status {
    pub text: String,
    pub at: String,
}

/// As the Hub cuts it (STATUS_MAX in src/work/report.ts).
pub const STATUS_MAX: usize = 80;

/// A status as the Hub shows it: printable, on one line, spaces collapsed,
/// cut to STATUS_MAX; None when nothing is left.
pub fn status_text(text: &str) -> Option<String> {
    // What shows nothing or turns the line around (src/work/status.ts HIDDEN): bidirectional
    // marks and controls, zero-width spaces, the soft hyphen, tag characters. The joiners stay.
    let hidden = |c: char| {
        matches!(c, '\u{ad}' | '\u{61c}' | '\u{180e}' | '\u{200b}' | '\u{200e}' | '\u{200f}'
            | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{2069}' | '\u{feff}'
            | '\u{fff9}'..='\u{fffb}' | '\u{e0000}'..='\u{e007f}')
    };
    let plain: String = text
        .chars()
        .filter(|c| !hidden(*c))
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let line = plain.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.is_empty() {
        return None;
    }
    if line.chars().count() <= STATUS_MAX {
        return Some(line);
    }
    let mut cut: String = line.chars().take(STATUS_MAX - 1).collect();
    cut.truncate(cut.trim_end().len());
    cut.push('…');
    Some(cut)
}

/// Where a session's status goes: written whole, apart from its state file.
pub fn status_file(dir: &Path, id: &str) -> std::path::PathBuf {
    dir.join(format!("{id}.status"))
}

/// Sets the session's status, or clears it (an empty text, kept with its
/// time). Calls run in the background: one that lands after a newer one
/// changes nothing.
pub fn set_status(dir: &Path, id: &str, status: &Status) -> std::io::Result<()> {
    let file = status_file(dir, id);
    let newer = fs::read_to_string(&file)
        .ok()
        .and_then(|t| serde_json::from_str::<Status>(&t).ok())
        .and_then(|old| parse_time(&old.at))
        .zip(parse_time(&status.at))
        .is_some_and(|(old, new)| old > new);
    if newer {
        return Ok(());
    }
    fs::create_dir_all(dir)?;
    crate::config::write_atomic(&file, serde_json::to_string(status)?.as_bytes())
}

/// The session's status; None once cleared.
fn status(dir: &Path, id: &str) -> Option<Status> {
    let s: Status = serde_json::from_str(&fs::read_to_string(status_file(dir, id)).ok()?).ok()?;
    parse_time(&s.at)?;
    Some(Status {
        text: status_text(&s.text)?,
        at: s.at,
    })
}

/// What the report sends.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub id: String,
    pub state: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub waiting_for: Option<String>,
    pub started_at: Option<String>,
    pub last_at: String,
    pub pr: Option<u64>,
    /// Its latest calls to the Hub's MCP server.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub hub: Vec<HubCall>,
    /// The status its agent set.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<Status>,
    /// Its Remote Control session id, while connected: the Hub links its owner to it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remote: Option<String>,
}

/// A session as read now, with where it runs and since when it waits.
#[derive(Debug, Clone, PartialEq)]
pub struct Seen {
    pub place: String,
    pub session: Session,
    /// The hook's time: for a waiting session, when the wait began.
    pub at: DateTime<Utc>,
    pub last: DateTime<Utc>,
}

/// Every recorded session still shown, dropping the files of those long gone.
pub fn read(dir: &Path, now: DateTime<Utc>) -> Vec<Seen> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        let record = fs::read_to_string(&path)
            .ok()
            .and_then(|s| serde_json::from_str::<Record>(s.trim_start_matches('\u{feff}')).ok());
        let Some((record, at)) = record.and_then(|r| parse_time(&r.at).map(|at| (r, at))) else {
            // A file being written by an older hook (the script's isn't atomic) reads as
            // broken for a moment: only one broken for a while goes.
            if modified(&path).is_none_or(|m| now - m > Duration::minutes(1)) {
                let _ = fs::remove_file(&path);
            }
            continue;
        };
        let id = record.id.clone();
        match seen(record, at, now) {
            Some(Ok(mut s)) => {
                s.session.hub = hub_calls(dir, &id);
                s.session.status = status(dir, &id);
                out.push(s)
            }
            Some(Err(())) => {
                let _ = fs::remove_file(&path);
                let _ = fs::remove_file(hub_file(dir, &id));
                let _ = fs::remove_file(status_file(dir, &id));
            }
            None => {}
        }
    }
    owned_remotes(&mut out);
    // Calls and status of a session whose file went (ended, or a week old).
    for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
        let path = entry.path();
        let orphan = path
            .extension()
            .is_some_and(|e| e == "hub" || e == "status")
            && !path.with_extension("json").exists();
        if orphan && modified(&path).is_none_or(|m| now - m > Duration::minutes(1)) {
            let _ = fs::remove_file(&path);
        }
    }
    out
}

/// A `claude` started from a connected session's shell inherits its Remote Control id: of the
/// sessions holding one id, the one started first is the session it opens, the others none.
fn owned_remotes(seen: &mut [Seen]) {
    let start = |s: &Seen| {
        s.session
            .started_at
            .as_deref()
            .and_then(parse_time)
            .unwrap_or(s.at)
    };
    let mut first: BTreeMap<String, (DateTime<Utc>, String)> = BTreeMap::new();
    for s in seen.iter() {
        if let Some(r) = &s.session.remote {
            let mine = (start(s), s.session.id.clone());
            first
                .entry(r.clone())
                .and_modify(|f| {
                    if mine < *f {
                        *f = mine.clone();
                    }
                })
                .or_insert(mine);
        }
    }
    for s in seen.iter_mut() {
        let owner = s
            .session
            .remote
            .as_ref()
            .and_then(|r| first.get(r))
            .map(|(_, id)| id.clone());
        if owner.is_some_and(|id| id != s.session.id) {
            s.session.remote = None;
        }
    }
}

/// None: hidden (idle too long); Err: the file can go (a week old).
fn seen(r: Record, at: DateTime<Utc>, now: DateTime<Utc>) -> Option<Result<Seen, ()>> {
    // The transcript's time only (never its content): Claude writes it all through a turn.
    let written = r
        .transcript
        .as_deref()
        .filter(|t| !t.is_empty())
        .and_then(|t| modified(Path::new(t)));
    let last = written.filter(|w| *w > at).unwrap_or(at);
    let age = now - last;
    if age > Duration::days(7) {
        return Some(Err(()));
    }
    if age > Duration::hours(HIDE_AFTER_HOURS) {
        return None;
    }
    let mut state = r.state.clone();
    // After a permission prompt the turn goes on with no hook: written since means working again.
    if state == "waiting" && last > at + Duration::seconds(10) {
        state = "working".into();
    }
    let waiting_for = r.waiting_for.filter(|_| state == "waiting");
    Some(Ok(Seen {
        place: r.place,
        at,
        last,
        session: Session {
            id: r.id,
            state,
            waiting_for,
            started_at: r.started_at.as_deref().and_then(parse_time).map(iso),
            last_at: iso(last),
            pr: r.pr,
            hub: Vec::new(),
            status: None,
            remote: r.remote.as_deref().and_then(remote_id),
        },
    }))
}

/// The sessions by where they run, cut to what the Hub takes: those not idle
/// first (a session waiting for you always shows), then the most recent.
pub fn by_place(seen: &[Seen]) -> BTreeMap<String, Vec<Session>> {
    let mut map: BTreeMap<String, Vec<&Seen>> = BTreeMap::new();
    for s in seen {
        map.entry(s.place.clone()).or_default().push(s);
    }
    map.into_iter()
        .map(|(place, mut list)| {
            list.sort_by(|a, b| {
                (a.session.state == "idle")
                    .cmp(&(b.session.state == "idle"))
                    .then(b.last.cmp(&a.last))
            });
            (
                place,
                list.into_iter()
                    .take(MAX_SESSIONS)
                    .map(|s| s.session.clone())
                    .collect(),
            )
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn record(state: &str, at: &str) -> Record {
        Record {
            id: "3f9a1c2e".into(),
            place: "avatar-gaze".into(),
            state: state.into(),
            at: at.into(),
            ..Default::default()
        }
    }

    fn age(path: &Path, by: Duration) {
        let f = fs::File::options().write(true).open(path).unwrap();
        f.set_modified((Utc::now() - by).into()).unwrap();
    }

    #[test]
    fn reads_the_scripts_files_and_drops_old_ones() {
        let dir = tempfile::tempdir().unwrap();
        let now = Utc::now();
        let ago = |d: Duration| crate::text::iso(now - d);
        // The script's format: .NET times with seven digits, an empty transcript.
        fs::write(
            dir.path().join("3f9a1c2e.json"),
            format!(
                r#"{{"id":"3f9a1c2e","where":"","state":"waiting","startedAt":"2026-11-26T11:00:00.1234567Z","at":"{}","pr":42,"transcript":""}}"#,
                ago(Duration::minutes(2))
            ),
        )
        .unwrap();
        for (name, d) in [("old", Duration::days(20)), ("hidden", Duration::days(1))] {
            let rec = record("idle", &ago(d));
            fs::write(
                dir.path().join(format!("{name}.json")),
                serde_json::to_string(&rec).unwrap(),
            )
            .unwrap();
        }
        fs::write(dir.path().join("broken.json"), "{").unwrap();
        age(&dir.path().join("broken.json"), Duration::minutes(5));
        // One being written by the script's hook, right now.
        fs::write(dir.path().join("half.json"), "{").unwrap();

        let list = read(dir.path(), now);
        assert_eq!(list.len(), 1);
        let s = &list[0];
        assert_eq!(s.place, "");
        assert_eq!(s.session.state, "waiting");
        assert_eq!(
            s.session.started_at.as_deref(),
            Some("2026-11-26T11:00:00Z")
        );
        assert_eq!(s.session.pr, Some(42));
        assert!(!dir.path().join("old.json").exists());
        assert!(!dir.path().join("broken.json").exists());
        assert!(dir.path().join("half.json").exists());
        assert!(dir.path().join("hidden.json").exists());
    }

    #[test]
    fn a_transcript_written_since_means_working() {
        let dir = tempfile::tempdir().unwrap();
        let transcript = dir.path().join("t.jsonl");
        fs::write(&transcript, "").unwrap();
        let written = modified(&transcript).unwrap();
        let mut r = record("waiting", &iso(written - Duration::minutes(1)));
        r.transcript = Some(transcript.to_string_lossy().into_owned());
        let at = parse_time(&r.at).unwrap();
        let s = seen(r, at, written).unwrap().unwrap();
        assert_eq!(s.session.state, "working");
    }

    #[test]
    fn a_remote_control_id_is_kept_only_when_plain() {
        assert_eq!(
            remote_id(" session_01AbC-d_9 ").as_deref(),
            Some("session_01AbC-d_9")
        );
        for bad in [
            "",
            "session_",
            "01AbC",
            "session_a/b",
            "session_a b",
            "session_é",
            &format!("session_{}", "a".repeat(101)),
        ] {
            assert_eq!(remote_id(bad), None, "{bad}");
        }
        assert_eq!(
            remote_url("session_01AbC"),
            "https://claude.ai/code/session_01AbC"
        );
    }

    #[test]
    fn a_session_read_carries_its_remote_control_id() {
        let dir = tempfile::tempdir().unwrap();
        let now = Utc::now();
        for (id, remote) in [("aaaa", Some("session_01x")), ("bbbb", Some("bad id"))] {
            let mut r = record("working", &iso(now));
            r.id = id.into();
            r.remote = remote.map(String::from);
            fs::write(
                dir.path().join(format!("{id}.json")),
                serde_json::to_string(&r).unwrap(),
            )
            .unwrap();
        }
        let mut got: Vec<_> = read(dir.path(), now)
            .into_iter()
            .map(|s| (s.session.id, s.session.remote))
            .collect();
        got.sort();
        assert_eq!(
            got,
            vec![
                ("aaaa".into(), Some("session_01x".into())),
                ("bbbb".into(), None)
            ]
        );
    }

    #[test]
    fn an_inherited_remote_control_id_stays_with_the_session_started_first() {
        let dir = tempfile::tempdir().unwrap();
        let now = Utc::now();
        // cccc was started from aaaa's shell: same id, later start; bbbb has its own.
        for (id, started, remote) in [
            ("aaaa", 30, "session_01parent"),
            ("cccc", 5, "session_01parent"),
            ("bbbb", 10, "session_01other"),
        ] {
            let mut r = record("working", &iso(now));
            r.id = id.into();
            r.started_at = Some(iso(now - Duration::minutes(started)));
            r.remote = Some(remote.into());
            fs::write(
                dir.path().join(format!("{id}.json")),
                serde_json::to_string(&r).unwrap(),
            )
            .unwrap();
        }
        let mut got: Vec<_> = read(dir.path(), now)
            .into_iter()
            .map(|s| (s.session.id, s.session.remote))
            .collect();
        got.sort();
        assert_eq!(
            got,
            vec![
                ("aaaa".into(), Some("session_01parent".into())),
                ("bbbb".into(), Some("session_01other".into())),
                ("cccc".into(), None),
            ]
        );
    }

    #[test]
    fn waiting_sessions_come_first() {
        let now = parse_time("2026-11-26T12:00:00Z").unwrap();
        let mk = |id: &str, state: &str, at: &str| {
            let mut r = record(state, at);
            r.id = id.into();
            seen(r, parse_time(at).unwrap(), now).unwrap().unwrap()
        };
        let list = vec![
            mk("aaaa", "idle", "2026-11-26T11:59:00Z"),
            mk("bbbb", "waiting", "2026-11-26T10:00:00Z"),
            mk("cccc", "working", "2026-11-26T11:00:00Z"),
        ];
        let map = by_place(&list);
        let ids: Vec<&str> = map["avatar-gaze"].iter().map(|s| s.id.as_str()).collect();
        assert_eq!(ids, vec!["cccc", "bbbb", "aaaa"]);
    }
}
