use std::fmt;

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub enum UnreadableReason {
    KeyMalformed,
    KeyMissing,
    KeyRejected,
    IncompatibleData,
}

impl UnreadableReason {
    pub const ALL: [Self; 4] = [
        Self::KeyMalformed,
        Self::KeyMissing,
        Self::KeyRejected,
        Self::IncompatibleData,
    ];

    pub const fn code(self) -> &'static str {
        match self {
            Self::KeyMalformed => "key_malformed",
            Self::KeyMissing => "key_missing",
            Self::KeyRejected => "key_rejected",
            Self::IncompatibleData => "incompatible_data",
        }
    }

    pub fn from_code(code: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|reason| reason.code() == code)
    }

    const fn message(self) -> &'static str {
        match self {
            Self::KeyMalformed => crate::INVALID_KEY,
            Self::KeyMissing => crate::MISSING_KEY,
            Self::KeyRejected => {
                "the local storage encryption key in the operating-system credential store does not open the existing local data"
            }
            Self::IncompatibleData => {
                "the existing local data was written in a format this version of Ellmgate cannot open"
            }
        }
    }
}

#[derive(Debug)]
pub struct StorageUnreadable {
    reason: UnreadableReason,
}

impl StorageUnreadable {
    pub fn reason(&self) -> UnreadableReason {
        self.reason
    }
}

impl fmt::Display for StorageUnreadable {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.reason.message())
    }
}

impl std::error::Error for StorageUnreadable {}

pub fn unreadable(reason: UnreadableReason) -> anyhow::Error {
    anyhow::Error::new(StorageUnreadable { reason })
}

pub fn unreadable_reason(error: &anyhow::Error) -> Option<UnreadableReason> {
    error
        .downcast_ref::<StorageUnreadable>()
        .or_else(|| {
            error
                .chain()
                .find_map(|cause| cause.downcast_ref::<StorageUnreadable>())
        })
        .map(StorageUnreadable::reason)
}

#[derive(Debug)]
pub struct StorageUnavailable;

impl fmt::Display for StorageUnavailable {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(
            "local storage is unavailable right now and nothing was changed; unlock the operating-system credential store if it is locked, then try again",
        )
    }
}

impl std::error::Error for StorageUnavailable {}

pub fn is_unavailable(error: &anyhow::Error) -> bool {
    error.downcast_ref::<StorageUnavailable>().is_some()
}
