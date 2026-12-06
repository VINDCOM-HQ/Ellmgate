use super::hot_path::{
    ScenarioReport, report_contains_forbidden_leak, run_hot_path_benchmark_suite,
};
use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::routing::get;
use std::time::Instant;
use tower::ServiceExt;

pub(crate) const ROUTE_RELEASE_SOAK_VERSION: &str = "gateway-route-release-soak-1.0.0";
pub(crate) const ROUTE_RELEASE_SOAK_DEFAULT_ITERATIONS: u32 = 200;
pub(crate) const ROUTE_RELEASE_SOAK_LEVEL: u8 = 1;
pub(crate) const HELPER_COMPANION_LEVEL: u8 = 0;

#[derive(Debug, Clone)]
pub(crate) struct RouteScenarioReport {
    pub scenario_id: &'static str,
    pub surface: &'static str,
    pub route_name: &'static str,
    pub feature_path: &'static str,
    pub provider_mode: &'static str,
    pub soak_level: u8,
    pub iterations: u32,
    pub success_count: u32,
    pub deny_count: u32,
    pub error_count: u32,
    pub failover_count: u32,
    pub total_duration_ms: f64,
    pub p50_ns: u128,
    pub p95_ns: u128,
    pub p99_ns: u128,
    pub rps: f64,
    pub safe_status_category: &'static str,
    pub safe_reason_code: &'static str,
}

#[derive(Debug, Clone)]
pub(crate) struct RouteReleaseSoakReport {
    pub version: &'static str,
    pub soak_level_achieved: u8,
    pub synthetic_only: bool,
    pub production_soak: bool,
    pub production_validated: bool,
    pub provider_mode: &'static str,
    pub duration_ms: f64,
    pub request_count: u32,
    pub success_count: u32,
    pub deny_count: u32,
    pub error_count: u32,
    pub failover_count: u32,
    pub p50_ns: u128,
    pub p95_ns: u128,
    pub p99_ns: u128,
    pub throughput_rps: f64,
    pub route_scenarios: Vec<RouteScenarioReport>,
    pub helper_companion_scenarios: Vec<ScenarioReport>,
    pub cpu_memory_status: &'static str,
    pub known_limitations: &'static [&'static str],
    pub skipped_surfaces: &'static [&'static str],
}

fn percentile_ns(sorted: &[u128], pct: f64) -> u128 {
    if sorted.is_empty() {
        return 0;
    }
    let rank = ((pct / 100.0) * (sorted.len() as f64 - 1.0)).round() as usize;
    sorted[rank.min(sorted.len() - 1)]
}

async fn operational_metrics() -> String {
    crate::operational_metrics::render()
}

fn probe_router() -> Router {
    Router::new()
        .route("/health", get(crate::routes::health::health))
        .route("/metrics", get(operational_metrics))
}

async fn soak_probe_route(
    scenario_id: &'static str,
    route_name: &'static str,
    path: &'static str,
    iterations: u32,
) -> RouteScenarioReport {
    let mut samples_ns = Vec::with_capacity(iterations as usize);
    let mut success_count = 0u32;
    let mut error_count = 0u32;
    let started = Instant::now();
    for _ in 0..iterations {
        let app = probe_router();
        let iter_started = Instant::now();
        let response = app
            .oneshot(
                Request::builder()
                    .uri(path)
                    .body(Body::empty())
                    .expect("empty probe body"),
            )
            .await;
        let elapsed = iter_started.elapsed();
        samples_ns.push(elapsed.as_nanos());
        match response {
            Ok(res) if res.status() == StatusCode::OK => success_count += 1,
            _ => error_count += 1,
        }
    }
    let total = started.elapsed();
    samples_ns.sort_unstable();
    let total_ms = total.as_secs_f64() * 1000.0;
    let rps = if total.as_secs_f64() > 0.0 {
        iterations as f64 / total.as_secs_f64()
    } else {
        0.0
    };
    RouteScenarioReport {
        scenario_id,
        surface: "http_probe",
        route_name,
        feature_path: "routes::health",
        provider_mode: "fake_local_none",
        soak_level: ROUTE_RELEASE_SOAK_LEVEL,
        iterations,
        success_count,
        deny_count: 0,
        error_count,
        failover_count: 0,
        total_duration_ms: total_ms,
        p50_ns: percentile_ns(&samples_ns, 50.0),
        p95_ns: percentile_ns(&samples_ns, 95.0),
        p99_ns: percentile_ns(&samples_ns, 99.0),
        rps,
        safe_status_category: if error_count == 0 { "ok" } else { "error" },
        safe_reason_code: if error_count == 0 {
            "probe_ok"
        } else {
            "probe_error"
        },
    }
}

pub(crate) async fn run_route_release_soak(iterations_per_route: u32) -> RouteReleaseSoakReport {
    let started = Instant::now();
    let health = soak_probe_route("route_health", "/health", "/health", iterations_per_route).await;
    let metrics = soak_probe_route(
        "route_metrics",
        "/metrics",
        "/metrics",
        iterations_per_route,
    )
    .await;
    let helper = run_hot_path_benchmark_suite(iterations_per_route.min(80));
    let route_scenarios = vec![health, metrics];
    let duration = started.elapsed();
    let route_requests: u32 = route_scenarios.iter().map(|s| s.iterations).sum();
    let helper_requests: u32 = helper.scenarios.iter().map(|s| s.iterations).sum();
    let request_count = route_requests + helper_requests;
    let success_count = route_scenarios.iter().map(|s| s.success_count).sum::<u32>()
        + helper_requests
            .saturating_sub(helper.scenarios.iter().map(|s| s.error_count).sum::<u32>());
    let deny_count = helper.scenarios.iter().map(|s| s.deny_count).sum::<u32>();
    let error_count = route_scenarios.iter().map(|s| s.error_count).sum::<u32>()
        + helper.scenarios.iter().map(|s| s.error_count).sum::<u32>();
    let failover_count = helper
        .scenarios
        .iter()
        .map(|s| s.failover_count)
        .sum::<u32>();
    let mut p50s: Vec<u128> = route_scenarios.iter().map(|s| s.p50_ns).collect();
    p50s.extend(helper.scenarios.iter().map(|s| s.p50_ns));
    p50s.sort_unstable();
    let p50 = p50s.get(p50s.len() / 2).copied().unwrap_or(0);
    let p95 = p50s
        .get(((p50s.len() as f64) * 0.95) as usize)
        .copied()
        .unwrap_or(p50);
    let p99 = p50s.last().copied().unwrap_or(p95);
    RouteReleaseSoakReport {
        version: ROUTE_RELEASE_SOAK_VERSION,
        soak_level_achieved: ROUTE_RELEASE_SOAK_LEVEL,
        synthetic_only: true,
        production_soak: false,
        production_validated: false,
        provider_mode: "fake_local",
        duration_ms: duration.as_secs_f64() * 1000.0,
        request_count,
        success_count,
        deny_count,
        error_count,
        failover_count,
        p50_ns: p50,
        p95_ns: p95,
        p99_ns: p99,
        throughput_rps: if duration.as_secs_f64() > 0.0 {
            request_count as f64 / duration.as_secs_f64()
        } else {
            0.0
        },
        route_scenarios,
        helper_companion_scenarios: helper.scenarios,
        cpu_memory_status: "skipped_safe_reason_platform_metrics_not_wired",
        known_limitations: &[
            "level_1_local_in_process_http_probes_only",
            "chat_responses_embeddings_skipped_need_admin_and_provider",
            "ready_skipped_needs_db_in_process_without_test_db_url",
            "helper_companion_is_level_0_not_route",
            "not_production_soak",
            "synthetic_bounded_soak_only",
            "not_full_compose_profile",
        ],
        skipped_surfaces: &[
            "ready",
            "chat_nonstream",
            "chat_stream",
            "responses_nonstream",
            "responses_stream",
            "embeddings",
            "budget_deny_route",
            "mcp_deny_route",
            "ce_guardrail_deny_route",
            "failover_route",
        ],
    }
}

pub(crate) fn serialize_route_release_soak_report(report: &RouteReleaseSoakReport) -> String {
    let mut out = format!(
        "version={} soak_level_achieved={} synthetic_only={} production_soak={} production_validated={} provider_mode={} duration_ms={:.3} requests={} success={} denies={} errors={} failovers={} p50_ns={} p95_ns={} p99_ns={} rps={:.1} cpu_memory={}\n",
        report.version,
        report.soak_level_achieved,
        report.synthetic_only,
        report.production_soak,
        report.production_validated,
        report.provider_mode,
        report.duration_ms,
        report.request_count,
        report.success_count,
        report.deny_count,
        report.error_count,
        report.failover_count,
        report.p50_ns,
        report.p95_ns,
        report.p99_ns,
        report.throughput_rps,
        report.cpu_memory_status
    );
    for limitation in report.known_limitations {
        out.push_str(&format!("limitation={limitation}\n"));
    }
    for skipped in report.skipped_surfaces {
        out.push_str(&format!("skipped_surface={skipped}\n"));
    }
    for s in &report.route_scenarios {
        out.push_str(&format!(
            "route_scenario={} surface={} route={} feature={} provider_mode={} soak_level={} iterations={} success={} denies={} errors={} failovers={} total_ms={:.3} p50_ns={} p95_ns={} p99_ns={} rps={:.1} status={} reason={}\n",
            s.scenario_id,
            s.surface,
            s.route_name,
            s.feature_path,
            s.provider_mode,
            s.soak_level,
            s.iterations,
            s.success_count,
            s.deny_count,
            s.error_count,
            s.failover_count,
            s.total_duration_ms,
            s.p50_ns,
            s.p95_ns,
            s.p99_ns,
            s.rps,
            s.safe_status_category,
            s.safe_reason_code
        ));
    }
    out.push_str(&format!(
        "helper_companion_level={} helper_companion_scenarios={}\n",
        HELPER_COMPANION_LEVEL,
        report.helper_companion_scenarios.len()
    ));
    for s in &report.helper_companion_scenarios {
        out.push_str(&format!(
            "helper_scenario={} surface={} feature={} iterations={} denies={} errors={} failovers={} outcome={:?} reason={}\n",
            s.scenario_id,
            s.surface,
            s.feature_path,
            s.iterations,
            s.deny_count,
            s.error_count,
            s.failover_count,
            s.outcome,
            s.safe_reason_code
        ));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn route_release_soak_is_safe_level_1_and_synthetic() {
        let report = run_route_release_soak(40).await;
        assert_eq!(report.soak_level_achieved, 1);
        assert!(report.synthetic_only);
        assert!(!report.production_soak);
        assert!(!report.production_validated);
        assert_eq!(report.provider_mode, "fake_local");
        assert!(report.request_count > 0);
        assert_eq!(report.route_scenarios.len(), 2);
        for scenario in &report.route_scenarios {
            assert_eq!(scenario.error_count, 0);
            assert_eq!(scenario.success_count, scenario.iterations);
            assert_eq!(scenario.soak_level, 1);
        }
        let serialized = serialize_route_release_soak_report(&report);
        assert!(!report_contains_forbidden_leak(&serialized));
        assert!(serialized.contains("production_validated=false"));
        assert!(serialized.contains("soak_level_achieved=1"));
        assert!(serialized.contains("limitation=synthetic_bounded_soak_only"));
        assert!(serialized.contains("skipped_surface=chat_nonstream"));
        assert!(serialized.contains("route_scenario=route_health"));
        assert!(!serialized.contains("sk-proj-"));
    }

    #[tokio::test]
    async fn capture_representative_route_release_soak_for_docs() {
        let report = run_route_release_soak(ROUTE_RELEASE_SOAK_DEFAULT_ITERATIONS).await;
        let serialized = serialize_route_release_soak_report(&report);
        assert!(!report_contains_forbidden_leak(&serialized));
        eprintln!("GATEWAY_ROUTE_RELEASE_SOAK_CAPTURE\n{serialized}");
    }
}
