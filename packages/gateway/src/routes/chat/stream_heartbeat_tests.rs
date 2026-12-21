use std::sync::atomic::Ordering;
use std::time::Duration;

use super::stream_accounting::ProvisionalHeartbeat;
use super::*;
use crate::web::test_admin::CountingAdmin;

fn checkpoints(counting: &CountingAdmin) -> usize {
    counting
        .provisional
        .lock()
        .map(|events| {
            events
                .iter()
                .filter(|(event, _)| *event == "checkpoint")
                .count()
        })
        .unwrap_or_default()
}

#[tokio::test(start_paused = true)]
async fn the_heartbeat_keeps_checkpointing_while_the_stream_task_is_busy_and_stops_when_dropped() {
    let counting = Arc::new(CountingAdmin::serving(None));
    let admin: Arc<dyn AdminClient> = counting.clone();
    let authed = AuthContext::for_test(
        crate::ids::TenantId::new(Uuid::new_v4()),
        crate::ids::UserId::new(Uuid::new_v4()),
    );
    let usage = crate::provisional_usage::ProvisionalUsage::new(
        crate::admin::UsageRecord {
            tenant_id: authed.tenant(),
            user_id: authed.user(),
            model_id: "m".into(),
            provider_id: "p".into(),
            input_tokens: 1,
            output_tokens: 0,
            reasoning_tokens: 0,
            cache_read_tokens: 0,
            cache_write_tokens: 0,
            agent_id: None,
            session_id: None,
            request_id: None,
            duration_ms: None,
            client_id: None,
            client_type: None,
            usage_source: None,
            persona_name: None,
            occurred_at: chrono::Utc::now(),
            measurement_source: crate::admin::UsageMeasurement::Estimated,
            reservation_id: None,
            idempotency_key: None,
        },
        None,
    );
    let lifecycle = crate::lifecycle::Lifecycle::new();

    let heartbeat = ProvisionalHeartbeat::start(&lifecycle, &admin, &usage);
    heartbeat.record(120);
    tokio::time::sleep(Duration::from_secs(95)).await;
    let while_busy = checkpoints(&counting);
    drop(heartbeat);
    tokio::time::sleep(Duration::from_secs(120)).await;

    assert!(while_busy >= 3, "{while_busy}");
    assert_eq!(checkpoints(&counting), while_busy);
    assert_eq!(lifecycle.drain_tasks(Duration::from_secs(1)).await, 0);
    let _ = Ordering::SeqCst;
}

#[test]
fn usage_is_committed_before_optional_follow_up_work_and_the_heartbeat_covers_it() {
    let source = super::STREAMING_SOURCE;
    let body = source
        .split("async fn stream_and_persist(")
        .nth(1)
        .unwrap_or_default();
    let heartbeat = body
        .find("ProvisionalHeartbeat::start(")
        .unwrap_or(usize::MAX);
    let pump = body.find("UpstreamPump::new(").unwrap_or(usize::MAX);
    let persist = body.find("persist_message(").unwrap_or(usize::MAX);
    let commit = body
        .find("stream_accounting::commit_usage(")
        .unwrap_or(usize::MAX);
    let stop = body.find("drop(heartbeat)").unwrap_or(usize::MAX);
    let title = body
        .find("session_title::ensure_after_first_turn(")
        .unwrap_or(usize::MAX);
    assert!(heartbeat < pump);
    assert!(persist < commit);
    assert!(commit < stop);
    assert!(commit < title);
}
