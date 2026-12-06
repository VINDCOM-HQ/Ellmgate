use std::fmt;

use crate::kind::EidKind;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EidError {
    Length,
    Separator,
    UnknownTag,
    WrongKind { expected: EidKind, found: EidKind },
    InvalidCharacter,
    TimeOutOfRange,
    SequenceOutOfRange,
    RandomOutOfRange,
}

impl fmt::Display for EidError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Length => formatter.write_str("identifier has the wrong length"),
            Self::Separator => formatter.write_str("identifier separator is missing"),
            Self::UnknownTag => formatter.write_str("identifier tag is not recognised"),
            Self::WrongKind { expected, found } => {
                write!(
                    formatter,
                    "identifier is a {found} id, expected a {expected} id"
                )
            }
            Self::InvalidCharacter => {
                formatter.write_str("identifier contains an invalid character")
            }
            Self::TimeOutOfRange => formatter.write_str("identifier time is out of range"),
            Self::SequenceOutOfRange => formatter.write_str("identifier sequence is out of range"),
            Self::RandomOutOfRange => formatter.write_str("identifier random part is out of range"),
        }
    }
}

impl std::error::Error for EidError {}
