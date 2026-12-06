mod semver;

use std::cmp::Ordering;

pub use semver::{ParseError, Version, parse};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ClientApiRange {
    pub min: u32,
    pub max: u32,
}

impl ClientApiRange {
    pub fn contains(&self, api_version: u32) -> bool {
        (self.min..=self.max).contains(&api_version)
    }
}

include!(concat!(env!("OUT_DIR"), "/product_version.rs"));

pub fn current() -> &'static str {
    PRODUCT_VERSION
}

pub fn release_line() -> &'static str {
    RELEASE_LINE
}

pub fn channel() -> &'static str {
    CHANNEL
}

pub fn compare(left: &str, right: &str) -> Result<Ordering, ParseError> {
    Ok(parse(left)?.cmp(&parse(right)?))
}
