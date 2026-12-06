use std::ffi::OsStr;
use std::path::Path;

use anyhow::{Result, bail};

const NOT_FOUND: &str = "the executable was not found";

pub fn verify_protected_executable(path: &Path) -> Result<()> {
    let names = super::path_names(path)?;
    #[cfg(target_os = "windows")]
    super::platform::require_local_fixed_volume(path)?;
    walk(path, &names)
}

#[cfg(unix)]
#[derive(Clone, Copy, Debug)]
struct Node {
    uid: libc::uid_t,
    mode: libc::mode_t,
}

#[cfg(unix)]
fn check_folder(node: &Node) -> Result<()> {
    if node.mode & libc::S_IFMT != libc::S_IFDIR {
        bail!("a folder on the executable path has an unexpected file type");
    }
    if node.uid != 0 {
        bail!("a folder on the executable path is not owned by root");
    }
    if node.mode & 0o022 != 0 {
        bail!("a folder on the executable path is writable by group or other users");
    }
    Ok(())
}

#[cfg(unix)]
fn check_file(node: &Node) -> Result<()> {
    if node.mode & libc::S_IFMT != libc::S_IFREG {
        bail!("the executable is not a regular file");
    }
    if node.uid != 0 {
        bail!("the executable is not owned by root");
    }
    if node.mode & 0o022 != 0 {
        bail!("the executable is writable by group or other users");
    }
    if node.mode & 0o111 == 0 {
        bail!("the executable is not marked executable");
    }
    Ok(())
}

#[cfg(unix)]
fn inspect(fd: &std::os::fd::OwnedFd, check: fn(&Node) -> Result<()>) -> Result<()> {
    use std::os::fd::AsRawFd;

    let mut stat: libc::stat = unsafe { std::mem::zeroed() };
    if unsafe { libc::fstat(fd.as_raw_fd(), &mut stat) } != 0 {
        bail!("could not inspect the executable path");
    }
    check(&Node {
        uid: stat.st_uid,
        mode: stat.st_mode,
    })?;
    #[cfg(target_os = "macos")]
    super::extended_acl::reject_writable_entries(fd)?;
    Ok(())
}

#[cfg(unix)]
fn walk(_: &Path, names: &[&OsStr]) -> Result<()> {
    use std::os::fd::AsRawFd;

    use super::platform::{DIR_FLAGS, c_string, opened};

    const FILE_FLAGS: libc::c_int =
        libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC;

    #[cfg(target_os = "linux")]
    super::require_initial_user_namespace()?;
    let Some((file_name, parents)) = names.split_last() else {
        bail!("an executable path must name a file");
    };
    let root = c_string(OsStr::new("/"))?;
    let Some(mut dir) = opened(unsafe { libc::open(root.as_ptr(), DIR_FLAGS) })? else {
        bail!("the filesystem root could not be opened");
    };
    inspect(&dir, check_folder)?;
    for name in parents {
        let child = c_string(name)?;
        let Some(next) =
            opened(unsafe { libc::openat(dir.as_raw_fd(), child.as_ptr(), DIR_FLAGS) })?
        else {
            bail!(NOT_FOUND);
        };
        inspect(&next, check_folder)?;
        dir = next;
    }
    let child = c_string(file_name)?;
    let Some(file) = opened(unsafe { libc::openat(dir.as_raw_fd(), child.as_ptr(), FILE_FLAGS) })?
    else {
        bail!(NOT_FOUND);
    };
    inspect(&file, check_file)
}

#[cfg(target_os = "windows")]
fn walk(path: &Path, names: &[&OsStr]) -> Result<()> {
    use super::platform::{Scope, open_checked, volume_root};

    let Some((file_name, parents)) = names.split_last() else {
        bail!("an executable path must name a file");
    };
    let mut current = volume_root(path)?;
    let mut held = Vec::with_capacity(names.len());
    let root_scope = if parents.is_empty() {
        Scope::Parent
    } else {
        Scope::Ancestor
    };
    let Some(root) = open_checked(&current, true, root_scope)? else {
        bail!("the volume root could not be opened");
    };
    held.push(root);
    for (index, name) in parents.iter().enumerate() {
        current.push(name);
        let scope = if index + 1 == parents.len() {
            Scope::Parent
        } else {
            Scope::Ancestor
        };
        let Some(dir) = open_checked(&current, true, scope)? else {
            bail!(NOT_FOUND);
        };
        held.push(dir);
    }
    current.push(file_name);
    let Some(file) = open_checked(&current, false, Scope::File)? else {
        bail!(NOT_FOUND);
    };
    drop(file);
    drop(held);
    Ok(())
}

#[cfg(not(any(unix, target_os = "windows")))]
fn walk(_: &Path, _: &[&OsStr]) -> Result<()> {
    bail!("executable trust checks are unavailable on this operating system")
}

#[cfg(test)]
#[path = "machine_trust_executable_tests.rs"]
mod tests;
