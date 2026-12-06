use crate::routes::chat::{ce_guardrails, failover, mcp_allowlists, provider_capability};
use std::time::{Duration, Instant};

pub(crate) const HARNESS_VERSION: &str = "gateway-hot-path-benchmark-1.0.0";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ScenarioOutcomeKind {
    Allow,
    Deny,
    Disabled,
    FailoverUsed,
    FailoverSkipped,
}

#[derive(Debug, Clone)]
pub(crate) struct ScenarioTiming {
    pub scenario_id: &'static str,
    pub surface: &'static str,
    pub feature_path: &'static str,
    pub iterations: u32,
    pub total: Duration,
    pub samples_ns: Vec<u128>,
    pub outcome: ScenarioOutcomeKind,
    pub deny_count: u32,
    pub error_count: u32,
    pub failover_count: u32,
    pub safe_reason_code: &'static str,
}

#[derive(Debug, Clone)]
pub(crate) struct ScenarioReport {
    pub scenario_id: &'static str,
    pub surface: &'static str,
    pub feature_path: &'static str,
    pub iterations: u32,
    pub total_duration_ms: f64,
    pub p50_ns: u128,
    pub p95_ns: u128,
    pub p99_ns: u128,
    pub min_ns: u128,
    pub max_ns: u128,
    pub rps: f64,
    pub error_count: u32,
    pub deny_count: u32,
    pub failover_count: u32,
    pub outcome: ScenarioOutcomeKind,
    pub safe_reason_code: &'static str,
    pub synthetic_provider_latency_ms: u64,
    pub production_proven: bool,
    pub live_provider: bool,
}

#[derive(Debug, Clone)]
pub(crate) struct BenchmarkSuiteReport {
    pub version: &'static str,
    pub synthetic_only: bool,
    pub production_proven: bool,
    pub live_provider: bool,
    pub scenarios: Vec<ScenarioReport>,
    pub cpu_memory_status: &'static str,
}

fn percentile_ns(sorted: &[u128], pct: f64) -> u128 {
    if sorted.is_empty() {
        return 0;
    }
    let rank = ((pct / 100.0) * (sorted.len() as f64 - 1.0)).round() as usize;
    sorted[rank.min(sorted.len() - 1)]
}

fn finish(timing: ScenarioTiming) -> ScenarioReport {
    let mut samples = timing.samples_ns;
    samples.sort_unstable();
    let total_ms = timing.total.as_secs_f64() * 1000.0;
    let rps = if timing.total.as_secs_f64() > 0.0 {
        timing.iterations as f64 / timing.total.as_secs_f64()
    } else {
        0.0
    };
    ScenarioReport {
        scenario_id: timing.scenario_id,
        surface: timing.surface,
        feature_path: timing.feature_path,
        iterations: timing.iterations,
        total_duration_ms: total_ms,
        p50_ns: percentile_ns(&samples, 50.0),
        p95_ns: percentile_ns(&samples, 95.0),
        p99_ns: percentile_ns(&samples, 99.0),
        min_ns: samples.first().copied().unwrap_or(0),
        max_ns: samples.last().copied().unwrap_or(0),
        rps,
        error_count: timing.error_count,
        deny_count: timing.deny_count,
        failover_count: timing.failover_count,
        outcome: timing.outcome,
        safe_reason_code: timing.safe_reason_code,
        synthetic_provider_latency_ms: 0,
        production_proven: false,
        live_provider: false,
    }
}

fn time_loop<F>(
    scenario_id: &'static str,
    surface: &'static str,
    feature_path: &'static str,
    iterations: u32,
    mut body: F,
) -> ScenarioTiming
where
    F: FnMut() -> (ScenarioOutcomeKind, &'static str, u32, u32, u32),
{
    let mut samples_ns = Vec::with_capacity(iterations as usize);
    let mut deny_count = 0;
    let mut error_count = 0;
    let mut failover_count = 0;
    let mut last_outcome = ScenarioOutcomeKind::Allow;
    let mut last_reason = "unevaluated";
    let started = Instant::now();
    for _ in 0..iterations {
        let iter_started = Instant::now();
        let (outcome, reason, deny, err, failover) = body();
        samples_ns.push(iter_started.elapsed().as_nanos());
        deny_count += deny;
        error_count += err;
        failover_count += failover;
        last_outcome = outcome;
        last_reason = reason;
    }
    ScenarioTiming {
        scenario_id,
        surface,
        feature_path,
        iterations,
        total: started.elapsed(),
        samples_ns,
        outcome: last_outcome,
        deny_count,
        error_count,
        failover_count,
        safe_reason_code: last_reason,
    }
}

fn run_baseline_passthrough(iterations: u32) -> ScenarioReport {
    finish(time_loop(
        "baseline_passthrough_fake",
        "chat_completions_nonstream",
        "baseline",
        iterations,
        || {
            (
                ScenarioOutcomeKind::Disabled,
                "baseline_helpers_idle",
                0,
                0,
                0,
            )
        },
    ))
}

fn run_capability_gate_pass(iterations: u32) -> ScenarioReport {
    finish(time_loop(
        "capability_gate_pass",
        "chat_completions_nonstream",
        "capability_gate",
        iterations,
        || {
            let view = provider_capability::ProviderCapabilityView {
                api_format: provider_capability::ProviderApiFormat::OpenAiCompatible,
                catalogue_available: true,
                supports_chat: provider_capability::CapabilityTriState::Supported,
                supports_responses: provider_capability::CapabilityTriState::Supported,
                supports_streaming: provider_capability::CapabilityTriState::Supported,
                supports_embeddings: provider_capability::CapabilityTriState::Supported,
                supports_tools: provider_capability::CapabilityTriState::Supported,
                supports_failover: provider_capability::CapabilityTriState::Supported,
                supports_cache_eligibility: provider_capability::CapabilityTriState::Unsupported,
                supports_usage_tokens: provider_capability::CapabilityTriState::Supported,
            };
            let decision = provider_capability::decide_surface_support(
                &view,
                provider_capability::GatewayCapabilitySurface::ChatCompletionsNonstream,
            );
            match decision {
                provider_capability::SurfaceSupportDecision::Supported => {
                    (ScenarioOutcomeKind::Allow, "capability_supported", 0, 0, 0)
                }
                _ => (ScenarioOutcomeKind::Deny, "capability_unexpected", 1, 0, 0),
            }
        },
    ))
}

fn run_capability_gate_deny(iterations: u32) -> ScenarioReport {
    finish(time_loop(
        "capability_gate_deny_unknown",
        "chat_completions_nonstream",
        "capability_gate",
        iterations,
        || {
            let view = provider_capability::ProviderCapabilityView::unknown(
                provider_capability::ProviderApiFormat::Unknown,
            );
            let decision = provider_capability::decide_surface_support(
                &view,
                provider_capability::GatewayCapabilitySurface::ChatCompletionsNonstream,
            );
            match decision {
                provider_capability::SurfaceSupportDecision::UnknownCapability
                | provider_capability::SurfaceSupportDecision::Unsupported => (
                    ScenarioOutcomeKind::Deny,
                    "capability_unknown_fail_closed",
                    1,
                    0,
                    0,
                ),
                _ => (
                    ScenarioOutcomeKind::Allow,
                    "capability_unexpected_allow",
                    0,
                    1,
                    0,
                ),
            }
        },
    ))
}

fn run_mcp_pass(iterations: u32) -> ScenarioReport {
    finish(time_loop(
        "mcp_allowlist_pass",
        "chat_completions_nonstream",
        "mcp_allowlist",
        iterations,
        || {
            let decision =
                mcp_allowlists::decide_mcp_allowlist(&mcp_allowlists::McpAllowlistInput {
                    surface: mcp_allowlists::MCP_ALLOWLIST_SURFACE_CHAT_NONSTREAM,
                    trusted_tenant_id: Some("11111111-1111-4111-8111-111111111111"),
                    trusted_integration_key_id: Some("22222222-2222-4222-8222-222222222222"),
                    trusted_user_id: None,
                    client_supplied_tenant_id: None,
                    client_supplied_user_id: None,
                    client_supplied_allowlist_authority: None,
                    allowlist_entries: &["tool.alpha"],
                    requested_capabilities: &["tool.alpha"],
                });
            match decision {
                mcp_allowlists::McpAllowlistDecision::Allow { .. } => {
                    (ScenarioOutcomeKind::Allow, "mcp_allow", 0, 0, 0)
                }
                _ => (ScenarioOutcomeKind::Deny, "mcp_unexpected", 1, 0, 0),
            }
        },
    ))
}

fn run_mcp_deny(iterations: u32) -> ScenarioReport {
    finish(time_loop(
        "mcp_allowlist_deny",
        "chat_completions_nonstream",
        "mcp_allowlist",
        iterations,
        || {
            let decision =
                mcp_allowlists::decide_mcp_allowlist(&mcp_allowlists::McpAllowlistInput {
                    surface: mcp_allowlists::MCP_ALLOWLIST_SURFACE_CHAT_NONSTREAM,
                    trusted_tenant_id: Some("11111111-1111-4111-8111-111111111111"),
                    trusted_integration_key_id: Some("22222222-2222-4222-8222-222222222222"),
                    trusted_user_id: None,
                    client_supplied_tenant_id: None,
                    client_supplied_user_id: None,
                    client_supplied_allowlist_authority: None,
                    allowlist_entries: &["tool.alpha"],
                    requested_capabilities: &["tool.forbidden"],
                });
            match decision {
                mcp_allowlists::McpAllowlistDecision::Deny(deny) => {
                    (ScenarioOutcomeKind::Deny, deny.safe_code, 1, 0, 0)
                }
                _ => (ScenarioOutcomeKind::Allow, "mcp_unexpected_allow", 0, 1, 0),
            }
        },
    ))
}

fn run_ce_pass(iterations: u32) -> ScenarioReport {
    finish(time_loop(
        "ce_guardrail_pass",
        "chat_completions_nonstream",
        "ce_guardrail",
        iterations,
        || {
            let decision = ce_guardrails::decide_ce_guardrail(&ce_guardrails::CeGuardrailInput {
                enabled: true,
                surface: ce_guardrails::CE_GUARDRAIL_SURFACE_CHAT_NONSTREAM,
                stream: false,
                trusted_tenant_id: Some("11111111-1111-4111-8111-111111111111"),
                client_supplied_tenant_id: None,
                client_supplied_user_id: None,
                client_supplied_model_authority: None,
                has_unsupported_high_risk_feature: false,
                haystack_fragments: &["hello synthetic fixture"],
            });
            match decision {
                ce_guardrails::CeGuardrailDecision::Allow => {
                    (ScenarioOutcomeKind::Allow, "ce_allow", 0, 0, 0)
                }
                _ => (ScenarioOutcomeKind::Deny, "ce_unexpected", 1, 0, 0),
            }
        },
    ))
}

fn run_ce_deny(iterations: u32) -> ScenarioReport {
    finish(time_loop(
        "ce_guardrail_deny",
        "chat_completions_nonstream",
        "ce_guardrail",
        iterations,
        || {
            let decision = ce_guardrails::decide_ce_guardrail(&ce_guardrails::CeGuardrailInput {
                enabled: true,
                surface: ce_guardrails::CE_GUARDRAIL_SURFACE_CHAT_NONSTREAM,
                stream: false,
                trusted_tenant_id: Some("11111111-1111-4111-8111-111111111111"),
                client_supplied_tenant_id: None,
                client_supplied_user_id: None,
                client_supplied_model_authority: None,
                has_unsupported_high_risk_feature: false,
                haystack_fragments: &["prefix sk-REDACTEDVALUE suffix"],
            });
            match decision {
                ce_guardrails::CeGuardrailDecision::Deny(deny) => {
                    (ScenarioOutcomeKind::Deny, deny.safe_code, 1, 0, 0)
                }
                _ => (ScenarioOutcomeKind::Allow, "ce_unexpected_allow", 0, 1, 0),
            }
        },
    ))
}

fn sample_failover_config(enabled: bool) -> failover::FailoverConfig {
    let mut config = failover::FailoverConfig::from_json_str(
        r#"{
          "enabled": true,
          "tenantId": "11111111-1111-4111-8111-111111111111",
          "surface": "chat_completions_nonstream",
          "match": {"requestedModelId": "model-a", "requestedModelFamily": null, "requestedProviderId": "provider-a"},
          "primary": {"providerId": "provider-a", "modelId": "model-a"},
          "fallbacks": [{"providerId": "provider-b", "modelId": "model-a"}],
          "failoverOn": ["provider_5xx"],
          "maxAttempts": 2,
          "sameModelOnly": true,
          "crossModelAllowed": false,
          "provider429Failover": false,
          "policyId": "bench-policy"
        }"#,
    )
    .expect("valid synthetic failover config");
    config.enabled = enabled;
    config
}

fn run_failover_skipped(iterations: u32) -> ScenarioReport {
    let config = sample_failover_config(false);
    let primary = failover::FailoverRouteTarget {
        provider_id: "provider-a".into(),
        model_id: "model-a".into(),
    };
    let fallbacks = [failover::FailoverRouteTarget {
        provider_id: "provider-b".into(),
        model_id: "model-a".into(),
    }];
    finish(time_loop(
        "failover_not_used_disabled",
        "chat_completions_nonstream",
        "failover",
        iterations,
        || {
            let decision =
                failover::evaluate_failover_route_policy(failover::FailoverDecisionInput {
                    config: &config,
                    surface: failover::FAILOVER_SURFACE_CHAT_NONSTREAM,
                    requested_provider_id: "provider-a",
                    requested_model_id: "model-a",
                    requested_model_family: None,
                    primary: &primary,
                    ordered_fallbacks: &fallbacks,
                    attempt_number: 1,
                    last_failure_class: "provider_5xx",
                    failure_code: Some("upstream_5xx"),
                    failed_route: &primary,
                    fallback_candidate: Some(&fallbacks[0]),
                    fallback_policy_check: failover::FallbackPolicyCheck::Allowed,
                });
            if decision.allow {
                (
                    ScenarioOutcomeKind::FailoverUsed,
                    decision.reason_code,
                    0,
                    1,
                    1,
                )
            } else {
                (
                    ScenarioOutcomeKind::FailoverSkipped,
                    decision.reason_code,
                    0,
                    0,
                    0,
                )
            }
        },
    ))
}

fn run_failover_used(iterations: u32) -> ScenarioReport {
    let config = sample_failover_config(true);
    let primary = failover::FailoverRouteTarget {
        provider_id: "provider-a".into(),
        model_id: "model-a".into(),
    };
    let fallbacks = [failover::FailoverRouteTarget {
        provider_id: "provider-b".into(),
        model_id: "model-a".into(),
    }];
    finish(time_loop(
        "failover_used",
        "chat_completions_nonstream",
        "failover",
        iterations,
        || {
            let decision =
                failover::evaluate_failover_route_policy(failover::FailoverDecisionInput {
                    config: &config,
                    surface: failover::FAILOVER_SURFACE_CHAT_NONSTREAM,
                    requested_provider_id: "provider-a",
                    requested_model_id: "model-a",
                    requested_model_family: None,
                    primary: &primary,
                    ordered_fallbacks: &fallbacks,
                    attempt_number: 1,
                    last_failure_class: "provider_5xx",
                    failure_code: Some("upstream_5xx"),
                    failed_route: &primary,
                    fallback_candidate: Some(&fallbacks[0]),
                    fallback_policy_check: failover::FallbackPolicyCheck::Allowed,
                });
            if decision.allow {
                (
                    ScenarioOutcomeKind::FailoverUsed,
                    decision.reason_code,
                    0,
                    0,
                    1,
                )
            } else {
                (
                    ScenarioOutcomeKind::FailoverSkipped,
                    decision.reason_code,
                    0,
                    1,
                    0,
                )
            }
        },
    ))
}

fn run_request_log_summary(iterations: u32) -> ScenarioReport {
    finish(time_loop(
        "request_logging_safe_summary",
        "chat_completions_nonstream",
        "request_logging",
        iterations,
        || {
            let summary = ce_guardrails::decision_loggable_summary(
                &ce_guardrails::CeGuardrailDecision::Allow,
            );
            if summary.contains("prompt") || summary.contains("sk-") {
                (ScenarioOutcomeKind::Deny, "request_log_leak", 0, 1, 0)
            } else {
                (
                    ScenarioOutcomeKind::Allow,
                    "request_log_safe_summary",
                    0,
                    0,
                    0,
                )
            }
        },
    ))
}

fn run_usage_classification(iterations: u32) -> ScenarioReport {
    finish(time_loop(
        "usage_classification_unknown_blocks",
        "chat_completions_nonstream",
        "usage_classification",
        iterations,
        || {
            let view =
                provider_capability::capability_view_for_runtime("unknown-provider", true, true);
            let decision = provider_capability::decide_surface_support(
                &view,
                provider_capability::GatewayCapabilitySurface::ChatCompletionsNonstream,
            );
            match decision {
                provider_capability::SurfaceSupportDecision::UnknownCapability
                | provider_capability::SurfaceSupportDecision::Unsupported => (
                    ScenarioOutcomeKind::Deny,
                    "usage_unknown_fail_closed",
                    1,
                    0,
                    0,
                ),
                _ => (ScenarioOutcomeKind::Allow, "usage_unexpected", 0, 1, 0),
            }
        },
    ))
}

fn run_concurrency_burst(iterations: u32) -> ScenarioReport {
    finish(time_loop(
        "concurrency_burst_helpers",
        "chat_completions_nonstream",
        "concurrency",
        iterations,
        || {
            let _ = run_ce_pass(1);
            let _ = run_mcp_pass(1);
            (
                ScenarioOutcomeKind::Allow,
                "concurrency_helpers_ok",
                0,
                0,
                0,
            )
        },
    ))
}

pub(crate) fn run_hot_path_benchmark_suite(iterations: u32) -> BenchmarkSuiteReport {
    BenchmarkSuiteReport {
        version: HARNESS_VERSION,
        synthetic_only: true,
        production_proven: false,
        live_provider: false,
        scenarios: vec![
            run_baseline_passthrough(iterations),
            run_capability_gate_pass(iterations),
            run_capability_gate_deny(iterations),
            run_mcp_pass(iterations),
            run_mcp_deny(iterations),
            run_ce_pass(iterations),
            run_ce_deny(iterations),
            run_request_log_summary(iterations),
            run_usage_classification(iterations),
            run_failover_skipped(iterations),
            run_failover_used(iterations),
            run_concurrency_burst(iterations.max(20) / 10),
        ],
        cpu_memory_status: "skipped_safe_reason_platform_metrics_not_wired",
    }
}

pub(crate) fn serialize_safe_report(report: &BenchmarkSuiteReport) -> String {
    let mut out = format!(
        "version={} synthetic_only={} production_proven={} live_provider={} cpu_memory={}\n",
        report.version,
        report.synthetic_only,
        report.production_proven,
        report.live_provider,
        report.cpu_memory_status
    );
    for s in &report.scenarios {
        out.push_str(&format!(
            "scenario={} surface={} feature={} iterations={} total_ms={:.3} p50_ns={} p95_ns={} p99_ns={} min_ns={} max_ns={} rps={:.1} errors={} denies={} failovers={} outcome={:?} reason={} synth_provider_latency_ms={}\n",
            s.scenario_id,
            s.surface,
            s.feature_path,
            s.iterations,
            s.total_duration_ms,
            s.p50_ns,
            s.p95_ns,
            s.p99_ns,
            s.min_ns,
            s.max_ns,
            s.rps,
            s.error_count,
            s.deny_count,
            s.failover_count,
            s.outcome,
            s.safe_reason_code,
            s.synthetic_provider_latency_ms
        ));
    }
    out
}

pub(crate) fn report_contains_forbidden_leak(report: &str) -> bool {
    let needles = [
        "sk-proj-",
        "igk_",
        "\"messages\"",
        "tool_args",
        "tool_results",
        "provider_raw_error",
        "raw_prompt=",
        "raw_completion=",
        "request_body=",
        "response_body=",
        "embedding_vector=",
    ];
    needles.iter().any(|n| report.contains(n))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hot_path_benchmark_suite_emits_safe_metadata_only() {
        let report = run_hot_path_benchmark_suite(40);
        assert!(report.synthetic_only);
        assert!(!report.production_proven);
        assert!(!report.live_provider);
        assert!(!report.scenarios.is_empty());
        for scenario in &report.scenarios {
            assert!(scenario.iterations > 0);
            assert!(!scenario.production_proven);
            assert!(!scenario.live_provider);
            assert!(scenario.p50_ns <= scenario.p95_ns);
            assert!(scenario.p95_ns <= scenario.p99_ns || scenario.iterations < 20);
        }
        let serialized = serialize_safe_report(&report);
        assert!(!report_contains_forbidden_leak(&serialized));
        assert!(!serialized.contains("sk-"));
        assert!(!serialized.contains("REDACTEDVALUE"));
        assert!(serialized.contains("p50_ns="));
        assert!(serialized.contains("rps="));
        assert!(serialized.contains("production_proven=false"));
    }

    #[test]
    fn capture_representative_local_suite_for_docs() {
        let report = run_hot_path_benchmark_suite(200);
        let serialized = serialize_safe_report(&report);
        assert!(!report_contains_forbidden_leak(&serialized));
        eprintln!("GATEWAY_HOT_PATH_BENCH_CAPTURE\n{serialized}");
        let soak = crate::benchmarks::soak::run_local_soak_suite(80);
        let soak_serialized = crate::benchmarks::soak::serialize_soak_report(&soak);
        assert!(!report_contains_forbidden_leak(&soak_serialized));
        eprintln!("GATEWAY_LOCAL_SOAK_CAPTURE\n{soak_serialized}");
    }

    #[test]
    fn deny_scenarios_record_denies_and_failover_scenarios_count() {
        let report = run_hot_path_benchmark_suite(25);
        let deny = report
            .scenarios
            .iter()
            .find(|s| s.scenario_id == "ce_guardrail_deny")
            .expect("ce deny");
        assert!(deny.deny_count > 0);
        let failover = report
            .scenarios
            .iter()
            .find(|s| s.scenario_id == "failover_used")
            .expect("failover used");
        assert!(failover.failover_count > 0);
    }
}
