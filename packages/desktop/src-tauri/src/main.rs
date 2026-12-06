#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    let notices = ellmgate_desktop_core::prepare_launch_environment();
    let _log = ellmgate_desktop_core::init_logging();
    ellmgate_desktop_core::log_launch_notices(&notices);
    if let Err(failure) = ellmgate_desktop_core::run() {
        tracing::error!("{failure}");
        std::process::exit(1);
    }
}
