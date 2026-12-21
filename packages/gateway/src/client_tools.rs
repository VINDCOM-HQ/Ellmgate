use crate::providers::{ProviderError, UpstreamFault};
use serde::de::{Deserialize, Deserializer, Error, MapAccess, SeqAccess, Visitor};
use std::collections::HashSet;
use std::fmt;

pub(crate) const MAX_CALLS: usize = 32;
pub(crate) const MAX_ARGUMENTS: usize = 64 * 1024;
const MAX_BATCH: usize = 256 * 1024;
const MAX_FRAGMENTS: usize = 16_384;

#[derive(Default)]
pub(crate) struct Limits {
    bytes: usize,
    fragments: usize,
    calls: usize,
}

impl Limits {
    pub(crate) fn begin(&mut self) -> bool {
        self.calls += 1;
        self.calls <= MAX_CALLS
    }

    pub(crate) fn charge(&mut self, bytes: usize) -> bool {
        self.bytes = self.bytes.saturating_add(bytes);
        self.fragments += 1;
        self.bytes <= MAX_BATCH && self.fragments <= MAX_FRAGMENTS
    }

    pub(crate) fn started(&self) -> bool {
        self.calls > 0 || self.fragments > 0
    }
}

pub(crate) fn invalid_call() -> ProviderError {
    ProviderError::Upstream(UpstreamFault::UnreadableReply)
}

struct Unambiguous;

impl<'de> Deserialize<'de> for Unambiguous {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        d.deserialize_any(Self)
    }
}

impl<'de> Visitor<'de> for Unambiguous {
    type Value = Self;
    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("unambiguous JSON")
    }
    fn visit_map<M: MapAccess<'de>>(self, mut map: M) -> Result<Self, M::Error> {
        let mut keys = HashSet::new();
        while let Some(key) = map.next_key::<String>()? {
            if !keys.insert(key) {
                return Err(M::Error::custom("duplicate field"));
            }
            map.next_value::<Self>()?;
        }
        Ok(self)
    }
    fn visit_seq<S: SeqAccess<'de>>(self, mut seq: S) -> Result<Self, S::Error> {
        while seq.next_element::<Self>()?.is_some() {}
        Ok(self)
    }
    fn visit_bool<E>(self, _: bool) -> Result<Self, E> {
        Ok(self)
    }
    fn visit_str<E>(self, _: &str) -> Result<Self, E> {
        Ok(self)
    }
    fn visit_u64<E>(self, _: u64) -> Result<Self, E> {
        Ok(self)
    }
    fn visit_i64<E>(self, _: i64) -> Result<Self, E> {
        Ok(self)
    }
    fn visit_f64<E>(self, _: f64) -> Result<Self, E> {
        Ok(self)
    }
    fn visit_unit<E>(self) -> Result<Self, E> {
        Ok(self)
    }
}

pub(crate) fn unambiguous(raw: &str) -> bool {
    serde_json::from_str::<Unambiguous>(raw).is_ok()
}

pub(crate) fn valid_arguments(raw: &str) -> bool {
    raw.len() <= MAX_ARGUMENTS && raw.trim_start().starts_with('{') && unambiguous(raw)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn malformed_nested_duplicate_or_oversized_arguments_are_rejected() {
        for raw in [
            r#"{"path":"a","p\u0061th":"b"}"#,
            r#"{"nested":[{"n":1,"n":2}]}"#,
            "[]",
            "null",
            "{",
            "{}{}",
        ] {
            assert!(!valid_arguments(raw));
        }
        assert!(valid_arguments("{}"));
        assert!(valid_arguments(r#"{"path":".","offset":1}"#));
        assert!(!valid_arguments(&format!(
            r#"{{"path":"{}"}}"#,
            "a".repeat(MAX_ARGUMENTS)
        )));
    }

    #[test]
    fn aggregate_and_count_limits_are_bounded() {
        let mut limits = Limits::default();
        for _ in 0..MAX_CALLS {
            assert!(limits.begin());
        }
        assert!(!limits.begin());
        assert!(limits.charge(MAX_BATCH));
        assert!(!limits.charge(1));
    }
}
