// Answering a waiting Claude session from the Hub (C2). Claude Code runs the
// hook on `PermissionRequest` while its own dialog is on screen: whichever
// answers first wins, the terminal or the hook. With the PC's "Answer from the
// Hub" on, the hook writes what Claude asks into a file of its own here, the
// tray app sends it to the Hub (the session's owner alone sees it there) and
// writes back the answer given there, which the hook hands to Claude.
//
// The hook never refuses anything by itself: when nobody answers on the Hub
// within the hour, the person answers in the terminal, or the session ends, it
// takes the ask back and ends with nothing to say, and Claude's dialog goes on
// waiting as it would without it. It never answers with a standing rule.

use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};

use crate::config::{self, Config, Paths};
use crate::text::iso;

/// The Claude Code event the hook answers on.
pub const EVENT: &str = "PermissionRequest";
/// How long an ask can be answered from the Hub (the owner's choice).
pub const WINDOW: Duration = Duration::from_secs(60 * 60);
/// The hook's limit in Claude's settings: above the window, so it is the hook that steps aside.
pub const TIMEOUT_SECONDS: u64 = 65 * 60;
/// How often a waiting hook looks for an answer, and tells the tray it still waits.
const POLL: Duration = Duration::from_millis(500);
const BEAT: Duration = Duration::from_secs(5);
/// An ask whose hook has not told it still waits for this long is gone (a hook killed with its session).
const STALE: Duration = Duration::from_secs(20);
/// What is kept of a command, a question's text, any other input: longer is cut, and a cut
/// command can only be denied from the Hub (the person would allow what they can't see).
const COMMAND_MAX: usize = 8000;
const TEXT_MAX: usize = 2000;
const NOTE_MAX: usize = 500;

/// What Claude waits for an answer on, as the Hub shows it to the session's owner.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Ask {
    /// The ask's own id, which the answer names.
    pub id: String,
    /// The session's short id (crate::hook::session_id).
    pub session: String,
    /// Its task's folder name, "" for the main checkout.
    pub place: String,
    /// Claude's tool: `Bash`, `Edit`, `AskUserQuestion`, `mcp__…`.
    pub tool: String,
    pub detail: Detail,
    pub at: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Detail {
    /// A shell command; `cut` when longer than what is kept.
    #[serde(rename_all = "camelCase")]
    Command {
        command: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        description: Option<String>,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        cut: bool,
    },
    /// A file to read, write or edit: its path only, never its contents.
    File {
        path: String,
    },
    Url {
        url: String,
    },
    /// Any other tool's input, as JSON, cut.
    #[serde(rename_all = "camelCase")]
    Input {
        text: String,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        cut: bool,
    },
    /// Claude's own questions, each answered by one of its options.
    Questions {
        questions: Vec<Question>,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Question {
    pub question: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub header: Option<String>,
    pub options: Vec<Choice>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Choice {
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

/// An answer given on the Hub, as the tray writes it for the hook.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Answer {
    pub id: String,
    /// "allow" or "deny".
    pub behavior: String,
    /// Why it was denied, for Claude.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    /// Each question's text and the label of the option picked.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub answers: Option<Map<String, Value>>,
}

fn cut(s: &str, max: usize) -> (String, bool) {
    match s.char_indices().nth(max) {
        Some((i, _)) => (s[..i].to_string(), true),
        None => (s.to_string(), false),
    }
}

fn text_of(v: &Value) -> Option<String> {
    v.as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
}

/// What the Hub is shown of a request; None for one it can't answer, left to the terminal:
/// a question with several answers to pick (its answer's form is not known), a plan to approve.
pub fn detail_of(tool: &str, input: &Value) -> Option<Detail> {
    match tool {
        "AskUserQuestion" => {
            let list = input["questions"].as_array()?;
            let mut questions = Vec::new();
            for q in list {
                if q["multiSelect"].as_bool() == Some(true) {
                    return None;
                }
                let options: Vec<Choice> = q["options"]
                    .as_array()?
                    .iter()
                    .map(|o| {
                        Some(Choice {
                            label: cut(&text_of(&o["label"])?, 200).0,
                            description: text_of(&o["description"]).map(|d| cut(&d, 500).0),
                        })
                    })
                    .collect::<Option<_>>()?;
                // A label cut short could not be given back as Claude's own.
                let question = text_of(&q["question"])?;
                if options.is_empty() || question.chars().count() > TEXT_MAX {
                    return None;
                }
                if options
                    .iter()
                    .zip(q["options"].as_array()?)
                    .any(|(c, o)| o["label"].as_str().map(str::trim) != Some(c.label.as_str()))
                {
                    return None;
                }
                questions.push(Question {
                    question,
                    header: text_of(&q["header"]).map(|h| cut(&h, 100).0),
                    options,
                });
            }
            (!questions.is_empty() && questions.len() <= 10)
                .then_some(Detail::Questions { questions })
        }
        "ExitPlanMode" => None,
        "Bash" | "PowerShell" => {
            let (command, cut_short) = cut(&text_of(&input["command"])?, COMMAND_MAX);
            Some(Detail::Command {
                command,
                description: text_of(&input["description"]).map(|d| cut(&d, 300).0),
                cut: cut_short,
            })
        }
        _ => {
            if let Some(path) = ["file_path", "notebook_path"]
                .iter()
                .find_map(|k| text_of(&input[*k]))
            {
                return Some(Detail::File {
                    path: cut(&path, TEXT_MAX).0,
                });
            }
            if let Some(url) = text_of(&input["url"]) {
                return Some(Detail::Url {
                    url: cut(&url, TEXT_MAX).0,
                });
            }
            let (text, cut_short) = cut(&serde_json::to_string(input).ok()?, TEXT_MAX);
            Some(Detail::Input {
                text,
                cut: cut_short,
            })
        }
    }
}

/// What the hook prints for an answer: None when it doesn't fit the ask (the hook goes on waiting).
pub fn decision(ask: &Ask, input: &Value, answer: &Answer) -> Option<Value> {
    if answer.id != ask.id {
        return None;
    }
    let decision = match answer.behavior.as_str() {
        "deny" => {
            let note = answer
                .message
                .as_deref()
                .map(str::trim)
                .filter(|m| !m.is_empty())
                .map(|m| cut(m, NOTE_MAX).0);
            json!({ "behavior": "deny", "message": match note {
                Some(n) => format!("Denied from the Aurora Hub: {n}"),
                None => "Denied from the Aurora Hub.".to_string(),
            }})
        }
        "allow" => match &ask.detail {
            Detail::Questions { questions } => {
                let given = answer.answers.as_ref()?;
                let mut answers = Map::new();
                for q in questions {
                    let label = given.get(&q.question)?.as_str()?;
                    if !q.options.iter().any(|o| o.label == label) {
                        return None;
                    }
                    answers.insert(q.question.clone(), Value::String(label.to_string()));
                }
                // Claude's own question with its answers: the form Claude Code reads them in.
                let mut updated = input.as_object()?.clone();
                updated.insert("answers".into(), Value::Object(answers));
                json!({ "behavior": "allow", "updatedInput": updated })
            }
            // Only what the person saw whole may be allowed.
            Detail::Command { cut: true, .. } | Detail::Input { cut: true, .. } => return None,
            _ => json!({ "behavior": "allow" }),
        },
        _ => return None,
    };
    Some(json!({ "hookSpecificOutput": { "hookEventName": EVENT, "decision": decision } }))
}

fn ask_file(dir: &Path, id: &str) -> PathBuf {
    dir.join(format!("{id}.ask.json"))
}

fn answer_file(dir: &Path, id: &str) -> PathBuf {
    dir.join(format!("{id}.answer.json"))
}

fn valid_id(id: &str) -> bool {
    id.len() == 32
        && id
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

/// Where the session's transcript has the tool call waiting, and how far it was read:
/// a later result for that call (or, unfound, any later turn) means it was answered elsewhere.
#[derive(Debug, PartialEq)]
pub struct Watch {
    pub file: PathBuf,
    pub offset: u64,
    pub call: Option<String>,
}

/// How much of a transcript's end is looked through for the call.
const TAIL: u64 = 4 * 1024 * 1024;

fn last_call(file: &Path, tool: &str, input: &Value) -> Option<(String, u64)> {
    let mut f = fs::File::open(file).ok()?;
    let len = f.metadata().ok()?.len();
    let from = len.saturating_sub(TAIL);
    f.seek(SeekFrom::Start(from)).ok()?;
    let mut raw = Vec::new();
    f.take(TAIL).read_to_end(&mut raw).ok()?;
    let mut end = from;
    let mut found: Option<(String, u64)> = None;
    let mut by_name: Option<(String, u64)> = None;
    for line in raw.split_inclusive(|b| *b == b'\n') {
        end += line.len() as u64;
        if !line.ends_with(b"\n") {
            break;
        }
        let Ok(v) = serde_json::from_slice::<Value>(line) else {
            continue;
        };
        for block in v["message"]["content"].as_array().into_iter().flatten() {
            if block["type"] != "tool_use" || block["name"].as_str() != Some(tool) {
                continue;
            }
            let Some(id) = block["id"].as_str() else {
                continue;
            };
            if block["input"] == *input {
                found = Some((id.to_string(), end));
            }
            by_name = Some((id.to_string(), end));
        }
    }
    found.or(by_name)
}

/// The call's place in the transcript, or in a subagent's.
pub fn watch(transcript: &Path, tool: &str, input: &Value) -> Option<Watch> {
    if let Some((call, offset)) = last_call(transcript, tool, input) {
        return Some(Watch {
            file: transcript.to_path_buf(),
            offset,
            call: Some(call),
        });
    }
    // A subagent's calls are in a transcript of its own, beside the session's.
    let dir = transcript.with_extension("").join("subagents");
    let mut subs: Vec<(SystemTime, PathBuf)> = fs::read_dir(&dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x == "jsonl"))
        .filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path())))
        .collect();
    subs.sort_by_key(|a| std::cmp::Reverse(a.0));
    for (_, file) in subs.into_iter().take(5) {
        if let Some((call, offset)) = last_call(&file, tool, input) {
            return Some(Watch {
                file,
                offset,
                call: Some(call),
            });
        }
    }
    // Unfound: any turn after this one's start.
    let offset = fs::metadata(transcript).ok()?.len();
    Some(Watch {
        file: transcript.to_path_buf(),
        offset,
        call: None,
    })
}

/// True once the transcript shows the call's result (allowed, denied or interrupted in the
/// terminal), or with no call found, a later turn.
pub fn moved_on(w: &Watch) -> bool {
    let Ok(mut f) = fs::File::open(&w.file) else {
        return false;
    };
    if f.seek(SeekFrom::Start(w.offset)).is_err() {
        return false;
    }
    let mut raw = Vec::new();
    if f.take(TAIL).read_to_end(&mut raw).is_err() {
        return false;
    }
    raw.split_inclusive(|b| *b == b'\n')
        .filter(|l| l.ends_with(b"\n"))
        .filter_map(|l| serde_json::from_slice::<Value>(l).ok())
        .any(|v| match &w.call {
            Some(call) => v["message"]["content"]
                .as_array()
                .into_iter()
                .flatten()
                .any(|b| b["type"] == "tool_result" && b["tool_use_id"].as_str() == Some(call)),
            None => v["type"] == "user" || v["type"] == "assistant",
        })
}

/// A new ask's id: unique, from nothing a reader of the Hub could guess at.
fn new_id(sid: &str) -> String {
    let nanos = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let seed = format!("{sid}/{}/{nanos}/{:p}", std::process::id(), &nanos);
    Sha256::digest(seed.as_bytes())[..16]
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// The hook's part, on `PermissionRequest`: what to print, None to step aside. Waits up to the
/// window for an answer from the Hub, while the session goes on waiting on its dialog.
pub fn run(
    paths: &Paths,
    config: &Config,
    data: &Value,
    place: &str,
    session: &str,
) -> Option<String> {
    if !config.answer_from_hub() || !config.is_the_apps() {
        return None;
    }
    let tool = data["tool_name"].as_str()?;
    let input = &data["tool_input"];
    let detail = detail_of(tool, input)?;
    let sid = data["session_id"].as_str()?;
    let transcript = data["transcript_path"].as_str().map(PathBuf::from)?;
    let watch = watch(&transcript, tool, input)?;
    let ask = Ask {
        id: new_id(sid),
        session: session.to_string(),
        place: place.to_string(),
        tool: tool.to_string(),
        detail,
        at: iso(chrono::Utc::now()),
    };
    let dir = paths.asks_dir();
    let file = ask_file(&dir, &ask.id);
    let answer = answer_file(&dir, &ask.id);
    config::write_private(&dir, &file, serde_json::to_string(&ask).ok()?.as_bytes()).ok()?;
    let session_file = paths.session_dir().join(format!("{session}.json"));
    let start = std::time::Instant::now();
    let mut beat = start;
    let out = loop {
        std::thread::sleep(POLL);
        if let Some(a) = fs::read_to_string(&answer)
            .ok()
            .and_then(|s| serde_json::from_str::<Answer>(&s).ok())
        {
            if let Some(d) = decision(&ask, input, &a) {
                break Some(d.to_string());
            }
            // Not an answer to this: as if none had come.
            let _ = fs::remove_file(&answer);
        }
        // Answered in the terminal, the session ended, the hour is up: the Hub's ask goes.
        if moved_on(&watch) || !session_file.exists() || start.elapsed() >= WINDOW {
            break None;
        }
        if beat.elapsed() >= BEAT {
            beat = std::time::Instant::now();
            // Turned off on the PC meanwhile: back to the terminal alone.
            let now_config = config::load(paths);
            if !now_config.answer_from_hub() {
                break None;
            }
            if fs::File::options()
                .write(true)
                .open(&file)
                .and_then(|f| f.set_modified(SystemTime::now()))
                .is_err()
            {
                break None;
            }
        }
    };
    let _ = fs::remove_file(&file);
    let _ = fs::remove_file(&answer);
    out
}

/// The asks still waiting on this PC, for the tray to send: the oldest first. Those whose hook
/// stopped telling it waits, or past the window, are taken away.
pub fn pending(dir: &Path, now: SystemTime) -> Vec<Ask> {
    let mut list: Vec<(SystemTime, Ask)> = Vec::new();
    for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        let Some(id) = name.strip_suffix(".ask.json") else {
            // An answer whose ask is gone.
            if let Some(id) = name.strip_suffix(".answer.json")
                && !ask_file(dir, id).exists()
            {
                let _ = fs::remove_file(&path);
            }
            continue;
        };
        let modified = entry
            .metadata()
            .and_then(|m| m.modified())
            .unwrap_or(SystemTime::UNIX_EPOCH);
        let ask = fs::read_to_string(&path)
            .ok()
            .and_then(|s| serde_json::from_str::<Ask>(&s).ok())
            .filter(|a| a.id == id && valid_id(id));
        let at = ask
            .as_ref()
            .and_then(|a| crate::text::parse_time(&a.at))
            .map(SystemTime::from);
        let fresh = now
            .duration_since(modified)
            .map(|d| d < STALE)
            .unwrap_or(true)
            && at.is_some_and(|t| now.duration_since(t).map(|d| d < WINDOW).unwrap_or(true));
        match ask {
            Some(a) if fresh => list.push((at.unwrap_or(modified), a)),
            // A hook killed with its session leaves its ask: gone after a while.
            _ if now.duration_since(modified).is_ok_and(|d| d > STALE * 3) => {
                let _ = fs::remove_file(&path);
            }
            _ => {}
        }
    }
    list.sort_by_key(|a| a.0);
    list.into_iter().map(|(_, a)| a).collect()
}

/// Gives a waiting hook its answer from the Hub, for an ask of this PC's only.
pub fn store_answer(dir: &Path, answer: &Answer) -> std::io::Result<bool> {
    if !valid_id(&answer.id) || !ask_file(dir, &answer.id).exists() {
        return Ok(false);
    }
    let file = answer_file(dir, &answer.id);
    if file.exists() {
        return Ok(false);
    }
    config::write_private(dir, &file, serde_json::to_string(answer)?.as_bytes())?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ask(detail: Detail) -> Ask {
        Ask {
            id: "0123456789abcdef0123456789abcdef".into(),
            session: "abcd1234".into(),
            place: "my-task".into(),
            tool: "Bash".into(),
            detail,
            at: "2026-12-12T05:00:00Z".into(),
        }
    }

    fn answer(behavior: &str) -> Answer {
        Answer {
            id: "0123456789abcdef0123456789abcdef".into(),
            behavior: behavior.into(),
            message: None,
            answers: None,
        }
    }

    #[test]
    fn shows_a_command_a_file_or_an_address_and_cuts_the_rest() {
        assert_eq!(
            detail_of(
                "Bash",
                &json!({ "command": "mkdir -p d", "description": "Make d" })
            ),
            Some(Detail::Command {
                command: "mkdir -p d".into(),
                description: Some("Make d".into()),
                cut: false
            })
        );
        let long = "x".repeat(COMMAND_MAX + 5);
        let Some(Detail::Command { command, cut, .. }) =
            detail_of("Bash", &json!({ "command": long }))
        else {
            panic!("a command");
        };
        assert!(cut && command.len() == COMMAND_MAX);
        // A file's path, never what would be written in it.
        assert_eq!(
            detail_of(
                "Write",
                &json!({ "file_path": "/w/a.rs", "content": "secret" })
            ),
            Some(Detail::File {
                path: "/w/a.rs".into()
            })
        );
        assert_eq!(
            detail_of(
                "WebFetch",
                &json!({ "url": "https://example.org", "prompt": "p" })
            ),
            Some(Detail::Url {
                url: "https://example.org".into()
            })
        );
        assert_eq!(
            detail_of("mcp__x__y", &json!({ "a": 1 })),
            Some(Detail::Input {
                text: "{\"a\":1}".into(),
                cut: false
            })
        );
        assert_eq!(detail_of("ExitPlanMode", &json!({ "plan": "p" })), None);
        assert_eq!(detail_of("Bash", &json!({})), None);
    }

    #[test]
    fn questions_with_one_answer_each_only() {
        let q = json!({ "questions": [{ "question": "Red or blue?", "header": "Color", "multiSelect": false,
            "options": [{ "label": "Red", "description": "Pick red" }, { "label": "Blue" }] }] });
        let Some(Detail::Questions { questions }) = detail_of("AskUserQuestion", &q) else {
            panic!("questions");
        };
        assert_eq!(questions[0].options[1].label, "Blue");
        let multi = json!({ "questions": [{ "question": "Which?", "multiSelect": true, "options": [{ "label": "A" }] }] });
        assert_eq!(detail_of("AskUserQuestion", &multi), None);
        let none = json!({ "questions": [{ "question": "Which?", "options": [] }] });
        assert_eq!(detail_of("AskUserQuestion", &none), None);
    }

    #[test]
    fn answers_as_claude_code_reads_them() {
        let input = json!({ "command": "mkdir -p d" });
        let a = ask(detail_of("Bash", &input).unwrap());
        let allow = decision(&a, &input, &answer("allow")).unwrap();
        assert_eq!(
            allow,
            json!({ "hookSpecificOutput": { "hookEventName": "PermissionRequest", "decision": { "behavior": "allow" } } })
        );
        // Never a standing rule.
        assert!(
            allow["hookSpecificOutput"]["decision"]
                .get("updatedPermissions")
                .is_none()
        );
        let mut deny = answer("deny");
        deny.message = Some("  not that folder ".into());
        assert_eq!(
            decision(&a, &input, &deny).unwrap()["hookSpecificOutput"]["decision"],
            json!({ "behavior": "deny", "message": "Denied from the Aurora Hub: not that folder" })
        );
        assert_eq!(decision(&a, &input, &answer("maybe")), None);
        let mut other = answer("allow");
        other.id = "f".repeat(32);
        assert_eq!(decision(&a, &input, &other), None);
    }

    #[test]
    fn a_command_cut_short_can_only_be_denied() {
        let input = json!({ "command": "y".repeat(COMMAND_MAX + 1) });
        let a = ask(detail_of("Bash", &input).unwrap());
        assert_eq!(decision(&a, &input, &answer("allow")), None);
        assert!(decision(&a, &input, &answer("deny")).is_some());
    }

    #[test]
    fn a_question_is_answered_with_one_of_its_options() {
        let input = json!({ "questions": [{ "question": "Red or blue?", "header": "Color", "multiSelect": false,
            "options": [{ "label": "Red" }, { "label": "Blue" }] }] });
        let a = ask(detail_of("AskUserQuestion", &input).unwrap());
        let mut pick = answer("allow");
        pick.answers = Some(
            json!({ "Red or blue?": "Blue" })
                .as_object()
                .unwrap()
                .clone(),
        );
        let out = decision(&a, &input, &pick).unwrap();
        let updated = &out["hookSpecificOutput"]["decision"]["updatedInput"];
        assert_eq!(updated["answers"], json!({ "Red or blue?": "Blue" }));
        assert_eq!(updated["questions"], input["questions"]);
        pick.answers = Some(
            json!({ "Red or blue?": "Green" })
                .as_object()
                .unwrap()
                .clone(),
        );
        assert_eq!(decision(&a, &input, &pick), None);
        assert_eq!(decision(&a, &input, &answer("allow")), None);
    }

    fn line(v: Value) -> String {
        format!("{v}\n")
    }

    #[test]
    fn knows_when_the_terminal_answered() {
        let dir = tempfile::tempdir().unwrap();
        let t = dir.path().join("s.jsonl");
        let input = json!({ "command": "mkdir -p d" });
        let call = line(json!({ "type": "assistant", "message": { "content": [
            { "type": "tool_use", "id": "toolu_1", "name": "Bash", "input": input }
        ]}}));
        fs::write(
            &t,
            line(json!({ "type": "user", "message": { "content": "go" } })) + &call,
        )
        .unwrap();
        let w = watch(&t, "Bash", &input).unwrap();
        assert_eq!(w.call.as_deref(), Some("toolu_1"));
        assert!(!moved_on(&w));
        // Something else happening (another call's result) is not this answer.
        let other = line(
            json!({ "type": "user", "message": { "content": [{ "type": "tool_result", "tool_use_id": "toolu_0" }] } }),
        );
        fs::write(&t, fs::read_to_string(&t).unwrap() + &other).unwrap();
        assert!(!moved_on(&w));
        let result = line(
            json!({ "type": "user", "message": { "content": [{ "type": "tool_result", "tool_use_id": "toolu_1" }] } }),
        );
        fs::write(&t, fs::read_to_string(&t).unwrap() + &result).unwrap();
        assert!(moved_on(&w));
    }

    #[test]
    fn a_call_not_found_waits_for_the_next_turn() {
        let dir = tempfile::tempdir().unwrap();
        let t = dir.path().join("s.jsonl");
        fs::write(
            &t,
            line(json!({ "type": "user", "message": { "content": "go" } })),
        )
        .unwrap();
        let w = watch(&t, "Bash", &json!({ "command": "x" })).unwrap();
        assert_eq!(w.call, None);
        assert!(!moved_on(&w));
        fs::write(
            &t,
            fs::read_to_string(&t).unwrap() + &line(json!({ "type": "assistant", "message": {} })),
        )
        .unwrap();
        assert!(moved_on(&w));
    }

    #[test]
    fn a_subagents_call_is_watched_in_its_own_transcript() {
        let dir = tempfile::tempdir().unwrap();
        let t = dir.path().join("s.jsonl");
        fs::write(
            &t,
            line(json!({ "type": "user", "message": { "content": "go" } })),
        )
        .unwrap();
        let subs = dir.path().join("s").join("subagents");
        fs::create_dir_all(&subs).unwrap();
        let input = json!({ "command": "ls" });
        let sub = subs.join("agent-1.jsonl");
        fs::write(
            &sub,
            line(json!({ "type": "assistant", "message": { "content": [
                { "type": "tool_use", "id": "toolu_9", "name": "Bash", "input": input }
            ]}})),
        )
        .unwrap();
        let w = watch(&t, "Bash", &input).unwrap();
        assert_eq!((w.file, w.call.as_deref()), (sub, Some("toolu_9")));
    }

    fn waiting_session(dir: &Path) -> (Paths, Config, Value, PathBuf) {
        let paths = Paths::new(dir.join("settings"));
        let config = Config {
            hub: "https://hub.example.org".into(),
            repo: "/w/aurora".into(),
            machine: "pc".into(),
            app: true,
            ..Default::default()
        };
        fs::create_dir_all(paths.session_dir()).unwrap();
        fs::write(paths.session_dir().join("abcd1234.json"), "{}").unwrap();
        let input = json!({ "command": "mkdir -p d" });
        let t = dir.join("s.jsonl");
        fs::write(
            &t,
            line(json!({ "type": "assistant", "message": { "content": [
                { "type": "tool_use", "id": "toolu_1", "name": "Bash", "input": input }
            ]}})),
        )
        .unwrap();
        let data = json!({ "hook_event_name": EVENT, "tool_name": "Bash", "tool_input": input,
            "session_id": "s", "transcript_path": t.to_string_lossy() });
        (paths, config, data, t)
    }

    /// The tray's part, done by hand: the first ask that comes is answered.
    fn answer_first(dir: PathBuf, behavior: &'static str) -> std::thread::JoinHandle<()> {
        std::thread::spawn(move || {
            for _ in 0..100 {
                if let Some(a) = pending(&dir, SystemTime::now()).first() {
                    let mut ans = answer(behavior);
                    ans.id = a.id.clone();
                    assert!(store_answer(&dir, &ans).unwrap());
                    return;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            panic!("no ask came");
        })
    }

    #[test]
    fn the_hook_waits_for_the_hubs_answer_only_when_turned_on() {
        let dir = tempfile::tempdir().unwrap();
        let (paths, mut config, data, _) = waiting_session(dir.path());
        // Off (the default): at once, nothing said, nothing written.
        assert_eq!(run(&paths, &config, &data, "my-task", "abcd1234"), None);
        assert!(!paths.asks_dir().exists());
        config.answer_from_hub = Some(true);
        config::save(&paths, &config).unwrap();
        let tray = answer_first(paths.asks_dir(), "allow");
        let out = run(&paths, &config, &data, "my-task", "abcd1234").unwrap();
        tray.join().unwrap();
        let v: Value = serde_json::from_str(&out).unwrap();
        assert_eq!(v["hookSpecificOutput"]["decision"]["behavior"], "allow");
        // Its files go with it.
        assert_eq!(fs::read_dir(paths.asks_dir()).unwrap().count(), 0);
    }

    #[test]
    fn the_hook_steps_aside_when_the_terminal_answers_or_the_session_ends() {
        let dir = tempfile::tempdir().unwrap();
        let (paths, mut config, data, t) = waiting_session(dir.path());
        config.answer_from_hub = Some(true);
        config::save(&paths, &config).unwrap();
        let file = t.clone();
        let terminal = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(700));
            let result = line(
                json!({ "type": "user", "message": { "content": [{ "type": "tool_result", "tool_use_id": "toolu_1" }] } }),
            );
            fs::write(&file, fs::read_to_string(&file).unwrap() + &result).unwrap();
        });
        assert_eq!(run(&paths, &config, &data, "my-task", "abcd1234"), None);
        terminal.join().unwrap();
        assert_eq!(fs::read_dir(paths.asks_dir()).unwrap().count(), 0);
        // The session's record gone (SessionEnd): the same.
        let (paths, mut config, data, _) = waiting_session(&dir.path().join("2"));
        config.answer_from_hub = Some(true);
        let ended = paths.session_dir().join("abcd1234.json");
        let end = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(700));
            fs::remove_file(ended).unwrap();
        });
        assert_eq!(run(&paths, &config, &data, "my-task", "abcd1234"), None);
        end.join().unwrap();
    }

    #[test]
    fn the_tray_sends_fresh_asks_and_answers_only_those() {
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path();
        let now = SystemTime::now();
        let mut a = ask(Detail::File {
            path: "/w/a".into(),
        });
        a.at = iso(chrono::Utc::now());
        fs::write(ask_file(d, &a.id), serde_json::to_string(&a).unwrap()).unwrap();
        assert_eq!(pending(d, now), vec![a.clone()]);
        // An ask an hour old, or whose hook stopped beating, is not sent.
        assert_eq!(
            pending(d, now + STALE + Duration::from_secs(1)),
            Vec::<Ask>::new()
        );
        assert!(store_answer(d, &answer("allow")).unwrap());
        // Once: a second answer doesn't replace the first.
        assert!(!store_answer(d, &answer("deny")).unwrap());
        let mut stranger = answer("allow");
        stranger.id = "e".repeat(32);
        assert!(!store_answer(d, &stranger).unwrap());
        stranger.id = "../../x".into();
        assert!(!store_answer(d, &stranger).unwrap());
        // A file whose name and id disagree is not an ask.
        let mut odd = a.clone();
        odd.id = "d".repeat(32);
        fs::write(
            ask_file(d, &"c".repeat(32)),
            serde_json::to_string(&odd).unwrap(),
        )
        .unwrap();
        assert_eq!(pending(d, now).len(), 1);
    }
}
