#![cfg(unix)]

use std::ffi::{CStr, OsString};
use std::io;
use std::os::fd::{AsRawFd, BorrowedFd, FromRawFd, OwnedFd, RawFd};

const DIRECTORY_FLAGS: libc::c_int =
    libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC;
const FILE_FLAGS: libc::c_int =
    libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_NOCTTY | libc::O_CLOEXEC;
const PRIVATE_DIRECTORY_MODE: libc::mode_t = 0o700;

pub fn real_uid() -> u32 {
    unsafe { libc::getuid() }
}

pub fn real_gid() -> u32 {
    unsafe { libc::getgid() }
}

pub fn effective_uid() -> u32 {
    unsafe { libc::geteuid() }
}

pub fn open_filesystem_root() -> io::Result<OwnedFd> {
    let fd = unsafe { libc::open(c"/".as_ptr(), DIRECTORY_FLAGS) };
    owned(fd)
}

pub fn open_directory_at(parent: BorrowedFd<'_>, name: &CStr) -> io::Result<OwnedFd> {
    let fd = unsafe { libc::openat(parent.as_raw_fd(), name.as_ptr(), DIRECTORY_FLAGS) };
    owned(fd)
}

pub fn open_file_at(parent: BorrowedFd<'_>, name: &CStr) -> io::Result<OwnedFd> {
    let fd = unsafe { libc::openat(parent.as_raw_fd(), name.as_ptr(), FILE_FLAGS) };
    owned(fd)
}

pub fn make_private_directory_at(parent: BorrowedFd<'_>, name: &CStr) -> io::Result<()> {
    let status =
        unsafe { libc::mkdirat(parent.as_raw_fd(), name.as_ptr(), PRIVATE_DIRECTORY_MODE) };
    checked(status)
}

pub fn remove_directory_at(parent: BorrowedFd<'_>, name: &CStr) -> io::Result<()> {
    let status = unsafe { libc::unlinkat(parent.as_raw_fd(), name.as_ptr(), libc::AT_REMOVEDIR) };
    checked(status)
}

pub fn become_real_user(uid: u32) -> io::Result<()> {
    let status = unsafe { libc::setuid(uid) };
    checked(status)?;
    if real_uid() != uid || effective_uid() != uid {
        return Err(io::Error::other("the user id did not change"));
    }
    Ok(())
}

pub fn is_link_or_not_directory(error: &io::Error) -> bool {
    matches!(error.raw_os_error(), Some(libc::ELOOP | libc::ENOTDIR))
}

pub fn clear_environment() {
    let names: Vec<OsString> = std::env::vars_os()
        .map(|(name, _)| name)
        .filter(removable)
        .collect();
    for name in names {
        unsafe { std::env::remove_var(&name) };
    }
}

fn removable(name: &OsString) -> bool {
    let bytes = name.as_encoded_bytes();
    !bytes.is_empty() && !bytes.contains(&b'=') && !bytes.contains(&0)
}

fn owned(fd: RawFd) -> io::Result<OwnedFd> {
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(unsafe { OwnedFd::from_raw_fd(fd) })
}

fn checked(status: libc::c_int) -> io::Result<()> {
    if status != 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}
