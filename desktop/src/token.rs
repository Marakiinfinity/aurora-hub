// The report token: in the system's credential store (Credential Manager,
// Keychain, the Secret Service), else in a file only its user can read, as
// the script kept it. Never in the settings file the app writes.

use std::fs;

use crate::config::{self, Paths};

const SERVICE: &str = "aurora-hub";
const ACCOUNT: &str = "report-token";

/// Where the token was kept, for the setup window.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Store {
    Keychain,
    File,
}

fn entry() -> Option<keyring::Entry> {
    keyring::Entry::new(SERVICE, ACCOUNT).ok()
}

pub fn load(paths: &Paths) -> Option<String> {
    if let Some(t) = entry()
        .and_then(|e| e.get_password().ok())
        .filter(|t| !t.is_empty())
    {
        return Some(t);
    }
    if let Some(t) = fs::read_to_string(paths.token_file())
        .ok()
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty())
    {
        return Some(t);
    }
    // An older reporter's settings.
    config::load(paths).token.filter(|t| !t.is_empty())
}

pub fn save(paths: &Paths, token: &str) -> std::io::Result<Store> {
    if entry().is_some_and(|e| e.set_password(token).is_ok()) {
        let _ = fs::remove_file(paths.token_file());
        return Ok(Store::Keychain);
    }
    config::write_private(&paths.dir, &paths.token_file(), token.as_bytes())?;
    Ok(Store::File)
}

pub fn delete(paths: &Paths) {
    if let Some(e) = entry() {
        let _ = e.delete_credential();
    }
    let _ = fs::remove_file(paths.token_file());
}

/// The first characters, as the Hub's own list shows them.
pub fn masked(token: &str) -> String {
    let head: String = token.chars().take(8).collect();
    format!("{head}…")
}
