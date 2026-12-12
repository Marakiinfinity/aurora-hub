// The requests a report token may make: which repository to report, the
// report itself, the tray's Act now count with what to notify of (ids and
// reasons only: no title, number or link), and the briefing of this PC's
// tasks for the Claude hook. Nothing else is asked of the Hub.

use std::time::Duration;

use serde::Deserialize;
use url::{Host, Url};

use crate::report::Report;

/// The token goes in an Authorization header: never over plain HTTP, but for
/// a Hub on this very PC (local development, the e2e server).
pub fn is_safe_address(address: &str) -> bool {
    let Ok(url) = Url::parse(address) else {
        return false;
    };
    match url.scheme() {
        "https" => url.host().is_some(),
        "http" => match url.host() {
            Some(Host::Domain(d)) => d.eq_ignore_ascii_case("localhost"),
            Some(Host::Ipv4(ip)) => ip.is_loopback(),
            Some(Host::Ipv6(ip)) => ip.is_loopback(),
            None => false,
        },
        _ => false,
    }
}

#[derive(Debug)]
pub enum Error {
    /// Not https: the token would cross the network in clear.
    Unsafe,
    /// The Hub answered with this status (and its message, if any).
    Status(u16, String),
    /// No answer: the address, the network.
    Network(String),
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Error::Unsafe => write!(
                f,
                "the Hub address is not https: the token would cross the network in clear"
            ),
            Error::Status(401 | 403, _) => write!(
                f,
                "the Hub refused the token: it must be a \"report\" one (Settings › Agent task reporter › Create a report token)"
            ),
            Error::Status(404, _) => write!(f, "no Hub at this address (HTTP 404)"),
            Error::Status(code, msg) if msg.is_empty() => write!(f, "the Hub answered HTTP {code}"),
            Error::Status(code, msg) => write!(f, "the Hub answered HTTP {code}: {msg}"),
            Error::Network(e) => write!(f, "could not reach the Hub: {e}"),
        }
    }
}

pub struct Client {
    base: String,
    token: String,
    agent: ureq::Agent,
}

#[derive(Deserialize)]
struct Repo {
    owner: String,
    name: String,
}

#[derive(Deserialize)]
struct Stored {
    #[serde(default)]
    tasks: u64,
}

/// The tray's read: the Act now count, the sidebar badge's, and what the
/// person's push reasons announce, each an opaque id with its reason.
#[derive(Deserialize, Debug, Default, Clone, PartialEq)]
pub struct Act {
    pub act: u64,
    /// The push reasons they chose: one newly chosen is primed, not announced.
    #[serde(default)]
    pub reasons: Vec<String>,
    #[serde(default)]
    pub notices: Vec<Notice>,
}

#[derive(Deserialize, Debug, Clone, PartialEq)]
pub struct Notice {
    pub id: String,
    pub reason: String,
}

#[derive(Deserialize, Default)]
struct Refusal {
    #[serde(default)]
    error: String,
}

impl Client {
    pub fn new(hub: &str, token: &str) -> Result<Self, Error> {
        if !is_safe_address(hub) {
            return Err(Error::Unsafe);
        }
        let agent = ureq::Agent::config_builder()
            .timeout_global(Some(Duration::from_secs(20)))
            .http_status_as_error(false)
            // The system's certificates, as the script trusted them: a Hub behind
            // a company CA or a TLS-inspecting proxy works the same.
            .tls_config(
                ureq::tls::TlsConfig::builder()
                    .root_certs(ureq::tls::RootCerts::PlatformVerifier)
                    .build(),
            )
            .user_agent(concat!("aurora-hub-desktop/", env!("CARGO_PKG_VERSION")))
            .build()
            .into();
        Ok(Self {
            base: hub.trim_end_matches('/').to_string(),
            token: token.to_string(),
            agent,
        })
    }

    /// The repository the Hub follows ("Aurora-Viewer/Aurora-Viewer").
    pub fn repo(&self) -> Result<String, Error> {
        let mut res = self
            .agent
            .get(format!("{}/api/work/repo", self.base))
            .header("Authorization", format!("Bearer {}", self.token))
            .call()
            .map_err(|e| Error::Network(e.to_string()))?;
        check(&mut res)?;
        let r: Repo = res
            .body_mut()
            .read_json()
            .map_err(|e| Error::Network(e.to_string()))?;
        Ok(format!("{}/{}", r.owner, r.name))
    }

    /// Sends the report; the Hub answers with how many tasks it kept.
    pub fn send(&self, report: &Report) -> Result<u64, Error> {
        let mut res = self
            .agent
            .put(format!("{}/api/work/report", self.base))
            .header("Authorization", format!("Bearer {}", self.token))
            .send_json(report)
            .map_err(|e| Error::Network(e.to_string()))?;
        check(&mut res)?;
        let s: Stored = res
            .body_mut()
            .read_json()
            .map_err(|e| Error::Network(e.to_string()))?;
        Ok(s.tasks)
    }
}

impl Client {
    /// Where each task of `machine` stands (GET /api/work/briefing).
    pub fn briefing(&self, machine: &str) -> Result<crate::briefing::Briefing, Error> {
        let mut res = self
            .agent
            .get(format!("{}/api/work/briefing", self.base))
            .query("machine", machine)
            .header("Authorization", format!("Bearer {}", self.token))
            .call()
            .map_err(|e| Error::Network(e.to_string()))?;
        check(&mut res)?;
        res.body_mut()
            .read_json()
            .map_err(|e| Error::Network(e.to_string()))
    }

    /// The Act now count and the notices (GET /api/work/act).
    pub fn act(&self) -> Result<Act, Error> {
        let mut res = self
            .agent
            .get(format!("{}/api/work/act", self.base))
            .header("Authorization", format!("Bearer {}", self.token))
            .call()
            .map_err(|e| Error::Network(e.to_string()))?;
        check(&mut res)?;
        res.body_mut()
            .read_json()
            .map_err(|e| Error::Network(e.to_string()))
    }
}

/// What the tray sends of this PC's waiting asks, and the answers it gets back.
#[derive(serde::Serialize)]
struct AsksOut<'a> {
    machine: &'a str,
    asks: &'a [crate::asks::Ask],
}

#[derive(Deserialize)]
struct AsksIn {
    #[serde(default)]
    answers: Vec<crate::asks::Answer>,
}

impl Client {
    /// This PC's asks, all of them (none clears them), for the Hub to show their owner; the
    /// answers given there to any of them (PUT /api/work/asks).
    pub fn asks(
        &self,
        machine: &str,
        asks: &[crate::asks::Ask],
    ) -> Result<Vec<crate::asks::Answer>, Error> {
        let mut res = self
            .agent
            .put(format!("{}/api/work/asks", self.base))
            .header("Authorization", format!("Bearer {}", self.token))
            .send_json(AsksOut { machine, asks })
            .map_err(|e| Error::Network(e.to_string()))?;
        check(&mut res)?;
        let a: AsksIn = res
            .body_mut()
            .read_json()
            .map_err(|e| Error::Network(e.to_string()))?;
        Ok(a.answers)
    }
}

#[derive(Deserialize)]
struct StartsIn {
    #[serde(default)]
    starts: Vec<crate::starts::Order>,
}

impl Client {
    /// What this PC's person asked it to start; asking makes the PC one the Hub offers
    /// (GET /api/work/starts/next).
    pub fn starts(&self, machine: &str) -> Result<Vec<crate::starts::Order>, Error> {
        let mut res = self
            .agent
            .get(format!("{}/api/work/starts/next", self.base))
            .query("machine", machine)
            .query("can", crate::starts::CAN)
            .header("Authorization", format!("Bearer {}", self.token))
            .call()
            .map_err(|e| Error::Network(e.to_string()))?;
        check(&mut res)?;
        let s: StartsIn = res
            .body_mut()
            .read_json()
            .map_err(|e| Error::Network(e.to_string()))?;
        Ok(s.starts)
    }

    /// How a request went (PUT /api/work/starts/:id): the Hub claims the issue once started.
    pub fn settle(&self, id: &str, outcome: &crate::starts::Outcome) -> Result<(), Error> {
        let mut res = self
            .agent
            .put(format!("{}/api/work/starts/{id}", self.base))
            .header("Authorization", format!("Bearer {}", self.token))
            .send_json(outcome)
            .map_err(|e| Error::Network(e.to_string()))?;
        check(&mut res)
    }
}

fn check(res: &mut ureq::http::Response<ureq::Body>) -> Result<(), Error> {
    let code = res.status().as_u16();
    if (200..300).contains(&code) {
        return Ok(());
    }
    let msg = res
        .body_mut()
        .read_json::<Refusal>()
        .unwrap_or_default()
        .error;
    Err(Error::Status(code, msg))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_https_or_this_pc() {
        assert!(is_safe_address("https://hub.example.org"));
        assert!(is_safe_address("http://localhost:3000"));
        assert!(is_safe_address("http://127.0.0.1:3000"));
        assert!(is_safe_address("http://[::1]:3000"));
        assert!(!is_safe_address("http://hub.example.org"));
        assert!(!is_safe_address("http://localhost.example.org"));
        assert!(!is_safe_address("ftp://hub.example.org"));
        assert!(!is_safe_address("hub.example.org"));
        assert!(Client::new("http://hub.example.org", "t").is_err());
    }

    #[test]
    fn explains_a_refused_token() {
        assert!(
            Error::Status(401, String::new())
                .to_string()
                .contains("\"report\"")
        );
        assert_eq!(
            Error::Status(400, "machine: Required".into()).to_string(),
            "the Hub answered HTTP 400: machine: Required"
        );
    }

    /// A stand-in Hub on this PC: answers each request with the next of
    /// `answers`, and hands back what it was sent.
    fn stand_in(
        answers: Vec<(u16, &'static str)>,
    ) -> (String, std::thread::JoinHandle<Vec<String>>) {
        use std::io::{BufRead, BufReader, Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
        let handle = std::thread::spawn(move || {
            let mut seen = Vec::new();
            for (code, body) in answers {
                let (stream, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(stream);
                let mut head = String::new();
                let mut length = 0;
                loop {
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    if let Some(v) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                        length = v.trim().parse().unwrap();
                    }
                    if line == "\r\n" {
                        break;
                    }
                    head.push_str(&line);
                }
                let mut body_in = vec![0; length];
                reader.read_exact(&mut body_in).unwrap();
                seen.push(format!("{head}\n{}", String::from_utf8_lossy(&body_in)));
                let mut stream = reader.into_inner();
                write!(
                    stream,
                    "HTTP/1.1 {code} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                    body.len()
                )
                .unwrap();
            }
            seen
        });
        (address, handle)
    }

    #[test]
    fn asks_the_repository_and_sends_the_report() {
        let (address, server) = stand_in(vec![
            (200, r#"{"owner":"Aurora-Viewer","name":"Aurora-Viewer"}"#),
            (200, r#"{"ok":true,"tasks":2}"#),
        ]);
        let client = Client::new(&address, "test-token").unwrap();
        assert_eq!(client.repo().unwrap(), "Aurora-Viewer/Aurora-Viewer");
        assert_eq!(client.send(&Report::empty("desk")).unwrap(), 2);
        let seen = server.join().unwrap();
        assert!(seen[0].starts_with("GET /api/work/repo "));
        assert!(
            seen[0]
                .to_ascii_lowercase()
                .contains("authorization: bearer test-token")
        );
        assert!(seen[1].starts_with("PUT /api/work/report "));
        let body: serde_json::Value =
            serde_json::from_str(seen[1].split("\n\n").nth(1).unwrap()).unwrap();
        assert_eq!(body["machine"], "desk");
        assert_eq!(body["tasks"], serde_json::json!([]));
    }

    #[test]
    fn sends_the_asks_and_reads_their_answers() {
        let (address, server) = stand_in(vec![(
            200,
            r#"{"answers":[{"id":"0123456789abcdef0123456789abcdef","behavior":"deny","message":"no"}]}"#,
        )]);
        let client = Client::new(&address, "test-token").unwrap();
        let ask = crate::asks::Ask {
            id: "0123456789abcdef0123456789abcdef".into(),
            session: "abcd1234".into(),
            place: "".into(),
            tool: "Bash".into(),
            detail: crate::asks::Detail::Command {
                command: "ls".into(),
                extra: None,
                description: None,
                cut: false,
            },
            at: "2026-12-12T05:00:00Z".into(),
        };
        let answers = client.asks("desk", std::slice::from_ref(&ask)).unwrap();
        assert_eq!(answers[0].behavior, "deny");
        assert_eq!(answers[0].message.as_deref(), Some("no"));
        let seen = server.join().unwrap();
        assert!(seen[0].starts_with("PUT /api/work/asks "));
        let body: serde_json::Value =
            serde_json::from_str(seen[0].split("\n\n").nth(1).unwrap()).unwrap();
        assert_eq!(body["machine"], "desk");
        assert_eq!(
            body["asks"][0]["detail"],
            serde_json::json!({ "kind": "command", "command": "ls" })
        );
    }

    #[test]
    fn asks_what_to_start_and_says_how_it_went() {
        let (address, server) = stand_in(vec![
            (
                200,
                r#"{"starts":[{"id":"0123456789abcdef0123456789abcdef","number":901,"title":"Fog","url":"https://github.com/Aurora-Viewer/Aurora-Viewer/issues/901","name":"fog-901","kind":"fix"}]}"#,
            ),
            (204, ""),
        ]);
        let client = Client::new(&address, "test-token").unwrap();
        let starts = client.starts("my desk").unwrap();
        assert_eq!(starts[0].name, "fog-901");
        let outcome = crate::starts::Outcome {
            machine: "my desk".into(),
            state: "started".into(),
            error: None,
            agent: Some("7c5dcf5d".into()),
            opened: Some("terminal".into()),
        };
        client.settle(&starts[0].id, &outcome).unwrap();
        let seen = server.join().unwrap();
        assert!(seen[0].starts_with("GET /api/work/starts/next?machine=my%20desk&can=review "));
        assert!(seen[1].starts_with("PUT /api/work/starts/0123456789abcdef0123456789abcdef "));
        let body: serde_json::Value =
            serde_json::from_str(seen[1].split("\n\n").nth(1).unwrap()).unwrap();
        assert_eq!(
            body,
            serde_json::json!({ "machine": "my desk", "state": "started", "agent": "7c5dcf5d", "opened": "terminal" })
        );
    }

    #[test]
    fn reads_the_act_now_count_and_its_notices() {
        let (address, server) = stand_in(vec![(
            200,
            r#"{"act":3,"notices":[{"id":"0123456789abcdef","reason":"ci-failed"}]}"#,
        )]);
        let client = Client::new(&address, "test-token").unwrap();
        let a = client.act().unwrap();
        assert_eq!(a.act, 3);
        assert!(a.reasons.is_empty());
        assert_eq!(
            a.notices,
            vec![Notice {
                id: "0123456789abcdef".into(),
                reason: "ci-failed".into()
            }]
        );
        assert!(server.join().unwrap()[0].starts_with("GET /api/work/act "));
    }

    #[test]
    fn reads_its_tasks_briefing_for_this_pc() {
        let (address, server) = stand_in(vec![(
            200,
            r#"{"at":"2026-12-09T12:00:00Z","tasks":[{"name":"red-ci","lines":["PR #43: Fix the failing checks"]}]}"#,
        )]);
        let client = Client::new(&address, "test-token").unwrap();
        let b = client.briefing("my desk").unwrap();
        assert_eq!(b.tasks[0].name, "red-ci");
        assert_eq!(b.tasks[0].lines, vec!["PR #43: Fix the failing checks"]);
        // The PC's name, encoded.
        assert!(server.join().unwrap()[0].starts_with("GET /api/work/briefing?machine=my%20desk "));
    }

    #[test]
    fn reads_the_hubs_refusal() {
        let (address, server) =
            stand_in(vec![(400, r#"{"error":"machine: Too long"}"#), (401, "")]);
        let client = Client::new(&address, "test-token").unwrap();
        let e = client.send(&Report::empty("desk")).unwrap_err();
        assert_eq!(
            e.to_string(),
            "the Hub answered HTTP 400: machine: Too long"
        );
        assert!(matches!(client.repo(), Err(Error::Status(401, _))));
        server.join().unwrap();
    }
}
