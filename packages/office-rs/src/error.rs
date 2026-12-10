use std::fmt;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OfficeError {
    Unsupported(String),
    Limit(String),
    Malformed(String),
    Invalid(String),
}

impl fmt::Display for OfficeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Unsupported(detail) => write!(f, "Not supported: {detail}"),
            Self::Limit(detail) => write!(f, "Refused: {detail}"),
            Self::Malformed(detail) => write!(f, "The file could not be read: {detail}"),
            Self::Invalid(detail) => write!(f, "{detail}"),
        }
    }
}

impl std::error::Error for OfficeError {}

pub type Result<T> = std::result::Result<T, OfficeError>;

pub(crate) fn malformed(detail: impl fmt::Display) -> OfficeError {
    OfficeError::Malformed(detail.to_string())
}
