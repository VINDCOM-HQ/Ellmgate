use std::collections::BTreeMap;
use std::ffi::OsStr;
use std::path::{Component, Path};

use anyhow::{Result, bail};

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum PolicyValue {
    Text(String),
    Number(u32),
}

pub type PolicyValues = BTreeMap<String, PolicyValue>;

const MAX_VERIFY_BYTES: u64 = 64 * 1024;

pub fn read_protected_file(path: &Path, max_bytes: u64) -> Result<Option<Vec<u8>>> {
    match strict::read_protected_file_strict(path, max_bytes) {
        Err(ProtectedFileError::UntrustedFolder(_)) => Ok(None),
        result => result.map_err(ProtectedFileError::into_inner),
    }
}

fn absent(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_err_and(|error| error.kind() == std::io::ErrorKind::NotFound)
}

#[cfg(target_os = "macos")]
pub fn read_forced_preferences(
    application_id: &str,
    names: &[&str],
) -> Result<Option<PolicyValues>> {
    forced::read_forced(application_id, names)
}

#[cfg(target_os = "windows")]
pub fn program_data_dir() -> Result<std::path::PathBuf> {
    platform::program_data_dir()
}

#[cfg(target_os = "windows")]
pub fn local_app_data_dir() -> Result<std::path::PathBuf> {
    platform::local_app_data_dir()
}

#[cfg(target_os = "windows")]
pub fn profile_dir() -> Result<std::path::PathBuf> {
    platform::profile_dir()
}

#[cfg(any(target_os = "linux", test))]
fn is_identity_uid_map(text: &str) -> bool {
    let mut lines = text.lines().filter(|line| !line.trim().is_empty());
    let first = lines
        .next()
        .map(|line| line.split_whitespace().collect::<Vec<_>>());
    lines.next().is_none() && first.as_deref() == Some(&["0", "0", "4294967295"][..])
}

#[cfg(target_os = "linux")]
fn require_initial_user_namespace() -> Result<()> {
    let map = std::fs::read_to_string("/proc/self/uid_map")
        .map_err(|_| anyhow::anyhow!("the user namespace of this process could not be checked"))?;
    if !is_identity_uid_map(&map) {
        bail!("machine-scope documents are not trusted inside a user namespace");
    }
    Ok(())
}

#[cfg(target_os = "windows")]
pub fn read_protected_policy(subkey: &str, names: &[&str]) -> Result<Option<PolicyValues>> {
    platform::read_policy(subkey, names)
}

fn path_names(path: &Path) -> Result<Vec<&OsStr>> {
    if !path.is_absolute() {
        bail!("a machine-scope path must be absolute");
    }
    let mut names = Vec::new();
    for component in path.components() {
        match component {
            Component::Prefix(_) | Component::RootDir => {}
            Component::Normal(name) => names.push(name),
            Component::CurDir | Component::ParentDir => {
                bail!("a machine-scope path must not contain relative segments")
            }
        }
    }
    if names.is_empty() {
        bail!("a machine-scope path must name a file");
    }
    Ok(names)
}

fn bounded(bytes: Vec<u8>, max_bytes: u64) -> Result<Vec<u8>> {
    if u64::try_from(bytes.len()).map_or(true, |length| length > max_bytes) {
        bail!("a machine-scope file is too large");
    }
    Ok(bytes)
}

#[cfg(unix)]
mod platform {
    use std::ffi::{CString, OsStr};
    use std::fs::File;
    use std::io::Read;
    use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
    use std::os::unix::ffi::OsStrExt;
    use std::path::Path;

    use anyhow::{Context, Result, anyhow, bail};

    use super::bounded;

    #[cfg(target_os = "linux")]
    const DIR_ACCESS: libc::c_int = libc::O_PATH;
    #[cfg(not(target_os = "linux"))]
    const DIR_ACCESS: libc::c_int = libc::O_RDONLY;
    pub(super) const DIR_FLAGS: libc::c_int =
        DIR_ACCESS | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC;
    const FILE_FLAGS: libc::c_int =
        libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC;

    #[derive(Clone, Copy, Debug)]
    pub(super) struct Entry {
        pub(super) uid: libc::uid_t,
        pub(super) mode: libc::mode_t,
    }

    pub(super) fn check_entry(entry: &Entry, directory: bool) -> Result<()> {
        let kind = entry.mode & libc::S_IFMT;
        let expected = if directory {
            libc::S_IFDIR
        } else {
            libc::S_IFREG
        };
        if kind != expected {
            bail!("a machine-scope path has an unexpected file type");
        }
        if entry.uid != 0 {
            bail!("a machine-scope path is not owned by root");
        }
        if entry.mode & 0o022 != 0 {
            bail!("a machine-scope path is writable by group or other users");
        }
        Ok(())
    }

    pub(super) fn c_string(value: &OsStr) -> Result<CString> {
        CString::new(value.as_bytes()).map_err(|_| anyhow!("invalid machine-scope path"))
    }

    pub(super) fn opened(result: libc::c_int) -> Result<Option<OwnedFd>> {
        if result >= 0 {
            return Ok(Some(unsafe { OwnedFd::from_raw_fd(result) }));
        }
        let error = std::io::Error::last_os_error();
        match error.raw_os_error() {
            Some(libc::ENOENT) => Ok(None),
            Some(libc::ELOOP) => bail!("refusing a symlink on a machine-scope path"),
            Some(libc::ENOTDIR) => bail!("a machine-scope path has an unexpected file type"),
            _ => Err(error).context("could not open a machine-scope path"),
        }
    }

    pub(super) fn inspect(fd: &OwnedFd, directory: bool) -> Result<u64> {
        let mut stat: libc::stat = unsafe { std::mem::zeroed() };
        if unsafe { libc::fstat(fd.as_raw_fd(), &mut stat) } != 0 {
            return Err(std::io::Error::last_os_error())
                .context("could not inspect a machine-scope path");
        }
        check_entry(
            &Entry {
                uid: stat.st_uid,
                mode: stat.st_mode,
            },
            directory,
        )?;
        #[cfg(target_os = "macos")]
        super::extended_acl::reject_writable_entries(fd)?;
        Ok(u64::try_from(stat.st_size).unwrap_or(u64::MAX))
    }

    pub(super) fn read(_: &Path, names: &[&OsStr], max_bytes: u64) -> Result<Option<Vec<u8>>> {
        #[cfg(target_os = "linux")]
        super::require_initial_user_namespace()?;
        let root = c_string(OsStr::new("/"))?;
        let Some(mut dir) = opened(unsafe { libc::open(root.as_ptr(), DIR_FLAGS) })? else {
            bail!("the filesystem root could not be opened");
        };
        inspect(&dir, true)?;
        let Some((file_name, parents)) = names.split_last() else {
            bail!("a machine-scope path must name a file");
        };
        for name in parents {
            let child = c_string(name)?;
            let Some(next) =
                opened(unsafe { libc::openat(dir.as_raw_fd(), child.as_ptr(), DIR_FLAGS) })?
            else {
                return Ok(None);
            };
            inspect(&next, true)?;
            dir = next;
        }
        let child = c_string(file_name)?;
        let Some(fd) =
            opened(unsafe { libc::openat(dir.as_raw_fd(), child.as_ptr(), FILE_FLAGS) })?
        else {
            return Ok(None);
        };
        let size = inspect(&fd, false)?;
        if size > max_bytes {
            bail!("a machine-scope file is too large");
        }
        let mut bytes = Vec::new();
        File::from(fd)
            .take(max_bytes.saturating_add(1))
            .read_to_end(&mut bytes)
            .context("could not read a machine-scope file")?;
        bounded(bytes, max_bytes).map(Some)
    }
}

#[cfg(target_os = "windows")]
#[path = "machine_trust_windows.rs"]
mod platform;

#[path = "machine_trust_admin.rs"]
mod admin;

#[path = "machine_trust_strict.rs"]
mod strict;

pub use strict::{ProtectedFileError, read_protected_file_strict};

#[path = "machine_trust_executable.rs"]
mod executable;

#[path = "machine_trust_user_file.rs"]
mod user_file;

pub use user_file::take_private_user_file;

pub use executable::verify_protected_executable;

pub use admin::{
    TakenToken, TokenFileError, is_elevated, read_private_user_file, remove_protected_file,
    take_token_file, write_protected_file,
};

#[cfg(target_os = "windows")]
pub use admin::create_administrators_only_file;

#[cfg(target_os = "macos")]
#[path = "machine_trust_macos.rs"]
mod forced;

#[cfg(target_os = "macos")]
#[path = "machine_trust_macos_acl.rs"]
mod extended_acl;

#[cfg(not(any(unix, target_os = "windows")))]
mod platform {
    use std::ffi::OsStr;
    use std::path::Path;

    use anyhow::{Result, bail};

    pub(super) fn read(_: &Path, _: &[&OsStr], _: u64) -> Result<Option<Vec<u8>>> {
        bail!("machine-scope trust checks are unavailable on this operating system")
    }
}

#[cfg(test)]
#[path = "machine_trust_tests.rs"]
mod tests;
