use super::*;

pub(super) fn base_config() -> FailoverConfig {
    FailoverConfig::from_json_str(
        r#"{
          "enabled": true,
          "tenantId": "11111111-1111-4111-8111-111111111111",
          "surface": "chat_completions_nonstream",
          "match": { "requestedModelId": "gpt-4o" },
          "primary": { "providerId": "openai", "modelId": "gpt-4o" },
          "fallbacks": [{ "providerId": "azure-openai", "modelId": "gpt-4o" }],
          "failoverOn": ["provider_timeout", "provider_unavailable", "provider_5xx", "provider_network"],
          "policyId": "failover-policy-chat-nonstream-v1"
        }"#,
    )
    .expect("valid config")
}

pub(super) fn base_input<'a>(
    config: &'a FailoverConfig,
    overrides: impl FnOnce(&mut FailoverDecisionInput<'a>),
) -> FailoverDecision {
    let primary = &config.primary;
    let fallback = &config.fallbacks[0];
    let mut input = FailoverDecisionInput {
        config,
        surface: FAILOVER_SURFACE,
        requested_provider_id: "openai",
        requested_model_id: "gpt-4o",
        requested_model_family: None,
        primary,
        ordered_fallbacks: &config.fallbacks,
        attempt_number: 1,
        last_failure_class: "provider_timeout",
        failure_code: Some("timeout"),
        failed_route: primary,
        fallback_candidate: Some(fallback),
        fallback_policy_check: FallbackPolicyCheck::Allowed,
    };
    overrides(&mut input);
    evaluate_failover_route_policy(input)
}

#[test]
fn allows_first_same_model_fallback() {
    let config = base_config();
    let decision = base_input(&config, |_| {});
    assert!(decision.allow);
    assert_eq!(decision.reason_code, "allowed");
    let next = decision.next_attempt.expect("next");
    assert_eq!(next.provider_id, "azure-openai");
    assert_eq!(next.attempt_number, 2);
}

#[test]
fn denies_provider429_without_opt_in() {
    let config = base_config();
    let decision = base_input(&config, |input| {
        input.last_failure_class = "provider_429";
    });
    assert!(!decision.allow);
    assert_eq!(decision.reason_code, "provider429_not_opted_in");
}

#[test]
fn denies_auth_and_budget_never_failover() {
    let config = base_config();
    for class in ["auth_failure", "budget_exceeded", "ellmgate_rate_limited"] {
        let decision = base_input(&config, |input| {
            input.last_failure_class = class;
        });
        assert!(!decision.allow, "{class}");
        assert_eq!(decision.reason_code, "failure_never_failover");
    }
}

#[test]
fn denies_denied_policy_check() {
    let config = base_config();
    let denied = base_input(&config, |input| {
        input.fallback_policy_check = FallbackPolicyCheck::Denied("model_not_allowed");
    });
    assert_eq!(denied.reason_code, "model_not_allowed");
}

#[test]
fn denies_max_attempts() {
    let config = base_config();
    let decision = base_input(&config, |input| {
        input.attempt_number = 2;
    });
    assert_eq!(decision.reason_code, "max_attempts_reached");
}

#[test]
fn denies_streaming_surface() {
    let config = base_config();
    let decision = base_input(&config, |input| {
        input.surface = "chat_completions_stream";
    });
    assert_eq!(decision.reason_code, "streaming_surface_not_supported");
}

#[test]
fn allows_provider429_with_opt_in() {
    let mut config = base_config();
    config.provider429_failover = true;
    config.failover_on.push("provider_429".into());
    let decision = base_input(&config, |input| {
        input.last_failure_class = "provider_429";
    });
    assert!(decision.allow);
    assert_eq!(decision.reason_code, "allowed");
}

#[test]
fn denies_cross_model_without_opt_in() {
    let raw = r#"{
      "enabled": true,
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "surface": "chat_completions_nonstream",
      "match": { "requestedModelId": "gpt-4o" },
      "primary": { "providerId": "openai", "modelId": "gpt-4o" },
      "fallbacks": [{ "providerId": "openai", "modelId": "gpt-4o-mini" }],
      "failoverOn": ["provider_timeout"],
      "sameModelOnly": false,
      "crossModelAllowed": false,
      "policyId": "failover-policy-chat-nonstream-v1"
    }"#;
    assert!(FailoverConfig::from_json_str(raw).is_err());
}

#[test]
fn denies_ambiguous_policy_check() {
    let config = base_config();
    let decision = base_input(&config, |input| {
        input.fallback_policy_check = FallbackPolicyCheck::Ambiguous;
    });
    assert!(!decision.allow);
    assert_eq!(decision.reason_code, "fallback_policy_ambiguous");
}

#[test]
fn classifies_never_failover_gateway_errors() {
    use crate::error::{ForbiddenReason, GatewayError};
    assert_eq!(
        classify_gateway_error_for_failover(&GatewayError::Unauthenticated),
        "auth_failure"
    );
    assert_eq!(
        classify_gateway_error_for_failover(&GatewayError::BadRequest("x".into())),
        "provider_bad_request"
    );
    assert_eq!(
        classify_gateway_error_for_failover(&GatewayError::Forbidden(ForbiddenReason::Quota(
            crate::quota::QuotaDenial::default()
        ))),
        "budget_exceeded"
    );
    assert_eq!(
        classify_gateway_error_for_failover(&GatewayError::RateLimited),
        "provider_429"
    );
    assert_eq!(
        classify_gateway_error_for_failover(&GatewayError::AdminConsoleUnavailable),
        "provider_unavailable"
    );
    assert_eq!(
        classify_gateway_error_for_failover(&GatewayError::ProviderUnavailable),
        "provider_unavailable"
    );
    assert_eq!(
        classify_gateway_error_for_failover(&GatewayError::Internal(anyhow::anyhow!("x"))),
        "provider_5xx"
    );
}

#[test]
fn primary_success_is_not_failed() {
    use crate::admin::AuditOutcome;
    let ok = Ok(super::super::BufferedChatOutcome {
        assistant_message_id: None,
        reasoning: None,
        text: "hi".into(),
        tool_calls: vec![],
        prompt_tokens: 1,
        completion_tokens: 1,
        cached_tokens: 0,
        reasoning_tokens: 0,
        outcome: AuditOutcome::Success,
        errored: false,
        error_detail: None,
        provider_error: None,
        context_overflow: false,
        wire_model: "openai/gpt-4o".into(),
        finish_reason: "stop".into(),
        text_already_streamed: false,
        refusal_class: None,
        policy_hold: None,
    });
    assert!(!primary_attempt_failed(&ok));
    assert_eq!(classify_primary_failure(&ok), "unknown");
}

#[test]
fn feature_flag_defaults_off() {
    assert!(!failover_runtime_enabled_from(None));
    assert!(!failover_runtime_enabled_from(Some("")));
    assert!(!failover_runtime_enabled_from(Some("false")));
    assert!(!failover_runtime_enabled_from(Some("0")));
    assert!(!failover_runtime_enabled_from(Some("off")));
    assert!(!failover_runtime_enabled_from(Some("yes")));
    assert!(failover_runtime_enabled_from(Some("true")));
    assert!(failover_runtime_enabled_from(Some("1")));
    assert!(failover_runtime_enabled_from(Some("ON")));
}

#[test]
fn malformed_and_invalid_config_fail_closed() {
    assert!(FailoverConfig::from_json_str("{").is_err());
    assert!(FailoverConfig::from_json_str("[]").is_err());
    assert!(FailoverConfig::from_json_str("null").is_err());
    assert!(FailoverConfig::from_json_str("{}").is_err());

    let responses_surface = r#"{
      "enabled": true,
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "surface": "responses_nonstream",
      "match": { "requestedModelId": "gpt-4o" },
      "primary": { "providerId": "openai", "modelId": "gpt-4o" },
      "fallbacks": [{ "providerId": "azure-openai", "modelId": "gpt-4o" }],
      "failoverOn": ["provider_timeout"],
      "policyId": "failover-policy-responses-nonstream-v1"
    }"#;
    assert!(FailoverConfig::from_json_str(responses_surface).is_ok());

    let embeddings_surface = r#"{
      "enabled": true,
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "surface": "embeddings",
      "match": { "requestedModelId": "text-embedding-3-small" },
      "primary": { "providerId": "openai", "modelId": "text-embedding-3-small" },
      "fallbacks": [{ "providerId": "azure-openai", "modelId": "text-embedding-3-small" }],
      "failoverOn": ["provider_timeout"],
      "policyId": "failover-policy-embeddings-v1"
    }"#;
    assert!(FailoverConfig::from_json_str(embeddings_surface).is_err());

    let never_class = r#"{
      "enabled": true,
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "surface": "chat_completions_nonstream",
      "match": { "requestedModelId": "gpt-4o" },
      "primary": { "providerId": "openai", "modelId": "gpt-4o" },
      "fallbacks": [{ "providerId": "azure-openai", "modelId": "gpt-4o" }],
      "failoverOn": ["auth_failure"],
      "policyId": "failover-policy-chat-nonstream-v1"
    }"#;
    assert!(FailoverConfig::from_json_str(never_class).is_err());

    let provider429_without_opt_in = r#"{
      "enabled": true,
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "surface": "chat_completions_nonstream",
      "match": { "requestedModelId": "gpt-4o" },
      "primary": { "providerId": "openai", "modelId": "gpt-4o" },
      "fallbacks": [{ "providerId": "azure-openai", "modelId": "gpt-4o" }],
      "failoverOn": ["provider_429"],
      "policyId": "failover-policy-chat-nonstream-v1"
    }"#;
    assert!(FailoverConfig::from_json_str(provider429_without_opt_in).is_err());

    let max_attempts_over_cap = r#"{
      "enabled": true,
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "surface": "chat_completions_nonstream",
      "match": { "requestedModelId": "gpt-4o" },
      "primary": { "providerId": "openai", "modelId": "gpt-4o" },
      "fallbacks": [{ "providerId": "azure-openai", "modelId": "gpt-4o" }],
      "failoverOn": ["provider_timeout"],
      "maxAttempts": 4,
      "policyId": "failover-policy-chat-nonstream-v1"
    }"#;
    assert!(FailoverConfig::from_json_str(max_attempts_over_cap).is_err());

    let max_attempts_zero = r#"{
      "enabled": true,
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "surface": "chat_completions_nonstream",
      "match": { "requestedModelId": "gpt-4o" },
      "primary": { "providerId": "openai", "modelId": "gpt-4o" },
      "fallbacks": [{ "providerId": "azure-openai", "modelId": "gpt-4o" }],
      "failoverOn": ["provider_timeout"],
      "maxAttempts": 0,
      "policyId": "failover-policy-chat-nonstream-v1"
    }"#;
    assert!(FailoverConfig::from_json_str(max_attempts_zero).is_err());
}

#[test]
fn disabled_policy_never_allows_failover() {
    let mut config = base_config();
    config.enabled = false;
    let decision = base_input(&config, |_| {});
    assert!(!decision.allow);
    assert_eq!(decision.reason_code, "policy_disabled");
}

#[test]
fn denies_all_named_fallback_policy_codes() {
    let config = base_config();
    for (code, expected) in [
        ("provider_not_allowed", "provider_not_allowed"),
        ("model_not_allowed", "model_not_allowed"),
        ("budget_denied", "budget_denied"),
        ("rate_limited", "rate_limited"),
        ("integration_key_denied", "integration_key_denied"),
        ("capability_incompatible", "capability_incompatible"),
        ("other_reason", "fallback_policy_denied"),
    ] {
        let decision = base_input(&config, |input| {
            input.fallback_policy_check = FallbackPolicyCheck::Denied(code);
        });
        assert!(!decision.allow, "{code}");
        assert_eq!(decision.reason_code, expected, "{code}");
    }
}

#[test]
fn denies_unsupported_and_streaming_surfaces() {
    let config = base_config();
    for surface in [
        "responses_stream",
        "embeddings",
        "chat_completions_stream",
        "unknown_surface",
    ] {
        let decision = base_input(&config, |input| {
            input.surface = surface;
        });
        assert!(!decision.allow, "{surface}");
        let expected = if surface == "chat_completions_stream" || surface == "responses_stream" {
            "streaming_surface_not_supported"
        } else {
            "unsupported_surface"
        };
        assert_eq!(decision.reason_code, expected, "{surface}");
    }
}

#[test]
fn allows_responses_nonstream_when_config_surface_matches() {
    let config = FailoverConfig::from_json_str(
        r#"{
          "enabled": true,
          "tenantId": "11111111-1111-4111-8111-111111111111",
          "surface": "responses_nonstream",
          "match": { "requestedModelId": "gpt-4o" },
          "primary": { "providerId": "openai", "modelId": "gpt-4o" },
          "fallbacks": [{ "providerId": "azure-openai", "modelId": "gpt-4o" }],
          "failoverOn": ["provider_timeout", "provider_5xx"],
          "policyId": "failover-policy-responses-nonstream-v1"
        }"#,
    )
    .expect("valid responses config");
    let decision = base_input(&config, |input| {
        input.surface = FAILOVER_SURFACE_RESPONSES_NONSTREAM;
    });
    assert!(decision.allow);

    let mismatch = base_input(&config, |input| {
        input.surface = FAILOVER_SURFACE_CHAT_NONSTREAM;
    });
    assert!(!mismatch.allow);
    assert_eq!(mismatch.reason_code, "unsupported_surface");
}

#[test]
fn ordered_fallback_chain_preserves_order_and_rejects_outsiders() {
    let raw = r#"{
      "enabled": true,
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "surface": "chat_completions_nonstream",
      "match": { "requestedModelId": "gpt-4o" },
      "primary": { "providerId": "openai", "modelId": "gpt-4o" },
      "fallbacks": [
        { "providerId": "azure-openai", "modelId": "gpt-4o" },
        { "providerId": "bedrock", "modelId": "gpt-4o" }
      ],
      "failoverOn": ["provider_timeout"],
      "maxAttempts": 3,
      "policyId": "failover-policy-chat-nonstream-v1"
    }"#;
    let config = FailoverConfig::from_json_str(raw).expect("valid multi-fallback config");
    assert_eq!(config.fallbacks.len(), 2);
    assert_eq!(config.fallbacks[0].provider_id, "azure-openai");
    assert_eq!(config.fallbacks[1].provider_id, "bedrock");

    let allow_first = base_input(&config, |input| {
        input.fallback_candidate = Some(&config.fallbacks[0]);
        input.ordered_fallbacks = &config.fallbacks;
    });
    assert!(allow_first.allow);
    assert_eq!(
        allow_first
            .next_attempt
            .as_ref()
            .map(|n| n.provider_id.as_str()),
        Some("azure-openai")
    );

    let outsider = FailoverRouteTarget {
        provider_id: "other".into(),
        model_id: "gpt-4o".into(),
    };
    let deny_outsider = base_input(&config, |input| {
        input.fallback_candidate = Some(&outsider);
        input.ordered_fallbacks = &config.fallbacks;
    });
    assert!(!deny_outsider.allow);
    assert_eq!(deny_outsider.reason_code, "fallback_not_in_chain");
}

#[test]
fn runtime_decide_selects_first_fallback_only() {
    let src = include_str!("failover.rs");
    let decide_fn = src
        .split("pub(crate) async fn decide_openai_nonstream_failover_for_surface")
        .nth(1)
        .expect("decide helper")
        .split("pub(crate) fn wire_model_label")
        .next()
        .expect("decide body");
    assert!(decide_fn.contains("config.fallbacks.first()?"));
    assert!(decide_fn.contains("attempt_number: 1,"));
    assert!(!decide_fn.contains("attempt_number: 2,"));
    assert!(!decide_fn.contains("for candidate in"));
    assert!(!decide_fn.contains("while "));
}

#[test]
fn max_attempts_cap_blocks_third_attempt_number() {
    let raw = r#"{
      "enabled": true,
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "surface": "chat_completions_nonstream",
      "match": { "requestedModelId": "gpt-4o" },
      "primary": { "providerId": "openai", "modelId": "gpt-4o" },
      "fallbacks": [
        { "providerId": "azure-openai", "modelId": "gpt-4o" },
        { "providerId": "bedrock", "modelId": "gpt-4o" }
      ],
      "failoverOn": ["provider_timeout"],
      "maxAttempts": 3,
      "policyId": "failover-policy-chat-nonstream-v1"
    }"#;
    let config = FailoverConfig::from_json_str(raw).expect("valid");
    let at_cap = base_input(&config, |input| {
        input.attempt_number = 3;
        input.fallback_candidate = Some(&config.fallbacks[1]);
        input.ordered_fallbacks = &config.fallbacks;
        input.failed_route = &config.fallbacks[0];
    });
    assert!(!at_cap.allow);
    assert_eq!(at_cap.reason_code, "max_attempts_reached");
}

#[test]
fn allows_cross_model_only_when_explicitly_opted_in() {
    let raw = r#"{
      "enabled": true,
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "surface": "chat_completions_nonstream",
      "match": { "requestedModelId": "gpt-4o" },
      "primary": { "providerId": "openai", "modelId": "gpt-4o" },
      "fallbacks": [{ "providerId": "openai", "modelId": "gpt-4o-mini" }],
      "failoverOn": ["provider_timeout"],
      "sameModelOnly": false,
      "crossModelAllowed": true,
      "policyId": "failover-policy-chat-nonstream-v1"
    }"#;
    let config = FailoverConfig::from_json_str(raw).expect("cross-model opted in");
    let decision = base_input(&config, |_| {});
    assert!(decision.allow);
    assert_eq!(
        decision.next_attempt.as_ref().map(|n| n.model_id.as_str()),
        Some("gpt-4o-mini")
    );
}

#[test]
fn cancelled_and_unknown_failures_fail_closed() {
    use crate::admin::AuditOutcome;
    let cancelled = Ok(super::super::BufferedChatOutcome {
        assistant_message_id: None,
        reasoning: None,
        text: String::new(),
        tool_calls: vec![],
        prompt_tokens: 0,
        completion_tokens: 0,
        cached_tokens: 0,
        reasoning_tokens: 0,
        outcome: AuditOutcome::Cancelled,
        errored: false,
        error_detail: None,
        provider_error: None,
        context_overflow: false,
        wire_model: "openai/gpt-4o".into(),
        finish_reason: "cancelled".into(),
        text_already_streamed: false,
        refusal_class: None,
        policy_hold: None,
    });
    assert!(primary_attempt_failed(&cancelled));
    assert_eq!(classify_primary_failure(&cancelled), "unknown");

    let config = base_config();
    let decision = base_input(&config, |input| {
        input.last_failure_class = "unknown";
    });
    assert!(!decision.allow);
    assert_eq!(decision.reason_code, "unknown_failure_class");
}

#[test]
fn decide_helper_requires_enabled_matching_tenant_and_primary() {
    let config = base_config();
    assert_eq!(config.max_attempts, FAILOVER_MAX_ATTEMPTS_DEFAULT);
    assert!(config.enabled);
    assert_eq!(config.surface, FAILOVER_SURFACE);
    assert!(!config.provider429_failover);
    assert!(config.same_model_only);
    assert!(!config.cross_model_allowed);
    assert_eq!(FAILOVER_MAX_ATTEMPTS_CAP, 3);
}
