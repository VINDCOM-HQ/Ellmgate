use std::ffi::OsStr;
use std::fs::File;
#[cfg(target_os = "windows")]
use std::path::PathBuf;
use std::path::{Component, Path};

use anyhow::{Context, Result, anyhow};

pub(crate) struct PrivateDir {
    #[cfg(target_os = "windows")]
    path: PathBuf,
    #[cfg(unix)]
    fd: std::os::fd::OwnedFd,
    #[cfg(target_os = "windows")]
    _handles: Vec<File>,
}

#[cfg(target_os = "windows")]
impl PrivateDir {
    pub(crate) fn path(&self) -> &Path {
        &self.path
    }
}

pub(crate) fn create_private_root(root: &Path) -> Result<PrivateDir> {
    let mut builder = std::fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder
        .create(root)
        .context("could not create the local storage directory")?;
    open_private_dirs(root, root)
}

pub(crate) fn open_private_dirs(root: &Path, target: &Path) -> Result<PrivateDir> {
    let relative = target
        .strip_prefix(root)
        .context("local storage path escaped its root")?;
    let names = relative
        .components()
        .map(|component| match component {
            Component::Normal(name) => Ok(name),
            _ => Err(anyhow!("invalid local storage path")),
        })
        .collect::<Result<Vec<&OsStr>>>()?;
    platform::open(root, &names)
}

pub(crate) fn temp_name() -> Result<String> {
    let mut random = [0u8; 12];
    getrandom::getrandom(&mut random)
        .map_err(|_| anyhow!("could not generate a temporary file name"))?;
    Ok(format!(".ellmgate-{}.tmp", hex::encode(random)))
}

pub(crate) fn atomic_write(dir: &PrivateDir, name: &OsStr, bytes: &[u8]) -> Result<()> {
    platform::atomic_write(dir, name, bytes)
}

pub(crate) fn open_lock_file(path: &Path) -> Result<File> {
    platform::open_lock_file(path)
}

#[cfg(unix)]
mod platform {
    use std::ffi::{CString, OsStr};
    use std::fs::File;
    use std::io::Write;
    use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
    use std::os::unix::ffi::OsStrExt;
    use std::path::Path;

    use anyhow::{Context, Result, anyhow, bail};

    use super::PrivateDir;

    const DIR_FLAGS: libc::c_int =
        libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC;

    fn c_string(value: &OsStr) -> Result<CString> {
        CString::new(value.as_bytes()).map_err(|_| anyhow!("invalid local storage path"))
    }

    fn owned(result: libc::c_int, action: &'static str) -> Result<OwnedFd> {
        if result >= 0 {
            return Ok(unsafe { OwnedFd::from_raw_fd(result) });
        }
        let error = std::io::Error::last_os_error();
        match error.raw_os_error() {
            Some(libc::ELOOP) => bail!("refusing to follow a local storage symlink"),
            Some(libc::ENOTDIR) => bail!("local storage path is not a directory"),
            _ => Err(error).context(action),
        }
    }

    fn private_directory(fd: OwnedFd) -> Result<OwnedFd> {
        let mut stat: libc::stat = unsafe { std::mem::zeroed() };
        if unsafe { libc::fstat(fd.as_raw_fd(), &mut stat) } != 0 {
            return Err(std::io::Error::last_os_error())
                .context("could not inspect a local storage directory");
        }
        if stat.st_mode & libc::S_IFMT != libc::S_IFDIR {
            bail!("local storage path is not a directory")
        }
        if unsafe { libc::fchmod(fd.as_raw_fd(), 0o700) } != 0 {
            return Err(std::io::Error::last_os_error())
                .context("could not restrict local storage directory permissions");
        }
        Ok(fd)
    }

    pub(super) fn open(root: &Path, names: &[&OsStr]) -> Result<PrivateDir> {
        let root_name = c_string(root.as_os_str())?;
        let mut fd = private_directory(owned(
            unsafe { libc::open(root_name.as_ptr(), DIR_FLAGS) },
            "could not open the local storage directory",
        )?)?;
        for name in names {
            let child = c_string(name)?;
            if unsafe { libc::mkdirat(fd.as_raw_fd(), child.as_ptr(), 0o700) } != 0 {
                let error = std::io::Error::last_os_error();
                if error.kind() != std::io::ErrorKind::AlreadyExists {
                    return Err(error).context("could not create a local storage directory");
                }
            }
            fd = private_directory(owned(
                unsafe { libc::openat(fd.as_raw_fd(), child.as_ptr(), DIR_FLAGS) },
                "could not open a local storage directory",
            )?)?;
        }
        Ok(PrivateDir { fd })
    }

    fn write_temp(dir: &PrivateDir, temp: &CString, name: &CString, bytes: &[u8]) -> Result<()> {
        let fd = owned(
            unsafe {
                libc::openat(
                    dir.fd.as_raw_fd(),
                    temp.as_ptr(),
                    libc::O_WRONLY
                        | libc::O_CREAT
                        | libc::O_EXCL
                        | libc::O_NOFOLLOW
                        | libc::O_CLOEXEC,
                    0o600 as libc::c_uint,
                )
            },
            "could not create an encrypted local storage file",
        )?;
        let mut file = File::from(fd);
        if unsafe { libc::fchmod(file.as_raw_fd(), 0o600) } != 0 {
            return Err(std::io::Error::last_os_error())
                .context("could not restrict local storage file permissions");
        }
        file.write_all(bytes)
            .context("could not write encrypted local storage data")?;
        file.sync_all()
            .context("could not flush encrypted local storage data")?;
        drop(file);
        let dirfd = dir.fd.as_raw_fd();
        if unsafe { libc::renameat(dirfd, temp.as_ptr(), dirfd, name.as_ptr()) } != 0 {
            return Err(std::io::Error::last_os_error())
                .context("could not atomically replace local storage data");
        }
        if unsafe { libc::fsync(dirfd) } != 0 {
            return Err(std::io::Error::last_os_error())
                .context("could not flush the local storage directory");
        }
        Ok(())
    }

    pub(super) fn atomic_write(dir: &PrivateDir, name: &OsStr, bytes: &[u8]) -> Result<()> {
        let temp = c_string(OsStr::new(&super::temp_name()?))?;
        let name = c_string(name)?;
        let result = write_temp(dir, &temp, &name, bytes);
        if result.is_err() {
            unsafe {
                libc::unlinkat(dir.fd.as_raw_fd(), temp.as_ptr(), 0);
            }
        }
        result
    }

    pub(super) fn open_lock_file(path: &Path) -> Result<File> {
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        let file = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC)
            .open(path)
            .context("could not open the local storage key lock")?;
        if !file
            .metadata()
            .context("could not inspect the local storage key lock")?
            .is_file()
        {
            bail!("the local storage key lock is not a regular file")
        }
        file.set_permissions(std::fs::Permissions::from_mode(0o600))
            .context("could not restrict the local storage key lock")?;
        Ok(file)
    }
}

#[cfg(target_os = "windows")]
mod platform {
    use std::ffi::OsStr;
    use std::fs::File;
    use std::io::Write;
    use std::path::Path;

    use anyhow::{Context, Result};

    use super::PrivateDir;
    use crate::windows_acl;

    pub(super) fn open(root: &Path, names: &[&OsStr]) -> Result<PrivateDir> {
        let mut handles = Vec::with_capacity(names.len() + 1);
        handles.push(windows_acl::open_private_directory(root)?);
        let mut path = root.to_path_buf();
        for name in names {
            path.push(name);
            match std::fs::create_dir(&path) {
                Ok(()) => {}
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
                Err(error) => {
                    return Err(error).context("could not create a local storage directory");
                }
            }
            handles.push(windows_acl::open_private_directory(&path)?);
        }
        Ok(PrivateDir {
            path,
            _handles: handles,
        })
    }

    fn write_temp(temp: &Path, target: &Path, bytes: &[u8]) -> Result<()> {
        let mut file: File = windows_acl::create_private_file(temp)?;
        file.write_all(bytes)
            .context("could not write encrypted local storage data")?;
        file.sync_all()
            .context("could not flush encrypted local storage data")?;
        windows_acl::rename_open_file(&file, target)?;
        file.sync_all()
            .context("could not flush encrypted local storage data")
    }

    pub(super) fn atomic_write(dir: &PrivateDir, name: &OsStr, bytes: &[u8]) -> Result<()> {
        let temp = dir.path().join(super::temp_name()?);
        let result = write_temp(&temp, &dir.path().join(name), bytes);
        if result.is_err() {
            let _ = std::fs::remove_file(&temp);
        }
        result
    }

    pub(super) fn open_lock_file(path: &Path) -> Result<File> {
        windows_acl::open_private_lock_file(path)
    }
}

#[cfg(not(any(unix, target_os = "windows")))]
mod platform {
    use std::ffi::OsStr;
    use std::fs::File;
    use std::path::Path;

    use anyhow::{Result, bail};

    use super::PrivateDir;

    pub(super) fn open(_: &Path, _: &[&OsStr]) -> Result<PrivateDir> {
        bail!("private local storage permissions are unavailable on this operating system")
    }

    pub(super) fn atomic_write(_: &PrivateDir, _: &OsStr, _: &[u8]) -> Result<()> {
        bail!("private local storage permissions are unavailable on this operating system")
    }

    pub(super) fn open_lock_file(_: &Path) -> Result<File> {
        bail!("private local storage permissions are unavailable on this operating system")
    }
}
