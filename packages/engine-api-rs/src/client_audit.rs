use std::fmt;

use serde::{Deserialize, Serialize};

use crate::timestamp::Timestamp;

pub const MAX_CLIENT_AUDIT_EVENTS: usize = 20;
pub const MAX_CLIENT_AUDIT_REASON_CHARS: usize = 64;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ClientAuditKind {
    LoginSuccess,
    LoginFailure,
    TokenRefresh,
    TokenRefreshFailure,
    Logout,
    UpnHostnameMismatch,
    IntegrityFailure,
    PolicyViolation,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ClientAuditCategory {
    Auth,
    Config,
    Security,
}

impl ClientAuditKind {
    pub const ALL: [Self; 8] = [
        Self::LoginSuccess,
        Self::LoginFailure,
        Self::TokenRefresh,
        Self::TokenRefreshFailure,
        Self::Logout,
        Self::UpnHostnameMismatch,
        Self::IntegrityFailure,
        Self::PolicyViolation,
    ];

    pub const fn event_id(self) -> u16 {
        match self {
            Self::LoginSuccess => 1000,
            Self::LoginFailure => 1001,
            Self::TokenRefresh => 1002,
            Self::TokenRefreshFailure => 1003,
            Self::Logout => 1004,
            Self::UpnHostnameMismatch => 1005,
            Self::IntegrityFailure => 3004,
            Self::PolicyViolation => 9007,
        }
    }

    pub const fn category(self) -> ClientAuditCategory {
        match self {
            Self::LoginSuccess
            | Self::LoginFailure
            | Self::TokenRefresh
            | Self::TokenRefreshFailure
            | Self::Logout
            | Self::UpnHostnameMismatch => ClientAuditCategory::Auth,
            Self::IntegrityFailure => ClientAuditCategory::Config,
            Self::PolicyViolation => ClientAuditCategory::Security,
        }
    }

    pub const fn action(self) -> &'static str {
        match self {
            Self::LoginSuccess => "login_success",
            Self::LoginFailure => "login_failure",
            Self::TokenRefresh => "token_refresh",
            Self::TokenRefreshFailure => "token_refresh_failure",
            Self::Logout => "logout",
            Self::UpnHostnameMismatch => "upn_hostname_mismatch",
            Self::IntegrityFailure => "integrity_failure",
            Self::PolicyViolation => "policy_violation",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InvalidAuditReason;

impl fmt::Display for InvalidAuditReason {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("an audit reason is a lower snake_case code of at most 64 characters")
    }
}

impl std::error::Error for InvalidAuditReason {}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct ClientAuditReason(String);

impl ClientAuditReason {
    pub fn parse(value: &str) -> Result<Self, InvalidAuditReason> {
        let mut bytes = value.bytes();
        let leads_with_letter = bytes.next().is_some_and(|byte| byte.is_ascii_lowercase());
        let rest_is_code =
            bytes.all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_');
        if leads_with_letter && rest_is_code && value.len() <= MAX_CLIENT_AUDIT_REASON_CHARS {
            Ok(Self(value.to_string()))
        } else {
            Err(InvalidAuditReason)
        }
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl TryFrom<String> for ClientAuditReason {
    type Error = InvalidAuditReason;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        Self::parse(&value)
    }
}

impl From<ClientAuditReason> for String {
    fn from(value: ClientAuditReason) -> Self {
        value.0
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ClientAuditEvent {
    pub kind: ClientAuditKind,
    pub occurred_at: Timestamp,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<ClientAuditReason>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ClientAuditEventBatch {
    pub events: Vec<ClientAuditEvent>,
}

impl ClientAuditEventBatch {
    pub fn within_limits(&self) -> bool {
        !self.events.is_empty() && self.events.len() <= MAX_CLIENT_AUDIT_EVENTS
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientAuditAccepted {
    pub accepted: u32,
}
