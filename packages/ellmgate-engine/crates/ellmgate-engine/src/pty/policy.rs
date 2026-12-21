use axum::response::{IntoResponse, Response};
use serde_json::Value;

pub(super) fn allows_raw_shell() -> bool {
    if crate::bot_mode::current().is_bot() {
        return false;
    }
    match crate::managed_overlay::managed_state() {
        crate::managed_overlay::ManagedState::Unmanaged(config) => has_no_managed_controls(&config),
        _ => false,
    }
}

fn has_no_managed_controls(config: &Value) -> bool {
    config
        .as_object()
        .is_some_and(|config| config.keys().all(|key| key == "provider"))
}

pub(super) fn refusal() -> Response {
    crate::api_errors::ApiError::new(crate::api_errors::ErrorCode::Forbidden)
        .with_message("The interactive terminal is unavailable under managed execution policy.")
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_an_unconfigured_or_provider_only_policy_allows_an_unrestricted_shell() {
        assert!(has_no_managed_controls(&json!({})));
        assert!(has_no_managed_controls(
            &json!({"provider": {"custom": {}}})
        ));
        for config in [
            json!({"permission": {"bash": "deny"}}),
            json!({"permission_rules": []}),
            json!({"permission_intents": {}}),
            json!({"sandbox": {"mode": "strict"}}),
            json!({"unrecognisedControl": {}}),
            Value::Null,
        ] {
            assert!(!has_no_managed_controls(&config), "{config}");
        }
    }
}
