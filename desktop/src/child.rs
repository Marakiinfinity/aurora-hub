// The environment of the programs the app starts (git, pwsh, claude). On
// Linux the app runs as an AppImage, whose launcher points LD_LIBRARY_PATH,
// PATH, PYTHONHOME, the GTK variables… at the libraries it bundles. A program
// of the PC's own that inherits them loads those older libraries beside its
// own: git's HTTPS helper then fails on a missing libcurl symbol, so
// new-task.ps1's fetch failed and a Claude session started from it could
// neither fetch nor push. They get the session's environment back instead.

use std::ffi::{OsStr, OsString};
use std::path::Path;
use std::process::Command;

/// What only the AppImage's launcher sets: said of the app itself, not of its children.
const OWN: [&str; 4] = ["APPDIR", "APPIMAGE", "ARGV0", "OWD"];

/// The AppImage's mounted folder, while the app runs from one.
pub fn app_dir() -> Option<OsString> {
    std::env::var_os("APPIMAGE")?;
    std::env::var_os("APPDIR").filter(|d| d.len() > 1)
}

/// True for a folder inside the AppImage.
pub fn in_app_dir(dir: &Path, app_dir: &OsStr) -> bool {
    dir.starts_with(Path::new(app_dir))
}

/// The changes that take the AppImage's settings out of an environment: a
/// variable that only names its folders goes, a list that also names the
/// session's keeps those (PATH, XDG_DATA_DIRS). None outside an AppImage.
pub fn appimage_changes(
    vars: impl IntoIterator<Item = (OsString, OsString)>,
    app_dir: Option<&OsStr>,
) -> Vec<(OsString, Option<OsString>)> {
    let Some(app) = app_dir.and_then(OsStr::to_str) else {
        return Vec::new();
    };
    let mut changes = Vec::new();
    for (key, value) in vars {
        if key.to_str().is_some_and(|k| OWN.contains(&k)) {
            changes.push((key, None));
            continue;
        }
        // A value that isn't text names no folder of the AppImage's (its path is text).
        let Some(v) = value.to_str() else { continue };
        if !v.contains(app) {
            continue;
        }
        let kept: Vec<&str> = v
            .split(':')
            .filter(|e| !e.is_empty() && !in_app_dir(Path::new(e), OsStr::new(app)))
            .collect();
        changes.push((
            key,
            (!kept.is_empty()).then(|| OsString::from(kept.join(":"))),
        ));
    }
    changes
}

/// A program of the PC's own gets the environment the app was started with, the AppImage's
/// settings out of it.
pub fn plain(cmd: &mut Command) {
    for (key, value) in appimage_changes(std::env::vars_os(), app_dir().as_deref()) {
        match value {
            Some(v) => cmd.env(key, v),
            None => cmd.env_remove(key),
        };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vars(list: &[(&str, &str)]) -> Vec<(OsString, OsString)> {
        list.iter()
            .map(|(k, v)| ((*k).into(), (*v).into()))
            .collect()
    }

    #[test]
    fn takes_the_appimage_out_of_a_program_s_environment() {
        let app = "/tmp/.mount_AuroraX";
        let env = vars(&[
            ("APPDIR", app),
            ("APPIMAGE", "/home/me/Aurora Hub.AppImage"),
            ("ARGV0", "/home/me/Aurora Hub.AppImage"),
            ("OWD", "/home/me"),
            (
                "LD_LIBRARY_PATH",
                "/tmp/.mount_AuroraX/usr/lib/:/tmp/.mount_AuroraX/lib64/:",
            ),
            (
                "PATH",
                "/tmp/.mount_AuroraX/usr/bin/:/home/me/.local/bin:/usr/bin",
            ),
            (
                "GSETTINGS_SCHEMA_DIR",
                "/tmp/.mount_AuroraX/usr/share/glib-2.0/schemas/:/tmp/.mount_AuroraX//usr/share/glib-2.0/schemas",
            ),
            ("PYTHONHOME", "/tmp/.mount_AuroraX/usr/"),
            ("HOME", "/home/me"),
            ("LANG", "en_US.UTF-8"),
        ]);
        let mut got = appimage_changes(env, Some(OsStr::new(app)));
        got.sort();
        let none = |k: &str| (OsString::from(k), None);
        assert_eq!(
            got,
            vec![
                none("APPDIR"),
                none("APPIMAGE"),
                none("ARGV0"),
                none("GSETTINGS_SCHEMA_DIR"),
                none("LD_LIBRARY_PATH"),
                none("OWD"),
                (
                    OsString::from("PATH"),
                    Some(OsString::from("/home/me/.local/bin:/usr/bin"))
                ),
                none("PYTHONHOME"),
            ]
        );
    }

    #[test]
    fn changes_nothing_outside_an_appimage() {
        let env = vars(&[("PATH", "/usr/bin"), ("OWD", "/home/me")]);
        assert!(appimage_changes(env, None).is_empty());
    }

    #[test]
    fn a_folder_beside_the_mount_is_not_inside_it() {
        let app = OsStr::new("/tmp/.mount_AuroraX");
        assert!(in_app_dir(Path::new("/tmp/.mount_AuroraX/usr/bin"), app));
        assert!(!in_app_dir(Path::new("/tmp/.mount_AuroraXY/usr/bin"), app));
        let env = vars(&[("PATH", "/tmp/.mount_AuroraXY/bin:/usr/bin")]);
        assert_eq!(
            appimage_changes(env, Some(app)),
            vec![(
                OsString::from("PATH"),
                Some(OsString::from("/tmp/.mount_AuroraXY/bin:/usr/bin"))
            )]
        );
    }
}
