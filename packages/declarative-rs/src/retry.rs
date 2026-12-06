use crate::fields::ResponseHeaders;
use crate::manifest::{Method, RetryPolicy};
use crate::request::{find_header, with_header};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub const MAX_ATTEMPTS: u32 = 5;
pub const MAX_BACKOFF_MS: u64 = 10_000;
pub const MAX_RETRY_AFTER_MS: u64 = 3_600_000;

const RETRYABLE_STATUSES: [u16; 5] = [429, 500, 502, 503, 504];
const RESERVED_HEADERS: [&str; 5] = [
    "authorization",
    "host",
    "content-length",
    "content-type",
    "cookie",
];
const MAX_HEADER_NAME_LEN: usize = 64;

pub enum RetryOutcome<'a> {
    Response {
        status: u16,
        headers: &'a ResponseHeaders,
    },
    TransportError,
}

pub fn may_retry(method: Method, policy: Option<&RetryPolicy>) -> bool {
    policy.is_some_and(|policy| method.is_idempotent() || policy.idempotency_header.is_some())
}

pub fn attempts(policy: Option<&RetryPolicy>) -> u32 {
    policy.map_or(1, |policy| policy.attempts.clamp(1, MAX_ATTEMPTS))
}

pub const NOMINAL_JITTER_PERMILLE: u16 = 500;
const JITTER_FLOOR_PERMILLE: u64 = 800;
const JITTER_SPAN_PERMILLE: u64 = 400;

pub struct WaitInput<'a> {
    pub method: Method,
    pub policy: Option<&'a RetryPolicy>,
    pub attempt: u32,
    pub now_ms: i64,
    pub jitter_permille: u16,
}

pub fn retry_wait_ms(input: &WaitInput<'_>, outcome: &RetryOutcome<'_>) -> Option<u64> {
    let policy = input.policy?;
    if input.attempt >= attempts(Some(policy)) || !may_retry(input.method, Some(policy)) {
        return None;
    }
    let now_ms = input.now_ms;
    let backoff = jittered(
        backoff_ms(policy.backoff_ms.unwrap_or(0), input.attempt),
        input.jitter_permille,
    );
    let RetryOutcome::Response { status, headers } = outcome else {
        return Some(backoff);
    };
    if !RETRYABLE_STATUSES.contains(status) {
        return None;
    }
    Some(
        headers
            .get("retry-after")
            .and_then(|raw| parse_retry_after_ms(raw, now_ms))
            .map_or(backoff, |wait| wait.min(MAX_RETRY_AFTER_MS)),
    )
}

pub fn jittered(nominal: u64, jitter_permille: u16) -> u64 {
    let unit = u64::from(jitter_permille.min(1_000));
    let factor = JITTER_FLOOR_PERMILLE + JITTER_SPAN_PERMILLE * unit / 1_000;
    (nominal.saturating_mul(factor) / 1_000).min(MAX_BACKOFF_MS)
}

pub fn random_jitter_permille() -> u16 {
    let mut bytes = [0u8; 2];
    if getrandom::getrandom(&mut bytes).is_err() {
        return NOMINAL_JITTER_PERMILLE;
    }
    u16::from_le_bytes(bytes) % 1_001
}

pub fn backoff_ms(base: u64, attempt: u32) -> u64 {
    if base == 0 {
        return 0;
    }
    base.saturating_mul(2u64.saturating_pow(attempt.saturating_sub(1)))
        .min(MAX_BACKOFF_MS)
}

pub fn parse_retry_after_ms(raw: &str, now_ms: i64) -> Option<u64> {
    let value = raw.trim();
    if value.is_empty() {
        return None;
    }
    if value.bytes().all(|byte| byte.is_ascii_digit()) {
        return value
            .parse::<u64>()
            .ok()
            .map(|seconds| seconds.saturating_mul(1_000));
    }
    let at = httpdate::parse_http_date(value).ok()?;
    let at_ms = at
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|elapsed| i64::try_from(elapsed.as_millis()).ok())?;
    Some(u64::try_from(at_ms.saturating_sub(now_ms)).unwrap_or(0))
}

pub fn valid_idempotency_header(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= MAX_HEADER_NAME_LEN
        && name.bytes().all(is_token_byte)
        && !RESERVED_HEADERS
            .iter()
            .any(|reserved| reserved.eq_ignore_ascii_case(name))
}

fn is_token_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&byte)
}

pub fn with_idempotency_key(
    headers: &[(String, String)],
    policy: Option<&RetryPolicy>,
    new_key: impl FnOnce() -> Result<String, String>,
) -> Result<Vec<(String, String)>, String> {
    match policy.and_then(|policy| policy.idempotency_header.as_deref()) {
        Some(name) if find_header(headers, name).is_none() => {
            Ok(with_header(headers, name, new_key()?))
        }
        _ => Ok(headers.to_vec()),
    }
}

pub fn new_idempotency_key() -> Result<String, String> {
    let mut bytes = [0u8; 16];
    getrandom::getrandom(&mut bytes)
        .map_err(|_| String::from("could not generate an idempotency key"))?;
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let hex: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
    Ok(format!(
        "{}-{}-{}-{}-{}",
        &hex[0..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..32]
    ))
}

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or(Duration::ZERO)
        .as_millis()
        .try_into()
        .unwrap_or(i64::MAX)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn policy(idempotency_header: Option<&str>) -> RetryPolicy {
        RetryPolicy {
            attempts: 3,
            backoff_ms: Some(100),
            idempotency_header: idempotency_header.map(str::to_string),
        }
    }

    #[test]
    fn retry_after_accepts_delta_seconds_and_every_http_date_form() {
        let now = 1_794_787_200_000;
        assert_eq!(parse_retry_after_ms("4", now), Some(4_000));
        assert_eq!(
            parse_retry_after_ms("Mon, 16 Nov 2026 00:00:09 GMT", now),
            Some(9_000)
        );
        assert_eq!(
            parse_retry_after_ms("Monday, 16-Nov-26 00:00:09 GMT", now),
            Some(9_000)
        );
        assert_eq!(
            parse_retry_after_ms("Mon Nov 16 00:00:09 2026", now),
            Some(9_000)
        );
        assert_eq!(
            parse_retry_after_ms("Sun, 15 Nov 2026 00:00:00 GMT", now),
            Some(0)
        );
        assert_eq!(parse_retry_after_ms("-1", now), None);
        assert_eq!(parse_retry_after_ms("later", now), None);
    }

    #[test]
    fn backoff_is_spread_twenty_per_cent_either_side_of_nominal() {
        assert_eq!(jittered(1_000, NOMINAL_JITTER_PERMILLE), 1_000);
        assert_eq!(jittered(1_000, 0), 800);
        assert_eq!(jittered(1_000, 1_000), 1_200);
        assert_eq!(jittered(1_000, u16::MAX), 1_200);
        assert_eq!(jittered(MAX_BACKOFF_MS, 1_000), MAX_BACKOFF_MS);
        assert!(random_jitter_permille() <= 1_000);
    }

    #[test]
    fn idempotency_header_names_must_be_safe_tokens() {
        assert!(valid_idempotency_header("Idempotency-Key"));
        for bad in [
            "Bad Header",
            "x\r\ny",
            "",
            "Authorization",
            "cookie",
            "Content-Length",
        ] {
            assert!(!valid_idempotency_header(bad), "{bad}");
        }
        assert!(!valid_idempotency_header(&"k".repeat(65)));
    }

    #[test]
    fn a_declared_header_gets_a_key_unless_the_manifest_set_one() {
        let declared = policy(Some("Idempotency-Key"));
        let keyed = with_idempotency_key(&[], Some(&declared), || Ok(String::from("k-1")))
            .unwrap_or_default();
        assert_eq!(find_header(&keyed, "idempotency-key"), Some("k-1"));
        let templated = vec![(String::from("idempotency-key"), String::from("mine"))];
        let kept = with_idempotency_key(&templated, Some(&declared), || Ok(String::from("k-2")))
            .unwrap_or_default();
        assert_eq!(kept, templated);
        let undeclared = with_idempotency_key(&[], Some(&policy(None)), || Ok(String::from("k-3")))
            .unwrap_or_default();
        assert!(undeclared.is_empty());
    }

    #[test]
    fn generated_keys_are_version_4_uuids() {
        let key = new_idempotency_key().unwrap_or_default();
        assert_eq!(key.len(), 36);
        assert_eq!(&key[14..15], "4");
        assert_ne!(key, new_idempotency_key().unwrap_or_default());
    }

    #[test]
    fn non_idempotent_methods_need_a_declared_header() {
        assert!(!may_retry(Method::Post, Some(&policy(None))));
        assert!(!may_retry(Method::Patch, Some(&policy(None))));
        assert!(may_retry(
            Method::Post,
            Some(&policy(Some("Idempotency-Key")))
        ));
        assert!(may_retry(Method::Delete, Some(&policy(None))));
        assert!(!may_retry(Method::Get, None));
    }
}
