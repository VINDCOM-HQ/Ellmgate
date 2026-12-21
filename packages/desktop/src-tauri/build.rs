const APP_COMMANDS: &[&str] = &[
    "shut_down_engine",
    "await_initialization",
    "read_saved_server_url",
    "save_server_url",
    "render_markdown_html",
    "check_app_exists",
    "sign_in_method",
    "sign_in",
    "password_sign_in",
    "change_initial_password",
    "sign_out",
    "cancel_sign_in",
    "sign_in_state",
    "resume_sign_in",
    "refresh_sign_in",
    "record_audit_event",
    "engine_enrollment",
    "relaunch_clean",
    "write_debug_log",
    "refresh_managed_log_level",
    "sandbox_status",
    "sandbox_set_local_preference",
    "autostart_enable",
    "autostart_disable",
    "autostart_is_enabled",
    "set_always_on_top",
    "open_workspace_path",
    "open_project_preview",
    "resize_project_preview",
    "close_project_preview",
    "capture_project_preview",
    "inspect_project_preview",
    "read_chromium_preview_frame",
    "write_chromium_preview_input",
    "open_chromium_preview_devtools",
    "open_project_terminal",
    "write_project_terminal",
    "resize_project_terminal",
    "close_project_terminal",
    "place_snap_target",
];

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let msvc = std::env::var("CARGO_CFG_TARGET_ENV").is_ok_and(|env| env == "msvc");
    let windows = if msvc {
        embed_windows_manifest_everywhere();
        tauri_build::WindowsAttributes::new_without_app_manifest()
    } else {
        tauri_build::WindowsAttributes::new()
    };

    tauri_build::try_build(
        tauri_build::Attributes::new()
            .windows_attributes(windows)
            .app_manifest(tauri_build::AppManifest::new().commands(APP_COMMANDS)),
    )?;
    Ok(())
}

fn embed_windows_manifest_everywhere() {
    let manifest = std::path::Path::new(&std::env::var("CARGO_MANIFEST_DIR").unwrap_or_default())
        .join("windows-app-manifest.xml");
    println!("cargo:rerun-if-changed={}", manifest.display());
    println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
    println!("cargo:rustc-link-arg=/MANIFESTINPUT:{}", manifest.display());
}
