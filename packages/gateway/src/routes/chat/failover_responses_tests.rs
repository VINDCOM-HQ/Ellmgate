use super::tests::{base_config, base_input};
use super::*;

fn responses_config() -> FailoverConfig {
    FailoverConfig::from_json_str(
        r#"{
          "enabled": true,
          "tenantId": "11111111-1111-4111-8111-111111111111",
          "surface": "responses_nonstream",
          "match": { "requestedModelId": "gpt-4o" },
          "primary": { "providerId": "openai", "modelId": "gpt-4o" },
          "fallbacks": [{ "providerId": "azure-openai", "modelId": "gpt-4o" }],
          "failoverOn": ["provider_timeout", "provider_unavailable", "provider_5xx", "provider_network"],
          "policyId": "failover-policy-responses-nonstream-v1"
        }"#,
    )
    .expect("valid responses config")
}

fn responses_input<'a>(
    config: &'a FailoverConfig,
    overrides: impl FnOnce(&mut FailoverDecisionInput<'a>),
) -> FailoverDecision {
    base_input(config, |input| {
        input.surface = FAILOVER_SURFACE_RESPONSES_NONSTREAM;
        overrides(input);
    })
}

#[test]
fn responses_disabled_policy_means_no_fallback() {
    let mut config = responses_config();
    config.enabled = false;
    let decision = responses_input(&config, |_| {});
    assert!(!decision.allow);
    assert_eq!(decision.reason_code, "policy_disabled");
    assert!(decision.next_attempt.is_none());
}

#[test]
fn responses_allows_all_eligible_non_429_classes() {
    let config = responses_config();
    for class in [
        "provider_timeout",
        "provider_network",
        "provider_unavailable",
        "provider_5xx",
    ] {
        let decision = responses_input(&config, |input| {
            input.last_failure_class = class;
        });
        assert!(decision.allow, "{class}");
        assert_eq!(decision.reason_code, "allowed", "{class}");
        assert_eq!(
            decision
                .next_attempt
                .as_ref()
                .map(|n| n.provider_id.as_str()),
            Some("azure-openai"),
            "{class}"
        );
    }
}

#[test]
fn responses_provider429_requires_opt_in_and_failover_on() {
    let mut config = responses_config();
    let missing_opt_in = responses_input(&config, |input| {
        input.last_failure_class = "provider_429";
    });
    assert!(!missing_opt_in.allow);
    assert_eq!(missing_opt_in.reason_code, "provider429_not_opted_in");

    config.provider429_failover = true;
    let missing_list = responses_input(&config, |input| {
        input.last_failure_class = "provider_429";
    });
    assert!(!missing_list.allow);
    assert_eq!(missing_list.reason_code, "failure_not_eligible");

    config.failover_on.push("provider_429".into());
    let allowed = responses_input(&config, |input| {
        input.last_failure_class = "provider_429";
    });
    assert!(allowed.allow);
    assert_eq!(allowed.reason_code, "allowed");
}

#[test]
fn responses_never_failover_classes_are_denied() {
    let config = responses_config();
    for class in [
        "invalid_request",
        "auth_failure",
        "tenant_denied",
        "integration_key_denied",
        "model_not_allowed",
        "provider_not_allowed",
        "budget_exceeded",
        "ellmgate_rate_limited",
        "policy_denied",
        "safety_denied",
        "malformed_payload",
        "unsupported_feature",
        "provider_bad_request",
        "unknown",
        "unclassified",
    ] {
        let decision = responses_input(&config, |input| {
            input.last_failure_class = class;
        });
        assert!(!decision.allow, "{class}");
        let expected = if class == "unknown" || class == "unclassified" {
            "unknown_failure_class"
        } else {
            "failure_never_failover"
        };
        assert_eq!(decision.reason_code, expected, "{class}");
        assert!(decision.next_attempt.is_none(), "{class}");
    }
}

#[test]
fn responses_same_model_default_and_cross_model_opt_in() {
    let same = responses_config();
    let allowed_same = responses_input(&same, |_| {});
    assert!(allowed_same.allow);
    assert_eq!(
        allowed_same
            .next_attempt
            .as_ref()
            .map(|n| n.model_id.as_str()),
        Some("gpt-4o")
    );

    let blocked_cross = r#"{
      "enabled": true,
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "surface": "responses_nonstream",
      "match": { "requestedModelId": "gpt-4o" },
      "primary": { "providerId": "openai", "modelId": "gpt-4o" },
      "fallbacks": [{ "providerId": "openai", "modelId": "gpt-4o-mini" }],
      "failoverOn": ["provider_timeout"],
      "sameModelOnly": false,
      "crossModelAllowed": false,
      "policyId": "failover-policy-responses-nonstream-v1"
    }"#;
    assert!(FailoverConfig::from_json_str(blocked_cross).is_err());

    let raw = r#"{
      "enabled": true,
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "surface": "responses_nonstream",
      "match": { "requestedModelId": "gpt-4o" },
      "primary": { "providerId": "openai", "modelId": "gpt-4o" },
      "fallbacks": [{ "providerId": "openai", "modelId": "gpt-4o-mini" }],
      "failoverOn": ["provider_timeout"],
      "sameModelOnly": false,
      "crossModelAllowed": true,
      "policyId": "failover-policy-responses-nonstream-v1"
    }"#;
    let config = FailoverConfig::from_json_str(raw).expect("cross-model responses");
    let decision = responses_input(&config, |_| {});
    assert!(decision.allow);
    assert_eq!(
        decision.next_attempt.as_ref().map(|n| n.model_id.as_str()),
        Some("gpt-4o-mini")
    );

    for deny_code in [
        "provider_not_allowed",
        "model_not_allowed",
        "budget_denied",
        "rate_limited",
        "integration_key_denied",
    ] {
        let denied = responses_input(&config, |input| {
            input.fallback_policy_check = FallbackPolicyCheck::Denied(deny_code);
        });
        assert!(!denied.allow, "{deny_code}");
        assert_eq!(denied.reason_code, deny_code, "{deny_code}");
    }
}

#[test]
fn responses_max_attempts_default_cap_and_first_fallback_only() {
    let config = responses_config();
    assert_eq!(config.max_attempts, FAILOVER_MAX_ATTEMPTS_DEFAULT);
    assert_eq!(FAILOVER_MAX_ATTEMPTS_CAP, 3);

    let at_default = responses_input(&config, |input| {
        input.attempt_number = 2;
    });
    assert_eq!(at_default.reason_code, "max_attempts_reached");

    let over_cap = r#"{
      "enabled": true,
      "tenantId": "11111111-1111-4111-8111-111111111111",
      "surface": "responses_nonstream",
      "match": { "requestedModelId": "gpt-4o" },
      "primary": { "providerId": "openai", "modelId": "gpt-4o" },
      "fallbacks": [{ "providerId": "azure-openai", "modelId": "gpt-4o" }],
      "failoverOn": ["provider_timeout"],
      "maxAttempts": 4,
      "policyId": "failover-policy-responses-nonstream-v1"
    }"#;
    assert!(FailoverConfig::from_json_str(over_cap).is_err());

    let multi = FailoverConfig::from_json_str(
        r#"{
          "enabled": true,
          "tenantId": "11111111-1111-4111-8111-111111111111",
          "surface": "responses_nonstream",
          "match": { "requestedModelId": "gpt-4o" },
          "primary": { "providerId": "openai", "modelId": "gpt-4o" },
          "fallbacks": [
            { "providerId": "azure-openai", "modelId": "gpt-4o" },
            { "providerId": "bedrock", "modelId": "gpt-4o" }
          ],
          "failoverOn": ["provider_timeout"],
          "maxAttempts": 3,
          "policyId": "failover-policy-responses-nonstream-v1"
        }"#,
    )
    .expect("multi fallback responses");
    let first = responses_input(&multi, |input| {
        input.fallback_candidate = Some(&multi.fallbacks[0]);
        input.ordered_fallbacks = &multi.fallbacks;
    });
    assert!(first.allow);
    assert_eq!(
        first.next_attempt.as_ref().map(|n| n.provider_id.as_str()),
        Some("azure-openai")
    );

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
}

#[test]
fn responses_attach_and_chat_regression_source_invariants() {
    let responses_src = include_str!("../responses.rs");
    let chat_src = include_str!("mod.rs");
    let embeddings_src = include_str!("../embeddings.rs");

    assert!(responses_src.contains("decide_openai_nonstream_failover_for_surface"));
    assert!(responses_src.contains("FAILOVER_SURFACE_RESPONSES_NONSTREAM"));
    assert!(responses_src.contains("enqueue_buffered_outcome_request_log_with_failover"));
    assert!(responses_src.contains("RequestLogSurface::ResponsesNonstream"));
    assert!(responses_src.contains("RequestLogSurface::for_wire("));
    assert!(responses_src.contains("Some(failover_used)"));
    assert_eq!(
        responses_src
            .matches("enqueue_buffered_outcome_request_log_with_failover")
            .count(),
        1
    );
    assert!(responses_src.contains("start_stream(stream_params, Some(permit))"));

    assert!(chat_src.contains("decide_openai_nonstream_failover("));
    assert!(chat_src.contains("enqueue_buffered_outcome_request_log_with_failover"));
    assert!(!chat_src.contains("FAILOVER_SURFACE_RESPONSES_NONSTREAM"));

    assert!(!embeddings_src.contains("decide_openai_nonstream_failover"));
    assert!(!embeddings_src.contains("load_failover_config_from_env"));
}

#[test]
fn responses_streaming_and_middleware_surfaces_remain_unsupported() {
    let config = responses_config();
    for surface in [
        "responses_stream",
        "chat_completions_stream",
        "embeddings",
        "provider_middleware",
    ] {
        let decision = responses_input(&config, |input| {
            input.surface = surface;
        });
        assert!(!decision.allow, "{surface}");
    }
}

#[test]
fn family_proof_eligible_matrix_chat_and_responses() {
    let chat = base_config();
    let responses = responses_config();
    for class in ELIGIBLE_CLASSES {
        if *class == "provider_429" {
            continue;
        }
        let chat_decision = base_input(&chat, |input| {
            input.last_failure_class = class;
        });
        assert!(chat_decision.allow, "chat eligible {class}");
        assert_eq!(
            chat_decision.reason_code, "allowed",
            "chat eligible {class}"
        );

        let responses_decision = responses_input(&responses, |input| {
            input.last_failure_class = class;
        });
        assert!(responses_decision.allow, "responses eligible {class}");
        assert_eq!(
            responses_decision.reason_code, "allowed",
            "responses eligible {class}"
        );
    }
}

#[test]
fn family_proof_never_matrix_chat_and_responses() {
    let chat = base_config();
    let responses = responses_config();
    for class in NEVER_FAILOVER_CLASSES {
        let chat_decision = base_input(&chat, |input| {
            input.last_failure_class = class;
        });
        assert!(!chat_decision.allow, "chat never {class}");
        assert_eq!(
            chat_decision.reason_code, "failure_never_failover",
            "chat never {class}"
        );

        let responses_decision = responses_input(&responses, |input| {
            input.last_failure_class = class;
        });
        assert!(!responses_decision.allow, "responses never {class}");
        assert_eq!(
            responses_decision.reason_code, "failure_never_failover",
            "responses never {class}"
        );
    }
}

#[test]
fn family_proof_budget_mcp_ce_denials_never_failover() {
    let chat = base_config();
    let denial_classes = [
        "budget_exceeded",
        "policy_denied",
        "safety_denied",
        "auth_failure",
        "tenant_denied",
        "integration_key_denied",
        "model_not_allowed",
        "provider_not_allowed",
        "ellmgate_rate_limited",
        "unsupported_feature",
        "provider_bad_request",
        "invalid_request",
        "malformed_payload",
    ];
    for class in denial_classes {
        let decision = base_input(&chat, |input| {
            input.last_failure_class = class;
        });
        assert!(!decision.allow, "{class}");
        assert_eq!(decision.reason_code, "failure_never_failover", "{class}");
        assert!(decision.next_attempt.is_none(), "{class}");
    }

    for deny_code in [
        "budget_denied",
        "provider_not_allowed",
        "model_not_allowed",
        "rate_limited",
        "integration_key_denied",
    ] {
        let denied = base_input(&chat, |input| {
            input.fallback_policy_check = FallbackPolicyCheck::Denied(deny_code);
        });
        assert!(!denied.allow, "{deny_code}");
        assert_eq!(denied.reason_code, deny_code, "{deny_code}");
    }
}

#[test]
fn family_proof_supported_surfaces_bounded_and_isolation_safe() {
    assert!(is_allowed_failover_surface(FAILOVER_SURFACE_CHAT_NONSTREAM));
    assert!(is_allowed_failover_surface(
        FAILOVER_SURFACE_RESPONSES_NONSTREAM
    ));
    assert!(!is_allowed_failover_surface("chat_completions_stream"));
    assert!(!is_allowed_failover_surface("responses_stream"));
    assert!(!is_allowed_failover_surface("embeddings"));
    assert!(!is_allowed_failover_surface("provider_middleware"));

    let config = base_config();
    let matched = base_input(&config, |_| {});
    assert!(matched.allow);

    let wrong_model = base_input(&config, |input| {
        input.requested_model_id = "gpt-other";
    });
    assert!(!wrong_model.allow);
    assert_eq!(wrong_model.reason_code, "route_not_matched");

    for reason in [
        "failure_never_failover",
        "unsupported_surface",
        "streaming_surface_not_supported",
        "budget_denied",
        "integration_key_denied",
    ] {
        assert!(!reason.contains("sk-"));
        assert!(!reason.contains("igk_"));
        assert!(!reason.contains("prompt"));
        assert!(!reason.contains("completion"));
    }
}
