// Claude Desktop starts waiting for their prompt (crate::starts, crate::terminal): Claude Desktop
// opened on the task's folder with the prompt filled in, which its person sends. The Hub is told
// it opened (it claims nothing yet and offers it no more), then that it started once the hook sees
// a new session in the task's folder (Claude Desktop starts one when the prompt is sent), or that
// it failed when none came in time. Kept in a file beside the settings, so an app started again
// carries on with them rather than asking for them again.

use std::fs;
use std::path::{Path, PathBuf};

use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};

use crate::config::Paths;
use crate::sessions::Seen;
use crate::starts::{Order, Outcome};
use crate::text::parse_time;

/// How long its prompt may wait to be sent (the Hub gives an opened request an hour).
pub const SEND_WITHIN: Duration = Duration::minutes(30);
/// How long an answer the Hub can't be reached for is kept, past which it goes, said in the log.
pub const KEEP_UNSENT: Duration = Duration::hours(2);

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pending {
    pub order: Order,
    /// The outcome to send once started: where it shows, with no session id (Claude Desktop's).
    pub outcome: Outcome,
    /// When Claude Desktop opened (crate::text::iso).
    pub since: String,
    /// The sessions already in the task's folder then (a review's worktree found again): never it.
    pub known: Vec<String>,
    /// The Hub knows it opened.
    pub told: bool,
}

impl Pending {
    /// When Claude Desktop opened; unreadable, long ago (its time is up).
    pub fn since(&self) -> DateTime<Utc> {
        parse_time(&self.since).unwrap_or(DateTime::UNIX_EPOCH)
    }
}

pub fn file(paths: &Paths) -> PathBuf {
    paths.dir.join("pending-starts.json")
}

/// The list kept, or none when there is no file or it can't be read.
pub fn load(path: &Path) -> Vec<Pending> {
    fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

/// Keeps the list (no file once empty), written whole then moved, so a crash leaves the last one.
pub fn save(path: &Path, list: &[Pending]) {
    if list.is_empty() {
        let _ = fs::remove_file(path);
        return;
    }
    let Ok(json) = serde_json::to_string_pretty(list) else {
        return;
    };
    let tmp = path.with_extension("json.tmp");
    if fs::write(&tmp, json).is_ok() {
        let _ = fs::rename(&tmp, path);
    }
}

/// The ids of the sessions in the task's folder now: those that can't be the one Claude Desktop starts.
pub fn known(seen: &[Seen], name: &str) -> Vec<String> {
    seen.iter()
        .filter(|s| s.place == name)
        .map(|s| s.session.id.clone())
        .collect()
}

/// Whether its prompt was sent: a session the hook saw in the task's folder that wasn't there when
/// Claude Desktop opened, heard of since.
pub fn started(seen: &[Seen], p: &Pending) -> bool {
    seen.iter()
        .any(|s| s.place == p.order.name && !p.known.contains(&s.session.id) && s.last >= p.since())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pending(known: &[&str]) -> Pending {
        Pending {
            order: Order {
                id: "0123456789abcdef0123456789abcdef".into(),
                number: 950,
                title: "Fog".into(),
                url: "https://github.com/Aurora-Viewer/Aurora-Viewer/pull/950".into(),
                name: "review-950".into(),
                kind: "chore".into(),
                what: Some("review".into()),
            },
            outcome: Outcome {
                machine: "desk".into(),
                state: "started".into(),
                error: None,
                agent: None,
                opened: Some("desktop".into()),
            },
            since: crate::text::iso(Utc::now()),
            known: known.iter().map(|k| k.to_string()).collect(),
            told: true,
        }
    }

    fn seen(place: &str, id: &str, last: DateTime<Utc>) -> Seen {
        let mut s = Seen {
            place: place.into(),
            session: Default::default(),
            at: last,
            last,
        };
        s.session.id = id.into();
        s
    }

    #[test]
    fn only_a_new_session_in_its_folder_counts() {
        let p = pending(&["old"]);
        let later = p.since() + Duration::seconds(5);
        assert!(!started(&[], &p));
        // A session already in a review's worktree, busy again: not its prompt.
        assert!(!started(&[seen("review-950", "old", later)], &p));
        // Another task's: not it.
        assert!(!started(&[seen("other-902", "new", later)], &p));
        // A new one not heard of since it opened: not it either.
        assert!(!started(
            &[seen("review-950", "new", p.since() - Duration::seconds(5))],
            &p
        ));
        assert!(started(&[seen("review-950", "new", later)], &p));
        assert_eq!(
            known(
                &[seen("review-950", "old", later), seen("x", "y", later)],
                "review-950"
            ),
            vec!["old".to_string()]
        );
    }

    #[test]
    fn the_list_outlives_the_app() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pending-starts.json");
        assert!(load(&path).is_empty());
        let list = vec![pending(&["old"])];
        save(&path, &list);
        assert_eq!(load(&path), list);
        save(&path, &[]);
        assert!(!path.exists());
        std::fs::write(&path, "not json").unwrap();
        assert!(load(&path).is_empty());
    }
}
