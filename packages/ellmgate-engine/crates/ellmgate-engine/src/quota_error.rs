use ellmgate_engine_api::JsonObject;
use ellmgate_gateway_api::turn_events::{QuotaLimit, QuotaLimitKind};
use serde::Deserialize;
use serde_json::{Map, Value, json};

pub const QUOTA_EXCEEDED: &str = "quota_exceeded";
pub const ACCOUNT_SUSPENDED: &str = "account_suspended";
pub const ERROR_NAME: &str = "QuotaExceededError";
pub const SUSPENDED_ERROR_NAME: &str = "AccountSuspendedError";
pub const SUSPENDED_MESSAGE: &str = "Your account has been suspended by your organisation.";
pub const QUOTA_EXCEEDED_MESSAGE: &str = "Usage limit reached";
const MAX_LIMIT_NAME_CHARS: usize = 120;

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct QuotaLimitDetails {
    pub limit: QuotaLimit,
}

impl QuotaLimitDetails {
    #[must_use]
    pub fn from_details(details: Option<&JsonObject>) -> Option<Self> {
        let details = details?;
        serde_json::from_value(Value::Object(details.clone())).ok()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UsageDenial {
    Quota {
        limit: Option<QuotaLimit>,
        retry_after_seconds: Option<u64>,
    },
    Suspended,
}

impl UsageDenial {
    #[must_use]
    pub fn from_code(
        code: Option<&str>,
        details: Option<&JsonObject>,
        retry_after_seconds: Option<u64>,
    ) -> Option<Self> {
        match code? {
            QUOTA_EXCEEDED => Some(Self::Quota {
                limit: QuotaLimitDetails::from_details(details).map(|details| details.limit),
                retry_after_seconds,
            }),
            ACCOUNT_SUSPENDED => Some(Self::Suspended),
            _ => None,
        }
    }

    #[must_use]
    pub fn session_error(&self) -> Value {
        match self {
            Self::Quota {
                limit,
                retry_after_seconds,
            } => quota_session_error(limit.as_ref(), *retry_after_seconds),
            Self::Suspended => suspended_session_error(),
        }
    }
}

fn limit_name(limit: &QuotaLimit) -> Option<String> {
    limit
        .name
        .as_deref()
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .map(|name| name.chars().take(MAX_LIMIT_NAME_CHARS).collect())
}

fn kind_of(limit: Option<&QuotaLimit>) -> QuotaLimitKind {
    limit.map_or(QuotaLimitKind::Tokens, |limit| limit.kind)
}

fn kind_name(kind: QuotaLimitKind) -> &'static str {
    match kind {
        QuotaLimitKind::Tokens => "tokens",
        QuotaLimitKind::Cost => "cost",
    }
}

fn blocked_until(limit: Option<&QuotaLimit>) -> Option<chrono::DateTime<chrono::Utc>> {
    limit.and_then(|limit| limit.blocked_until)
}

#[must_use]
pub fn quota_session_error(limit: Option<&QuotaLimit>, retry_after_seconds: Option<u64>) -> Value {
    let summary = json!({
        "name": limit.and_then(limit_name),
        "kind": kind_name(kind_of(limit)),
        "blockedUntil": blocked_until(limit)
            .map(|until| until.to_rfc3339_opts(chrono::SecondsFormat::Secs, true)),
    });
    let mut data = Map::new();
    data.insert(
        String::from("message"),
        Value::String(QUOTA_EXCEEDED_MESSAGE.to_string()),
    );
    data.insert(String::from("limit"), summary);
    if let Some(seconds) = retry_after_seconds {
        data.insert(String::from("retryAfterSeconds"), Value::from(seconds));
    }
    json!({ "name": ERROR_NAME, "data": data })
}

#[must_use]
pub fn suspended_session_error() -> Value {
    json!({
        "name": SUSPENDED_ERROR_NAME,
        "data": { "message": SUSPENDED_MESSAGE, "code": ACCOUNT_SUSPENDED },
    })
}

pub fn retry_after_seconds(headers: &reqwest::header::HeaderMap) -> Option<u64> {
    headers
        .get(reqwest::header::RETRY_AFTER)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| {
            crate::enrollment::client::parse_retry_after(value, crate::clock::now_ms() / 1000)
        })
}

pub fn is_denial_error(error: &Value) -> bool {
    matches!(
        error.get("name").and_then(Value::as_str),
        Some(ERROR_NAME) | Some(SUSPENDED_ERROR_NAME)
    )
}

pub fn message_of(error: &Value) -> String {
    error
        .get("data")
        .and_then(|data| data.get("message"))
        .and_then(Value::as_str)
        .unwrap_or(QUOTA_EXCEEDED_MESSAGE)
        .to_string()
}

#[cfg(test)]
#[path = "quota_error_tests.rs"]
mod tests;
