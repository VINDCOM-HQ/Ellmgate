use std::fs::File;
use std::path::Path;

use crate::error::{StoreError, StoreResult, io_error};

pub fn prepare_private_root(root: &Path) -> StoreResult<()> {
    let mut builder = std::fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder
        .create(root)
        .map_err(|error| io_error("could not create the store directory", error))?;
    platform::restrict_directory(root)
}

pub fn create_private_file(path: &Path) -> StoreResult<()> {
    match platform::create_new_private_file(path) {
        Ok(file) => {
            drop(file);
            Ok(())
        }
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            platform::restrict_existing_file(path)
        }
        Err(error) => Err(io_error("could not create a private store file", error)),
    }
}

pub fn open_private_lock_file(path: &Path) -> StoreResult<File> {
    platform::open_private_lock_file(path)
}

fn not_regular() -> StoreError {
    StoreError::Io("a store path is not a regular file".to_owned())
}

#[cfg(unix)]
mod platform {
    use std::fs::{File, OpenOptions, Permissions};
    use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
    use std::path::Path;

    use super::not_regular;
    use crate::error::{StoreError, StoreResult, io_error};

    pub(super) fn restrict_directory(root: &Path) -> StoreResult<()> {
        let metadata = std::fs::symlink_metadata(root)
            .map_err(|error| io_error("could not inspect the store directory", error))?;
        if !metadata.is_dir() {
            return Err(StoreError::Io(
                "the store directory is not a directory".to_owned(),
            ));
        }
        std::fs::set_permissions(root, Permissions::from_mode(0o700))
            .map_err(|error| io_error("could not restrict the store directory", error))
    }

    pub(super) fn create_new_private_file(path: &Path) -> std::io::Result<File> {
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create_new(true)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC)
            .open(path)?;
        file.set_permissions(Permissions::from_mode(0o600))?;
        Ok(file)
    }

    fn open_existing(path: &Path, create: bool) -> StoreResult<File> {
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(create)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC)
            .open(path)
            .map_err(|error| io_error("could not open a private store file", error))?;
        let metadata = file
            .metadata()
            .map_err(|error| io_error("could not inspect a private store file", error))?;
        if !metadata.is_file() {
            return Err(not_regular());
        }
        file.set_permissions(Permissions::from_mode(0o600))
            .map_err(|error| io_error("could not restrict a private store file", error))?;
        Ok(file)
    }

    pub(super) fn restrict_existing_file(path: &Path) -> StoreResult<()> {
        open_existing(path, false).map(drop)
    }

    pub(super) fn open_private_lock_file(path: &Path) -> StoreResult<File> {
        open_existing(path, true)
    }
}

#[cfg(target_os = "windows")]
mod platform {
    use std::fs::{File, OpenOptions};
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    use std::path::Path;

    use windows_sys::Win32::Storage::FileSystem::{
        DELETE, FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS,
        FILE_FLAG_OPEN_REPARSE_POINT, FILE_GENERIC_READ, FILE_GENERIC_WRITE, FILE_LIST_DIRECTORY,
        FILE_READ_ATTRIBUTES, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, READ_CONTROL,
        WRITE_DAC,
    };

    use super::not_regular;
    use crate::error::{StoreError, StoreResult, io_error};
    use crate::windows_security::restrict_handle;

    fn reject_reparse(file: &File, directory: bool) -> StoreResult<()> {
        let metadata = file
            .metadata()
            .map_err(|error| io_error("could not inspect a store path", error))?;
        if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(StoreError::Io("refusing a store reparse point".to_owned()));
        }
        if directory && !metadata.is_dir() {
            return Err(StoreError::Io(
                "the store directory is not a directory".to_owned(),
            ));
        }
        if !directory && !metadata.is_file() {
            return Err(not_regular());
        }
        Ok(())
    }

    pub(super) fn restrict_directory(root: &Path) -> StoreResult<()> {
        let file = OpenOptions::new()
            .access_mode(READ_CONTROL | WRITE_DAC | FILE_READ_ATTRIBUTES | FILE_LIST_DIRECTORY)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
            .open(root)
            .map_err(|error| io_error("could not open the store directory", error))?;
        reject_reparse(&file, true)?;
        restrict_handle(&file, true)
    }

    pub(super) fn create_new_private_file(path: &Path) -> std::io::Result<File> {
        let file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .access_mode(FILE_GENERIC_WRITE | READ_CONTROL | WRITE_DAC | DELETE)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)?;
        if let Err(error) = restrict_handle(&file, false) {
            drop(file);
            let _ = std::fs::remove_file(path);
            return Err(std::io::Error::other(error.to_string()));
        }
        Ok(file)
    }

    fn open_existing(path: &Path, create: bool) -> StoreResult<File> {
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(create)
            .access_mode(FILE_GENERIC_READ | FILE_GENERIC_WRITE | READ_CONTROL | WRITE_DAC)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)
            .map_err(|error| io_error("could not open a private store file", error))?;
        reject_reparse(&file, false)?;
        restrict_handle(&file, false)?;
        Ok(file)
    }

    pub(super) fn restrict_existing_file(path: &Path) -> StoreResult<()> {
        open_existing(path, false).map(drop)
    }

    pub(super) fn open_private_lock_file(path: &Path) -> StoreResult<File> {
        open_existing(path, true)
    }
}

#[cfg(not(any(unix, target_os = "windows")))]
mod platform {
    use std::fs::File;
    use std::path::Path;

    use crate::error::{StoreError, StoreResult};

    fn unsupported() -> StoreError {
        StoreError::Io("private store files are unavailable on this operating system".to_owned())
    }

    pub(super) fn restrict_directory(_: &Path) -> StoreResult<()> {
        Err(unsupported())
    }

    pub(super) fn create_new_private_file(_: &Path) -> std::io::Result<File> {
        Err(std::io::Error::other(unsupported().to_string()))
    }

    pub(super) fn restrict_existing_file(_: &Path) -> StoreResult<()> {
        Err(unsupported())
    }

    pub(super) fn open_private_lock_file(_: &Path) -> StoreResult<File> {
        Err(unsupported())
    }
}
