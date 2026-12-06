use std::ffi::OsString;
use std::path::{Path, PathBuf};

pub fn logs_dir() -> PathBuf {
    logs_dir_for(None)
}

pub fn logs_dir_for(client_log_dir: Option<&Path>) -> PathBuf {
    if let Some(dir) = client_log_dir {
        return dir.to_path_buf();
    }
    if let Some(dir) = nonempty("ELLMGATE_LOG_DIR").map(PathBuf::from) {
        return dir;
    }
    if cfg!(debug_assertions) {
        if let Ok(cwd) = std::env::current_dir() {
            return cwd.join(".logs");
        }
    }
    if let Some(test_home) = development_test_home() {
        return test_home.join("logs");
    }
    environment_logs_dir()
}

#[cfg(debug_assertions)]
fn development_test_home() -> Option<PathBuf> {
    nonempty("ELLMGATE_TEST_HOME").map(PathBuf::from)
}

#[cfg(not(debug_assertions))]
fn development_test_home() -> Option<PathBuf> {
    None
}

fn client_logs_dir(home: &Path, local_app_data: Option<&Path>) -> PathBuf {
    if cfg!(target_os = "windows") {
        let base = local_app_data
            .map(Path::to_path_buf)
            .unwrap_or_else(|| home.join("AppData").join("Local"));
        return base.join("Ellmgate").join("logs");
    }
    if cfg!(target_os = "macos") {
        return home.join("Library").join("Logs").join("Ellmgate");
    }
    home.join(".local")
        .join("state")
        .join("ellmgate")
        .join("logs")
}

fn environment_logs_dir() -> PathBuf {
    let home = home();
    let local_app_data = nonempty("LOCALAPPDATA").map(PathBuf::from);
    if cfg!(all(unix, not(target_os = "macos"))) {
        if let Some(xdg) = nonempty("XDG_STATE_HOME") {
            return PathBuf::from(xdg).join("ellmgate").join("logs");
        }
    }
    client_logs_dir(&home, local_app_data.as_deref())
}

fn nonempty(key: &str) -> Option<OsString> {
    std::env::var_os(key).filter(|value| !value.is_empty())
}

fn home() -> PathBuf {
    nonempty("HOME")
        .or_else(|| nonempty("USERPROFILE"))
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_client_log_folder_always_wins_over_the_environment() {
        let chosen = PathBuf::from("/machine/logs/1000");
        assert_eq!(logs_dir_for(Some(&chosen)), chosen);
    }

    #[cfg(not(debug_assertions))]
    #[test]
    fn a_release_build_ignores_the_test_home() {
        assert_eq!(development_test_home(), None);
    }
}
