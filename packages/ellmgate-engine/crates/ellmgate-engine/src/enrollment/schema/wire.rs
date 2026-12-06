use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Deserializer, Serialize};

use crate::enrollment::console_url::{is_canonical, normalize_console_url};

const MAX_CONSOLE_HOST_LEN: usize = 260;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(in crate::enrollment) struct WireError(&'static str);

impl WireError {
    pub(in crate::enrollment) const fn from_static(message: &'static str) -> Self {
        Self(message)
    }
}

impl std::fmt::Display for WireError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.0)
    }
}

impl std::error::Error for WireError {}

type Pattern = LazyLock<Option<Regex>>;

static UUID: Pattern = LazyLock::new(|| {
    Regex::new("^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$").ok()
});
static RFC3339: Pattern = LazyLock::new(|| {
    Regex::new(
        r"^([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2}):([0-9]{2})(\.[0-9]{1,9})?Z$",
    )
    .ok()
});
static KID: Pattern = LazyLock::new(|| Regex::new("^k1_[A-Za-z0-9_-]{16}$").ok());
static BASE64URL_32_BYTES: Pattern = LazyLock::new(|| Regex::new("^[A-Za-z0-9_-]{43}$").ok());
static FINGERPRINT: Pattern = LazyLock::new(|| Regex::new("^[0-9a-f]{32}$").ok());
static CONSOLE_HOST: Pattern = LazyLock::new(|| {
    Regex::new(
        r"^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*|\[[0-9a-f:.]+\])(?::[0-9]{1,5})?$",
    )
    .ok()
});

fn matches(pattern: &Pattern, value: &str) -> bool {
    pattern.as_ref().is_some_and(|regex| regex.is_match(value))
}

fn is_uuid(value: &str) -> bool {
    matches(&UUID, value)
}

fn is_kid(value: &str) -> bool {
    matches(&KID, value)
}

fn is_base64url_32_bytes(value: &str) -> bool {
    matches(&BASE64URL_32_BYTES, value)
}

fn is_fingerprint(value: &str) -> bool {
    matches(&FINGERPRINT, value)
}

fn is_console_host(value: &str) -> bool {
    value.len() <= MAX_CONSOLE_HOST_LEN && matches(&CONSOLE_HOST, value)
}

fn is_leap_year(year: u32) -> bool {
    (year.is_multiple_of(4) && !year.is_multiple_of(100)) || year.is_multiple_of(400)
}

fn days_in_month(year: u32, month: u32) -> u32 {
    match month {
        2 if is_leap_year(year) => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

fn is_rfc3339(value: &str) -> bool {
    let Some(captures) = RFC3339.as_ref().and_then(|regex| regex.captures(value)) else {
        return false;
    };
    let number = |index: usize| {
        captures
            .get(index)
            .and_then(|group| group.as_str().parse::<u32>().ok())
    };
    let (Some(year), Some(month), Some(day), Some(hour), Some(minute), Some(second)) = (
        number(1),
        number(2),
        number(3),
        number(4),
        number(5),
        number(6),
    ) else {
        return false;
    };
    (1..=12).contains(&month)
        && (1..=days_in_month(year, month)).contains(&day)
        && hour <= 23
        && minute <= 59
        && second <= 59
}

macro_rules! validated_string {
    ($name:ident, $check:path, $message:literal) => {
        #[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
        #[serde(try_from = "String", into = "String")]
        pub(in crate::enrollment) struct $name(String);

        impl TryFrom<String> for $name {
            type Error = WireError;

            fn try_from(value: String) -> Result<Self, Self::Error> {
                if $check(&value) {
                    Ok(Self(value))
                } else {
                    Err(WireError($message))
                }
            }
        }

        impl From<$name> for String {
            fn from(value: $name) -> Self {
                value.0
            }
        }

        impl AsRef<str> for $name {
            fn as_ref(&self) -> &str {
                &self.0
            }
        }
    };
}

validated_string!(Uuid, is_uuid, "expected a lowercase RFC 9562 UUID");

validated_string!(
    Rfc3339Timestamp,
    is_rfc3339,
    "expected an RFC 3339 timestamp"
);
validated_string!(Kid, is_kid, "expected a config signing key id");
validated_string!(
    PublicKeyB64,
    is_base64url_32_bytes,
    "expected a base64url Ed25519 public key"
);
validated_string!(
    ServerProof,
    is_base64url_32_bytes,
    "expected a base64url HMAC-SHA256 proof"
);
validated_string!(
    DeploymentFingerprint,
    is_fingerprint,
    "expected a 128-bit hex deployment fingerprint"
);
validated_string!(
    ConsoleHost,
    is_console_host,
    "expected a lowercase ASCII console host"
);
validated_string!(
    CanonicalConsoleUrl,
    is_canonical,
    "expected a canonical console URL"
);

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(try_from = "String", into = "String")]
pub(in crate::enrollment) struct ConsoleUrl(String);

impl TryFrom<String> for ConsoleUrl {
    type Error = WireError;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        normalize_console_url(&value)
            .map(Self)
            .map_err(|_| WireError("expected a valid console URL"))
    }
}

impl From<ConsoleUrl> for String {
    fn from(value: ConsoleUrl) -> Self {
        value.0
    }
}

impl AsRef<str> for ConsoleUrl {
    fn as_ref(&self) -> &str {
        &self.0
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(in crate::enrollment) struct SigningKey {
    pub(in crate::enrollment) kid: Kid,
    pub(in crate::enrollment) public_key: PublicKeyB64,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(in crate::enrollment) enum EnrollmentSource {
    Mdm,
    User,
}

pub(in crate::enrollment) fn present<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    T::deserialize(deserializer).map(Some)
}
