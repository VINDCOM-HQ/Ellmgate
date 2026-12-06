use std::fs::{File, TryLockError};
use std::path::{Path, PathBuf};

use crate::error::{StoreResult, io_error};
use crate::private_fs::open_private_lock_file;

pub const STORE_LOCK_FILE: &str = ".store.lock";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LockMode {
    Shared,
    Exclusive,
}

#[derive(Debug)]
pub struct StoreLock {
    file: File,
    mode: LockMode,
}

impl StoreLock {
    pub fn path(root: &Path) -> PathBuf {
        root.join(STORE_LOCK_FILE)
    }

    pub fn acquire(root: &Path, mode: LockMode) -> StoreResult<Self> {
        let file = open_private_lock_file(&Self::path(root))?;
        let result = match mode {
            LockMode::Shared => file.lock_shared(),
            LockMode::Exclusive => file.lock(),
        };
        result.map_err(|error| io_error("could not lock the session store", error))?;
        Ok(Self { file, mode })
    }

    pub fn try_acquire(root: &Path, mode: LockMode) -> StoreResult<Option<Self>> {
        let file = open_private_lock_file(&Self::path(root))?;
        let result = match mode {
            LockMode::Shared => file.try_lock_shared(),
            LockMode::Exclusive => file.try_lock(),
        };
        match result {
            Ok(()) => Ok(Some(Self { file, mode })),
            Err(TryLockError::WouldBlock) => Ok(None),
            Err(TryLockError::Error(error)) => {
                Err(io_error("could not lock the session store", error))
            }
        }
    }

    pub fn mode(&self) -> LockMode {
        self.mode
    }

    pub fn release(self) -> StoreResult<()> {
        self.file
            .unlock()
            .map_err(|error| io_error("could not unlock the session store", error))
    }
}

impl Drop for StoreLock {
    fn drop(&mut self) {
        let _ = self.file.unlock();
    }
}
