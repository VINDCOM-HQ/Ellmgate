use std::cmp::Ordering;
use std::fmt;
use std::str::FromStr;

use crate::clock::EidStamp;
use crate::codec::{
    ID_LEN, MAX_RANDOM, MAX_SEQUENCE, MAX_TIME_MS, SEPARATOR, TAG_LEN, decode_body, encode_body,
};
use crate::error::EidError;
use crate::kind::EidKind;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Eid {
    kind: EidKind,
    time_ms: u64,
    sequence: u16,
    random: u128,
}

impl Eid {
    pub fn from_parts(
        kind: EidKind,
        time_ms: u64,
        sequence: u16,
        random: u128,
    ) -> Result<Self, EidError> {
        if time_ms > MAX_TIME_MS {
            return Err(EidError::TimeOutOfRange);
        }
        if sequence > MAX_SEQUENCE {
            return Err(EidError::SequenceOutOfRange);
        }
        if random > MAX_RANDOM {
            return Err(EidError::RandomOutOfRange);
        }
        Ok(Self {
            kind,
            time_ms,
            sequence,
            random,
        })
    }

    pub(crate) const fn from_stamp(kind: EidKind, stamp: EidStamp, random: u128) -> Self {
        Self {
            kind,
            time_ms: stamp.time_ms(),
            sequence: stamp.sequence(),
            random: random & MAX_RANDOM,
        }
    }

    pub fn parse(value: &str) -> Result<Self, EidError> {
        let bytes = value.as_bytes();
        if bytes.len() != ID_LEN {
            return Err(EidError::Length);
        }
        let (tag, rest) = bytes.split_at(TAG_LEN);
        let (separator, body) = rest.split_at(1);
        if separator != [SEPARATOR] {
            return Err(EidError::Separator);
        }
        let kind = std::str::from_utf8(tag)
            .ok()
            .and_then(EidKind::from_tag)
            .ok_or(EidError::UnknownTag)?;
        let (time_ms, sequence, random) = decode_body(body)?;
        Self::from_parts(kind, time_ms, sequence, random)
    }

    pub fn parse_kind(value: &str, expected: EidKind) -> Result<Self, EidError> {
        let eid = Self::parse(value)?;
        if eid.kind == expected {
            Ok(eid)
        } else {
            Err(EidError::WrongKind {
                expected,
                found: eid.kind,
            })
        }
    }

    pub const fn kind(&self) -> EidKind {
        self.kind
    }

    pub const fn time_ms(&self) -> u64 {
        self.time_ms
    }

    pub const fn sequence(&self) -> u16 {
        self.sequence
    }

    pub const fn random(&self) -> u128 {
        self.random
    }

    pub fn body(&self) -> String {
        encode_body(self.time_ms, self.sequence, self.random)
    }
}

impl fmt::Display for Eid {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            formatter,
            "{}{}{}",
            self.kind.tag(),
            char::from(SEPARATOR),
            self.body()
        )
    }
}

impl FromStr for Eid {
    type Err = EidError;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        Self::parse(value)
    }
}

impl Ord for Eid {
    fn cmp(&self, other: &Self) -> Ordering {
        self.kind
            .tag()
            .cmp(other.kind.tag())
            .then(self.time_ms.cmp(&other.time_ms))
            .then(self.sequence.cmp(&other.sequence))
            .then(self.random.cmp(&other.random))
    }
}

impl PartialOrd for Eid {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

pub fn is_eid(value: &str, kind: EidKind) -> bool {
    Eid::parse_kind(value, kind).is_ok()
}

pub fn eid_time_ms(value: &str) -> Option<u64> {
    Eid::parse(value).ok().map(|eid| eid.time_ms)
}
