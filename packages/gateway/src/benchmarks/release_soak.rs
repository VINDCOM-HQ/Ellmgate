use super::hot_path::report_contains_forbidden_leak;
use super::soak::{SoakSuiteReport, run_local_soak_suite, serialize_soak_report};

pub(crate) const RELEASE_SOAK_HARNESS_VERSION: &str = "gateway-bounded-release-soak-1.0.0";
pub(crate) const RELEASE_SOAK_DEFAULT_ITERATIONS: u32 = 200;

#[derive(Debug, Clone)]
pub(crate) struct ReleaseSoakReport {
    pub version: &'static str,
    pub synthetic_only: bool,
    pub production_soak: bool,
    pub production_validated: bool,
    pub soak: SoakSuiteReport,
    pub known_limitations: &'static [&'static str],
}

pub(crate) fn run_bounded_release_soak(iterations_per_scenario: u32) -> ReleaseSoakReport {
    let soak = run_local_soak_suite(iterations_per_scenario);
    ReleaseSoakReport {
        version: RELEASE_SOAK_HARNESS_VERSION,
        synthetic_only: true,
        production_soak: false,
        production_validated: false,
        soak: SoakSuiteReport {
            version: RELEASE_SOAK_HARNESS_VERSION,
            synthetic_only: soak.synthetic_only,
            production_soak: false,
            duration_ms: soak.duration_ms,
            request_count: soak.request_count,
            success_count: soak.success_count,
            deny_count: soak.deny_count,
            error_count: soak.error_count,
            failover_count: soak.failover_count,
            p50_ns: soak.p50_ns,
            p95_ns: soak.p95_ns,
            p99_ns: soak.p99_ns,
            throughput_rps: soak.throughput_rps,
            scenarios: soak.scenarios,
            cpu_memory_status: soak.cpu_memory_status,
            known_limitations: &[
                "local_helper_paths_only",
                "not_full_http_stack",
                "bounded_release_soak_attempt_only",
                "synthetic_bounded_soak_only",
                "not_production_soak",
            ],
        },
        known_limitations: &[
            "local_helper_paths_only",
            "not_full_http_stack",
            "bounded_release_soak_attempt_only",
            "synthetic_bounded_soak_only",
            "not_production_soak",
        ],
    }
}

pub(crate) fn serialize_release_soak_report(report: &ReleaseSoakReport) -> String {
    let mut out = format!(
        "version={} synthetic_only={} production_soak={} production_validated={}\n",
        report.version, report.synthetic_only, report.production_soak, report.production_validated
    );
    for limitation in report.known_limitations {
        out.push_str(&format!("limitation={limitation}\n"));
    }
    out.push_str(&serialize_soak_report(&report.soak));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bounded_release_soak_is_safe_and_synthetic() {
        let report = run_bounded_release_soak(50);
        assert!(report.synthetic_only);
        assert!(!report.production_soak);
        assert!(!report.production_validated);
        assert!(report.soak.request_count > 0);
        let serialized = serialize_release_soak_report(&report);
        assert!(!report_contains_forbidden_leak(&serialized));
        assert!(serialized.contains("production_validated=false"));
        assert!(serialized.contains("limitation=synthetic_bounded_soak_only"));
        assert!(serialized.contains("production_soak=false"));
    }

    #[test]
    fn capture_representative_release_soak_for_docs() {
        let report = run_bounded_release_soak(RELEASE_SOAK_DEFAULT_ITERATIONS);
        let serialized = serialize_release_soak_report(&report);
        assert!(!report_contains_forbidden_leak(&serialized));
        eprintln!("GATEWAY_BOUNDED_RELEASE_SOAK_CAPTURE\n{serialized}");
    }
}
