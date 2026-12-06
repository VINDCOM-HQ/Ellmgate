use std::path::Path;

use anyhow::{Result, bail};
use zeroize::Zeroizing;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct UserFileFacts {
    pub(crate) folder_owned: bool,
    pub(crate) folder_private: bool,
    pub(crate) regular: bool,
    pub(crate) single_link: bool,
    pub(crate) owned: bool,
    pub(crate) private: bool,
    pub(crate) size: u64,
}

pub(crate) fn evaluate_user_file(facts: &UserFileFacts, max_bytes: u64) -> Result<()> {
    if !facts.folder_owned {
        bail!("the folder holding the file is not owned by you");
    }
    if !facts.folder_private {
        bail!("the folder holding the file can be reached by other accounts");
    }
    if !facts.regular {
        bail!("the file is not a regular file");
    }
    if !facts.single_link {
        bail!("the file has more than one name");
    }
    if !facts.owned {
        bail!("the file is not owned by you");
    }
    if !facts.private {
        bail!("the file can be reached by other accounts");
    }
    if facts.size > max_bytes {
        bail!("the file is too large");
    }
    Ok(())
}

pub fn take_private_user_file(path: &Path, max_bytes: u64) -> Result<Zeroizing<Vec<u8>>> {
    if !path.is_absolute() {
        bail!("the file path must be absolute");
    }
    let (Some(folder), Some(name)) = (path.parent(), path.file_name()) else {
        bail!("the file path must name a file in a folder");
    };
    if folder.as_os_str().is_empty() {
        bail!("the file path must name a file in a folder");
    }
    platform::take(folder, name, max_bytes)
}

fn read_bounded(mut reader: impl std::io::Read, max_bytes: u64) -> Result<Zeroizing<Vec<u8>>> {
    use std::io::Read;

    let mut bytes = Zeroizing::new(Vec::new());
    reader
        .by_ref()
        .take(max_bytes.saturating_add(1))
        .read_to_end(&mut bytes)
        .map_err(|_| anyhow::anyhow!("the file could not be read"))?;
    if u64::try_from(bytes.len()).map_or(true, |length| length > max_bytes) {
        bail!("the file is too large");
    }
    Ok(bytes)
}

#[cfg(unix)]
mod platform {
    use std::ffi::OsStr;
    use std::os::fd::{AsRawFd, OwnedFd};
    use std::os::unix::ffi::OsStrExt;
    use std::path::Path;

    use anyhow::{Result, bail};
    use zeroize::Zeroizing;

    use super::super::platform::{DIR_FLAGS, c_string, opened};
    use super::{UserFileFacts, evaluate_user_file, read_bounded};

    const FILE_FLAGS: libc::c_int =
        libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC;

    fn fstat(fd: &OwnedFd) -> Result<libc::stat> {
        let mut stat: libc::stat = unsafe { std::mem::zeroed() };
        if unsafe { libc::fstat(fd.as_raw_fd(), &mut stat) } != 0 {
            bail!("the file could not be inspected");
        }
        Ok(stat)
    }

    pub(super) fn take(folder: &Path, name: &OsStr, max_bytes: u64) -> Result<Zeroizing<Vec<u8>>> {
        let folder_name = c_string(folder.as_os_str())?;
        let Some(dir) = opened(unsafe { libc::open(folder_name.as_ptr(), DIR_FLAGS) })? else {
            bail!("the folder holding the file does not exist");
        };
        let child = c_string(OsStr::from_bytes(name.as_bytes()))?;
        let Some(file) =
            opened(unsafe { libc::openat(dir.as_raw_fd(), child.as_ptr(), FILE_FLAGS) })?
        else {
            bail!("the file does not exist");
        };
        let user = unsafe { libc::geteuid() };
        let folder_stat = fstat(&dir)?;
        let file_stat = fstat(&file)?;
        let facts = UserFileFacts {
            folder_owned: folder_stat.st_uid == user,
            folder_private: folder_stat.st_mode & 0o077 == 0,
            regular: file_stat.st_mode & libc::S_IFMT == libc::S_IFREG,
            single_link: file_stat.st_nlink == 1,
            owned: file_stat.st_uid == user,
            private: file_stat.st_mode & 0o077 == 0,
            size: u64::try_from(file_stat.st_size).unwrap_or(u64::MAX),
        };
        evaluate_user_file(&facts, max_bytes)?;
        let bytes = read_bounded(std::fs::File::from(file), max_bytes)?;
        if unsafe { libc::unlinkat(dir.as_raw_fd(), child.as_ptr(), 0) } != 0 {
            bail!("the file could not be deleted after reading");
        }
        Ok(bytes)
    }
}

#[cfg(target_os = "windows")]
mod platform {
    use std::ffi::OsStr;
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    use std::os::windows::io::AsRawHandle;
    use std::path::Path;

    use anyhow::{Context, Result, bail};
    use windows_sys::Win32::Security::Authorization::SE_FILE_OBJECT;
    use zeroize::Zeroizing;

    use super::super::platform::{Ace, AceKind, open, reject_reparse_point, security_of};
    use super::{UserFileFacts, evaluate_user_file, read_bounded};

    const SYSTEM: &str = "S-1-5-18";
    const ADMINISTRATORS: &str = "S-1-5-32-544";

    fn private_to(aces: Option<&[Ace]>, user: &str) -> bool {
        let Some(aces) = aces else {
            return false;
        };
        aces.iter()
            .filter(|ace| !ace.inherit_only)
            .all(|ace| match ace.kind {
                AceKind::Deny => true,
                AceKind::Allow => ace.sid == user || ace.sid == SYSTEM || ace.sid == ADMINISTRATORS,
                AceKind::Other => false,
            })
    }

    fn owned_by(owner: &str, user: &str) -> bool {
        owner == user || owner == ADMINISTRATORS
    }

    pub(super) fn take(folder: &Path, name: &OsStr, max_bytes: u64) -> Result<Zeroizing<Vec<u8>>> {
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES, FILE_READ_DATA, FILE_SHARE_READ,
            READ_CONTROL,
        };

        let Some(dir) = open(folder, true)? else {
            bail!("the folder holding the file does not exist");
        };
        reject_reparse_point(&dir, true)?;
        let target = folder.join(name);
        let file = std::fs::OpenOptions::new()
            .access_mode(READ_CONTROL | FILE_READ_ATTRIBUTES | FILE_READ_DATA)
            .share_mode(FILE_SHARE_READ)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(&target)
            .context("the file could not be opened")?;
        reject_reparse_point(&file, false)?;
        let user = crate::windows_acl::current_user_sid()?;
        let folder_security = security_of(dir.as_raw_handle(), SE_FILE_OBJECT)?;
        let file_security = security_of(file.as_raw_handle(), SE_FILE_OBJECT)?;
        let metadata = file.metadata().context("the file could not be inspected")?;
        let facts = UserFileFacts {
            folder_owned: owned_by(&folder_security.owner, &user),
            folder_private: private_to(folder_security.aces.as_deref(), &user),
            regular: metadata.is_file(),
            single_link: true,
            owned: owned_by(&file_security.owner, &user),
            private: private_to(file_security.aces.as_deref(), &user),
            size: metadata.file_size(),
        };
        evaluate_user_file(&facts, max_bytes)?;
        let bytes = read_bounded(&file, max_bytes)?;
        drop(file);
        std::fs::remove_file(&target).context("the file could not be deleted after reading")?;
        drop(dir);
        Ok(bytes)
    }
}

#[cfg(not(any(unix, target_os = "windows")))]
mod platform {
    use std::ffi::OsStr;
    use std::path::Path;

    use anyhow::{Result, bail};
    use zeroize::Zeroizing;

    pub(super) fn take(_: &Path, _: &OsStr, _: u64) -> Result<Zeroizing<Vec<u8>>> {
        bail!("private user files are unavailable on this operating system")
    }
}

#[cfg(test)]
#[path = "machine_trust_user_file_tests.rs"]
mod tests;
