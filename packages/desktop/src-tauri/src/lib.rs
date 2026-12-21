mod app_detection;
mod app_windows;
mod audit_event;
mod chromium_preview;
mod constants;
mod credential_store;
mod debug_log;
mod engine_audit;
mod engine_endpoint;
mod engine_handshake;
mod engine_launch;
mod engine_output;
mod engine_process;
mod engine_route;
mod engine_start;
mod enrollment;
mod enrollment_reply;
pub mod ipc_error;
mod launch_env;
mod managed_config_dir;
mod markdown_render;
mod native_features;
mod oauth_loopback;
mod open_workspace_path;
#[cfg(any(target_os = "linux", test))]
mod packaged_scheme_handler;
#[cfg(windows)]
mod process_reaper;
mod project_preview;
mod project_preview_policy;
mod project_terminal;
mod project_terminal_transport;
mod relaunch;
mod remote_url;
mod sandbox_commands;
mod server_preference;
mod sign_in;
mod sign_in_settings;
mod startup;
mod startup_refusal;
#[cfg(test)]
mod test_env_lock;
#[cfg(unix)]
mod uds_proxy;
mod webview_sandbox;
pub mod window_chrome;
mod zoom_lock;

use tauri::{Manager, RunEvent, Wry};

use crate::constants::{UPDATER_ENABLED, window_state_flags};

pub use launch_env::{LaunchNotice, log_launch_notices, prepare_launch_environment};

pub(crate) struct EnterpriseMode(pub bool);

macro_rules! desktop_commands {
    ($($debug_only:tt)*) => {
        tauri_specta::collect_commands![
            startup::shut_down_engine,
            startup::await_initialization,
            server_preference::read_saved_server_url,
            $($debug_only)*
            markdown_render::render_markdown_html,
            app_detection::check_app_exists,
            sign_in::sign_in_method,
            sign_in::sign_in,
            sign_in::password_sign_in,
            sign_in::change_initial_password,
            sign_in::sign_out,
            sign_in::cancel_sign_in,
            sign_in::sign_in_state,
            sign_in::resume_sign_in,
            sign_in::refresh_sign_in,
            audit_event::record_audit_event,
            open_workspace_path::open_workspace_path,
            project_preview::open_project_preview,
            project_preview::resize_project_preview,
            project_preview::close_project_preview,
            project_preview::capture_project_preview,
            project_preview::inspect_project_preview,
            project_preview::read_chromium_preview_frame,
            project_preview::write_chromium_preview_input,
            project_preview::open_chromium_preview_devtools,
            project_terminal::open_project_terminal,
            project_terminal::write_project_terminal,
            project_terminal::resize_project_terminal,
            project_terminal::close_project_terminal,
            enrollment::engine_enrollment,
            relaunch::relaunch_clean,
            debug_log::write_debug_log,
            debug_log::refresh_managed_log_level,
            sandbox_commands::sandbox_status,
            sandbox_commands::sandbox_set_local_preference,
            native_features::autostart_enable,
            native_features::autostart_disable,
            native_features::autostart_is_enabled,
            native_features::set_always_on_top,
            window_chrome::place_snap_target
        ]
    };
}

#[cfg(debug_assertions)]
fn desktop_command_set() -> tauri_specta::Commands<Wry> {
    desktop_commands!(server_preference::save_server_url,)
}

#[cfg(not(debug_assertions))]
fn desktop_command_set() -> tauri_specta::Commands<Wry> {
    desktop_commands!()
}

fn ipc_surface() -> tauri_specta::Builder<Wry> {
    tauri_specta::Builder::<Wry>::new()
        .commands(desktop_command_set())
        .events(tauri_specta::collect_events![
            sign_in::SignInEnded,
            window_chrome::SnapTargetChanged
        ])
        .error_handling(tauri_specta::ErrorHandlingMode::Throw)
        .disable_serde_phases()
}

#[cfg(debug_assertions)]
fn write_typescript_bindings_to(
    surface: &tauri_specta::Builder<Wry>,
    destination: impl AsRef<std::path::Path>,
) -> Result<(), String> {
    use std::io::Write;

    let destination = destination.as_ref();
    surface
        .export(specta_typescript::Typescript::default(), destination)
        .map_err(|failure| format!("Failed to export typescript bindings: {failure}"))?;
    std::fs::OpenOptions::new()
        .append(true)
        .open(destination)
        .and_then(|mut file| {
            file.write_all(
                b"\nexport function projectTerminalChannel(onEvent: (event: ProjectTerminalEvent) => void): Channel<ProjectTerminalEvent> {\n\treturn new Channel<ProjectTerminalEvent>(onEvent);\n}\n",
            )
        })
        .map_err(|failure| format!("Failed to export the terminal channel factory: {failure}"))
}

fn with_launch_plugins(app: tauri::Builder<Wry>) -> tauri::Builder<Wry> {
    let single_instance = tauri_plugin_single_instance::init(|handle, _, _| {
        app_windows::bring_main_window_forward(handle);
    });
    let deep_links = tauri_plugin_deep_link::init();
    let autostart =
        tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, None);
    let shortcuts = tauri_plugin_global_shortcut::Builder::new().build();
    app.plugin(single_instance)
        .plugin(deep_links)
        .plugin(autostart)
        .plugin(shortcuts)
}

fn with_window_plugins(app: tauri::Builder<Wry>) -> tauri::Builder<Wry> {
    let remembered = window_state_flags();
    let layout_memory = tauri_plugin_window_state::Builder::new()
        .with_state_flags(remembered)
        .build();
    let dialogs = tauri_plugin_dialog::init();
    let notifications = tauri_plugin_notification::init();
    app.plugin(layout_memory)
        .plugin(zoom_lock::TrackpadZoomLock)
        .plugin(dialogs)
        .plugin(notifications)
}

fn with_system_plugins(app: tauri::Builder<Wry>) -> tauri::Builder<Wry> {
    let settings_store = tauri_plugin_store::Builder::new().build();
    let os_details = tauri_plugin_os::init();
    let child_processes = tauri_plugin_shell::init();
    let link_opener = tauri_plugin_opener::init();
    let clipboard = tauri_plugin_clipboard_manager::init();
    let outbound_http = tauri_plugin_http::init();
    app.plugin(settings_store)
        .plugin(os_details)
        .plugin(child_processes)
        .plugin(link_opener)
        .plugin(clipboard)
        .plugin(outbound_http)
}

fn with_update_plugin(app: tauri::Builder<Wry>) -> tauri::Builder<Wry> {
    if !UPDATER_ENABLED {
        return app;
    }
    app.plugin(tauri_plugin_updater::Builder::new().build())
}

fn with_desktop_plugins(app: tauri::Builder<Wry>) -> tauri::Builder<Wry> {
    with_update_plugin(with_system_plugins(with_window_plugins(
        with_launch_plugins(app),
    )))
}

fn on_ready(app: &tauri::AppHandle) {
    sign_in::discard_saved_sign_in();
    app.manage(sign_in::SignInSession::default());
    app.manage(EnterpriseMode(true));
    app.manage(project_preview::ProjectPreview::default());
    app.manage(project_terminal::ProjectTerminals::default());
    #[cfg(windows)]
    app.manage(window_chrome::SnapTargetSlot::default());
    if let Err(failure) = native_features::setup_tray(app) {
        tracing::error!("failed to set up system tray: {failure}");
    }
    native_features::setup_global_shortcut(app);
    engine_audit::start(app);
    tauri::async_runtime::spawn(startup::initialize(app.clone()));
}

fn on_run_event(app: &tauri::AppHandle, event: RunEvent) {
    match event {
        RunEvent::Exit => {
            sign_in::end_at_exit(app);
            startup::stop_engine(app);
        }
        RunEvent::ExitRequested { code, api, .. } if project_preview::defer_exit(app, code) => {
            api.prevent_exit();
        }
        RunEvent::WindowEvent {
            label,
            event: tauri::WindowEvent::Destroyed,
            ..
        } if label == app_windows::MAIN_LABEL => {
            project_preview::close_with_main(app);
            project_terminal::close_with_main(app);
        }
        _ => {}
    }
}

#[cfg(all(target_os = "macos", not(debug_assertions)))]
fn stop_orphaned_engines() {
    let _ = std::process::Command::new("/usr/bin/pkill")
        .args(["-x", "ellmgate-engine"])
        .status();
}

pub fn init_logging() -> ellmgate_platform_log::LogGuard {
    let options =
        ellmgate_platform_log::InitOpts::new(ellmgate_platform_log::LogDest::FileAndStdout);
    if cfg!(debug_assertions) {
        let guard = ellmgate_platform_log::init(DESKTOP_LOG_SERVICE, options);
        debug_log::record_log_dir(&guard);
        return guard;
    }
    let folder = ellmgate_local_storage::layout::choose_client_log_folder();
    let refused = folder.dir.is_none();
    let guard = ellmgate_platform_log::init(DESKTOP_LOG_SERVICE, options.for_client(folder.dir));
    debug_log::record_log_dir(&guard);
    if let Some(notice) = folder.notice {
        if refused {
            eprintln!("{notice}");
        }
        tracing::warn!("{notice}");
    }
    guard
}

const DESKTOP_LOG_SERVICE: &str = "ellmgate-desktop";

pub fn run() -> Result<(), String> {
    let surface = ipc_surface();

    #[cfg(debug_assertions)]
    write_typescript_bindings_to(&surface, "../src/bindings.ts")?;

    #[cfg(all(target_os = "macos", not(debug_assertions)))]
    stop_orphaned_engines();

    let context = tauri::generate_context!();
    let app = with_desktop_plugins(tauri::Builder::default())
        .invoke_handler(surface.invoke_handler())
        .setup(move |setup| {
            let handle = setup.handle().clone();
            surface.mount_events(&handle);
            if let Some(refusal) = startup_refusal::user_layout_refusal() {
                startup_refusal::present(&handle, &refusal);
                return Ok(());
            }
            let webview_refusal = startup_refusal::webview_sandbox_refusal();
            if webview_refusal.is_some() {
                handle.manage(webview_sandbox::WebviewRefused);
            }
            on_ready(&handle);
            if let Some(refusal) = webview_refusal {
                startup_refusal::present(&handle, &refusal);
            }
            Ok(())
        })
        .build(context)
        .map_err(|failure| format!("error while running tauri application: {failure}"))?;
    app.run(on_run_event);
    Ok(())
}

#[cfg(test)]
#[path = "lib_tests.rs"]
mod lib_tests;
