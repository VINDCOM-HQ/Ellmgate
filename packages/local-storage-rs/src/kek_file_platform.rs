#[cfg(target_os = "linux")]
pub(crate) use linux::{ensure_supported, read_key};
#[cfg(not(target_os = "linux"))]
pub(crate) use unsupported::{ensure_supported, read_key};

#[cfg(target_os = "linux")]
mod linux {
    use std::ffi::{CString, OsStr};
    use std::fs::File;
    use std::io::Read;
    use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
    use std::os::unix::ffi::OsStrExt;
    use std::path::{Component, Path};

    use anyhow::{Context, Result, anyhow, bail};
    use zeroize::Zeroizing;

    use crate::kek_file_policy::{
        AclScope, FileOwnership, acl_permitted, directory_permitted, ownership_permitted,
        parse_key_material,
    };

    const MAX_KEY_FILE_BYTES: usize = 65;
    const ACL_ACCESS_XATTR: &[u8] = b"system.posix_acl_access\0";
    const MAX_ACL_BYTES: usize = 4096;
    const DIR_FLAGS: libc::c_int =
        libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC;

    type Identity = (libc::dev_t, libc::ino_t);

    pub(crate) fn ensure_supported() -> Result<()> {
        Ok(())
    }

    fn c_name(name: &OsStr) -> Result<CString> {
        CString::new(name.as_bytes()).map_err(|_| anyhow!("invalid key-encryption key file path"))
    }

    fn fstat(fd: &OwnedFd, what: &'static str) -> Result<libc::stat> {
        let mut stat: libc::stat = unsafe { std::mem::zeroed() };
        if unsafe { libc::fstat(fd.as_raw_fd(), &mut stat) } != 0 {
            return Err(std::io::Error::last_os_error()).context(what);
        }
        Ok(stat)
    }

    fn opened(result: libc::c_int, what: &'static str) -> Result<OwnedFd> {
        if result >= 0 {
            return Ok(unsafe { OwnedFd::from_raw_fd(result) });
        }
        let error = std::io::Error::last_os_error();
        match error.raw_os_error() {
            Some(libc::ELOOP) => {
                bail!("refusing to follow a symlink on the key-encryption key path")
            }
            Some(libc::ENOTDIR) => bail!(
                "refusing a symlink or non-directory component on the key-encryption key path"
            ),
            _ => Err(error).context(what),
        }
    }

    fn open_at(parent: &OwnedFd, name: &OsStr, flags: libc::c_int) -> Result<OwnedFd> {
        let name = c_name(name)?;
        opened(
            unsafe { libc::openat(parent.as_raw_fd(), name.as_ptr(), flags) },
            "could not open the key-encryption key path",
        )
    }

    fn ownership(stat: &libc::stat) -> FileOwnership {
        FileOwnership {
            uid: stat.st_uid,
            gid: stat.st_gid,
            mode: stat.st_mode,
        }
    }

    fn acl_check(fd: &OwnedFd, scope: AclScope) -> Result<()> {
        let mut buffer = vec![0u8; MAX_ACL_BYTES];
        let read = unsafe {
            libc::fgetxattr(
                fd.as_raw_fd(),
                ACL_ACCESS_XATTR.as_ptr().cast(),
                buffer.as_mut_ptr().cast(),
                buffer.len(),
            )
        };
        if read < 0 {
            let error = std::io::Error::last_os_error();
            return match error.raw_os_error() {
                Some(libc::ENODATA) | Some(libc::ENOTSUP) => Ok(()),
                _ => Err(error).context("could not read the access control list on the key path"),
            };
        }
        let length = usize::try_from(read).map_err(|_| anyhow!("invalid access control list"))?;
        acl_permitted(&buffer[..length], scope)
    }

    fn identity_of(fd: &OwnedFd) -> Result<Identity> {
        let stat = fstat(fd, "could not inspect the bot host data directory")?;
        Ok((stat.st_dev, stat.st_ino))
    }

    struct DataDir {
        itself: Identity,
        ancestors: Vec<Identity>,
    }

    fn data_dir_identities(data_dir: &Path) -> Result<DataDir> {
        let mut current = OwnedFd::from(
            File::open(data_dir).context("could not open the bot host data directory")?,
        );
        let itself = identity_of(&current)?;
        let mut ancestors = Vec::new();
        let mut previous = itself;
        loop {
            current = open_at(&current, OsStr::new(".."), DIR_FLAGS)?;
            let next = identity_of(&current)?;
            if next == previous {
                return Ok(DataDir { itself, ancestors });
            }
            ancestors.push(next);
            previous = next;
        }
    }

    fn check_directory(fd: &OwnedFd, data_dir: Identity, euid: u32) -> Result<()> {
        let stat = fstat(
            fd,
            "could not inspect a directory on the key-encryption key path",
        )?;
        if stat.st_mode & libc::S_IFMT != libc::S_IFDIR {
            bail!("the key-encryption key path is not under a directory")
        }
        if (stat.st_dev, stat.st_ino) == data_dir {
            bail!("the key-encryption key file must not be inside the bot host data directory")
        }
        directory_permitted(&ownership(&stat), euid)?;
        acl_check(fd, AclScope::Directory)
    }

    fn walk_to_parent<'a>(
        path: &'a Path,
        data_dir: &DataDir,
        euid: u32,
    ) -> Result<(OwnedFd, &'a OsStr)> {
        let mut components = path.components();
        if components.next() != Some(Component::RootDir) {
            bail!("the key-encryption key file must be an absolute path")
        }
        let names = components
            .map(|component| match component {
                Component::Normal(name) => Ok(name),
                _ => Err(anyhow!(
                    "the key-encryption key path must not contain . or .."
                )),
            })
            .collect::<Result<Vec<&OsStr>>>()?;
        let Some((file, directories)) = names.split_last() else {
            bail!("the key-encryption key file must be an absolute file path")
        };
        let root = c_name(OsStr::new("/"))?;
        let mut current = opened(
            unsafe { libc::open(root.as_ptr(), DIR_FLAGS) },
            "could not open the root directory",
        )?;
        check_directory(&current, data_dir.itself, euid)?;
        for name in directories {
            current = open_at(&current, name, DIR_FLAGS)?;
            check_directory(&current, data_dir.itself, euid)?;
        }
        if data_dir.ancestors.contains(&identity_of(&current)?) {
            bail!(
                "the key-encryption key file must not sit in a directory that contains the bot host data directory"
            )
        }
        Ok((current, file))
    }

    fn open_key(parent: &OwnedFd, name: &OsStr) -> Result<File> {
        let flags =
            libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_CLOEXEC | libc::O_NONBLOCK | libc::O_NOCTTY;
        let fd = open_at(parent, name, flags)?;
        let stat = fstat(&fd, "could not inspect the key-encryption key file")?;
        if stat.st_mode & libc::S_IFMT != libc::S_IFREG {
            bail!("the key-encryption key path is not a regular file")
        }
        ownership_permitted(&ownership(&stat), unsafe { libc::geteuid() }, unsafe {
            libc::getegid()
        })?;
        acl_check(&fd, AclScope::KeyFile)?;
        if !usize::try_from(stat.st_size).is_ok_and(|size| size <= MAX_KEY_FILE_BYTES) {
            bail!("the key-encryption key file is too large")
        }
        Ok(File::from(fd))
    }

    fn read_bounded(file: File) -> Result<Zeroizing<[u8; 32]>> {
        let mut buffer = Zeroizing::new([0u8; MAX_KEY_FILE_BYTES + 1]);
        let mut filled = 0;
        let mut reader = file.take(buffer.len() as u64);
        loop {
            match reader.read(&mut buffer[filled..]) {
                Ok(0) => break,
                Ok(read) => filled += read,
                Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
                Err(error) => {
                    return Err(error).context("could not read the key-encryption key file");
                }
            }
            if filled == buffer.len() {
                break;
            }
        }
        parse_key_material(&buffer[..filled])
    }

    pub(crate) fn read_key(path: &Path, data_dir: &Path) -> Result<Zeroizing<[u8; 32]>> {
        let euid = unsafe { libc::geteuid() };
        let (parent, name) = walk_to_parent(path, &data_dir_identities(data_dir)?, euid)?;
        read_bounded(open_key(&parent, name)?)
    }
}

#[cfg(not(target_os = "linux"))]
mod unsupported {
    use std::path::Path;

    use anyhow::{Result, bail};
    use zeroize::Zeroizing;

    const UNSUPPORTED: &str = "a key-encryption key file is supported only on Linux bot hosts; use the operating-system credential store here";

    pub(crate) fn ensure_supported() -> Result<()> {
        bail!(UNSUPPORTED)
    }

    pub(crate) fn read_key(_: &Path, _: &Path) -> Result<Zeroizing<[u8; 32]>> {
        bail!(UNSUPPORTED)
    }
}
