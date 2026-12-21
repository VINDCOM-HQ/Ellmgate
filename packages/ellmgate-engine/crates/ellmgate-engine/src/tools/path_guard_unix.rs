use std::ffi::OsStr;
use std::fs::File;
use std::io::{Read, Write};
use std::os::fd::OwnedFd;
use std::path::{Component, Path};

use rustix::fs::{AtFlags, FileType, Mode, OFlags, fstat, mkdirat, openat, renameat, unlinkat};

use super::denied;

fn directory_flags() -> OFlags {
    OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC
}

fn open_directory(path: &Path, create_missing: bool) -> std::io::Result<OwnedFd> {
    let mut directory = openat(
        rustix::fs::CWD,
        "/",
        OFlags::RDONLY | OFlags::DIRECTORY | OFlags::CLOEXEC,
        Mode::empty(),
    )?;
    for component in path.components() {
        match component {
            Component::RootDir => {}
            Component::Normal(name) => {
                if create_missing {
                    match mkdirat(&directory, name, Mode::from_bits_truncate(0o777)) {
                        Ok(()) => {}
                        Err(error) if error == rustix::io::Errno::EXIST => {}
                        Err(error) => return Err(error.into()),
                    }
                }
                directory = openat(&directory, name, directory_flags(), Mode::empty())?;
            }
            _ => return Err(denied("the path is not canonical")),
        }
    }
    Ok(directory)
}

fn split(path: &Path) -> std::io::Result<(&Path, &OsStr)> {
    match (path.parent(), path.file_name()) {
        (Some(parent), Some(name)) => Ok((parent, name)),
        _ => Err(denied("the path has no parent directory")),
    }
}

fn open_leaf(directory: &OwnedFd, name: &OsStr) -> std::io::Result<(OwnedFd, rustix::fs::Stat)> {
    let file = openat(
        directory,
        name,
        OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC,
        Mode::empty(),
    )?;
    let stat = fstat(&file)?;
    if FileType::from_raw_mode(stat.st_mode) != FileType::RegularFile {
        return Err(denied("the path is not a regular file"));
    }
    Ok((file, stat))
}

pub fn file_identity(path: &Path) -> std::io::Result<(u64, u64)> {
    use std::os::unix::fs::MetadataExt;
    let metadata = std::fs::symlink_metadata(path)?;
    if !metadata.file_type().is_file() {
        return Err(denied("not a regular file"));
    }
    Ok((metadata.dev(), metadata.ino()))
}

pub fn read(path: &Path, bound: Option<u64>) -> std::io::Result<Vec<u8>> {
    let (parent, name) = split(path)?;
    let directory = open_directory(parent, false)?;
    let (file, stat) = open_leaf(&directory, name)?;
    let mut file = File::from(file);
    let mut contents = Vec::new();
    if let Some(limit) = bound {
        if stat.st_nlink > 1 {
            return Err(denied("the file has other hard links"));
        }
        file.take(limit.saturating_add(1))
            .read_to_end(&mut contents)?;
    } else {
        file.read_to_end(&mut contents)?;
    }
    Ok(contents)
}

pub fn write_atomic(path: &Path, contents: &[u8], temp_name: &str) -> std::io::Result<()> {
    let (parent, name) = split(path)?;
    let directory = open_directory(parent, false)?;
    let mode = match open_leaf(&directory, name) {
        Ok((_, stat)) if stat.st_nlink > 1 => {
            return Err(denied(
                "the file has other hard links, so writing it could change a file elsewhere",
            ));
        }
        Ok((_, stat)) => Mode::from_bits_truncate((stat.st_mode & 0o7777) as _),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            Mode::from_bits_truncate(0o666)
        }
        Err(error) => return Err(error),
    };
    let temp = openat(
        &directory,
        temp_name,
        OFlags::WRONLY | OFlags::CREATE | OFlags::EXCL | OFlags::NOFOLLOW | OFlags::CLOEXEC,
        mode,
    )?;
    let mut temp = File::from(temp);
    let outcome = temp
        .write_all(contents)
        .and_then(|()| temp.flush())
        .and_then(|()| renameat(&directory, temp_name, &directory, name).map_err(Into::into));
    if outcome.is_err() {
        let _ = unlinkat(&directory, temp_name, AtFlags::empty());
    }
    outcome
}

pub fn create_dir(path: &Path) -> std::io::Result<()> {
    open_directory(path, true).map(|_| ())
}

pub fn remove(path: &Path) -> std::io::Result<()> {
    let (parent, name) = split(path)?;
    let directory = open_directory(parent, false)?;
    open_leaf(&directory, name)?;
    unlinkat(&directory, name, AtFlags::empty()).map_err(Into::into)
}
