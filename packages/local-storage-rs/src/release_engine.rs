use std::path::{Path, PathBuf};

use anyhow::Result;

pub const ENGINE_BINARY: &str = if cfg!(windows) {
    "ellmgate-engine.exe"
} else {
    "ellmgate-engine"
};

const MACOS_ENGINE_NAME: &str = "ellmgate-engine";

pub fn macos_package_engine() -> PathBuf {
    Path::new(ellmgate_keychain_helper_client::MACOS_PACKAGE_INSTALL_DIR).join(MACOS_ENGINE_NAME)
}

fn engine_location_for(macos: bool, client_executable: &Path) -> Option<PathBuf> {
    if macos {
        return Some(macos_package_engine());
    }
    client_executable
        .parent()
        .filter(|dir| !dir.as_os_str().is_empty())
        .map(|dir| dir.join(ENGINE_BINARY))
}

pub fn release_engine_location(client_executable: &Path) -> Option<PathBuf> {
    engine_location_for(cfg!(target_os = "macos"), client_executable)
}

pub fn verified_release_engine(client_executable: &Path) -> Result<PathBuf> {
    let engine = release_engine_location(client_executable)
        .ok_or_else(|| anyhow::anyhow!("the Ellmgate engine location could not be determined"))?;
    crate::release_executable::verify_release_executable(&engine)?;
    Ok(engine)
}

pub fn current_client_executable() -> Result<PathBuf> {
    let exe = ellmgate_process_self::image_path()
        .map_err(|_| anyhow::anyhow!("the Ellmgate client could not locate itself"))?;
    #[cfg(unix)]
    let exe = std::fs::canonicalize(&exe).unwrap_or(exe);
    Ok(exe)
}

#[cfg(test)]
#[path = "release_engine_tests.rs"]
mod tests;
