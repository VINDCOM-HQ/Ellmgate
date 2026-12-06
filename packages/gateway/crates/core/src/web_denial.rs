use serde::Serialize;
use serde_json::{Map, Value};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum WebDenialReason {
    Category,
    ThreatFeed,
    UnrecognisedHost,
    CheckUnavailable,
    CustomDomain,
    NotAllowlisted,
    TooManyUrls,
    ArgumentsTooDeep,
    UnparseableUrl,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebDenial {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub host: Option<String>,
    pub reason: WebDenialReason,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub category_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub maximum: Option<u64>,
}

impl WebDenial {
    #[must_use]
    pub fn of_host(host: &str, reason: WebDenialReason) -> Self {
        Self {
            host: Some(host.to_string()),
            reason,
            category_id: None,
            maximum: None,
        }
    }

    #[must_use]
    pub fn unchecked(reason: WebDenialReason, maximum: Option<u64>) -> Self {
        Self {
            host: None,
            reason,
            category_id: None,
            maximum,
        }
    }

    #[must_use]
    pub fn details(&self) -> Map<String, Value> {
        match serde_json::to_value(self) {
            Ok(Value::Object(map)) => map,
            _ => Map::new(),
        }
    }
}
