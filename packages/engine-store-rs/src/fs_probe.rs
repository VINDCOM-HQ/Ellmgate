use std::path::{Path, PathBuf};

use crate::error::{StoreError, StoreResult};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FilesystemKind {
    Local,
    Network(String),
}

pub type FilesystemProbe = fn(&Path) -> StoreResult<FilesystemKind>;

pub const NFS_SUPER_MAGIC: i64 = 0x6969;
pub const SMB_SUPER_MAGIC: i64 = 0x517B;
pub const CIFS_SUPER_MAGIC: i64 = 0xFF53_4D42;
pub const SMB2_SUPER_MAGIC: i64 = 0xFE53_4D42;
pub const FUSE_SUPER_MAGIC: i64 = 0x6573_5546;

const NETWORK_FUSE_TYPES: &[&str] = &["fuse.sshfs", "fuse.smbnetfs", "fuse.rclone"];
const NETWORK_TYPE_NAMES: &[&str] = &["nfs", "smbfs", "cifs", "afpfs", "webdav"];

pub fn refuse_network(kind: FilesystemKind) -> StoreResult<()> {
    match kind {
        FilesystemKind::Local => Ok(()),
        FilesystemKind::Network(filesystem) => {
            Err(StoreError::UnsupportedFilesystem { filesystem })
        }
    }
}

pub fn classify_linux_magic(magic: i64, mount_type: Option<&str>) -> FilesystemKind {
    match magic {
        NFS_SUPER_MAGIC => FilesystemKind::Network("nfs".to_owned()),
        SMB_SUPER_MAGIC | SMB2_SUPER_MAGIC => FilesystemKind::Network("smb".to_owned()),
        CIFS_SUPER_MAGIC => FilesystemKind::Network("cifs".to_owned()),
        FUSE_SUPER_MAGIC => match mount_type {
            Some(name) if NETWORK_FUSE_TYPES.contains(&name) => {
                FilesystemKind::Network(name.to_owned())
            }
            _ => FilesystemKind::Local,
        },
        _ => FilesystemKind::Local,
    }
}

pub fn classify_type_name(name: &str) -> FilesystemKind {
    let lower = name.to_ascii_lowercase();
    if NETWORK_TYPE_NAMES.contains(&lower.as_str()) || NETWORK_FUSE_TYPES.contains(&lower.as_str())
    {
        FilesystemKind::Network(lower)
    } else {
        FilesystemKind::Local
    }
}

pub fn mount_type_for(mountinfo: &str, path: &Path) -> Option<String> {
    mountinfo
        .lines()
        .filter_map(parse_mountinfo_line)
        .filter(|(mount_point, _)| path.starts_with(mount_point))
        .max_by_key(|(mount_point, _)| mount_point.components().count())
        .map(|(_, fs_type)| fs_type)
}

fn parse_mountinfo_line(line: &str) -> Option<(PathBuf, String)> {
    let (left, right) = line.split_once(" - ")?;
    let mount_point = left.split(' ').nth(4)?;
    let fs_type = right.split(' ').next()?;
    Some((
        PathBuf::from(unescape_mount(mount_point)),
        fs_type.to_owned(),
    ))
}

fn unescape_mount(value: &str) -> String {
    value
        .replace("\\040", " ")
        .replace("\\011", "\t")
        .replace("\\012", "\n")
        .replace("\\134", "\\")
}

pub fn nearest_existing(path: &Path) -> PathBuf {
    path.ancestors()
        .find(|candidate| candidate.exists())
        .map(Path::to_path_buf)
        .unwrap_or_else(|| path.to_path_buf())
}

pub fn is_unc(path: &Path) -> bool {
    let text = path.to_string_lossy();
    text.starts_with(r"\\?\UNC\") || (text.starts_with(r"\\") && !text.starts_with(r"\\?\"))
}

pub fn probe_filesystem(path: &Path) -> StoreResult<FilesystemKind> {
    if cfg!(target_os = "windows") && is_unc(path) {
        return Ok(FilesystemKind::Network("unc".to_owned()));
    }
    platform::probe(&nearest_existing(path))
}

pub fn classify_canonical_volume(canonical: &Path) -> FilesystemKind {
    if is_unc(canonical) {
        FilesystemKind::Network("remote drive".to_owned())
    } else {
        FilesystemKind::Local
    }
}

pub fn fstypename_to_string(raw: &[std::ffi::c_char]) -> String {
    let bytes: Vec<u8> = raw
        .iter()
        .take_while(|byte| **byte != 0)
        .map(|byte| u8::from_ne_bytes(byte.to_ne_bytes()))
        .collect();
    String::from_utf8_lossy(&bytes).into_owned()
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn unix_statfs(path: &Path) -> StoreResult<rustix::fs::StatFs> {
    use std::os::unix::ffi::OsStrExt;

    if path.as_os_str().as_bytes().contains(&0) {
        return Err(StoreError::InvalidInput(
            "the store path contains a null byte",
        ));
    }
    rustix::fs::statfs(path).map_err(|error| {
        crate::error::io_error("could not inspect the store filesystem", error.into())
    })
}

#[cfg(target_os = "linux")]
mod platform {
    use std::path::Path;

    use super::{FilesystemKind, classify_linux_magic, mount_type_for, unix_statfs};
    use crate::error::StoreResult;

    pub(super) fn probe(path: &Path) -> StoreResult<FilesystemKind> {
        let stat = unix_statfs(path)?;
        let magic = i64::from(stat.f_type as u32);
        let canonical = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
        let mount_type = std::fs::read_to_string("/proc/self/mountinfo")
            .ok()
            .and_then(|info| mount_type_for(&info, &canonical));
        Ok(classify_linux_magic(magic, mount_type.as_deref()))
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use std::path::Path;

    use super::{FilesystemKind, classify_type_name, fstypename_to_string, unix_statfs};
    use crate::error::StoreResult;

    pub(super) fn probe(path: &Path) -> StoreResult<FilesystemKind> {
        let stat = unix_statfs(path)?;
        Ok(classify_type_name(&fstypename_to_string(
            &stat.f_fstypename,
        )))
    }
}

#[cfg(target_os = "windows")]
mod platform {
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;

    use super::{FilesystemKind, classify_canonical_volume};
    use crate::error::{StoreError, StoreResult};

    pub(super) fn probe(path: &Path) -> StoreResult<FilesystemKind> {
        if path.as_os_str().encode_wide().any(|unit| unit == 0) {
            return Err(StoreError::InvalidInput(
                "the store path contains a null byte",
            ));
        }
        let canonical = std::fs::canonicalize(path)
            .map_err(|error| crate::error::io_error("could not inspect the store volume", error))?;
        Ok(classify_canonical_volume(&canonical))
    }
}

#[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
mod platform {
    use std::path::Path;

    use super::FilesystemKind;
    use crate::error::StoreResult;

    pub(super) fn probe(_: &Path) -> StoreResult<FilesystemKind> {
        Ok(FilesystemKind::Local)
    }
}
