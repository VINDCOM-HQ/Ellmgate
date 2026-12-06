#[tauri::command]
#[specta::specta]
pub fn check_app_exists(app_name: &str) -> bool {
    #[cfg(target_os = "windows")]
    {
        check_windows_app(app_name)
    }

    #[cfg(target_os = "macos")]
    {
        check_macos_app(app_name)
    }

    #[cfg(target_os = "linux")]
    {
        check_linux_app(app_name)
    }
}

#[cfg(target_os = "windows")]
fn check_windows_app(app_name: &str) -> bool {
    use std::process::Command;
    use std::{env, path::PathBuf};

    let candidates = [app_name.to_string(), format!("{}.exe", app_name)];
    for candidate in &candidates {
        if let Ok(output) = Command::new("where").arg(candidate).output()
            && output.status.success()
            && !output.stdout.is_empty()
        {
            return true;
        }
    }

    let program_files = [
        env::var("ProgramFiles").ok(),
        env::var("ProgramFiles(x86)").ok(),
        env::var("LOCALAPPDATA")
            .ok()
            .map(|p| format!("{}\\Programs", p)),
    ];

    for base in program_files.iter().flatten() {
        let candidate = PathBuf::from(base).join(format!("{}.exe", app_name));
        if candidate.exists() {
            return true;
        }
        let nested = PathBuf::from(base)
            .join(app_name)
            .join(format!("{}.exe", app_name));
        if nested.exists() {
            return true;
        }
    }

    false
}

#[cfg(target_os = "macos")]
fn check_macos_app(app_name: &str) -> bool {
    use std::process::Command;

    let mut app_locations = vec![
        format!("/Applications/{}.app", app_name),
        format!("/System/Applications/{}.app", app_name),
    ];

    if let Ok(home) = std::env::var("HOME") {
        app_locations.push(format!("{}/Applications/{}.app", home, app_name));
    }

    for location in app_locations {
        if std::path::Path::new(&location).exists() {
            return true;
        }
    }

    Command::new("which")
        .arg(app_name)
        .output()
        .map(|output| output.status.success())
        .unwrap_or(false)
}

#[cfg(target_os = "linux")]
fn check_linux_app(app_name: &str) -> bool {
    use std::process::Command;

    Command::new("which")
        .arg(app_name)
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}
