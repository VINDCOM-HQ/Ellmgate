use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};

use rusqlite::ErrorCode;

use crate::error::{StoreError, StoreResult};

#[derive(Debug, Default)]
pub struct FaultLatch {
    faulted: AtomicBool,
    corruption: AtomicBool,
    table: Mutex<Option<String>>,
}

impl FaultLatch {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn is_faulted(&self) -> bool {
        self.faulted.load(Ordering::SeqCst)
    }

    pub fn corruption_reported(&self) -> bool {
        self.corruption.load(Ordering::SeqCst)
    }

    fn latch_corruption(&self) -> StoreError {
        self.corruption.store(true, Ordering::SeqCst);
        self.latch(None)
    }

    pub fn table(&self) -> Option<String> {
        self.table
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    pub fn latch(&self, table: Option<&str>) -> StoreError {
        let mut slot = self
            .table
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if !self.faulted.swap(true, Ordering::SeqCst) {
            *slot = table.map(str::to_owned);
        }
        StoreError::Faulted {
            table: slot.clone(),
        }
    }

    pub fn check(&self) -> StoreResult<()> {
        if self.is_faulted() {
            return Err(StoreError::Faulted {
                table: self.table(),
            });
        }
        Ok(())
    }
}

pub fn classify_sql(fault: &FaultLatch, error: rusqlite::Error) -> StoreError {
    match &error {
        rusqlite::Error::QueryReturnedNoRows => StoreError::NotFound,
        rusqlite::Error::SqliteFailure(failure, _) => match failure.code {
            ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked => StoreError::Busy,
            ErrorCode::ConstraintViolation => StoreError::Constraint,
            ErrorCode::DatabaseCorrupt | ErrorCode::NotADatabase => fault.latch_corruption(),
            _ => StoreError::Sqlite(error.to_string()),
        },
        _ => StoreError::Sqlite(error.to_string()),
    }
}

pub fn map_sql<T>(fault: &FaultLatch, result: rusqlite::Result<T>) -> StoreResult<T> {
    result.map_err(|error| classify_sql(fault, error))
}

pub fn latch_crypto<T>(fault: &FaultLatch, table: &str, result: StoreResult<T>) -> StoreResult<T> {
    result.map_err(|error| match error {
        StoreError::Faulted { .. } => fault.latch(Some(table)),
        other => other,
    })
}
