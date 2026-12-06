use std::sync::LazyLock;

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use regex::Regex;
use serde::{Deserialize, Deserializer};

static UUID: LazyLock<Option<Regex>> = LazyLock::new(|| {
    Regex::new("^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$").ok()
});

static RFC3339: LazyLock<Option<Regex>> = LazyLock::new(|| {
    Regex::new(
        r"^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,9})?(Z|[+-][0-9]{2}:[0-9]{2})$",
    )
    .ok()
});

fn matches(pattern: &LazyLock<Option<Regex>>, value: &str) -> bool {
    pattern.as_ref().is_some_and(|regex| regex.is_match(value))
}

#[must_use]
pub fn uuid(value: &str) -> Option<uuid::Uuid> {
    matches(&UUID, value)
        .then(|| uuid::Uuid::parse_str(value).ok())
        .flatten()
}

#[must_use]
pub fn rfc3339_seconds(value: &str) -> Option<i64> {
    matches(&RFC3339, value)
        .then(|| chrono::DateTime::parse_from_rfc3339(value).ok())
        .flatten()
        .map(|at| at.timestamp())
}

#[must_use]
pub fn canonical_b64url<const N: usize>(value: &str) -> Option<[u8; N]> {
    if value.len() != (N * 4).div_ceil(3) {
        return None;
    }
    let bytes = URL_SAFE_NO_PAD.decode(value).ok()?;
    let fixed = <[u8; N]>::try_from(bytes).ok()?;
    (URL_SAFE_NO_PAD.encode(fixed) == value).then_some(fixed)
}

#[must_use]
pub fn b64url(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

pub fn nullable<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(deserializer)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uuids_must_be_lowercase_hyphenated_and_versioned() {
        let id = "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f";
        assert_eq!(
            uuid(id).map(|parsed| parsed.to_string()),
            Some(id.to_string())
        );
        assert!(uuid(&id.to_uppercase()).is_none());
        assert!(uuid("6f1c2d3e4b5a4c6d9e7f8a9b0c1d2e3f").is_none());
        assert!(uuid("{6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f}").is_none());
        assert!(uuid("6f1c2d3e-4b5a-0c6d-9e7f-8a9b0c1d2e3f").is_none());
    }

    #[test]
    fn instants_need_a_full_rfc3339_timestamp_with_a_zone() {
        assert_eq!(rfc3339_seconds("2027-01-15T08:00:00Z"), Some(1_800_000_000));
        assert_eq!(
            rfc3339_seconds("2027-01-15T09:00:00.123+01:00"),
            Some(1_800_000_000)
        );
        assert!(rfc3339_seconds("2027-01-15").is_none());
        assert!(rfc3339_seconds("2027-01-15T08:00:00").is_none());
        assert!(rfc3339_seconds("2027-01-15 08:00:00Z").is_none());
    }

    #[test]
    fn fixed_base64url_values_must_be_canonical_and_exactly_sized() {
        let encoded = b64url(&[7u8; 32]);
        assert_eq!(canonical_b64url::<32>(&encoded), Some([7u8; 32]));
        assert!(canonical_b64url::<16>(&encoded).is_none());
        assert!(canonical_b64url::<32>(&format!("{encoded}=")).is_none());
        let mut tampered = encoded[..42].to_string();
        tampered.push('B');
        assert!(canonical_b64url::<32>(&tampered).is_none());
        assert!(canonical_b64url::<32>(&encoded.replace('B', "+")).is_none());
        assert_eq!(canonical_b64url::<16>(&b64url(&[1u8; 16])), Some([1u8; 16]));
        assert_eq!(canonical_b64url::<64>(&b64url(&[2u8; 64])), Some([2u8; 64]));
    }

    #[test]
    fn nullable_fields_accept_null_but_not_absence() {
        #[derive(Deserialize)]
        struct Probe {
            #[serde(deserialize_with = "nullable")]
            value: Option<String>,
        }
        let read = |raw: &str| serde_json::from_str::<Probe>(raw).map(|probe| probe.value);
        assert_eq!(read(r#"{"value":null}"#).ok(), Some(None));
        assert_eq!(read(r#"{"value":"x"}"#).ok(), Some(Some("x".to_string())));
        assert!(read("{}").is_err());
    }
}
