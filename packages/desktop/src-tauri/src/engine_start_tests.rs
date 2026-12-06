use std::time::Duration;

use super::*;

#[test]
fn a_debug_engine_gets_long_enough_for_a_cold_start_and_the_wait_outlasts_it() {
    assert_eq!(spawn_deadline(false), Duration::from_secs(30));
    assert!(spawn_deadline(true) >= Duration::from_secs(90));
    for development in [false, true] {
        assert!(ready_timeout(development) > spawn_deadline(development));
    }
}

#[test]
fn a_timeout_names_the_wait_and_the_engine_last_lines() {
    let transcript = "[STDERR] opening storage\n[STDERR] \n[STDERR] waiting for the keystore\n";
    let message = timed_out(Duration::from_secs(120), transcript);
    assert!(message.starts_with("The Ellmgate engine did not start within 120 s."));
    assert!(
        message.contains("[STDERR] waiting for the keystore"),
        "{message}"
    );
    assert!(!message.contains("Failed to spawn"), "{message}");
    assert!(
        message.contains("[STDERR] opening storage | [STDERR] waiting for the keystore"),
        "{message}"
    );
    assert_eq!(
        timed_out(Duration::from_secs(30), ""),
        "The Ellmgate engine did not start within 30 s. It printed nothing. Restart Ellmgate and try again."
    );
}

#[test]
fn the_reason_reaches_the_window_within_the_ipc_message_limit() {
    let long = "x".repeat(2_000);
    let error = unavailable(&long);
    assert_eq!(error.code, IpcErrorCode::EngineUnavailable);
    assert!(error.message.chars().count() <= 500);
    assert_eq!(
        unavailable("  ").message,
        IpcError::new(IpcErrorCode::EngineUnavailable).message
    );
    assert_eq!(unavailable("engine refused").message, "engine refused");
}
