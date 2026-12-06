use std::path::Path;

use rusqlite::{Connection, ErrorCode, OpenFlags};

use crate::error::StoreError;
use crate::faults::FaultLatch;

const INTEGRITY_OK: &str = "ok";

pub(crate) fn confirmed_at_open(
    fault: &FaultLatch,
    database: &Path,
    error: StoreError,
) -> StoreError {
    let reported = matches!(error, StoreError::Faulted { .. }) && fault.corruption_reported();
    if reported && damage_confirmed(database) {
        return StoreError::Corrupt;
    }
    error
}

fn damage_confirmed(database: &Path) -> bool {
    let Ok(conn) = Connection::open_with_flags(
        database,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    ) else {
        return false;
    };
    match conn.query_row("PRAGMA quick_check(1)", [], |row| row.get::<_, String>(0)) {
        Ok(verdict) => verdict != INTEGRITY_OK,
        Err(error) => is_damage(&error),
    }
}

fn is_damage(error: &rusqlite::Error) -> bool {
    matches!(
        error,
        rusqlite::Error::SqliteFailure(failure, _)
            if matches!(failure.code, ErrorCode::DatabaseCorrupt | ErrorCode::NotADatabase)
    )
}
