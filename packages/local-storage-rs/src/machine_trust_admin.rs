use std::path::Path;

use anyhow::{Result, bail};
use zeroize::Zeroizing;

pub struct TakenToken(Zeroizing<Vec<u8>>);

impl TakenToken {
    pub fn bytes(&self) -> &[u8] {
        &self.0
    }

    #[cfg(any(test, feature = "test-support"))]
    pub fn from_bytes(bytes: Vec<u8>) -> Self {
        Self(Zeroizing::new(bytes))
    }
}

impl std::fmt::Debug for TakenToken {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("TakenToken(..)")
    }
}

#[derive(Debug)]
pub enum TokenFileError {
    NotOpened(String),
    Rejected(String),
    NotDeleted(String),
}

impl std::fmt::Display for TokenFileError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NotOpened(reason) => write!(f, "the token file could not be opened: {reason}"),
            Self::Rejected(reason) => write!(f, "the token file was rejected: {reason}"),
            Self::NotDeleted(reason) => write!(f, "the token file could not be deleted: {reason}"),
        }
    }
}

impl std::error::Error for TokenFileError {}

fn checked_size(size: u64, max_bytes: u64) -> Result<()> {
    if size > max_bytes {
        bail!("the file is too large");
    }
    Ok(())
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct TokenFacts {
    pub(crate) regular: bool,
    pub(crate) single_link: bool,
    pub(crate) owner_trusted: bool,
    pub(crate) access_private: bool,
    pub(crate) size: u64,
}

#[cfg(any(unix, test))]
pub(crate) fn unix_token_access_private<Mode: Into<u32>>(
    file_mode: Mode,
    directory_mode: Mode,
) -> bool {
    let permissions = file_mode.into() & 0o7777;
    (permissions == 0o400 || permissions == 0o600) && directory_mode.into() & 0o022 == 0
}

pub(crate) fn evaluate_token(facts: &TokenFacts, max_bytes: u64) -> Result<()> {
    if !facts.regular {
        bail!("the token file is not a regular file");
    }
    if !facts.single_link {
        bail!("the token file has more than one name");
    }
    if !facts.owner_trusted {
        bail!("the token file is not owned by an administrator account");
    }
    if !facts.access_private {
        bail!("the token file can be reached by accounts other than administrators");
    }
    checked_size(facts.size, max_bytes)
}

fn finish_take(
    inspected: Result<()>,
    read: impl FnOnce() -> Result<Zeroizing<Vec<u8>>>,
    delete: impl FnOnce() -> Result<()>,
) -> std::result::Result<TakenToken, TokenFileError> {
    if let Err(error) = inspected {
        return Err(TokenFileError::Rejected(format!("{error:#}")));
    }
    let bytes = read();
    match (bytes, delete()) {
        (_, Err(error)) => Err(TokenFileError::NotDeleted(format!("{error:#}"))),
        (Err(error), Ok(())) => Err(TokenFileError::Rejected(format!("{error:#}"))),
        (Ok(bytes), Ok(())) => Ok(TakenToken(bytes)),
    }
}

pub fn take_token_file(
    path: &Path,
    max_bytes: u64,
) -> std::result::Result<TakenToken, TokenFileError> {
    if !path.is_absolute() {
        return Err(TokenFileError::NotOpened(String::from(
            "the path must be absolute",
        )));
    }
    platform::take_token_file(path, max_bytes)
}

pub fn read_private_user_file(path: &Path, max_bytes: u64) -> Result<Zeroizing<Vec<u8>>> {
    if !path.is_absolute() {
        bail!("the path must be absolute");
    }
    platform::read_private_user_file(path, max_bytes)
}

pub fn write_protected_file(path: &Path, bytes: &[u8]) -> Result<()> {
    let names = super::path_names(path)?;
    platform::write_protected_file(path, &names, bytes)?;
    match super::read_protected_file(path, super::MAX_VERIFY_BYTES) {
        Ok(Some(written)) if written == bytes => Ok(()),
        Ok(_) => bail!("the machine-scope file did not read back as written"),
        Err(error) => Err(error.context("the written machine-scope file failed the trust checks")),
    }
}

pub fn remove_protected_file(path: &Path) -> Result<bool> {
    let names = super::path_names(path)?;
    platform::remove_protected_file(path, &names)
}

pub fn is_elevated() -> Result<bool> {
    platform::is_elevated()
}

#[cfg(target_os = "windows")]
pub fn create_administrators_only_file(path: &Path) -> Result<std::fs::File> {
    crate::windows_acl::create_administrators_only_file(path)
}

#[cfg(target_os = "windows")]
mod platform {
    use std::ffi::OsStr;
    use std::fs::File;
    use std::io::{Read, Write};
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::AsRawHandle;
    use std::path::{Path, PathBuf};
    use std::ptr::null_mut;

    use anyhow::{Context, Result, bail};
    use windows_sys::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND};
    use windows_sys::Win32::Security::Authorization::SE_FILE_OBJECT;
    use windows_sys::Win32::Security::{
        GetTokenInformation, TOKEN_ELEVATION, TOKEN_QUERY, TokenElevation,
    };
    use windows_sys::Win32::Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, DELETE, FILE_DISPOSITION_INFO, FILE_FLAG_OPEN_REPARSE_POINT,
        FILE_GENERIC_WRITE, FILE_READ_ATTRIBUTES, FILE_READ_DATA, FileDispositionInfo,
        GetFileInformationByHandle, READ_CONTROL, SetFileInformationByHandle,
    };
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
    use zeroize::Zeroizing;

    use super::super::platform::{
        AceKind, Scope, open_checked, reject_reparse_point, require_local_fixed_volume,
        security_of, volume_root,
    };
    use super::{
        TakenToken, TokenFacts, TokenFileError, checked_size, evaluate_token, finish_take,
    };
    use crate::windows_acl::{Token, current_user_sid};

    const SYSTEM: &str = "S-1-5-18";
    const ADMINISTRATORS: &str = "S-1-5-32-544";

    fn is_not_found(error: &std::io::Error) -> bool {
        error.raw_os_error() == Some(ERROR_FILE_NOT_FOUND as i32)
            || error.raw_os_error() == Some(ERROR_PATH_NOT_FOUND as i32)
    }

    fn link_count(file: &File) -> Result<u32> {
        let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
            return Err(std::io::Error::last_os_error()).context("could not inspect the file");
        }
        Ok(info.nNumberOfLinks)
    }

    fn delete_by_handle(file: &File) -> Result<()> {
        let info = FILE_DISPOSITION_INFO { DeleteFile: true };
        if unsafe {
            SetFileInformationByHandle(
                file.as_raw_handle(),
                FileDispositionInfo,
                std::ptr::addr_of!(info).cast(),
                u32::try_from(std::mem::size_of::<FILE_DISPOSITION_INFO>())
                    .context("invalid disposition size")?,
            )
        } == 0
        {
            return Err(std::io::Error::last_os_error()).context("could not delete the file");
        }
        Ok(())
    }

    fn read_bounded(file: &File, max_bytes: u64) -> Result<Zeroizing<Vec<u8>>> {
        let size = file.metadata().context("could not inspect the file")?.len();
        checked_size(size, max_bytes)?;
        let mut bytes = Zeroizing::new(Vec::new());
        file.take(max_bytes.saturating_add(1))
            .read_to_end(&mut bytes)
            .context("could not read the file")?;
        checked_size(u64::try_from(bytes.len()).unwrap_or(u64::MAX), max_bytes)?;
        Ok(bytes)
    }

    fn administrators_only(summary: &super::super::platform::SecuritySummary) -> bool {
        summary.dacl_protected
            && summary.aces.as_ref().is_some_and(|aces| {
                aces.iter()
                    .filter(|ace| !ace.inherit_only)
                    .all(|ace| match ace.kind {
                        AceKind::Deny => true,
                        AceKind::Allow => ace.sid == SYSTEM || ace.sid == ADMINISTRATORS,
                        AceKind::Other => false,
                    })
            })
    }

    fn token_facts(file: &File) -> Result<TokenFacts> {
        let metadata = file.metadata().context("could not inspect the file")?;
        let regular = reject_reparse_point(file, false).is_ok() && metadata.is_file();
        let summary = security_of(file.as_raw_handle(), SE_FILE_OBJECT)?;
        Ok(TokenFacts {
            regular,
            single_link: link_count(file)? == 1,
            owner_trusted: summary.owner == SYSTEM || summary.owner == ADMINISTRATORS,
            access_private: administrators_only(&summary),
            size: metadata.len(),
        })
    }

    pub(super) fn take_token_file(
        path: &Path,
        max_bytes: u64,
    ) -> std::result::Result<TakenToken, TokenFileError> {
        require_local_fixed_volume(path)
            .map_err(|error| TokenFileError::NotOpened(format!("{error:#}")))?;
        let file = std::fs::OpenOptions::new()
            .access_mode(READ_CONTROL | FILE_READ_ATTRIBUTES | FILE_READ_DATA | DELETE)
            .share_mode(0)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)
            .map_err(|error| TokenFileError::NotOpened(error.to_string()))?;
        let inspected = token_facts(&file).and_then(|facts| evaluate_token(&facts, max_bytes));
        finish_take(
            inspected,
            || read_bounded(&file, max_bytes),
            || delete_by_handle(&file),
        )
    }

    pub(super) fn read_private_user_file(
        path: &Path,
        max_bytes: u64,
    ) -> Result<Zeroizing<Vec<u8>>> {
        let file = std::fs::OpenOptions::new()
            .access_mode(READ_CONTROL | FILE_READ_ATTRIBUTES | FILE_READ_DATA)
            .share_mode(windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)
            .context("could not open the token file")?;
        reject_reparse_point(&file, false)?;
        if !file
            .metadata()
            .context("could not inspect the file")?
            .is_file()
        {
            bail!("the token file is not a regular file");
        }
        let user = current_user_sid()?;
        let summary = security_of(file.as_raw_handle(), SE_FILE_OBJECT)?;
        if summary.owner != user && summary.owner != ADMINISTRATORS {
            bail!("the token file is not owned by you");
        }
        let Some(aces) = summary.aces else {
            bail!("the token file has no access control list");
        };
        for ace in aces.iter().filter(|ace| !ace.inherit_only) {
            match ace.kind {
                AceKind::Deny => {}
                AceKind::Allow
                    if ace.sid == user || ace.sid == SYSTEM || ace.sid == ADMINISTRATORS => {}
                AceKind::Allow => bail!("the token file can be read by other accounts"),
                AceKind::Other => {
                    bail!("the token file has an access rule that cannot be verified")
                }
            }
        }
        read_bounded(&file, max_bytes)
    }

    fn hold_parents(path: &Path, names: &[&OsStr]) -> Result<(Vec<File>, PathBuf)> {
        require_local_fixed_volume(path)?;
        let Some((_, parents)) = names.split_last() else {
            bail!("a machine-scope path must name a file");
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
                bail!("the machine directory does not exist");
            };
            held.push(dir);
        }
        Ok((held, current))
    }

    fn temp_name(name: &OsStr) -> Result<String> {
        let mut random = [0u8; 8];
        getrandom::getrandom(&mut random).map_err(|_| anyhow::anyhow!("no randomness"))?;
        Ok(format!(
            ".{}.{}.tmp",
            name.to_string_lossy(),
            hex::encode(random)
        ))
    }

    pub(super) fn write_protected_file(path: &Path, names: &[&OsStr], bytes: &[u8]) -> Result<()> {
        let (held, parent) = hold_parents(path, names)?;
        let Some(name) = names.last() else {
            bail!("a machine-scope path must name a file");
        };
        let temp = parent.join(temp_name(name)?);
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .access_mode(FILE_GENERIC_WRITE | READ_CONTROL | DELETE)
            .share_mode(0)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(&temp)
            .context("could not create the machine-scope file")?;
        let staged = file
            .write_all(bytes)
            .and_then(|()| file.sync_all())
            .context("could not write the machine-scope file")
            .and_then(|()| {
                super::super::platform::check_handle(
                    file.as_raw_handle(),
                    SE_FILE_OBJECT,
                    Scope::File,
                )
            })
            .and_then(|()| crate::windows_acl::rename_open_file(&file, path));
        if staged.is_err() {
            let _ = delete_by_handle(&file);
        }
        drop(file);
        drop(held);
        staged
    }

    pub(super) fn remove_protected_file(path: &Path, names: &[&OsStr]) -> Result<bool> {
        let (held, _) = hold_parents(path, names)?;
        let file = match std::fs::OpenOptions::new()
            .access_mode(DELETE | FILE_READ_ATTRIBUTES)
            .share_mode(0)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)
        {
            Ok(file) => file,
            Err(error) if is_not_found(&error) => return Ok(false),
            Err(error) => return Err(error).context("could not open the machine-scope file"),
        };
        if file
            .metadata()
            .context("could not inspect the file")?
            .is_dir()
        {
            bail!("a machine-scope path has an unexpected file type");
        }
        delete_by_handle(&file)?;
        drop(file);
        drop(held);
        Ok(true)
    }

    pub(super) fn is_elevated() -> Result<bool> {
        if current_user_sid()? == SYSTEM {
            return Ok(true);
        }
        let mut raw = null_mut();
        if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut raw) } == 0 {
            return Err(std::io::Error::last_os_error())
                .context("could not read the process token");
        }
        let token = Token(raw);
        let mut elevation = TOKEN_ELEVATION { TokenIsElevated: 0 };
        let mut size = 0u32;
        if unsafe {
            GetTokenInformation(
                token.0,
                TokenElevation,
                std::ptr::addr_of_mut!(elevation).cast(),
                u32::try_from(std::mem::size_of::<TOKEN_ELEVATION>())
                    .context("invalid token information size")?,
                &mut size,
            )
        } == 0
        {
            return Err(std::io::Error::last_os_error())
                .context("could not read the process elevation");
        }
        Ok(elevation.TokenIsElevated != 0)
    }
}

#[cfg(unix)]
mod platform {
    use std::ffi::OsStr;
    use std::fs::File;
    use std::io::{Read, Write};
    use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
    use std::os::unix::ffi::OsStrExt;
    use std::path::Path;

    use anyhow::{Context, Result, anyhow, bail};
    use zeroize::Zeroizing;

    use super::super::platform::{DIR_FLAGS, c_string, inspect, opened};
    use super::{
        TakenToken, TokenFacts, TokenFileError, checked_size, evaluate_token, finish_take,
        unix_token_access_private,
    };

    const TOKEN_FLAGS: libc::c_int =
        libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC;

    fn fstat(fd: libc::c_int) -> Result<libc::stat> {
        let mut stat: libc::stat = unsafe { std::mem::zeroed() };
        if unsafe { libc::fstat(fd, &mut stat) } != 0 {
            return Err(std::io::Error::last_os_error()).context("could not inspect the file");
        }
        Ok(stat)
    }

    fn split(path: &Path) -> Result<(&Path, &OsStr)> {
        let parent = path
            .parent()
            .ok_or_else(|| anyhow!("the path has no directory"))?;
        let name = path
            .file_name()
            .ok_or_else(|| anyhow!("the path does not name a file"))?;
        Ok((parent, name))
    }

    fn open_dir(path: &Path) -> Result<OwnedFd> {
        let raw = c_string(path.as_os_str())?;
        let fd = unsafe {
            libc::open(
                raw.as_ptr(),
                libc::O_RDONLY | libc::O_DIRECTORY | libc::O_CLOEXEC,
            )
        };
        if fd < 0 {
            return Err(std::io::Error::last_os_error()).context("could not open the directory");
        }
        Ok(unsafe { OwnedFd::from_raw_fd(fd) })
    }

    fn open_in(dir: &OwnedFd, name: &OsStr) -> Result<OwnedFd> {
        let raw = c_string(name)?;
        let fd = unsafe { libc::openat(dir.as_raw_fd(), raw.as_ptr(), TOKEN_FLAGS) };
        if fd < 0 {
            return Err(std::io::Error::last_os_error()).context("could not open the file");
        }
        Ok(unsafe { OwnedFd::from_raw_fd(fd) })
    }

    fn read_bounded(fd: OwnedFd, size: u64, max_bytes: u64) -> Result<Zeroizing<Vec<u8>>> {
        checked_size(size, max_bytes)?;
        let mut bytes = Zeroizing::new(Vec::new());
        File::from(fd)
            .take(max_bytes.saturating_add(1))
            .read_to_end(&mut bytes)
            .context("could not read the file")?;
        checked_size(u64::try_from(bytes.len()).unwrap_or(u64::MAX), max_bytes)?;
        Ok(bytes)
    }

    fn token_facts(dir: &OwnedFd, fd: &OwnedFd) -> Result<TokenFacts> {
        let directory = fstat(dir.as_raw_fd())?;
        let stat = fstat(fd.as_raw_fd())?;
        Ok(TokenFacts {
            regular: stat.st_mode & libc::S_IFMT == libc::S_IFREG,
            single_link: stat.st_nlink == 1,
            owner_trusted: stat.st_uid == 0,
            access_private: unix_token_access_private(stat.st_mode, directory.st_mode),
            size: u64::try_from(stat.st_size).unwrap_or(u64::MAX),
        })
    }

    fn unlink_same(dir: &OwnedFd, name: &OsStr, fd: &OwnedFd) -> Result<()> {
        let opened = fstat(fd.as_raw_fd())?;
        let raw = c_string(name)?;
        let mut current: libc::stat = unsafe { std::mem::zeroed() };
        if unsafe {
            libc::fstatat(
                dir.as_raw_fd(),
                raw.as_ptr(),
                &mut current,
                libc::AT_SYMLINK_NOFOLLOW,
            )
        } != 0
        {
            return Err(std::io::Error::last_os_error()).context("could not inspect the file");
        }
        if current.st_dev != opened.st_dev || current.st_ino != opened.st_ino {
            bail!("the token file was replaced while it was being read");
        }
        if unsafe { libc::unlinkat(dir.as_raw_fd(), raw.as_ptr(), 0) } != 0 {
            return Err(std::io::Error::last_os_error()).context("could not delete the file");
        }
        Ok(())
    }

    pub(super) fn take_token_file(
        path: &Path,
        max_bytes: u64,
    ) -> std::result::Result<TakenToken, TokenFileError> {
        let opened = split(path)
            .and_then(|(parent, name)| Ok((open_dir(parent)?, name)))
            .and_then(|(dir, name)| Ok((open_in(&dir, name)?, dir, name)));
        let (fd, dir, name) =
            opened.map_err(|error| TokenFileError::NotOpened(format!("{error:#}")))?;
        let facts = token_facts(&dir, &fd);
        let size = facts.as_ref().map(|facts| facts.size).unwrap_or(u64::MAX);
        let inspected = facts.and_then(|facts| evaluate_token(&facts, max_bytes));
        finish_take(
            inspected,
            || {
                let duplicate = fd.try_clone().context("could not read the file")?;
                read_bounded(duplicate, size, max_bytes)
            },
            || unlink_same(&dir, name, &fd),
        )
    }

    pub(super) fn read_private_user_file(
        path: &Path,
        max_bytes: u64,
    ) -> Result<Zeroizing<Vec<u8>>> {
        let (parent, name) = split(path)?;
        let dir = open_dir(parent)?;
        let fd = open_in(&dir, name)?;
        let stat = fstat(fd.as_raw_fd())?;
        if stat.st_mode & libc::S_IFMT != libc::S_IFREG {
            bail!("the token file is not a regular file");
        }
        if stat.st_uid != unsafe { libc::geteuid() } {
            bail!("the token file is not owned by you");
        }
        if stat.st_mode & 0o077 != 0 {
            bail!("the token file can be read or changed by other users; use chmod 600");
        }
        read_bounded(
            fd,
            u64::try_from(stat.st_size).unwrap_or(u64::MAX),
            max_bytes,
        )
    }

    fn hold_parent(names: &[&OsStr]) -> Result<OwnedFd> {
        #[cfg(target_os = "linux")]
        super::super::require_initial_user_namespace()?;
        let root = c_string(OsStr::new("/"))?;
        let Some(mut dir) = opened(unsafe { libc::open(root.as_ptr(), DIR_FLAGS) })? else {
            bail!("the filesystem root could not be opened");
        };
        inspect(&dir, true)?;
        let Some((_, parents)) = names.split_last() else {
            bail!("a machine-scope path must name a file");
        };
        for name in parents {
            let child = c_string(name)?;
            let Some(next) =
                opened(unsafe { libc::openat(dir.as_raw_fd(), child.as_ptr(), DIR_FLAGS) })?
            else {
                bail!("the machine directory does not exist");
            };
            inspect(&next, true)?;
            dir = next;
        }
        Ok(dir)
    }

    pub(super) fn write_protected_file(_: &Path, names: &[&OsStr], bytes: &[u8]) -> Result<()> {
        let dir = hold_parent(names)?;
        let Some(name) = names.last() else {
            bail!("a machine-scope path must name a file");
        };
        let mut random = [0u8; 8];
        getrandom::getrandom(&mut random).map_err(|_| anyhow!("no randomness"))?;
        let mut temp_name = b".".to_vec();
        temp_name.extend_from_slice(name.as_bytes());
        temp_name.extend_from_slice(format!(".{}.tmp", hex::encode(random)).as_bytes());
        let temp = c_string(OsStr::from_bytes(&temp_name))?;
        let target = c_string(name)?;
        let raw = unsafe {
            libc::openat(
                dir.as_raw_fd(),
                temp.as_ptr(),
                libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL | libc::O_NOFOLLOW | libc::O_CLOEXEC,
                0o644 as libc::c_uint,
            )
        };
        if raw < 0 {
            return Err(std::io::Error::last_os_error())
                .context("could not create the machine-scope file");
        }
        let mut file = File::from(unsafe { OwnedFd::from_raw_fd(raw) });
        let staged = file
            .write_all(bytes)
            .and_then(|()| file.sync_all())
            .context("could not write the machine-scope file")
            .and_then(|()| {
                if unsafe { libc::fchmod(file.as_raw_fd(), 0o644) } != 0 {
                    return Err(std::io::Error::last_os_error())
                        .context("could not set the machine-scope file mode");
                }
                Ok(())
            })
            .and_then(|()| {
                if unsafe {
                    libc::renameat(
                        dir.as_raw_fd(),
                        temp.as_ptr(),
                        dir.as_raw_fd(),
                        target.as_ptr(),
                    )
                } != 0
                {
                    return Err(std::io::Error::last_os_error())
                        .context("could not replace the machine-scope file");
                }
                Ok(())
            });
        if let Err(error) = staged {
            if unsafe { libc::unlinkat(dir.as_raw_fd(), temp.as_ptr(), 0) } != 0 {
                return Err(error.context(format!(
                    "the temporary machine-scope file could not be removed: {}",
                    std::io::Error::last_os_error()
                )));
            }
            return Err(error);
        }
        sync_directory(&dir)
    }

    fn sync_directory(dir: &OwnedFd) -> Result<()> {
        if unsafe { libc::fsync(dir.as_raw_fd()) } != 0 {
            return Err(std::io::Error::last_os_error())
                .context("could not flush the machine directory");
        }
        Ok(())
    }

    pub(super) fn remove_protected_file(_: &Path, names: &[&OsStr]) -> Result<bool> {
        let dir = hold_parent(names)?;
        let Some(name) = names.last() else {
            bail!("a machine-scope path must name a file");
        };
        let target = c_string(name)?;
        if unsafe { libc::unlinkat(dir.as_raw_fd(), target.as_ptr(), 0) } != 0 {
            let error = std::io::Error::last_os_error();
            if error.raw_os_error() == Some(libc::ENOENT) {
                return Ok(false);
            }
            return Err(error).context("could not remove the machine-scope file");
        }
        sync_directory(&dir)?;
        Ok(true)
    }

    pub(super) fn is_elevated() -> Result<bool> {
        Ok(unsafe { libc::geteuid() } == 0)
    }
}

#[cfg(not(any(unix, target_os = "windows")))]
mod platform {
    use std::ffi::OsStr;
    use std::path::Path;

    use anyhow::{Result, bail};
    use zeroize::Zeroizing;

    use super::{TakenToken, TokenFileError};

    pub(super) fn take_token_file(
        _: &Path,
        _: u64,
    ) -> std::result::Result<TakenToken, TokenFileError> {
        Err(TokenFileError::NotOpened(String::from(
            "unsupported operating system",
        )))
    }

    pub(super) fn read_private_user_file(_: &Path, _: u64) -> Result<Zeroizing<Vec<u8>>> {
        bail!("unsupported operating system")
    }

    pub(super) fn write_protected_file(_: &Path, _: &[&OsStr], _: &[u8]) -> Result<()> {
        bail!("unsupported operating system")
    }

    pub(super) fn remove_protected_file(_: &Path, _: &[&OsStr]) -> Result<bool> {
        bail!("unsupported operating system")
    }

    pub(super) fn is_elevated() -> Result<bool> {
        Ok(false)
    }
}

#[cfg(test)]
#[path = "machine_trust_admin_tests.rs"]
mod tests;
