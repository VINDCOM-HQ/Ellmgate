use serde_json::Value;

pub use crate::event_kind::{EventKind, Scope, Visibility};
pub use crate::extensions::{COMMUNITY_EDITION, ENTERPRISE_EDITION, EngineExtensions};
pub use crate::security_seam::{
    BlockedFinding, CommunitySecurityHooks, PolicySource, PreflightBlock, PromptPreflight,
    SecurityHooks, credential_floor_rejection,
};

#[must_use]
pub fn effective_config(directory: &str) -> Value {
    crate::config_get::config_get_internal(directory)
}

#[must_use]
pub fn policy_source() -> PolicySource {
    crate::security_seam::policy_source()
}

#[must_use]
pub fn redact_tool_output_secrets() -> bool {
    crate::config_get::managed_redact_tool_output_secrets()
}

pub fn publish_event(directory: &str, kind: EventKind, properties: Value) {
    crate::event_hub::publish(directory, kind, properties);
}
