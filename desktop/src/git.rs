// What the reporter reads from git: it only reads, never changes a repository.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::SystemTime;

use chrono::{DateTime, Utc};

use crate::text::{iso, limit};

/// git's output, or None when it fails (not a checkout, no such commit).
pub fn run(dir: &Path, args: &[&str]) -> Option<String> {
    let mut cmd = Command::new("git");
    cmd.arg("-C").arg(dir).args(args);
    cmd.stdin(Stdio::null()).stderr(Stdio::null());
    no_window(&mut cmd);
    let out = cmd.output().ok()?;
    if !out.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&out.stdout).into_owned())
}

/// A console program started from a windowed one opens a console window on
/// Windows, once a minute: this keeps it hidden.
pub fn no_window(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    let _ = cmd;
}

/// The main checkout, from any folder of it or of one of its worktrees.
pub fn resolve_repo(path: &Path) -> Option<PathBuf> {
    let common = run(
        path,
        &["rev-parse", "--path-format=absolute", "--git-common-dir"],
    )?;
    Path::new(common.trim()).parent().map(Path::to_path_buf)
}

#[derive(Debug, Clone, PartialEq)]
pub struct Worktree {
    pub path: PathBuf,
    pub branch: Option<String>,
}

/// The worktrees other than the main checkout: each is a task.
pub fn worktrees(repo: &Path) -> Vec<Worktree> {
    parse_worktrees(&run(repo, &["worktree", "list", "--porcelain"]).unwrap_or_default())
}

pub fn parse_worktrees(porcelain: &str) -> Vec<Worktree> {
    let mut list = Vec::new();
    let mut current: Option<Worktree> = None;
    for line in porcelain.lines().chain(std::iter::once("")) {
        if let Some(path) = line.strip_prefix("worktree ") {
            current = Some(Worktree {
                path: PathBuf::from(path),
                branch: None,
            });
        } else if let (Some(branch), Some(w)) =
            (line.strip_prefix("branch refs/heads/"), current.as_mut())
        {
            w.branch = Some(branch.to_string());
        } else if line.is_empty()
            && let Some(w) = current.take()
        {
            list.push(w);
        }
    }
    // The first one is the main checkout.
    if !list.is_empty() {
        list.remove(0);
    }
    list
}

/// True when one of the checkout's remotes is that GitHub repository (a clone
/// of it, not a fork alone and not another project).
pub fn is_clone_of(path: &Path, slug: &str) -> bool {
    run(path, &["remote", "-v"]).is_some_and(|r| remotes_match(&r, slug))
}

pub fn remotes_match(remotes: &str, slug: &str) -> bool {
    let pattern = format!(r"(?i)github\.com[:/]+{}(\.git)?/?\s", regex::escape(slug));
    let re = regex::Regex::new(&pattern).expect("an escaped slug is a valid pattern");
    remotes.lines().any(|l| re.is_match(&format!("{l}\n")))
}

#[derive(Debug, Clone, Default, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskInfo {
    pub name: String,
    pub branch: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_commit_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub head: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parents: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_commit: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ahead: Option<u64>,
    pub changed_files: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_change_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sessions: Option<Vec<crate::sessions::Session>>,
}

/// One task: names, times and counts only; no paths, no file names, no code.
pub fn task_info(w: &Worktree, base: &str, agent_dir: &Path) -> TaskInfo {
    let path = &w.path;
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let mut task = TaskInfo {
        name: name.clone(),
        branch: w.branch.as_deref().map(limit),
        ..Default::default()
    };

    // Time, commit, parents and subject: a review checkout holds the PR's head commit.
    if let Some(log) = run(path, &["log", "-1", "--format=%cI%x1f%H%x1f%P%x1f%s"]) {
        let first = log.lines().next().unwrap_or_default();
        let parts: Vec<&str> = first.splitn(4, '\u{1f}').collect();
        task.last_commit_at = parts
            .first()
            .and_then(|t| DateTime::parse_from_rfc3339(t).ok())
            .map(|t| iso(t.with_timezone(&Utc)));
        task.head = parts
            .get(1)
            .filter(|h| !h.is_empty())
            .map(|h| h.to_string());
        task.parents = parts.get(2).filter(|p| !p.is_empty()).map(|p| {
            p.split(' ')
                .filter(|x| !x.is_empty())
                .take(4)
                .map(String::from)
                .collect()
        });
        task.last_commit = parts.get(3).map(|s| limit(s));
    }

    let range = format!("{base}..HEAD");
    task.ahead = run(path, &["rev-list", "--count", &range]).and_then(|s| s.trim().parse().ok());

    let files = changed_files(
        &run(
            path,
            &["status", "--porcelain=v1", "-z", "--untracked-files=all"],
        )
        .unwrap_or_default(),
    );
    task.changed_files = files.len() as u64;
    task.last_change_at = files
        .iter()
        .take(500)
        .filter_map(|f| {
            let meta = std::fs::metadata(path.join(f)).ok()?;
            meta.is_file().then(|| meta.modified().ok()).flatten()
        })
        .max()
        .map(|t| iso(t.into()));

    // The Claude Code hook's mark, when installed.
    task.agent_at = modified(&agent_dir.join(&name)).map(iso);
    task
}

/// The paths `git status --porcelain=v1 -z` lists (with -z: no quoting;
/// a rename gives "R  new\0old").
pub fn changed_files(raw: &str) -> Vec<String> {
    let tokens: Vec<&str> = raw.split('\0').collect();
    let mut files = Vec::new();
    let mut i = 0;
    while i < tokens.len() {
        let t = tokens[i];
        let b = t.as_bytes();
        if b.len() >= 4 && b[2] == b' ' {
            files.push(t[3..].to_string());
            if b[0] == b'R' || b[0] == b'C' {
                i += 1;
            }
        }
        i += 1;
    }
    files
}

pub fn modified(path: &Path) -> Option<DateTime<Utc>> {
    std::fs::metadata(path)
        .ok()?
        .modified()
        .ok()
        .map(|t: SystemTime| t.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn worktrees_skip_the_main_checkout() {
        let out = "worktree /src/aurora\nHEAD abc\nbranch refs/heads/main\n\nworktree /src/work/avatar-gaze\nHEAD def\nbranch refs/heads/feat/avatar-gaze\n\nworktree /src/work/release\nHEAD 123\ndetached\n";
        let list = parse_worktrees(out);
        assert_eq!(
            list,
            vec![
                Worktree {
                    path: "/src/work/avatar-gaze".into(),
                    branch: Some("feat/avatar-gaze".into())
                },
                Worktree {
                    path: "/src/work/release".into(),
                    branch: None
                },
            ]
        );
    }

    #[test]
    fn changed_files_follow_renames() {
        let raw = " M src/a.rs\0R  new.rs\0old.rs\0?? notes.md\0";
        assert_eq!(changed_files(raw), vec!["src/a.rs", "new.rs", "notes.md"]);
        assert!(changed_files("").is_empty());
    }

    #[test]
    fn remotes_name_the_repository() {
        let slug = "Aurora-Viewer/Aurora-Viewer";
        assert!(remotes_match(
            "origin\tgit@github.com:aurora-viewer/aurora-viewer.git (fetch)",
            slug
        ));
        assert!(remotes_match(
            "upstream\thttps://github.com/Aurora-Viewer/Aurora-Viewer (fetch)",
            slug
        ));
        assert!(!remotes_match(
            "origin\thttps://github.com/someone/Aurora-Viewer.git (fetch)",
            slug
        ));
        assert!(!remotes_match(
            "origin\thttps://github.com/Aurora-Viewer/Aurora-Viewer-fork.git (fetch)",
            slug
        ));
    }

    #[test]
    fn reads_a_real_worktree() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().join("aurora");
        let git = |d: &Path, args: &[&str]| {
            let ok = Command::new("git")
                .arg("-C")
                .arg(d)
                .args(args)
                .output()
                .unwrap()
                .status
                .success();
            assert!(ok, "git {args:?}");
        };
        std::fs::create_dir(&repo).unwrap();
        git(&repo, &["init", "-q", "-b", "main"]);
        git(&repo, &["config", "user.email", "dev@example.org"]);
        git(&repo, &["config", "user.name", "Dev"]);
        git(&repo, &["commit", "-q", "--allow-empty", "-m", "Start"]);
        let wt = dir.path().join("work").join("avatar-gaze");
        git(
            &repo,
            &[
                "worktree",
                "add",
                "-q",
                "-b",
                "feat/avatar-gaze",
                wt.to_str().unwrap(),
            ],
        );
        git(
            &wt,
            &[
                "commit",
                "-q",
                "--allow-empty",
                "-m",
                "Gaze follows the camera",
            ],
        );
        std::fs::write(wt.join("notes.md"), "x").unwrap();

        assert_eq!(
            resolve_repo(&wt).unwrap().canonicalize().unwrap(),
            repo.canonicalize().unwrap()
        );
        let list = worktrees(&repo);
        assert_eq!(list.len(), 1);
        let t = task_info(&list[0], "main", &dir.path().join("agent"));
        assert_eq!(t.name, "avatar-gaze");
        assert_eq!(t.branch.as_deref(), Some("feat/avatar-gaze"));
        assert_eq!(t.last_commit.as_deref(), Some("Gaze follows the camera"));
        assert_eq!(t.ahead, Some(1));
        assert_eq!(t.changed_files, 1);
        assert!(t.last_change_at.is_some());
        assert_eq!(t.head.as_ref().map(String::len), Some(40));
        assert_eq!(t.parents.as_ref().map(Vec::len), Some(1));
        assert!(t.agent_at.is_none());
    }
}
