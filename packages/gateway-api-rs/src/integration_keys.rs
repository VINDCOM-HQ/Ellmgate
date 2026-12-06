use serde::{Deserialize, Serialize};

pub const MIN_SELF_ROTATION_OVERLAP_SECONDS: u32 = 1;
pub const MAX_ROTATION_OVERLAP_SECONDS: u32 = 86_400;
pub const IDEMPOTENCY_KEY_PATTERN: &str = "^[A-Za-z0-9_-]{16,128}$";
pub const IDEMPOTENCY_KEY_HEADER: &str = "idempotency-key";

#[must_use]
pub fn valid_idempotency_key(value: &str) -> bool {
    (16..=128).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RotateIntegrationKeyRequest {
    #[serde(default)]
    pub overlap_seconds: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct IntegrationKeyRotationDue {
    pub due: bool,
    pub due_at: Option<crate::common::Instant>,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct RotatedIntegrationKey {
    pub plaintext_token: String,
}

impl std::fmt::Debug for RotatedIntegrationKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("RotatedIntegrationKey")
            .field("plaintext_token", &"[redacted]")
            .finish()
    }
}
