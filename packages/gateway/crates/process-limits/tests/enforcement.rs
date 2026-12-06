use std::process::Command;
use std::time::{Duration, Instant};

use gateway_process_limits::{ProcessLimits, apply};

const CHILD_ENV: &str = "GATEWAY_PROCESS_LIMITS_CHILD";

fn burn_cpu_for(limit: Duration) -> u64 {
    let start = Instant::now();
    let mut counter: u64 = 0;
    while start.elapsed() < limit {
        counter = std::hint::black_box(counter.wrapping_mul(6364136223846793005).wrapping_add(1));
    }
    counter
}

#[test]
fn a_limited_process_is_stopped_when_it_exceeds_its_cpu_time() {
    if std::env::var_os(CHILD_ENV).is_some() {
        apply(ProcessLimits {
            cpu_seconds: 1,
            cpu_grace_seconds: 1,
            address_space_bytes: 2 * 1024 * 1024 * 1024,
        })
        .expect("limits applied");
        burn_cpu_for(Duration::from_secs(30));
        std::process::exit(0);
    }
    let started = Instant::now();
    let status = Command::new(ellmgate_process_self::image_path().expect("test binary"))
        .args([
            "--exact",
            "a_limited_process_is_stopped_when_it_exceeds_its_cpu_time",
            "--nocapture",
            "--test-threads=1",
        ])
        .env(CHILD_ENV, "1")
        .status()
        .expect("child ran");
    assert!(!status.success(), "the CPU-limited child ran to completion");
    assert!(
        started.elapsed() < Duration::from_secs(20),
        "the child was not stopped promptly"
    );
}

#[test]
fn the_cpu_kill_point_includes_the_grace_period() {
    let limits = ProcessLimits {
        cpu_seconds: 20,
        cpu_grace_seconds: 5,
        address_space_bytes: 1,
    };
    assert_eq!(limits.cpu_kill_seconds(), 25);
    let saturating = ProcessLimits {
        cpu_seconds: u64::MAX,
        cpu_grace_seconds: 5,
        address_space_bytes: 1,
    };
    assert_eq!(saturating.cpu_kill_seconds(), u64::MAX);
}
