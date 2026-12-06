pub(crate) const CE_GUARDRAIL_SURFACE_CHAT_NONSTREAM: &str = "chat_completions_nonstream";
pub(crate) const CE_GUARDRAIL_FEATURE_FLAG_ENV: &str = "GATEWAY_CE_GUARDRAIL_ESSENTIALS_ENABLED";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CeGuardrailSecretClass {
    OpenAiLikeKeyPrefix,
    AwsAccessKeyPrefix,
    PemPrivateKeyMarker,
    BearerTokenMarker,
    PasswordMarker,
    IntegrationKeyPrefix,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CeGuardrailDenyClass {
    UnsupportedSurface,
    StreamingNotSupported,
    MissingTrustedTenant,
    ClientAuthorityRejected,
    UnsupportedHighRiskFeature,
    SecretLikePattern,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct CeGuardrailSafeDeny {
    pub class: CeGuardrailDenyClass,
    pub safe_code: &'static str,
    pub safe_message: &'static str,
    pub request_log_outcome: &'static str,
    pub request_log_error_class: &'static str,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum CeGuardrailDecision {
    Disabled,
    Allow,
    Deny(CeGuardrailSafeDeny),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct CeGuardrailInput<'a> {
    pub enabled: bool,
    pub surface: &'a str,
    pub stream: bool,
    pub trusted_tenant_id: Option<&'a str>,
    pub client_supplied_tenant_id: Option<&'a str>,
    pub client_supplied_user_id: Option<&'a str>,
    pub client_supplied_model_authority: Option<&'a str>,
    pub has_unsupported_high_risk_feature: bool,
    pub haystack_fragments: &'a [&'a str],
}

pub(crate) fn ce_guardrail_runtime_enabled_from(raw: Option<&str>) -> bool {
    match raw {
        Some(value) => {
            let trimmed = value.trim();
            trimmed.eq_ignore_ascii_case("true")
                || trimmed == "1"
                || trimmed.eq_ignore_ascii_case("on")
        }
        None => false,
    }
}

fn contains_bounded_token_prefix(haystack: &str, prefix: &str) -> bool {
    let hay = haystack.as_bytes();
    let needle = prefix.as_bytes();
    if needle.is_empty() || hay.len() < needle.len() + 1 {
        return false;
    }
    let mut i = 0;
    while i + needle.len() < hay.len() {
        if &hay[i..i + needle.len()] == needle {
            let prev_ok = i == 0 || !hay[i - 1].is_ascii_alphanumeric();
            let next = hay[i + needle.len()];
            if prev_ok && next.is_ascii_alphanumeric() {
                return true;
            }
        }
        i += 1;
    }
    false
}

pub(crate) fn detect_secret_like_class(haystack: &str) -> Option<CeGuardrailSecretClass> {
    if contains_bounded_token_prefix(haystack, "sk-") {
        return Some(CeGuardrailSecretClass::OpenAiLikeKeyPrefix);
    }
    if contains_bounded_token_prefix(haystack, "AKIA") {
        return Some(CeGuardrailSecretClass::AwsAccessKeyPrefix);
    }
    if haystack.contains("BEGIN ") && haystack.contains("PRIVATE KEY") {
        return Some(CeGuardrailSecretClass::PemPrivateKeyMarker);
    }
    let lower = haystack.to_ascii_lowercase();
    if lower.contains("bearer ") {
        return Some(CeGuardrailSecretClass::BearerTokenMarker);
    }
    if lower.contains("password:") || lower.contains("passwd:") || lower.contains("secret:") {
        return Some(CeGuardrailSecretClass::PasswordMarker);
    }
    if contains_bounded_token_prefix(haystack, "igk_") {
        return Some(CeGuardrailSecretClass::IntegrationKeyPrefix);
    }
    None
}

pub(crate) fn detect_secret_like_present(haystack: &str) -> bool {
    detect_secret_like_class(haystack).is_some()
}

pub(crate) fn unsupported_high_risk_request_shape(
    has_tools: bool,
    has_tool_choice: bool,
    has_tool_message: bool,
    has_attachments: bool,
    has_agent_tools: bool,
) -> bool {
    has_tools || has_tool_choice || has_tool_message || has_attachments || has_agent_tools
}

pub(crate) fn safe_deny_for_class(class: CeGuardrailDenyClass) -> CeGuardrailSafeDeny {
    let (safe_code, safe_message) = match class {
        CeGuardrailDenyClass::UnsupportedSurface => (
            "ce_guardrail_unsupported_surface",
            "Request surface is not supported for CE guardrail essentials",
        ),
        CeGuardrailDenyClass::StreamingNotSupported => (
            "ce_guardrail_streaming_unsupported",
            "Streaming requests are not supported for CE guardrail essentials",
        ),
        CeGuardrailDenyClass::MissingTrustedTenant => (
            "ce_guardrail_missing_tenant",
            "Trusted tenant context is required",
        ),
        CeGuardrailDenyClass::ClientAuthorityRejected => (
            "ce_guardrail_client_authority_rejected",
            "Client-supplied tenant, user, or model authority is not accepted",
        ),
        CeGuardrailDenyClass::UnsupportedHighRiskFeature => (
            "ce_guardrail_unsupported_feature",
            "Request includes an unsupported high-risk feature for CE guardrails",
        ),
        CeGuardrailDenyClass::SecretLikePattern => (
            "ce_guardrail_secret_like_pattern",
            "Request content matches a blocked secret-like pattern",
        ),
    };
    CeGuardrailSafeDeny {
        class,
        safe_code,
        safe_message,
        request_log_outcome: "client_error",
        request_log_error_class: "validation",
    }
}

fn non_empty(value: Option<&str>) -> bool {
    value.map(str::trim).filter(|s| !s.is_empty()).is_some()
}

pub(crate) fn decide_ce_guardrail(input: &CeGuardrailInput<'_>) -> CeGuardrailDecision {
    if !input.enabled {
        return CeGuardrailDecision::Disabled;
    }
    if input.surface != CE_GUARDRAIL_SURFACE_CHAT_NONSTREAM {
        return CeGuardrailDecision::Deny(safe_deny_for_class(
            CeGuardrailDenyClass::UnsupportedSurface,
        ));
    }
    if input.stream {
        return CeGuardrailDecision::Deny(safe_deny_for_class(
            CeGuardrailDenyClass::StreamingNotSupported,
        ));
    }
    if !non_empty(input.trusted_tenant_id) {
        return CeGuardrailDecision::Deny(safe_deny_for_class(
            CeGuardrailDenyClass::MissingTrustedTenant,
        ));
    }
    if non_empty(input.client_supplied_tenant_id)
        || non_empty(input.client_supplied_user_id)
        || non_empty(input.client_supplied_model_authority)
    {
        return CeGuardrailDecision::Deny(safe_deny_for_class(
            CeGuardrailDenyClass::ClientAuthorityRejected,
        ));
    }
    if input.has_unsupported_high_risk_feature {
        return CeGuardrailDecision::Deny(safe_deny_for_class(
            CeGuardrailDenyClass::UnsupportedHighRiskFeature,
        ));
    }
    for fragment in input.haystack_fragments {
        if detect_secret_like_present(fragment) {
            return CeGuardrailDecision::Deny(safe_deny_for_class(
                CeGuardrailDenyClass::SecretLikePattern,
            ));
        }
    }
    CeGuardrailDecision::Allow
}

pub(crate) fn decision_loggable_summary(decision: &CeGuardrailDecision) -> String {
    match decision {
        CeGuardrailDecision::Disabled => "disabled".to_string(),
        CeGuardrailDecision::Allow => "allow".to_string(),
        CeGuardrailDecision::Deny(deny) => {
            format!(
                "deny class={} code={} outcome={} error_class={}",
                format!("{:?}", deny.class).to_ascii_lowercase(),
                deny.safe_code,
                deny.request_log_outcome,
                deny.request_log_error_class
            )
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base_input<'a>(haystack: &'a [&'a str]) -> CeGuardrailInput<'a> {
        CeGuardrailInput {
            enabled: true,
            surface: CE_GUARDRAIL_SURFACE_CHAT_NONSTREAM,
            stream: false,
            trusted_tenant_id: Some("tenant-a"),
            client_supplied_tenant_id: None,
            client_supplied_user_id: None,
            client_supplied_model_authority: None,
            has_unsupported_high_risk_feature: false,
            haystack_fragments: haystack,
        }
    }

    fn assert_deny(decision: CeGuardrailDecision, class: CeGuardrailDenyClass, code: &str) {
        match decision {
            CeGuardrailDecision::Deny(deny) => {
                assert_eq!(deny.class, class);
                assert_eq!(deny.safe_code, code);
                assert_eq!(deny.request_log_outcome, "client_error");
                assert_eq!(deny.request_log_error_class, "validation");
                assert!(!deny.safe_message.is_empty());
            }
            other => panic!("expected Deny({class:?}), got {other:?}"),
        }
    }

    #[test]
    fn feature_flag_defaults_off_and_parses_opt_in() {
        assert!(!ce_guardrail_runtime_enabled_from(None));
        assert!(!ce_guardrail_runtime_enabled_from(Some("")));
        assert!(!ce_guardrail_runtime_enabled_from(Some("false")));
        assert!(!ce_guardrail_runtime_enabled_from(Some("0")));
        assert!(!ce_guardrail_runtime_enabled_from(Some("off")));
        assert!(ce_guardrail_runtime_enabled_from(Some("true")));
        assert!(ce_guardrail_runtime_enabled_from(Some("TRUE")));
        assert!(ce_guardrail_runtime_enabled_from(Some("1")));
        assert!(ce_guardrail_runtime_enabled_from(Some("on")));
        assert!(ce_guardrail_runtime_enabled_from(Some("  on  ")));
    }

    #[test]
    fn allows_safe_nonstream_chat_surface() {
        let haystack = ["hello world without secrets"];
        assert_eq!(
            decide_ce_guardrail(&base_input(&haystack)),
            CeGuardrailDecision::Allow
        );
        let empty: [&str; 0] = [];
        assert_eq!(
            decide_ce_guardrail(&base_input(&empty)),
            CeGuardrailDecision::Allow
        );
    }

    #[test]
    fn disabled_returns_disabled_without_scanning() {
        let mut input = base_input(&["sk-REDACTEDVALUE"]);
        input.enabled = false;
        assert_eq!(decide_ce_guardrail(&input), CeGuardrailDecision::Disabled);
    }

    #[test]
    fn decision_matrix_covers_all_deny_classes() {
        let ok = ["ordinary text"];
        let mut streaming = base_input(&ok);
        streaming.stream = true;
        assert_deny(
            decide_ce_guardrail(&streaming),
            CeGuardrailDenyClass::StreamingNotSupported,
            "ce_guardrail_streaming_unsupported",
        );

        let mut surface = base_input(&ok);
        surface.surface = "responses_nonstream";
        assert_deny(
            decide_ce_guardrail(&surface),
            CeGuardrailDenyClass::UnsupportedSurface,
            "ce_guardrail_unsupported_surface",
        );

        let mut missing = base_input(&ok);
        missing.trusted_tenant_id = None;
        assert_deny(
            decide_ce_guardrail(&missing),
            CeGuardrailDenyClass::MissingTrustedTenant,
            "ce_guardrail_missing_tenant",
        );

        let mut blank_tenant = base_input(&ok);
        blank_tenant.trusted_tenant_id = Some("   ");
        assert_deny(
            decide_ce_guardrail(&blank_tenant),
            CeGuardrailDenyClass::MissingTrustedTenant,
            "ce_guardrail_missing_tenant",
        );

        let mut client = base_input(&ok);
        client.client_supplied_tenant_id = Some("client-tenant");
        assert_deny(
            decide_ce_guardrail(&client),
            CeGuardrailDenyClass::ClientAuthorityRejected,
            "ce_guardrail_client_authority_rejected",
        );

        let mut high_risk = base_input(&ok);
        high_risk.has_unsupported_high_risk_feature = true;
        assert_deny(
            decide_ce_guardrail(&high_risk),
            CeGuardrailDenyClass::UnsupportedHighRiskFeature,
            "ce_guardrail_unsupported_feature",
        );

        let secret = ["use sk-REDACTEDVALUE here"];
        assert_deny(
            decide_ce_guardrail(&base_input(&secret)),
            CeGuardrailDenyClass::SecretLikePattern,
            "ce_guardrail_secret_like_pattern",
        );
    }

    #[test]
    fn client_authority_whitespace_only_is_ignored() {
        let ok = ["ordinary text"];
        let mut input = base_input(&ok);
        input.client_supplied_tenant_id = Some("  ");
        input.client_supplied_user_id = Some("");
        input.client_supplied_model_authority = Some("\t");
        assert_eq!(decide_ce_guardrail(&input), CeGuardrailDecision::Allow);
    }

    #[test]
    fn client_authority_variants_are_rejected_without_echo() {
        let ok = ["ordinary text"];
        for (set_tenant, set_user, set_model, leak) in [
            (Some("evil-tenant-LEAK"), None, None, "evil-tenant-LEAK"),
            (None, Some("user-LEAK"), None, "user-LEAK"),
            (None, None, Some("model-LEAK"), "model-LEAK"),
        ] {
            let mut input = base_input(&ok);
            input.client_supplied_tenant_id = set_tenant;
            input.client_supplied_user_id = set_user;
            input.client_supplied_model_authority = set_model;
            let decision = decide_ce_guardrail(&input);
            assert_deny(
                decision.clone(),
                CeGuardrailDenyClass::ClientAuthorityRejected,
                "ce_guardrail_client_authority_rejected",
            );
            let summary = decision_loggable_summary(&decision);
            assert!(!summary.contains(leak));
            assert!(!format!("{decision:?}").contains(leak));
        }
    }

    #[test]
    fn secret_class_matrix_and_benign_false_positive_guards() {
        let cases = [
            (
                "sk-REDACTEDVALUE",
                Some(CeGuardrailSecretClass::OpenAiLikeKeyPrefix),
            ),
            (
                "token=sk-REDACTEDVALUE",
                Some(CeGuardrailSecretClass::OpenAiLikeKeyPrefix),
            ),
            (
                "AKIAIOSFODNN7EXAMPLE",
                Some(CeGuardrailSecretClass::AwsAccessKeyPrefix),
            ),
            (
                "-----BEGIN RSA PRIVATE KEY-----\nREDACTED\n-----END RSA PRIVATE KEY-----",
                Some(CeGuardrailSecretClass::PemPrivateKeyMarker),
            ),
            (
                "Authorization: Bearer REDACTED.TOKEN",
                Some(CeGuardrailSecretClass::BearerTokenMarker),
            ),
            (
                "password: REDACTED",
                Some(CeGuardrailSecretClass::PasswordMarker),
            ),
            (
                "passwd: REDACTED",
                Some(CeGuardrailSecretClass::PasswordMarker),
            ),
            (
                "secret: REDACTED",
                Some(CeGuardrailSecretClass::PasswordMarker),
            ),
            (
                "igk_REDACTEDVALUE",
                Some(CeGuardrailSecretClass::IntegrationKeyPrefix),
            ),
            ("ordinary text", None),
            ("mask-filter settings", None),
            ("disk-usage report", None),
            ("ask-me later", None),
            ("task-board", None),
            ("BAKIATOOLING", None),
            ("configigk_name", None),
        ];
        for (haystack, expected) in cases {
            assert_eq!(
                detect_secret_like_class(haystack),
                expected,
                "unexpected class for {haystack}"
            );
        }
    }

    #[test]
    fn secret_like_detection_returns_class_not_value() {
        let secret = "please use sk-REDACTEDVALUE";
        let class = detect_secret_like_class(secret).expect("class");
        assert_eq!(class, CeGuardrailSecretClass::OpenAiLikeKeyPrefix);
        let debug = format!("{class:?}");
        assert!(!debug.contains("REDACTEDVALUE"));
        assert!(!debug.contains(secret));
        assert!(!debug.contains("sk-"));
    }

    #[test]
    fn decide_denies_secret_like_without_leaking_match() {
        let haystack = ["prefix sk-REDACTEDVALUE suffix"];
        let decision = decide_ce_guardrail(&base_input(&haystack));
        let summary = decision_loggable_summary(&decision);
        assert_deny(
            decision.clone(),
            CeGuardrailDenyClass::SecretLikePattern,
            "ce_guardrail_secret_like_pattern",
        );
        assert!(!summary.contains("REDACTEDVALUE"));
        assert!(!summary.contains("sk-"));
        assert!(!summary.contains(haystack[0]));
        assert!(!format!("{decision:?}").contains("REDACTEDVALUE"));
    }

    #[test]
    fn safe_deny_copy_matrix_never_embeds_raw_payload_markers() {
        for class in [
            CeGuardrailDenyClass::UnsupportedSurface,
            CeGuardrailDenyClass::StreamingNotSupported,
            CeGuardrailDenyClass::MissingTrustedTenant,
            CeGuardrailDenyClass::ClientAuthorityRejected,
            CeGuardrailDenyClass::UnsupportedHighRiskFeature,
            CeGuardrailDenyClass::SecretLikePattern,
        ] {
            let deny = safe_deny_for_class(class);
            assert!(!deny.safe_code.contains("sk-"));
            assert!(!deny.safe_code.contains("igk_"));
            assert!(!deny.safe_message.contains("sk-"));
            assert!(!deny.safe_message.contains("igk_"));
            assert!(!deny.safe_message.contains("prompt"));
            assert!(!deny.safe_message.contains("body"));
            assert!(!deny.safe_message.contains("token"));
            assert_eq!(deny.request_log_outcome, "client_error");
            assert_eq!(deny.request_log_error_class, "validation");
            let rendered = format!("{deny:?}");
            assert!(!rendered.contains("sk-live"));
            assert!(!rendered.contains("igk_"));
        }
    }

    #[test]
    fn loggable_summary_is_safe_for_all_decision_kinds() {
        assert_eq!(
            decision_loggable_summary(&CeGuardrailDecision::Disabled),
            "disabled"
        );
        assert_eq!(
            decision_loggable_summary(&CeGuardrailDecision::Allow),
            "allow"
        );
        let deny = safe_deny_for_class(CeGuardrailDenyClass::SecretLikePattern);
        let summary = decision_loggable_summary(&CeGuardrailDecision::Deny(deny));
        assert!(summary.contains("ce_guardrail_secret_like_pattern"));
        assert!(summary.contains("client_error"));
        assert!(summary.contains("validation"));
        assert!(!summary.contains("sk-"));
        assert!(!summary.contains("prompt"));
    }

    #[test]
    fn unsupported_high_risk_shape_matrix() {
        assert!(!unsupported_high_risk_request_shape(
            false, false, false, false, false
        ));
        assert!(unsupported_high_risk_request_shape(
            true, false, false, false, false
        ));
        assert!(unsupported_high_risk_request_shape(
            false, true, false, false, false
        ));
        assert!(unsupported_high_risk_request_shape(
            false, false, true, false, false
        ));
        assert!(unsupported_high_risk_request_shape(
            false, false, false, true, false
        ));
        assert!(unsupported_high_risk_request_shape(
            false, false, false, false, true
        ));
    }

    #[test]
    fn helper_source_keeps_decision_pure_without_storage_side_effects() {
        let source = include_str!("ce_guardrails.rs");
        let production = source
            .split("#[cfg(test)]")
            .next()
            .expect("production module precedes tests");
        assert!(!production.contains("redis"));
        assert!(!production.contains("sql"));
        assert!(!production.contains("INSERT "));
        assert!(!production.contains("enqueue_"));
        assert!(!production.contains("AdminClient"));
        assert!(!production.contains("provider.dispatch"));
        assert!(production.contains("contains_bounded_token_prefix"));
        assert!(production.contains("GATEWAY_CE_GUARDRAIL_ESSENTIALS_ENABLED"));
    }

    #[test]
    fn chat_route_wires_one_surface_after_mcp_before_provider() {
        let chat_mod = super::super::chat_source_tests::CHAT_ROUTE_SOURCE;
        assert!(chat_mod.contains("mod ce_guardrails;"));
        assert!(chat_mod.contains("enforce_ce_guardrail_chat_nonstream"));
        assert!(chat_mod.contains("CE_GUARDRAIL_FEATURE_FLAG_ENV"));
        assert!(chat_mod.contains("decide_ce_guardrail("));
        let openai_nonstream = chat_mod
            .split("if wire_mode == WireMode::OpenAi && !wire_opts.stream {")
            .nth(1)
            .expect("openai nonstream block");
        let mcp_pos = openai_nonstream
            .find("enforce_mcp_tool_allowlist(")
            .expect("mcp");
        let ce_pos = openai_nonstream
            .find("enforce_ce_guardrail_chat_nonstream")
            .expect("ce");
        assert!(mcp_pos < ce_pos);
        assert!(!openai_nonstream.contains("enforce_budget_request_count_chat_nonstream"));
        assert!(!openai_nonstream.contains("decide_exact_cache("));
        let responses = include_str!("../responses.rs");
        let embeddings = include_str!("../embeddings.rs");
        assert!(!responses.contains("enforce_ce_guardrail"));
        assert!(!embeddings.contains("enforce_ce_guardrail"));
        assert!(!responses.contains("decide_ce_guardrail("));
        assert!(!embeddings.contains("decide_ce_guardrail("));
    }
}
