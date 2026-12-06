mod clock;
mod codec;
mod eid;
mod error;
mod kind;
mod mint;
#[cfg(feature = "serde")]
mod serde_impl;

pub use clock::{EidClock, EidStamp};
pub use codec::{
    ALPHABET, BODY_LEN, ID_LEN, MAX_RANDOM, MAX_SEQUENCE, MAX_TIME_MS, SEPARATOR, TAG_LEN,
};
pub use eid::{Eid, eid_time_ms, is_eid};
pub use error::EidError;
pub use kind::EidKind;
pub use mint::{compose, mint, mint_string};

#[cfg(test)]
#[path = "clock_tests.rs"]
mod clock_tests;
#[cfg(test)]
#[path = "eid_tests.rs"]
mod eid_tests;
