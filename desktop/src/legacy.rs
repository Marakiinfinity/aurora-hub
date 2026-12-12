// hub-reporter.ps1, set up before the app: two reporters on one PC would send
// for the same machine in turn. The app finds the script's service and stops it
// (its settings, sessions and hook files are the app's own, so they stay).

use std::path::PathBuf;
use std::process::Command;

use crate::config::home_dir;
use crate::git::no_window;

const TASK_NAME: &str = "Aurora Hub reporter";
const SERVICE: &str = "aurora-hub-reporter.service";
const AGENT: &str = "org.aurora-hub.reporter";

fn systemd_unit() -> PathBuf {
    home_dir().join(".config/systemd/user").join(SERVICE)
}

fn launch_agent() -> PathBuf {
    home_dir()
        .join("Library/LaunchAgents")
        .join(format!("{AGENT}.plist"))
}

fn startup_link() -> Option<PathBuf> {
    let appdata = std::env::var_os("APPDATA")?;
    Some(
        PathBuf::from(appdata)
            .join(r"Microsoft\Windows\Start Menu\Programs\Startup")
            .join(format!("{TASK_NAME}.lnk")),
    )
}

fn quiet(program: &str, args: &[&str]) -> bool {
    let mut cmd = Command::new(program);
    cmd.args(args);
    crate::child::plain(&mut cmd);
    no_window(&mut cmd);
    cmd.output().is_ok_and(|o| o.status.success())
}

/// True when the script is set up to start with the session.
pub fn installed() -> bool {
    if cfg!(windows) {
        quiet("schtasks", &["/Query", "/TN", TASK_NAME])
            || startup_link().is_some_and(|l| l.exists())
    } else if cfg!(target_os = "macos") {
        launch_agent().exists()
    } else {
        systemd_unit().exists()
    }
}

/// Stops the script and takes it out of the session. What the app can't stop
/// is said, for the person to do.
pub fn remove() -> Result<(), String> {
    if cfg!(windows) {
        if quiet("schtasks", &["/Query", "/TN", TASK_NAME]) {
            quiet("schtasks", &["/End", "/TN", TASK_NAME]);
            if !quiet("schtasks", &["/Delete", "/TN", TASK_NAME, "/F"]) {
                return Err(format!(
                    "could not remove the scheduled task \"{TASK_NAME}\" (Task Scheduler)"
                ));
            }
        }
        if let Some(link) = startup_link().filter(|l| l.exists()) {
            std::fs::remove_file(&link)
                .map_err(|e| format!("could not remove {}: {e}", link.display()))?;
        }
        // The script started by either of them is still running until the next logon.
        quiet(
            "powershell",
            &[
                "-NoProfile",
                "-Command",
                "Get-CimInstance Win32_Process -Filter \"Name = 'powershell.exe' OR Name = 'pwsh.exe'\" | Where-Object { $_.CommandLine -like '*hub-reporter.ps1*-Run*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }",
            ],
        );
    } else if cfg!(target_os = "macos") {
        let plist = launch_agent();
        if plist.exists() {
            quiet("launchctl", &["unload", &plist.to_string_lossy()]);
            std::fs::remove_file(&plist)
                .map_err(|e| format!("could not remove {}: {e}", plist.display()))?;
        }
    } else {
        let unit = systemd_unit();
        if unit.exists() {
            quiet("systemctl", &["--user", "disable", "--now", SERVICE]);
            std::fs::remove_file(&unit)
                .map_err(|e| format!("could not remove {}: {e}", unit.display()))?;
            quiet("systemctl", &["--user", "daemon-reload"]);
        }
    }
    Ok(())
}
