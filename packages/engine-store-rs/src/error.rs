use std::fmt;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StoreError {
    NewerSchema { found: i64, supported: i64 },
    UnsupportedFilesystem { filesystem: String },
    SessionBusy,
    LeaseLost,
    Conflict,
    NotFound,
    Busy,
    Constraint,
    InvalidInput(&'static str),
    StoreIdMismatch,
    Corrupt,
    Faulted { table: Option<String> },
    Io(String),
    Sqlite(String),
}

impl StoreError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::NewerSchema { .. } => "storage_newer_schema",
            Self::UnsupportedFilesystem { .. } => "storage_unsupported_filesystem",
            Self::SessionBusy => "session_busy",
            Self::LeaseLost => "session_lease_lost",
            Self::Conflict => "conflict",
            Self::NotFound => "not_found",
            Self::Busy => "storage_busy",
            Self::Constraint => "storage_constraint",
            Self::InvalidInput(_) => "invalid_input",
            Self::StoreIdMismatch => "storage_store_mismatch",
            Self::Corrupt => "storage_corrupt",
            Self::Faulted { .. } => "storage_fault",
            Self::Io(_) => "storage_io",
            Self::Sqlite(_) => "storage_error",
        }
    }

    pub fn latches_fault(&self) -> bool {
        matches!(
            self,
            Self::Faulted { .. } | Self::StoreIdMismatch | Self::Corrupt
        )
    }
}

impl fmt::Display for StoreError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NewerSchema { found, supported } => write!(
                formatter,
                "Ellmgate was updated, restart (store schema {found}, this engine supports {supported})"
            ),
            Self::UnsupportedFilesystem { filesystem } => write!(
                formatter,
                "the session store cannot live on a network filesystem ({filesystem})"
            ),
            Self::SessionBusy => {
                formatter.write_str("the session is running a turn in another process")
            }
            Self::LeaseLost => formatter.write_str("the session turn lease is no longer held"),
            Self::Conflict => formatter.write_str("the record changed since it was read"),
            Self::NotFound => formatter.write_str("the record does not exist"),
            Self::Busy => formatter.write_str("the session store is busy"),
            Self::Constraint => formatter.write_str("the session store refused the change"),
            Self::InvalidInput(what) => write!(formatter, "invalid store input: {what}"),
            Self::StoreIdMismatch => {
                formatter.write_str("the session store does not belong to this storage root")
            }
            Self::Corrupt => formatter.write_str("the session store database is damaged"),
            Self::Faulted { table } => match table {
                Some(table) => write!(formatter, "the session store is faulted ({table})"),
                None => formatter.write_str("the session store is faulted"),
            },
            Self::Io(message) => write!(formatter, "session store file error: {message}"),
            Self::Sqlite(message) => write!(formatter, "session store error: {message}"),
        }
    }
}

impl std::error::Error for StoreError {}

pub type StoreResult<T> = Result<T, StoreError>;

pub(crate) fn io_error(action: &str, error: std::io::Error) -> StoreError {
    StoreError::Io(format!("{action}: {error}"))
}
