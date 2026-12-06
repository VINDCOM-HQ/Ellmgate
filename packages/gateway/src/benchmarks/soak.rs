use super::hot_path::{
    ScenarioOutcomeKind, ScenarioReport, run_hot_path_benchmark_suite, serialize_safe_report,
};
use std::time::Instant;

pub(crate) const SOAK_HARNESS_VERSION: &str = "gateway-local-soak-1.0.0";

#[derive(Debug, Clone)]
pub(crate) struct SoakSuiteReport {
    pub version: &'static str,
    pub synthetic_only: bool,
    pub production_soak: bool,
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
    pub scenarios: Vec<ScenarioReport>,
    pub cpu_memory_status: &'static str,
    pub known_limitations: &'static [&'static str],
}

pub(crate) fn run_local_soak_suite(iterations_per_scenario: u32) -> SoakSuiteReport {
    let started = Instant::now();
    let bench = run_hot_path_benchmark_suite(iterations_per_scenario);
    let duration = started.elapsed();
    let request_count = bench.scenarios.iter().map(|s| s.iterations).sum::<u32>();
    let deny_count = bench.scenarios.iter().map(|s| s.deny_count).sum::<u32>();
    let error_count = bench.scenarios.iter().map(|s| s.error_count).sum::<u32>();
    let failover_count = bench
        .scenarios
        .iter()
        .map(|s| s.failover_count)
        .sum::<u32>();
    let success_count = request_count.saturating_sub(error_count);
    let mut all_p50 = bench.scenarios.iter().map(|s| s.p50_ns).collect::<Vec<_>>();
    all_p50.sort_unstable();
    let p50 = all_p50.get(all_p50.len() / 2).copied().unwrap_or(0);
    let p95 = all_p50
        .get(((all_p50.len() as f64) * 0.95) as usize)
        .copied()
        .unwrap_or(p50);
    let p99 = all_p50.last().copied().unwrap_or(p95);
    SoakSuiteReport {
        version: SOAK_HARNESS_VERSION,
        synthetic_only: true,
        production_soak: false,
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
        scenarios: bench.scenarios,
        cpu_memory_status: "skipped_safe_reason_platform_metrics_not_wired",
        known_limitations: &[
            "local_helper_paths_only",
            "not_full_http_stack",
            "not_release_soak",
            "not_production_soak",
        ],
    }
}

pub(crate) fn serialize_soak_report(report: &SoakSuiteReport) -> String {
    let mut out = format!(
        "version={} synthetic_only={} production_soak={} duration_ms={:.3} requests={} success={} denies={} errors={} failovers={} p50_ns={} p95_ns={} p99_ns={} rps={:.1} cpu_memory={}\n",
        report.version,
        report.synthetic_only,
        report.production_soak,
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
    out.push_str(&serialize_safe_report(
        &super::hot_path::BenchmarkSuiteReport {
            version: report.version,
            synthetic_only: report.synthetic_only,
            production_proven: false,
            live_provider: false,
            scenarios: report.scenarios.clone(),
            cpu_memory_status: report.cpu_memory_status,
        },
    ));
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::benchmarks::hot_path::report_contains_forbidden_leak;

    #[test]
    fn local_soak_suite_is_bounded_and_safe() {
        let report = run_local_soak_suite(30);
        assert!(report.synthetic_only);
        assert!(!report.production_soak);
        assert!(report.request_count > 0);
        assert!(report.duration_ms > 0.0);
        let deny_like = report
            .scenarios
            .iter()
            .any(|s| matches!(s.outcome, ScenarioOutcomeKind::Deny) || s.deny_count > 0);
        assert!(deny_like);
        let serialized = serialize_soak_report(&report);
        assert!(!report_contains_forbidden_leak(&serialized));
        assert!(serialized.contains("production_soak=false"));
        assert!(serialized.contains("limitation=not_release_soak"));
    }
}
