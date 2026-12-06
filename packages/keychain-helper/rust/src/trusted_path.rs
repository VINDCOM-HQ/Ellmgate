use std::ffi::{CString, OsStr};
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::os::unix::ffi::OsStrExt;
use std::path::{Component, Path};

use crate::FileIdentity;
use crate::trust::TrustFailure;

const DIR_FLAGS: libc::c_int =
    libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC;
const FILE_FLAGS: libc::c_int =
    libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC;
const ROOT_UID: libc::uid_t = 0;

fn component_names(path: &Path) -> Result<Vec<&OsStr>, TrustFailure> {
    if !path.is_absolute() {
        return Err(TrustFailure::NotRegularFile);
    }
    path.components()
        .filter_map(|component| match component {
            Component::RootDir => None,
            Component::Normal(name) => Some(Ok(name)),
            _ => Some(Err(TrustFailure::NotRegularFile)),
        })
        .collect()
}

fn c_string(value: &OsStr) -> Result<CString, TrustFailure> {
    CString::new(value.as_bytes()).map_err(|_| TrustFailure::NotRegularFile)
}

fn opened(result: libc::c_int) -> Result<OwnedFd, TrustFailure> {
    if result >= 0 {
        return Ok(unsafe { OwnedFd::from_raw_fd(result) });
    }
    match std::io::Error::last_os_error().raw_os_error() {
        Some(libc::ENOENT) => Err(TrustFailure::Unreadable),
        Some(libc::ELOOP) | Some(libc::ENOTDIR) => Err(TrustFailure::NotRegularFile),
        _ => Err(TrustFailure::Unreadable),
    }
}

fn open_root() -> Result<OwnedFd, TrustFailure> {
    let root = c_string(OsStr::new("/"))?;
    opened(unsafe { libc::open(root.as_ptr(), DIR_FLAGS) })
}

fn open_child(dir: &OwnedFd, name: &OsStr, flags: libc::c_int) -> Result<OwnedFd, TrustFailure> {
    let child = c_string(name)?;
    opened(unsafe { libc::openat(dir.as_raw_fd(), child.as_ptr(), flags) })
}

fn fstat(fd: &OwnedFd) -> Result<libc::stat, TrustFailure> {
    let mut stat: libc::stat = unsafe { std::mem::zeroed() };
    if unsafe { libc::fstat(fd.as_raw_fd(), &mut stat) } != 0 {
        return Err(TrustFailure::Unreadable);
    }
    Ok(stat)
}

#[cfg(target_os = "macos")]
fn reject_writable_acl(fd: &OwnedFd) -> Result<(), TrustFailure> {
    match crate::macos_acl::has_writable_entries(fd.as_raw_fd()) {
        Ok(false) => Ok(()),
        Ok(true) => Err(TrustFailure::GroupOrWorldWritable),
        Err(_) => Err(TrustFailure::Unreadable),
    }
}

#[cfg(not(target_os = "macos"))]
fn reject_writable_acl(_fd: &OwnedFd) -> Result<(), TrustFailure> {
    Ok(())
}

fn check_directory(fd: &OwnedFd, trusted_owner_uid: u32) -> Result<(), TrustFailure> {
    let stat = fstat(fd)?;
    if stat.st_mode & libc::S_IFMT != libc::S_IFDIR {
        return Err(TrustFailure::NotRegularFile);
    }
    if stat.st_uid != ROOT_UID && stat.st_uid != trusted_owner_uid {
        return Err(TrustFailure::ForeignOwner);
    }
    if stat.st_mode & 0o022 != 0 {
        return Err(TrustFailure::GroupOrWorldWritable);
    }
    reject_writable_acl(fd)
}

fn check_executable(fd: &OwnedFd, trusted_owner_uid: u32) -> Result<libc::stat, TrustFailure> {
    let stat = fstat(fd)?;
    if stat.st_mode & libc::S_IFMT != libc::S_IFREG {
        return Err(TrustFailure::NotRegularFile);
    }
    if stat.st_mode & 0o111 == 0 {
        return Err(TrustFailure::NotExecutable);
    }
    if stat.st_mode & 0o022 != 0 {
        return Err(TrustFailure::GroupOrWorldWritable);
    }
    if stat.st_uid != trusted_owner_uid {
        return Err(TrustFailure::ForeignOwner);
    }
    reject_writable_acl(fd)?;
    Ok(stat)
}

fn widen(value: impl Into<i128>) -> i128 {
    value.into()
}

fn nanos(seconds: i128, nanoseconds: i128) -> u128 {
    u128::try_from(seconds)
        .unwrap_or_default()
        .saturating_mul(1_000_000_000)
        .saturating_add(u128::try_from(nanoseconds).unwrap_or_default())
}

fn identity(stat: &libc::stat) -> FileIdentity {
    FileIdentity {
        device: u64::try_from(widen(stat.st_dev)).unwrap_or_default(),
        inode: u64::try_from(widen(stat.st_ino)).unwrap_or_default(),
        len: u64::try_from(widen(stat.st_size)).unwrap_or(u64::MAX),
        modified: nanos(widen(stat.st_mtime), widen(stat.st_mtime_nsec)),
        changed: i64::try_from(widen(stat.st_ctime)).unwrap_or_default(),
        changed_nanos: i64::try_from(widen(stat.st_ctime_nsec)).unwrap_or_default(),
    }
}

pub(crate) fn verify_executable(
    path: &Path,
    trusted_owner_uid: u32,
) -> Result<FileIdentity, TrustFailure> {
    let names = component_names(path)?;
    let Some((file_name, parents)) = names.split_last() else {
        return Err(TrustFailure::NotRegularFile);
    };
    let mut dir = open_root()?;
    check_directory(&dir, trusted_owner_uid)?;
    for name in parents {
        let next = open_child(&dir, name, DIR_FLAGS)?;
        check_directory(&next, trusted_owner_uid)?;
        dir = next;
    }
    let file = open_child(&dir, file_name, FILE_FLAGS)?;
    let stat = check_executable(&file, trusted_owner_uid)?;
    Ok(identity(&stat))
}
