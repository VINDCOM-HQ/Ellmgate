use std::sync::atomic::Ordering;
use std::time::Duration;

use super::usage_idempotency_stream_tests::harness;
use super::*;
use crate::scripted_provider::{ScriptedProvider, tool_call};

type TestResult = std::result::Result<(), Box<dyn std::error::Error>>;

async fn let_the_stream_stall() {
    for _ in 0..64 {
        tokio::task::yield_now().await;
    }
}

#[tokio::test]
async fn a_stream_cut_off_by_shutdown_still_records_usage_and_settles_its_reservation() -> TestResult
{
    let provider = Arc::new(ScriptedProvider::stalling_after(vec![vec![tool_call(
        "call_paid",
        "read",
    )]]));
    let h = harness(
        vec![("openai", provider)],
        Arc::new(crate::advisor::NoOpAdvisor),
        false,
        WireMode::OpenAi,
    );
    h.counting.budget_active.store(true, Ordering::SeqCst);
    let lifecycle = h.params.lifecycle.clone();
    let step = tokio::spawn(start_step_stream(h.params, None, true));
    let_the_stream_stall().await;
    assert!(!step.is_finished());

    lifecycle.cut_off_streams();
    let outcome = tokio::time::timeout(Duration::from_secs(30), step).await???;

    assert!(matches!(outcome.outcome, AuditOutcome::Cancelled));
    let records = h.counting.usage.lock().map_err(|_| "usage lock")?.clone();
    assert_eq!(records.len(), 1);
    assert!(records[0].output_tokens > 0);
    assert_eq!(
        records[0].measurement_source,
        crate::admin::UsageMeasurement::Estimated
    );
    let settlements = h
        .counting
        .budget_settlements
        .lock()
        .map_err(|_| "settlement lock")?
        .clone();
    assert_eq!(settlements.len(), 1);
    assert_eq!(
        Some(settlements[0].reservation_id),
        records[0].reservation_id
    );
    assert_eq!(
        settlements[0].input_tokens,
        Some(u64::from(records[0].input_tokens) + u64::from(records[0].cache_write_tokens))
    );
    assert_eq!(
        settlements[0].output_tokens,
        Some(u64::from(records[0].output_tokens))
    );
    assert!(records[0].input_tokens > 0);
    assert!(records[0].output_tokens > 0);
    assert_eq!(lifecycle.drain_tasks(Duration::from_secs(5)).await, 0);
    Ok(())
}

#[tokio::test]
async fn a_stream_keeps_running_until_the_cutoff_fires() -> TestResult {
    let provider = Arc::new(ScriptedProvider::stalling_after(vec![vec![tool_call(
        "call_paid",
        "read",
    )]]));
    let h = harness(
        vec![("openai", provider)],
        Arc::new(crate::advisor::NoOpAdvisor),
        false,
        WireMode::OpenAi,
    );
    let lifecycle = h.params.lifecycle.clone();
    let step = tokio::spawn(start_step_stream(h.params, None, true));
    let_the_stream_stall().await;

    assert!(!step.is_finished());
    assert!(
        h.counting
            .usage
            .lock()
            .map_err(|_| "usage lock")?
            .is_empty()
    );

    lifecycle.cut_off_streams();
    tokio::time::timeout(Duration::from_secs(30), step).await???;
    Ok(())
}

#[test]
fn a_cut_off_stream_skips_optional_follow_up_work() {
    let source = super::STREAMING_SOURCE;
    let title = source
        .find("session_title::ensure_after_first_turn(")
        .unwrap_or(usize::MAX);
    let guard = source.find("&& !cut_by_shutdown").unwrap_or(usize::MAX);
    assert!(guard < title);
}
