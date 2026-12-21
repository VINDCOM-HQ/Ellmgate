use super::*;

fn client_record() -> DeviceAuditEvent {
    client::engine_policy_violation(
        "socket_peer_refused",
        &machine(),
        AuditAgentType::Desktop,
        1_796_457_600_000,
    )
}

fn tool_decisions(shared: &Mutex<Uploader>) -> usize {
    let mut count = 0;
    let uploader = shared.lock().expect("lock");
    uploader.store.transact(&mut |state: &mut QueueState| {
        count = state
            .pending
            .iter()
            .filter(|entry| matches!(entry.event, DeviceAuditEvent::ToolCall(_)))
            .count();
    });
    count
}

#[test]
fn client_records_over_their_quota_are_reported_as_client_quota_drops() {
    let shared = Mutex::new(
        Uploader::open(
            fixed_identity("device-1", "desktop"),
            Box::new(MemoryStore::default()),
        )
        .with_limits(8, 200),
    );
    enqueue(&shared, &bash_allow_payload("s-quota"));
    enqueue(&shared, &deny_payload("s-quota"));
    for _ in 0..4 {
        shared
            .lock()
            .expect("lock")
            .enqueue_as(identity("device-1", "desktop"), client_record());
    }
    assert_eq!(client_quota(8), 2);
    assert_eq!(tool_decisions(&shared), 2, "tool-call decisions are kept");
    assert_eq!(pending(&shared), 4);
    assert_eq!(
        shared.lock().expect("lock").take_drops(),
        Some(Drops {
            client_quota: 2,
            ..Drops::default()
        })
    );
    assert_eq!(shared.lock().expect("lock").take_drops(), None);
}

#[test]
fn records_past_the_whole_bound_are_reported_as_queue_bound_drops() {
    let shared = Mutex::new(
        Uploader::open(
            fixed_identity("device-1", "desktop"),
            Box::new(MemoryStore::default()),
        )
        .with_limits(2, 200),
    );
    for session in ["s-1", "s-2", "s-3"] {
        enqueue(&shared, &deny_payload(session));
    }
    assert_eq!(pending(&shared), 2);
    assert_eq!(
        shared.lock().expect("lock").take_drops(),
        Some(Drops {
            queue_bound: 1,
            ..Drops::default()
        })
    );
}

#[tokio::test]
async fn a_batch_the_console_rejects_is_reported_as_console_rejected() {
    let shared = uploader();
    enqueue(&shared, &deny_payload("s-422"));
    flush(&shared, &RecordingSender::with(Mode::Status(422))).await;
    assert_eq!(pending(&shared), 0);
    assert_eq!(
        shared.lock().expect("lock").take_drops(),
        Some(Drops::rejected(1))
    );
}

#[tokio::test]
async fn a_refused_batch_stays_queued_and_drops_nothing() {
    let shared = uploader();
    enqueue(&shared, &deny_payload("s-403"));
    flush(&shared, &RecordingSender::with(Mode::Status(403))).await;
    assert_eq!(
        pending(&shared),
        1,
        "a refusal never discards audit evidence"
    );
    assert_eq!(shared.lock().expect("lock").take_drops(), None);
}
