use std::sync::atomic::Ordering;
use std::time::Duration;

use super::usage_idempotency_stream_tests::harness;
use super::*;
use crate::provisional_meter::PROVISIONAL_CHECKPOINT_EVERY;
use crate::scripted_provider::{ScriptedProvider, done, tool_call, usage};
use crate::web::test_admin::CountingAdmin;

type TestResult = std::result::Result<(), Box<dyn std::error::Error>>;

fn provisional_events(counting: &CountingAdmin) -> Vec<(&'static str, String)> {
    counting
        .provisional
        .lock()
        .map(|events| events.clone())
        .unwrap_or_default()
}

fn opened_key(counting: &CountingAdmin) -> std::result::Result<String, Box<dyn std::error::Error>> {
    let events = provisional_events(counting);
    let opened: Vec<&String> = events
        .iter()
        .filter(|(event, _)| *event == "open")
        .map(|(_, key)| key)
        .collect();
    assert_eq!(opened.len(), 1, "{events:?}");
    Ok(opened[0].clone())
}

fn recorded(counting: &CountingAdmin) -> Vec<crate::admin::UsageRecord> {
    counting
        .usage
        .lock()
        .map(|usage| usage.clone())
        .unwrap_or_default()
}

#[tokio::test]
async fn a_completed_stream_finalises_its_provisional_entry_under_the_same_key() -> TestResult {
    let provider = Arc::new(ScriptedProvider::with_scripts(vec![vec![
        usage(30, 7),
        done("stop"),
    ]]));
    let h = harness(
        vec![("openai", provider)],
        Arc::new(crate::advisor::NoOpAdvisor),
        false,
        WireMode::OpenAi,
    );
    h.counting.budget_active.store(true, Ordering::SeqCst);

    let outcome = start_step_stream(h.params, None, true).await?;

    assert!(!outcome.errored);
    let key = opened_key(&h.counting)?;
    let records = recorded(&h.counting);
    assert_eq!(records.len(), 1);
    assert_eq!(records[0].idempotency_key(), Some(key.as_str()));
    let events = provisional_events(&h.counting);
    assert!(events.contains(&("settled", key.clone())), "{events:?}");
    assert!(!events.iter().any(|(event, _)| *event == "discard"));
    Ok(())
}

#[tokio::test]
async fn a_cut_off_stream_finalises_its_provisional_entry() -> TestResult {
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
    for _ in 0..64 {
        tokio::task::yield_now().await;
    }
    lifecycle.cut_off_streams();
    tokio::time::timeout(Duration::from_secs(30), step).await???;

    let key = opened_key(&h.counting)?;
    let records = recorded(&h.counting);
    assert_eq!(records.len(), 1);
    assert_eq!(records[0].idempotency_key(), Some(key.as_str()));
    Ok(())
}

#[tokio::test]
async fn a_stream_that_failed_after_opening_is_charged_its_prompt_estimate() -> TestResult {
    let provider = Arc::new(ScriptedProvider::with_scripts(vec![vec![Err(
        ProviderError::Unavailable,
    )]]));
    let h = harness(
        vec![("openai", provider)],
        Arc::new(crate::advisor::NoOpAdvisor),
        false,
        WireMode::OpenAi,
    );
    h.counting.budget_active.store(true, Ordering::SeqCst);

    let outcome = start_step_stream(h.params, None, true).await?;

    assert!(outcome.errored);
    let key = opened_key(&h.counting)?;
    let records = recorded(&h.counting);
    assert_eq!(records.len(), 1);
    assert_eq!(records[0].idempotency_key(), Some(key.as_str()));
    assert_eq!(records[0].output_tokens, 0);
    assert!(records[0].input_tokens > 0);
    let settled = settled(&h.counting);
    assert_eq!(
        settled,
        vec![(Some(u64::from(records[0].input_tokens)), Some(0))]
    );
    assert!(
        !provisional_events(&h.counting)
            .iter()
            .any(|(event, _)| *event == "discard")
    );
    Ok(())
}

#[tokio::test]
async fn a_stream_is_refused_before_the_provider_call_when_no_provisional_entry_can_be_written()
-> TestResult {
    let provider = Arc::new(ScriptedProvider::with_scripts(vec![vec![
        usage(30, 7),
        done("stop"),
    ]]));
    let h = harness(
        vec![("openai", provider.clone())],
        Arc::new(crate::advisor::NoOpAdvisor),
        false,
        WireMode::OpenAi,
    );
    h.counting.budget_active.store(true, Ordering::SeqCst);
    h.counting
        .provisional_unavailable
        .store(true, Ordering::SeqCst);

    let result = start_step_stream(h.params, None, true).await;

    assert!(matches!(result, Err(GatewayError::AdminConsoleUnavailable)));
    assert_eq!(provider.calls(), 0);
    let settlements = h
        .counting
        .budget_settlements
        .lock()
        .map_err(|_| "settlement lock")?
        .clone();
    assert_eq!(settlements.len(), 1);
    assert_eq!(settlements[0].input_tokens, Some(0));
    assert_eq!(settlements[0].output_tokens, Some(0));
    assert!(recorded(&h.counting).is_empty());
    Ok(())
}

#[tokio::test(start_paused = true)]
async fn a_long_stream_checkpoints_its_progress() -> TestResult {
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
    tokio::time::sleep(PROVISIONAL_CHECKPOINT_EVERY * 2 + Duration::from_secs(1)).await;
    lifecycle.cut_off_streams();
    tokio::time::timeout(Duration::from_secs(30), step).await???;
    assert_eq!(lifecycle.drain_tasks(Duration::from_secs(5)).await, 0);

    let key = opened_key(&h.counting)?;
    let checkpoints = provisional_events(&h.counting)
        .into_iter()
        .filter(|(event, checkpointed)| *event == "checkpoint" && *checkpointed == key)
        .count();
    assert!(checkpoints >= 2, "{checkpoints}");
    Ok(())
}

async fn open_failure(
    error: ProviderError,
) -> std::result::Result<Arc<CountingAdmin>, Box<dyn std::error::Error>> {
    let provider = Arc::new(ScriptedProvider::failing_open(vec![error]));
    let h = harness(
        vec![("openai", provider)],
        Arc::new(crate::advisor::NoOpAdvisor),
        false,
        WireMode::OpenAi,
    );
    h.counting.budget_active.store(true, Ordering::SeqCst);
    let counting = h.counting.clone();
    let result = start_step_stream(h.params, None, true).await;
    assert!(result.is_err());
    Ok(counting)
}

fn settled(counting: &CountingAdmin) -> Vec<(Option<u64>, Option<u64>)> {
    counting
        .budget_settlements
        .lock()
        .map(|settled| {
            settled
                .iter()
                .map(|request| (request.input_tokens, request.output_tokens))
                .collect()
        })
        .unwrap_or_default()
}

#[tokio::test]
async fn a_provider_that_refused_to_open_releases_the_reservation_at_zero() -> TestResult {
    let counting = open_failure(ProviderError::Unauthorized).await?;
    let key = opened_key(&counting)?;
    assert_eq!(settled(&counting), vec![(Some(0), Some(0))]);
    assert!(recorded(&counting).is_empty());
    assert!(provisional_events(&counting).contains(&("discard", key)));
    Ok(())
}

#[tokio::test]
async fn a_provider_open_that_may_have_billed_is_charged_the_prompt_estimate() -> TestResult {
    let counting = open_failure(ProviderError::Timeout).await?;
    let key = opened_key(&counting)?;
    let records = recorded(&counting);
    assert_eq!(records.len(), 1);
    assert_eq!(records[0].idempotency_key(), Some(key.as_str()));
    assert_eq!(records[0].output_tokens, 0);
    assert_eq!(settled(&counting).len(), 1);
    assert_eq!(settled(&counting)[0].1, Some(0));
    Ok(())
}
