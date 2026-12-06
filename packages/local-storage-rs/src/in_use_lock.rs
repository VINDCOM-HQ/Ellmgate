use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use anyhow::{Context, Result, bail};

use crate::{private_fs, unlock};

const IN_USE_SUFFIX: &str = ".in-use.lock";
const SETTING_ASIDE: &str =
    "this local data is being set aside by another Ellmgate process right now";

struct Held(File);

impl Drop for Held {
    fn drop(&mut self) {
        let _ = unlock(&self.0);
    }
}

#[derive(Clone)]
pub(crate) struct InUse {
    _held: Arc<Held>,
}

pub(crate) struct Claim {
    file: File,
}

pub(crate) fn in_use_path(parent: &Path, store: &str) -> PathBuf {
    parent.join(format!(".{store}{IN_USE_SUFFIX}"))
}

pub(crate) fn hold(path: &Path) -> Result<InUse> {
    let file = private_fs::open_lock_file(path)?;
    if !try_lock(&file, false)? {
        bail!(SETTING_ASIDE)
    }
    Ok(InUse {
        _held: Arc::new(Held(file)),
    })
}

pub(crate) fn claim(path: &Path) -> Result<Option<Claim>> {
    let file = private_fs::open_lock_file(path)?;
    Ok(try_lock(&file, true)?.then_some(Claim { file }))
}

impl Claim {
    pub(crate) fn release(self) -> Result<()> {
        unlock(&self.file)
    }
}

#[cfg(unix)]
fn try_lock(file: &File, exclusive: bool) -> Result<bool> {
    use std::os::fd::AsRawFd;
    let mode = if exclusive {
        libc::LOCK_EX
    } else {
        libc::LOCK_SH
    };
    if unsafe { libc::flock(file.as_raw_fd(), mode | libc::LOCK_NB) } == 0 {
        return Ok(true);
    }
    let error = std::io::Error::last_os_error();
    if error.raw_os_error() == Some(libc::EWOULDBLOCK) {
        return Ok(false);
    }
    Err(error).context("could not lock the local storage in-use marker")
}

#[cfg(target_os = "windows")]
fn try_lock(file: &File, exclusive: bool) -> Result<bool> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Foundation::ERROR_LOCK_VIOLATION;
    use windows_sys::Win32::Storage::FileSystem::{
        LOCKFILE_EXCLUSIVE_LOCK, LOCKFILE_FAIL_IMMEDIATELY, LockFileEx,
    };
    let flags = if exclusive {
        LOCKFILE_FAIL_IMMEDIATELY | LOCKFILE_EXCLUSIVE_LOCK
    } else {
        LOCKFILE_FAIL_IMMEDIATELY
    };
    let mut overlapped: windows_sys::Win32::System::IO::OVERLAPPED = unsafe { std::mem::zeroed() };
    if unsafe {
        LockFileEx(
            file.as_raw_handle(),
            flags,
            0,
            u32::MAX,
            u32::MAX,
            &mut overlapped,
        )
    } != 0
    {
        return Ok(true);
    }
    let error = std::io::Error::last_os_error();
    if error.raw_os_error() == i32::try_from(ERROR_LOCK_VIOLATION).ok() {
        return Ok(false);
    }
    Err(error).context("could not lock the local storage in-use marker")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let mut random = [0u8; 6];
        getrandom::getrandom(&mut random).expect("random");
        let base = std::env::temp_dir().join(format!(
            "ellmgate-in-use-{name}-{}-{}",
            std::process::id(),
            hex::encode(random)
        ));
        std::fs::create_dir_all(&base).expect("scratch");
        base
    }

    #[test]
    fn a_held_store_cannot_be_claimed_until_every_holder_is_gone() {
        let base = scratch("held");
        let path = in_use_path(&base, "config-trust");
        let first = hold(&path).expect("first holder");
        let second = hold(&path).expect("holders share the lock");
        assert!(claim(&path).expect("claim").is_none());
        drop(first);
        assert!(claim(&path).expect("claim").is_none());
        drop(second);
        let claimed = claim(&path).expect("claim").expect("nobody holds it");
        assert!(hold(&path).is_err());
        claimed.release().expect("release");
        drop(hold(&path).expect("held again"));
        let _ = std::fs::remove_dir_all(&base);
    }
}
