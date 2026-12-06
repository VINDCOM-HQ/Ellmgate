use std::sync::{Arc, Barrier};

use crate::capture::{capture, install};

const PARALLEL_CAPTURES: usize = 32;
const ROUNDS: usize = 8;

fn shared_warning(probe: usize) {
    tracing::warn!(probe, "stress probe from a shared callsite");
}

fn shared_info(probe: usize) {
    tracing::info!(probe, "stress info from a shared callsite");
}

#[test]
fn a_capture_records_only_its_own_thread() {
    install();
    let logs = capture();
    tracing::warn!(event = "capture_probe", "kept on the capturing thread");
    let other = std::thread::spawn(|| {
        tracing::warn!(event = "capture_probe", "emitted on another thread");
    });
    assert!(other.join().is_ok());
    let text = logs.text();
    assert!(text.contains("kept on the capturing thread"), "{text}");
    assert!(!text.contains("emitted on another thread"), "{text}");
}

#[test]
fn many_parallel_first_captures_each_record_every_event_from_shared_callsites() {
    install();
    for round in 0..ROUNDS {
        let start = Arc::new(Barrier::new(PARALLEL_CAPTURES));
        let workers: Vec<_> = (0..PARALLEL_CAPTURES)
            .map(|index| {
                let start = Arc::clone(&start);
                std::thread::spawn(move || {
                    start.wait();
                    let logs = capture();
                    let probe = round * PARALLEL_CAPTURES + index;
                    shared_warning(probe);
                    shared_info(probe);
                    let text = logs.text();
                    let own = format!("probe={probe}");
                    let lines: Vec<&str> = text.lines().collect();
                    let complete = lines.len() == 2
                        && lines.iter().all(|line| line.trim_end().ends_with(&own))
                        && text.contains("stress probe from a shared callsite")
                        && text.contains("stress info from a shared callsite");
                    (complete, text)
                })
            })
            .collect();
        for worker in workers {
            let joined = worker.join();
            assert!(joined.is_ok(), "a capture thread panicked");
            if let Ok((complete, text)) = joined {
                assert!(
                    complete,
                    "round {round}: a capture missed or mixed events: {text}"
                );
            }
        }
    }
}

#[test]
fn every_test_in_this_binary_installs_the_capture_before_anything_else_runs() {
    install();
    let files = [
        include_str!("capture_behaviour.rs"),
        include_str!("device_assertion.rs"),
        include_str!("lifecycle.rs"),
        include_str!("mcp_availability.rs"),
        include_str!("providers.rs"),
        include_str!("shutdown.rs"),
        include_str!("stream_open.rs"),
    ];
    let mut tests = 0;
    for file in files {
        for marker in ["\n#[test]\n", "\n#[tokio::test"] {
            for test in file.split(marker).skip(1) {
                tests += 1;
                let body = test.split_once("{\n").map_or("", |(_, body)| body);
                assert!(
                    body.trim_start().starts_with("install();"),
                    "a test must install the capture before anything else: {}",
                    test.lines().take(2).collect::<Vec<_>>().join(" ")
                );
            }
        }
    }
    assert!(tests >= 19, "only {tests} tests were checked");
}
