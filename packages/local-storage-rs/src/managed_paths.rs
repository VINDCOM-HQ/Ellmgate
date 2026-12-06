use std::path::{Path, PathBuf};

use anyhow::Result;

pub const MANAGED_DIR_NAME: &str = "ellmgate";
pub const WINDOWS_USER_DIR_NAME: &str = "Ellmgate";
const MAX_MACHINE_FILE_BYTES: u64 = 1024 * 1024;

pub fn macos_machine_dir() -> PathBuf {
    PathBuf::from("/Library/Application Support").join(MANAGED_DIR_NAME)
}

pub fn linux_machine_dir() -> PathBuf {
    PathBuf::from("/etc").join(MANAGED_DIR_NAME)
}

pub fn windows_machine_dir(program_data: &Path) -> PathBuf {
    program_data.join(MANAGED_DIR_NAME)
}

pub fn macos_user_dir(home: &Path) -> PathBuf {
    home.join("Library")
        .join("Application Support")
        .join(MANAGED_DIR_NAME)
}

pub fn linux_user_dir(home: &Path) -> PathBuf {
    home.join(".local").join("share").join(MANAGED_DIR_NAME)
}

pub fn windows_user_dir(local_app_data: &Path) -> PathBuf {
    local_app_data.join(WINDOWS_USER_DIR_NAME)
}

#[cfg(target_os = "windows")]
pub fn local_app_data() -> Result<PathBuf> {
    crate::machine_trust::local_app_data_dir()
}

#[cfg(target_os = "macos")]
pub fn machine_dir() -> Result<PathBuf> {
    Ok(macos_machine_dir())
}

#[cfg(all(unix, not(target_os = "macos")))]
pub fn machine_dir() -> Result<PathBuf> {
    Ok(linux_machine_dir())
}

#[cfg(target_os = "windows")]
pub fn machine_dir() -> Result<PathBuf> {
    Ok(windows_machine_dir(
        &crate::machine_trust::program_data_dir()?,
    ))
}

#[cfg(not(any(unix, target_os = "windows")))]
pub fn machine_dir() -> Result<PathBuf> {
    anyhow::bail!("no machine folder is defined for this operating system")
}

#[cfg(unix)]
pub fn account_home() -> Result<PathBuf> {
    crate::account_home::account_home_dir()
}

#[cfg(target_os = "windows")]
pub fn account_home() -> Result<PathBuf> {
    crate::machine_trust::profile_dir()
}

#[cfg(not(any(unix, target_os = "windows")))]
pub fn account_home() -> Result<PathBuf> {
    anyhow::bail!("no account home is defined for this operating system")
}

#[cfg(target_os = "macos")]
pub fn user_dir() -> Result<PathBuf> {
    Ok(macos_user_dir(&account_home()?))
}

#[cfg(all(unix, not(target_os = "macos")))]
pub fn user_dir() -> Result<PathBuf> {
    Ok(linux_user_dir(&account_home()?))
}

#[cfg(target_os = "windows")]
pub fn user_dir() -> Result<PathBuf> {
    Ok(windows_user_dir(
        &crate::machine_trust::local_app_data_dir()?
    ))
}

#[cfg(not(any(unix, target_os = "windows")))]
pub fn user_dir() -> Result<PathBuf> {
    anyhow::bail!("no per-user folder is defined for this operating system")
}

pub fn user_data_dir() -> Result<PathBuf> {
    user_dir()
}

pub fn read_admin_file(machine_dir: &Path, name: &str) -> Result<Option<Vec<u8>>> {
    crate::machine_trust::read_protected_file(&machine_dir.join(name), MAX_MACHINE_FILE_BYTES)
}

pub fn read_admin_file_strict(
    machine_dir: &Path,
    name: &str,
) -> std::result::Result<Option<Vec<u8>>, crate::machine_trust::ProtectedFileError> {
    crate::machine_trust::read_protected_file_strict(
        &machine_dir.join(name),
        MAX_MACHINE_FILE_BYTES,
    )
}

#[cfg(test)]
#[path = "managed_paths_tests.rs"]
mod tests;
