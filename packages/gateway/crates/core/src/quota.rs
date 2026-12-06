use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

pub const QUOTA_EXCEEDED_CODE: &str = "quota_exceeded";
pub const QUOTA_EXCEEDED_TYPE: &str = "insufficient_quota";
pub const ACCOUNT_SUSPENDED_CODE: &str = "account_suspended";
pub const ACCOUNT_SUSPENDED_TYPE: &str = "permission_error";
pub const ACCOUNT_SUSPENDED_MESSAGE: &str = "Your account has been suspended by your organisation.";
pub const QUOTA_RETRY_AFTER_UNKNOWN_SECONDS: u64 = 3_600;
pub const QUOTA_EXCEEDED_MESSAGE: &str = "Usage limit reached";

#[must_use]
pub fn account_suspended_body() -> crate::error::OpenAiErrorEnvelope {
    crate::error::openai_error_envelope(
        ACCOUNT_SUSPENDED_MESSAGE,
        ACCOUNT_SUSPENDED_TYPE,
        None,
        Some(ACCOUNT_SUSPENDED_CODE),
    )
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum QuotaLimitKind {
    Tokens,
    Cost,
}

impl QuotaLimitKind {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Tokens => "tokens",
            Self::Cost => "cost",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QuotaDenial {
    pub name: Option<String>,
    pub kind: QuotaLimitKind,
    pub blocked_until: Option<String>,
}

impl Default for QuotaDenial {
    fn default() -> Self {
        Self {
            name: None,
            kind: QuotaLimitKind::Tokens,
            blocked_until: None,
        }
    }
}

impl QuotaDenial {
    #[must_use]
    pub fn limit_json(&self) -> Value {
        json!({
            "name": self.name,
            "kind": self.kind.as_str(),
            "blockedUntil": self.blocked_until,
        })
    }

    #[must_use]
    pub fn retry_after_seconds(&self, now: chrono::DateTime<chrono::Utc>) -> u64 {
        self.blocked_until
            .as_deref()
            .and_then(|until| chrono::DateTime::parse_from_rfc3339(until).ok())
            .map(|until| {
                let millis = (until.with_timezone(&chrono::Utc) - now).num_milliseconds();
                u64::try_from(millis).unwrap_or(0).div_ceil(1_000).max(1)
            })
            .unwrap_or(QUOTA_RETRY_AFTER_UNKNOWN_SECONDS)
    }

    #[must_use]
    pub fn error_body(&self) -> crate::error::OpenAiErrorEnvelope {
        crate::error::openai_error_envelope(
            QUOTA_EXCEEDED_MESSAGE,
            QUOTA_EXCEEDED_TYPE,
            None,
            Some(QUOTA_EXCEEDED_CODE),
        )
    }
}

#[must_use]
pub fn normalise_blocked_until(raw: Option<&str>) -> Option<String> {
    let trimmed = raw?.trim();
    chrono::DateTime::parse_from_rfc3339(trimmed)
        .ok()
        .map(|parsed| {
            parsed
                .with_timezone(&chrono::Utc)
                .to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
        })
}

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct QuotaLimitWire {
    pub name: Option<String>,
    pub kind: QuotaLimitKind,
    #[serde(rename = "blockedUntil")]
    pub blocked_until: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kind_reads_only_the_closed_wire_names() {
        for (raw, kind) in [
            ("tokens", QuotaLimitKind::Tokens),
            ("cost", QuotaLimitKind::Cost),
        ] {
            assert_eq!(
                serde_json::from_value::<QuotaLimitKind>(json!(raw)).unwrap(),
                kind
            );
        }
        for raw in ["Token", "budget", "spend", "requests"] {
            assert!(
                serde_json::from_value::<QuotaLimitKind>(json!(raw)).is_err(),
                "{raw}"
            );
        }
    }

    #[test]
    fn error_body_matches_the_contract_shape() {
        let denial = QuotaDenial {
            name: Some("Team".into()),
            kind: QuotaLimitKind::Cost,
            blocked_until: Some("2026-10-07T00:00:00Z".into()),
        };
        let body = serde_json::to_value(denial.error_body()).expect("envelope");
        assert_eq!(
            body,
            json!({
                "error": {
                    "message": "Usage limit reached",
                    "type": "insufficient_quota",
                    "param": null,
                    "code": "quota_exceeded",
                }
            })
        );
    }

    #[test]
    fn absent_fields_serialise_as_null_in_the_limit_object() {
        let limit = QuotaDenial::default().limit_json();
        assert_eq!(limit["name"], Value::Null);
        assert_eq!(limit["kind"], "tokens");
        assert_eq!(limit["blockedUntil"], Value::Null);
    }

    #[test]
    fn blocked_until_is_normalised_to_utc_and_garbage_is_dropped() {
        assert_eq!(
            normalise_blocked_until(Some("2026-10-07T10:00:00+10:00")),
            Some("2026-10-07T00:00:00Z".into())
        );
        assert_eq!(normalise_blocked_until(Some("tomorrow")), None);
        assert_eq!(normalise_blocked_until(None), None);
    }

    #[test]
    fn limit_wire_reads_the_contract_shape_and_refuses_other_fields() {
        let limit: QuotaLimitWire =
            serde_json::from_value(json!({"name": "A", "kind": "cost", "blockedUntil": "x"}))
                .unwrap();
        assert_eq!(limit.blocked_until.as_deref(), Some("x"));
        assert!(serde_json::from_value::<QuotaLimitWire>(json!({"blocked_until": "y"})).is_err());
        assert!(serde_json::from_value::<QuotaLimitWire>(json!({"name": 5})).is_err());
    }
}
