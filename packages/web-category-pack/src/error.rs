use std::fmt;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PackError {
    TooLarge(usize),
    Truncated(&'static str),
    BadMagic,
    UnsupportedVersion(u16),
    ReservedNotZero,
    InvalidCategoryCount(u16),
    InvalidCategoryId,
    DuplicateCategoryId,
    EntryTableLength,
    NotSortedOrUnique(usize),
    InvalidCategoryMask(usize),
    UnknownFlags(usize),
}

impl fmt::Display for PackError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::TooLarge(size) => write!(formatter, "category pack is too large ({size} bytes)"),
            Self::Truncated(part) => write!(formatter, "category pack is truncated in the {part}"),
            Self::BadMagic => write!(formatter, "category pack has a bad magic number"),
            Self::UnsupportedVersion(version) => {
                write!(
                    formatter,
                    "category pack format version {version} is not supported"
                )
            }
            Self::ReservedNotZero => write!(formatter, "category pack reserved field is not zero"),
            Self::InvalidCategoryCount(count) => {
                write!(formatter, "category pack declares {count} categories")
            }
            Self::InvalidCategoryId => {
                write!(formatter, "category pack has an invalid category id")
            }
            Self::DuplicateCategoryId => {
                write!(formatter, "category pack has a duplicate category id")
            }
            Self::EntryTableLength => write!(
                formatter,
                "category pack entry table length does not match the entry count"
            ),
            Self::NotSortedOrUnique(index) => write!(
                formatter,
                "category pack entry {index} is not sorted and unique"
            ),
            Self::InvalidCategoryMask(index) => write!(
                formatter,
                "category pack entry {index} has an invalid category mask"
            ),
            Self::UnknownFlags(index) => {
                write!(formatter, "category pack entry {index} has unknown flags")
            }
        }
    }
}

impl std::error::Error for PackError {}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SafetyNetError {
    pub line: usize,
}

impl fmt::Display for SafetyNetError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            formatter,
            "safety net line {} is not a valid domain",
            self.line
        )
    }
}

impl std::error::Error for SafetyNetError {}
