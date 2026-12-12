// Aurora Hub in the tray: the agent task reporter, with its Claude Code hook
// and a notification when a session waits for you.

// No console window on Windows, also for the hook Claude runs.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod app;
mod asks;
mod briefing;
mod child;
mod config;
mod git;
mod hook;
mod hub;
mod legacy;
mod pending;
mod report;
mod sessions;
mod starts;
mod terminal;
mod text;
mod token;

fn main() {
    let paths = config::Paths::new(config::config_dir());
    // The hook runs on every Claude event: it records and leaves, before any window or tray.
    if std::env::args().nth(1).as_deref() == Some(hook::ARG) {
        hook::run(&paths);
        return;
    }
    app::run(paths);
}
