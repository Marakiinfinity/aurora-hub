// The tray app: reports this PC's tasks every minute, tells the person when
// one of their Claude sessions waits for them, and opens the Hub.

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use chrono::{DateTime, Local, Utc};
use serde::{Deserialize, Serialize};
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{TrayIcon, TrayIconBuilder};
use tauri::{AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt as _};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_opener::OpenerExt;

use crate::config::{self, Config, Paths};
use crate::{git, hook, hub, legacy, report, sessions, token};

const REPORT_EVERY: Duration = Duration::from_secs(60);
const WATCH_EVERY: Duration = Duration::from_secs(5);
/// At start, waits older than this were seen before (the app was restarted,
/// the PC logged in again): not announced again.
const ALREADY_SEEN_MINUTES: i64 = 10;
const TRAY_ICON: &[u8] = include_bytes!("../icons/tray.png");
const TRAY_WAITING: &[u8] = include_bytes!("../icons/tray-waiting.png");

/// What the tray shows.
#[derive(Default)]
struct Status {
    last_ok: Option<(DateTime<Utc>, u64)>,
    last_error: Option<String>,
    /// Sessions waiting for the person: what (`wait_text`), and since when, the oldest first.
    waiting: Vec<(String, DateTime<Utc>)>,
    /// The waits already announced (session id and the wait's start), of the sessions still waiting.
    notified: HashSet<String>,
    /// The repository the Hub follows, asked once per address.
    slug: Option<(String, String)>,
    /// The menu's text as last drawn: redrawn only when it changes (a menu
    /// rebuilt while open closes on Linux).
    shown: String,
}

struct Shared {
    paths: Paths,
    status: Mutex<Status>,
    /// The token, read from the credential store once (each read may ask to unlock it).
    token: Mutex<Option<String>>,
    wake: Mutex<Sender<()>>,
    tray: Mutex<Option<TrayIcon>>,
}

type State = Arc<Shared>;

pub fn run(paths: Paths) {
    let (wake_tx, wake_rx) = mpsc::channel();
    let token = token::load(&paths);
    let shared: State = Arc::new(Shared {
        paths,
        status: Mutex::new(Status::default()),
        token: Mutex::new(token),
        wake: Mutex::new(wake_tx),
        tray: Mutex::new(None),
    });

    let app = tauri::Builder::default()
        // A second start (the Start menu, the Dock) opens the settings of the one running.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            open_settings(app)
        }))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(shared.clone())
        .invoke_handler(tauri::generate_handler![
            get_setup,
            pick_folder,
            save_setup,
            preview_report,
            open_hub,
            forget
        ])
        .setup(move |app| {
            // A tray app: no Dock icon.
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            let handle = app.handle().clone();
            let tray = TrayIconBuilder::with_id("main")
                .icon(Image::from_bytes(TRAY_ICON)?)
                .tooltip("Aurora Hub")
                .menu(&build_menu(&handle, &shared)?)
                .show_menu_on_left_click(true)
                .on_menu_event(|app, event| on_menu(app, event.id().as_ref()))
                .build(app)?;
            *shared.tray.lock().unwrap() = Some(tray);

            repoint_hook();
            spawn_reporter(handle.clone(), shared.clone(), wake_rx);
            spawn_watcher(handle.clone(), shared.clone());
            let config = config::load(&shared.paths);
            if !config.is_the_apps() || shared.token.lock().unwrap().is_none() {
                open_settings(&handle);
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("the app starts");

    app.run(|_, event| {
        // Closing the settings window leaves the tray running; Quit ends it.
        if let RunEvent::ExitRequested {
            api, code: None, ..
        } = event
        {
            api.prevent_exit();
        }
    });
}

/// An update or a move (NSIS to MSI, another folder) changes where the app
/// is: the hook in Claude's settings follows it.
fn repoint_hook() {
    let file = hook::claude_settings_file();
    let (Some(current), Ok(exe)) = (hook::installed_command(&file), hook::installed_exe()) else {
        return;
    };
    let wanted = hook::command_for(&exe);
    if current != wanted {
        let _ = hook::set(&file, Some(&wanted));
    }
}

fn on_menu(app: &AppHandle, id: &str) {
    let state = app.state::<State>();
    match id {
        "open" => {
            let _ = open_hub(app.clone());
        }
        "report" => {
            let _ = state.wake.lock().unwrap().send(());
        }
        "settings" => open_settings(app),
        "quit" => app.exit(0),
        _ => {}
    }
}

fn open_settings(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("settings") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        return;
    }
    let _ = WebviewWindowBuilder::new(app, "settings", WebviewUrl::App("index.html".into()))
        .title("Aurora Hub")
        .inner_size(560.0, 720.0)
        .min_inner_size(440.0, 480.0)
        .build();
}

fn ago(t: DateTime<Utc>, now: DateTime<Utc>) -> String {
    let mins = (now - t).num_minutes().max(0);
    match mins {
        0 => "just now".into(),
        1..=59 => format!("{mins} min"),
        _ => format!("{} h {} min", mins / 60, mins % 60),
    }
}

/// "the main checkout, a question on #3935": where a session waits, for what, and its PR.
fn wait_text(w: &sessions::Seen) -> String {
    let mut text = place_name(&w.place).to_string();
    match w.session.waiting_for.as_deref() {
        Some("question") => text.push_str(", a question"),
        Some("permission") => text.push_str(", an approval"),
        Some("reply") => text.push_str(", your reply"),
        _ => {}
    }
    if let Some(pr) = w.session.pr {
        text.push_str(&format!(" on #{pr}"));
    }
    text
}

/// The notification's title: what the session waits for.
fn wait_title(w: &sessions::Seen) -> &'static str {
    match w.session.waiting_for.as_deref() {
        Some("question") => "Claude asks you a question",
        Some("permission") => "Claude asks for your approval",
        Some("reply") => "Claude waits for your reply",
        _ => "Claude is waiting for you",
    }
}

fn place_name(place: &str) -> &str {
    if place.is_empty() {
        "the main checkout"
    } else {
        place
    }
}

fn status_line(s: &Status, config: &Config, has_token: bool) -> String {
    if config.is_set_up() && !config.app {
        return "Set up for the PowerShell reporter: open Settings to move to the app".into();
    }
    if !config.is_set_up() {
        return "Not set up: open Settings".into();
    }
    if !has_token {
        return "No report token: open Settings".into();
    }
    match (&s.last_error, s.last_ok) {
        (Some(e), _) => format!("Not reporting: {e}"),
        (None, Some((at, n))) => format!(
            "Reported {n} task{} at {}",
            if n == 1 { "" } else { "s" },
            at.with_timezone(&Local).format("%H:%M")
        ),
        (None, None) => "Starting…".into(),
    }
}

/// The menu's lines: the status, then each wait.
fn menu_text(shared: &Shared, now: DateTime<Utc>) -> (String, Vec<String>) {
    let config = config::load(&shared.paths);
    let has_token = shared.token.lock().unwrap().is_some();
    let s = shared.status.lock().unwrap();
    let mut line = status_line(&s, &config, has_token);
    if line.chars().count() > 80 {
        line = line.chars().take(79).collect::<String>() + "…";
    }
    let waits = s
        .waiting
        .iter()
        .map(|(what, since)| format!("Waiting for you: {what} ({})", ago(*since, now)))
        .collect();
    (line, waits)
}

fn build_menu(app: &AppHandle, shared: &Shared) -> tauri::Result<Menu<tauri::Wry>> {
    let (line, waits) = menu_text(shared, Utc::now());
    let set_up = config::load(&shared.paths).is_the_apps();
    let menu = Menu::new(app)?;
    menu.append(&MenuItem::with_id(
        app,
        "status",
        line,
        false,
        None::<&str>,
    )?)?;
    for text in waits {
        menu.append(&MenuItem::with_id(app, "open", text, true, None::<&str>)?)?;
    }
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&MenuItem::with_id(
        app,
        "open",
        "Open the Hub",
        set_up,
        None::<&str>,
    )?)?;
    menu.append(&MenuItem::with_id(
        app,
        "report",
        "Report now",
        set_up,
        None::<&str>,
    )?)?;
    menu.append(&MenuItem::with_id(
        app,
        "settings",
        "Settings…",
        true,
        None::<&str>,
    )?)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&MenuItem::with_id(
        app,
        "quit",
        "Quit Aurora Hub",
        true,
        None::<&str>,
    )?)?;
    Ok(menu)
}

/// Redraws the tray when what it shows changed; menus are built on the main thread.
fn refresh_tray(app: &AppHandle) {
    let shared = app.state::<State>().inner().clone();
    let (line, waits) = menu_text(&shared, Utc::now());
    let text = format!("{line}\n{}", waits.join("\n"));
    {
        let mut s = shared.status.lock().unwrap();
        if s.shown == text {
            return;
        }
        s.shown = text;
    }
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let Ok(menu) = build_menu(&handle, &shared) else {
            return;
        };
        let waiting = shared.status.lock().unwrap().waiting.len();
        if let Some(tray) = shared.tray.lock().unwrap().as_ref() {
            let _ = tray.set_menu(Some(menu));
            let icon = if waiting > 0 { TRAY_WAITING } else { TRAY_ICON };
            if let Ok(img) = Image::from_bytes(icon) {
                let _ = tray.set_icon(Some(img));
            }
            let tip = match waiting {
                0 => "Aurora Hub".to_string(),
                1 => "Aurora Hub: a session is waiting for you".to_string(),
                n => format!("Aurora Hub: {n} sessions are waiting for you"),
            };
            let _ = tray.set_tooltip(Some(tip));
            // macOS shows the count next to the icon.
            #[cfg(target_os = "macos")]
            let _ = tray.set_title(if waiting > 0 {
                Some(waiting.to_string())
            } else {
                None
            });
        }
    });
}

fn log(paths: &Paths, message: &str) {
    use std::io::Write;
    let file = paths.log_file();
    if std::fs::metadata(&file).is_ok_and(|m| m.len() > 200 * 1024) {
        let _ = std::fs::remove_file(&file);
    }
    if let Ok(mut f) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(file)
    {
        let _ = writeln!(f, "{} {message}", Local::now().format("%Y-%m-%dT%H:%M:%S"));
    }
}

/// The repository the Hub follows, asked once per address, else the one saved at setup.
fn slug_for(shared: &Shared, config: &Config, client: &hub::Client) -> String {
    if let Some((h, s)) = shared.status.lock().unwrap().slug.clone()
        && h == config.hub
    {
        return s;
    }
    match client.repo() {
        Ok(s) => {
            shared.status.lock().unwrap().slug = Some((config.hub.clone(), s.clone()));
            s
        }
        Err(_) => config.slug().to_string(),
    }
}

fn report_once(shared: &Shared, config: &Config, tok: &str) -> Result<u64, String> {
    let client = hub::Client::new(&config.hub, tok).map_err(|e| e.to_string())?;
    let slug = slug_for(shared, config, &client);
    let report = report::build(config, &shared.paths, &slug, Utc::now());
    client.send(&report).map_err(|e| e.to_string())
}

fn spawn_reporter(app: AppHandle, shared: State, wake: Receiver<()>) {
    std::thread::spawn(move || {
        log(
            &shared.paths,
            &format!("aurora-hub {} started", report::VERSION),
        );
        loop {
            // Read again each time: new settings apply without a restart.
            let config = config::load(&shared.paths);
            let tok = shared.token.lock().unwrap().clone();
            // Only once saved from the app: the script may still report with these settings.
            if let (true, Some(tok)) = (config.is_the_apps(), tok) {
                let result = report_once(&shared, &config, &tok);
                let mut s = shared.status.lock().unwrap();
                match result {
                    Ok(n) => {
                        if s.last_error.is_some() {
                            log(&shared.paths, "reporting again");
                        }
                        s.last_ok = Some((Utc::now(), n));
                        s.last_error = None;
                    }
                    Err(e) => {
                        if s.last_error.as_deref() != Some(e.as_str()) {
                            log(&shared.paths, &format!("report failed: {e}"));
                        }
                        s.last_error = Some(e);
                    }
                }
            }
            refresh_tray(&app);
            match wake.recv_timeout(REPORT_EVERY) {
                Ok(()) | Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => return,
            }
        }
    });
}

fn spawn_watcher(app: AppHandle, shared: State) {
    std::thread::spawn(move || {
        let mut first = true;
        loop {
            let config = config::load(&shared.paths);
            let now = Utc::now();
            let mut waiting: Vec<sessions::Seen> = sessions::read(&shared.paths.session_dir(), now)
                .into_iter()
                .filter(|s| s.session.state == "waiting")
                .collect();
            waiting.sort_by_key(|w| w.at);
            let after = config.notify_after() as i64;
            let mut announce = Vec::new();
            {
                let mut s = shared.status.lock().unwrap();
                let keys: HashSet<String> = waiting
                    .iter()
                    .map(|w| format!("{}/{}", w.session.id, w.at.timestamp()))
                    .collect();
                // Only the waits still going are remembered.
                s.notified.retain(|k| keys.contains(k));
                for w in &waiting {
                    let key = format!("{}/{}", w.session.id, w.at.timestamp());
                    let waited = (now - w.at).num_seconds();
                    if first && waited >= ALREADY_SEEN_MINUTES * 60 {
                        s.notified.insert(key);
                    } else if after > 0 && waited >= after && s.notified.insert(key) {
                        announce.push((wait_title(w), wait_text(w)));
                    }
                }
                s.waiting = waiting.iter().map(|w| (wait_text(w), w.at)).collect();
            }
            first = false;
            for (title, what) in announce {
                let _ = app
                    .notification()
                    .builder()
                    .title(title)
                    .body(format!("In {what}"))
                    .show();
            }
            refresh_tray(&app);
            std::thread::sleep(WATCH_EVERY);
        }
    });
}

// --- The settings window's commands. Those that may wait (git, the
// keychain, the network, other programs) are async: off the main thread.

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SetupInfo {
    version: String,
    hub: String,
    repo: String,
    machine: String,
    default_machine: String,
    token_hint: Option<String>,
    notify_after_seconds: u64,
    hook_installed: bool,
    claude_settings_file: String,
    autostart: bool,
    script_installed: bool,
    script_hook: bool,
    status: String,
}

fn machine_name() -> String {
    // GUI apps seldom get $HOSTNAME, and `hostname` isn't installed everywhere.
    let name = if cfg!(windows) {
        std::env::var("COMPUTERNAME").ok()
    } else if cfg!(target_os = "linux") {
        std::fs::read_to_string("/proc/sys/kernel/hostname").ok()
    } else {
        let mut cmd = std::process::Command::new("scutil");
        cmd.args(["--get", "ComputerName"]);
        cmd.output()
            .ok()
            .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
    };
    let name: String = name.unwrap_or_default().trim().chars().take(40).collect();
    if name.is_empty() { "pc".into() } else { name }
}

#[tauri::command]
async fn get_setup(app: AppHandle, state: tauri::State<'_, State>) -> Result<SetupInfo, String> {
    let paths = &state.paths;
    let config = config::load(paths);
    let file = hook::claude_settings_file();
    let tok = state.token.lock().unwrap().clone();
    let status = status_line(&state.status.lock().unwrap(), &config, tok.is_some());
    Ok(SetupInfo {
        version: env!("CARGO_PKG_VERSION").into(),
        hub: config.hub.clone(),
        repo: config.repo.clone(),
        machine: config.machine.clone(),
        default_machine: machine_name(),
        token_hint: tok.as_deref().map(token::masked),
        notify_after_seconds: config.notify_after(),
        hook_installed: hook::installed_command(&file).is_some(),
        claude_settings_file: file.to_string_lossy().into_owned(),
        autostart: app.autolaunch().is_enabled().unwrap_or(false),
        script_installed: legacy::installed(),
        script_hook: hook::has_script_hook(&file),
        status,
    })
}

#[tauri::command]
async fn pick_folder(app: AppHandle) -> Option<String> {
    app.dialog()
        .file()
        .blocking_pick_folder()
        .and_then(|f| f.into_path().ok())
        .map(|p| p.to_string_lossy().into_owned())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SetupInput {
    hub: String,
    repo: String,
    machine: String,
    /// Empty: keep the saved one.
    token: String,
    hook: bool,
    autostart: bool,
    notify_after_seconds: u64,
}

/// Checks the settings with one report, as the script's -Setup did, and keeps
/// them only when the Hub took it.
#[tauri::command]
async fn save_setup(
    app: AppHandle,
    state: tauri::State<'_, State>,
    input: SetupInput,
) -> Result<String, String> {
    let unchanged = |e: String| format!("{e} Nothing was changed.");
    let paths = &state.paths;
    let old = config::load(paths);
    let hub_address = input.hub.trim().trim_end_matches('/').to_string();
    if !hub::is_safe_address(&hub_address) {
        return Err(unchanged(
            "Give the Hub's https:// address (plain http only works for this PC: localhost, 127.0.0.1, [::1]).".into(),
        ));
    }
    let repo = git::resolve_repo(&PathBuf::from(input.repo.trim())).ok_or_else(|| {
        unchanged("Not a git checkout. Give the folder of your Aurora Viewer clone.".into())
    })?;
    let machine = input.machine.trim().to_string();
    if machine.is_empty() || machine.chars().count() > 40 {
        return Err(unchanged(
            "Give this PC a name of 1 to 40 characters.".into(),
        ));
    }
    let tok = Some(input.token.trim().to_string())
        .filter(|t| !t.is_empty())
        .or_else(|| state.token.lock().unwrap().clone())
        .ok_or_else(|| {
            unchanged(
                "Paste the report token from the Hub (Settings › Agent task reporter).".into(),
            )
        })?;
    // Before anything is saved: the hook needs a lasting path to this program.
    let hook_command = if input.hook {
        Some(hook::command_for(
            &hook::installed_exe().map_err(unchanged)?,
        ))
    } else {
        None
    };

    let client = hub::Client::new(&hub_address, &tok)
        .map_err(|e| unchanged(capitalize(&e.to_string()) + "."))?;
    let slug = client
        .repo()
        .map_err(|e| unchanged(capitalize(&e.to_string()) + "."))?;
    if !git::is_clone_of(&repo, &slug) {
        return Err(unchanged(format!(
            "{} is not a clone of {slug} (none of its remotes is github.com/{slug}). The app only reports that repository.",
            repo.display()
        )));
    }
    let config = Config {
        hub: hub_address,
        repo: repo.to_string_lossy().into_owned(),
        machine: machine.clone(),
        base: old.base.clone(),
        github_repo: Some(slug.clone()),
        token: None,
        notify_after_seconds: Some(input.notify_after_seconds),
        app: true,
    };
    let tasks = client
        .send(&report::build(&config, paths, &slug, Utc::now()))
        .map_err(|e| unchanged(capitalize(&e.to_string()) + "."))?;

    let store = token::save(paths, &tok)
        .map_err(|e| unchanged(format!("Could not keep the token: {e}.")))?;
    config::save(paths, &config).map_err(|e| format!("Could not save the settings: {e}."))?;
    *state.token.lock().unwrap() = Some(tok);
    state.status.lock().unwrap().slug = Some((config.hub.clone(), slug));

    let mut notes = vec![format!(
        "Reported {tasks} task{} from {machine}.",
        if tasks == 1 { "" } else { "s" }
    )];
    if store == token::Store::File {
        notes.push(
            "No system keychain answered: the token is kept in a file only you can read.".into(),
        );
    }
    if legacy::installed() {
        match legacy::remove() {
            Ok(()) => notes.push("The PowerShell reporter was stopped: the app reports instead.".into()),
            Err(e) => notes.push(format!(
                "The PowerShell reporter still runs ({e}): stop it with hub-reporter.ps1 -Uninstall."
            )),
        }
    }
    let file = hook::claude_settings_file();
    if hook_command.is_some()
        || hook::installed_command(&file).is_some()
        || hook::has_script_hook(&file)
    {
        match hook::set(&file, hook_command.as_deref()) {
            Ok(()) if hook_command.is_some() => {
                notes.push("Claude Code hook added: restart open Claude sessions.".into())
            }
            Ok(()) => {}
            Err(e) => notes.push(format!(
                "Could not change {} ({e}): the hook is unchanged.",
                file.display()
            )),
        }
    }
    let auto = app.autolaunch();
    let _ = if input.autostart {
        auto.enable()
    } else {
        auto.disable()
    };

    let _ = state.wake.lock().unwrap().send(());
    Ok(notes.join(" "))
}

fn capitalize(s: &str) -> String {
    let mut c = s.chars();
    c.next()
        .map(|f| f.to_uppercase().chain(c).collect())
        .unwrap_or_default()
}

/// What the app sends, for the person to see (no network).
#[tauri::command]
async fn preview_report(state: tauri::State<'_, State>) -> Result<String, String> {
    let config = config::load(&state.paths);
    if !config.is_set_up() {
        return Err("Not set up yet.".into());
    }
    let report = report::build(&config, &state.paths, config.slug(), Utc::now());
    serde_json::to_string_pretty(&report).map_err(|e| e.to_string())
}

#[tauri::command]
fn open_hub(app: AppHandle) -> Result<(), String> {
    let hub_address = config::load(&app.state::<State>().paths).hub;
    if !hub::is_safe_address(&hub_address) {
        return Err("No Hub address yet.".into());
    }
    app.opener()
        .open_url(hub_address, None::<&str>)
        .map_err(|e| e.to_string())
}

/// Takes the app off this PC: its tasks leave the Hub, and the hook, the
/// start at login and the token go. The settings file stays, no longer the app's.
#[tauri::command]
async fn forget(app: AppHandle, state: tauri::State<'_, State>) -> Result<(), String> {
    let mut config = config::load(&state.paths);
    let tok = state.token.lock().unwrap().clone();
    // An empty report first, so the tasks leave the Hub now: only when the app
    // was the one reporting (with the script's settings, the script still is).
    if config.is_the_apps()
        && let Some(tok) = tok
        && let Ok(client) = hub::Client::new(&config.hub, &tok)
    {
        let _ = client.send(&report::Report::empty(&config.machine));
    }
    let file = hook::claude_settings_file();
    if hook::installed_command(&file).is_some() {
        hook::set(&file, None).map_err(|e| format!("Could not change {}: {e}", file.display()))?;
    }
    let _ = app.autolaunch().disable();
    if config.app {
        token::delete(&state.paths);
        config.app = false;
        let _ = config::save(&state.paths, &config);
    }
    app.exit(0);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seen(place: &str, waiting_for: Option<&str>, pr: Option<u64>) -> sessions::Seen {
        let at = Utc::now();
        sessions::Seen {
            place: place.into(),
            at,
            last: at,
            session: sessions::Session {
                id: "3f9a1c2e".into(),
                state: "waiting".into(),
                waiting_for: waiting_for.map(String::from),
                started_at: None,
                last_at: crate::text::iso(at),
                pr,
            },
        }
    }

    #[test]
    fn waits_say_what_and_where() {
        let q = seen("", Some("question"), Some(3935));
        assert_eq!(wait_text(&q), "the main checkout, a question on #3935");
        assert_eq!(wait_title(&q), "Claude asks you a question");
        let p = seen("avatar-gaze", Some("permission"), None);
        assert_eq!(wait_text(&p), "avatar-gaze, an approval");
        assert_eq!(wait_title(&p), "Claude asks for your approval");
        let old = seen("avatar-gaze", None, None);
        assert_eq!(wait_text(&old), "avatar-gaze");
        assert_eq!(wait_title(&old), "Claude is waiting for you");
    }
}
