use ellmgate_engine_store::{FaultLatch, StoreError};

const MAX_TABLE_LEN: usize = 64;

pub(super) fn table_label(table: Option<&str>) -> &str {
    match table {
        None => "none",
        Some(name) if is_plain_table(name) => name,
        Some(_) => "other",
    }
}

fn is_plain_table(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= MAX_TABLE_LEN
        && name
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte == b'-' || byte == b'_')
}

fn error_kind(error: &StoreError) -> &'static str {
    match error {
        StoreError::Faulted { .. } => "integrity",
        StoreError::StoreIdMismatch => "store_mismatch",
        StoreError::Corrupt => "corrupt",
        StoreError::Io(_) => "io",
        StoreError::Sqlite(_) => "sqlite",
        _ => "other",
    }
}

pub(crate) fn report_store_fault(operation: &'static str, fault: &FaultLatch, error: &StoreError) {
    let table = fault.table();
    tracing::error!(
        event = "local_storage",
        outcome = "faulted",
        operation,
        table = table_label(table.as_deref()),
        code = error.code(),
        kind = error_kind(error),
        "local storage hit an integrity or I/O failure and is disabled until the engine restarts"
    );
}

pub(crate) fn report_store_refusal(operation: &'static str, fault: &FaultLatch) {
    let table = fault.table();
    tracing::debug!(
        event = "local_storage",
        outcome = "refused",
        operation,
        table = table_label(table.as_deref()),
        "local storage refused an operation because an earlier failure disabled it"
    );
}

#[cfg(test)]
#[path = "fault_log_tests.rs"]
mod tests;
