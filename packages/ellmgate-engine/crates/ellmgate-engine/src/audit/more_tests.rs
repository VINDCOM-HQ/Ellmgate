use super::*;

#[tokio::test]
async fn a_single_event_the_console_refuses_as_invalid_is_dropped_and_reported() {
    let shared = uploader();
    enqueue(&shared, &bash_allow_payload("s-reject"));
    flush(&shared, &RecordingSender::with(Mode::Status(400))).await;
    assert_eq!(
        pending(&shared),
        0,
        "a batch the server will never accept is dropped"
    );
    assert_eq!(shared.lock().expect("lock").take_drop_report(), Some(1));
}

#[tokio::test]
async fn an_expired_token_keeps_the_events_queued() {
    let shared = uploader();
    enqueue(&shared, &bash_allow_payload("s-401"));
    flush(&shared, &RecordingSender::with(Mode::Status(401))).await;
    assert_eq!(pending(&shared), 1, "a 401 must never discard audit events");
    assert_eq!(shared.lock().expect("lock").take_drop_report(), None);
}

#[tokio::test]
async fn a_short_confirmation_keeps_the_whole_batch_and_backs_off() {
    let shared = uploader();
    enqueue(&shared, &bash_allow_payload("s-short"));
    enqueue(&shared, &deny_payload("s-short"));

    let short = RecordingSender::with(Mode::Short(1));
    flush(&shared, &short).await;
    assert_eq!(short.bodies().len(), 1);
    assert_eq!(
        pending(&shared),
        2,
        "an unconfirmed event must never be dropped"
    );
    assert_eq!(
        shared.lock().expect("lock").nominal_backoff(),
        Duration::from_secs(BASE_BACKOFF_SECS * 2),
        "a short confirmation counts as a failure"
    );
    assert_eq!(shared.lock().expect("lock").take_drop_report(), None);

    let confirm = RecordingSender::with(Mode::Confirm);
    flush(&shared, &confirm).await;
    assert_eq!(
        sent_sequences(&confirm),
        vec![0, 1],
        "the same sequences are retried"
    );
    assert_eq!(pending(&shared), 0);
}

#[tokio::test]
async fn a_missing_or_invalid_count_is_treated_as_unconfirmed() {
    for raw in [
        r#"{"data":{"accepted":1}}"#,
        r#"{"data":{"accepted":-1,"duplicate":2}}"#,
        r#"{"data":{"accepted":"1","duplicate":0}}"#,
        r#"{"data":{"accepted":5,"duplicate":0}}"#,
        r#"{"accepted":1,"duplicate":0}"#,
        "not json",
        "",
    ] {
        let shared = uploader();
        enqueue(&shared, &bash_allow_payload("s-invalid"));
        flush(&shared, &RecordingSender::with(Mode::Body(raw))).await;
        assert_eq!(
            pending(&shared),
            1,
            "reply {raw:?} must not confirm delivery"
        );
    }
}

#[tokio::test]
async fn duplicates_count_as_delivered() {
    let shared = uploader();
    enqueue(&shared, &bash_allow_payload("s-dup"));
    enqueue(&shared, &deny_payload("s-dup"));
    flush(&shared, &RecordingSender::with(Mode::AllDuplicate)).await;
    assert_eq!(
        pending(&shared),
        0,
        "events the console already holds are delivered"
    );
    assert_eq!(
        shared.lock().expect("lock").take_drop_report(),
        None,
        "nothing was lost"
    );
}

#[tokio::test]
async fn an_unreachable_console_keeps_the_events() {
    let shared = uploader();
    enqueue(&shared, &bash_allow_payload("s-down"));
    flush(&shared, &RecordingSender::with(Mode::Unreachable)).await;
    assert_eq!(pending(&shared), 1);
}

#[test]
fn replies_map_to_the_right_delivery_outcome() {
    let reply = |status: u16, body: &str, after: Option<u64>| Reply {
        status,
        body: body.to_string(),
        retry_after: after.map(Duration::from_secs),
    };
    let full = r#"{"data":{"accepted":1,"duplicate":1}}"#;
    let in_progress =
        r#"{"error":{"code":"idempotency_key_in_progress","message":"x","status":409}}"#;
    let reused = r#"{"error":{"code":"idempotency_key_reused","message":"x","status":409}}"#;
    let cases = [
        (reply(200, full, None), SendOutcome::Delivered),
        (reply(202, full, None), SendOutcome::Delivered),
        (reply(400, full, None), SendOutcome::Split),
        (reply(413, full, None), SendOutcome::Split),
        (reply(401, full, None), SendOutcome::TokenExpired),
        (reply(403, full, None), SendOutcome::Refused),
        (
            reply(409, in_progress, Some(1)),
            SendOutcome::Retry(Some(Duration::from_secs(1))),
        ),
        (reply(409, reused, None), SendOutcome::Rejected),
        (reply(422, full, None), SendOutcome::Rejected),
        (
            reply(429, full, Some(120)),
            SendOutcome::Retry(Some(Duration::from_secs(120))),
        ),
        (reply(503, full, None), SendOutcome::Retry(None)),
        (reply(302, full, None), SendOutcome::Retry(None)),
    ];
    for (reply, expected) in cases {
        assert_eq!(
            classify_reply(Some(&reply), 2),
            expected,
            "{}",
            reply.status
        );
    }
    assert_eq!(
        classify_reply(Some(&reply(200, full, None)), 3),
        SendOutcome::Retry(None)
    );
    assert_eq!(classify_reply(None, 2), SendOutcome::Retry(None));
}

#[tokio::test]
async fn every_attempt_of_a_batch_carries_the_same_idempotency_key() {
    let shared = uploader();
    enqueue(&shared, &bash_allow_payload("s-key"));
    enqueue(&shared, &deny_payload("s-key"));
    let failing = RecordingSender::with(Mode::Status(503));
    flush(&shared, &failing).await;
    flush(&shared, &failing).await;
    let confirm = RecordingSender::with(Mode::Confirm);
    flush(&shared, &confirm).await;
    let keys: Vec<String> = failing.keys().into_iter().chain(confirm.keys()).collect();
    assert_eq!(keys.len(), 3);
    assert!(keys.iter().all(|key| key == &keys[0]), "{keys:?}");
    assert!(
        (16..=128).contains(&keys[0].len())
            && keys[0]
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_'),
        "{}",
        keys[0]
    );
    enqueue(&shared, &bash_allow_payload("s-key-next"));
    let next = RecordingSender::with(Mode::Confirm);
    flush(&shared, &next).await;
    assert_ne!(
        next.keys()[0],
        keys[0],
        "a different batch gets its own key"
    );
}

#[test]
fn the_batch_key_depends_on_the_device_and_the_sequences() {
    assert_eq!(
        batch_key("device-1", &[0, 1]),
        batch_key("device-1", &[0, 1])
    );
    assert_ne!(batch_key("device-1", &[0, 1]), batch_key("device-1", &[0]));
    assert_ne!(
        batch_key("device-1", &[0, 1]),
        batch_key("device-2", &[0, 1])
    );
}

#[tokio::test]
async fn a_batch_the_console_refuses_as_invalid_or_too_large_is_split_until_it_is_delivered() {
    for code in [400, 413] {
        let shared = uploader();
        for index in 0..5 {
            enqueue(&shared, &bash_allow_payload(&format!("s-split-{index}")));
        }
        let sender = RecordingSender::with(Mode::RefuseLargerThan(code, 1));
        flush(&shared, &sender).await;
        flush(&shared, &sender).await;
        assert_eq!(pending(&shared), 0, "{code}: every event is delivered");
        assert_eq!(
            shared.lock().expect("lock").take_drop_report(),
            None,
            "{code}: nothing is lost"
        );
        let mut delivered = sent_sequences(&RecordingSender {
            bodies: Mutex::new(
                sender
                    .bodies()
                    .into_iter()
                    .filter(|body| parsed(body)["events"].as_array().map(Vec::len) == Some(1))
                    .collect(),
            ),
            keys: Mutex::new(Vec::new()),
            mode: Mode::Confirm,
        });
        delivered.sort_unstable();
        assert_eq!(delivered, vec![0, 1, 2, 3, 4], "{code}");
    }
}

#[tokio::test]
async fn a_device_refusal_keeps_the_events_and_holds_at_the_longest_backoff() {
    let shared = uploader();
    enqueue(&shared, &bash_allow_payload("s-403"));
    flush(&shared, &RecordingSender::with(Mode::Status(403))).await;
    assert_eq!(pending(&shared), 1, "a 403 never discards audit events");
    assert_eq!(shared.lock().expect("lock").take_drop_report(), None);
    assert_eq!(
        shared.lock().expect("lock").nominal_backoff(),
        Duration::from_secs(MAX_BACKOFF_SECS)
    );
}

#[tokio::test]
async fn retry_after_is_waited_exactly_instead_of_the_backoff() {
    let shared = uploader();
    enqueue(&shared, &bash_allow_payload("s-429"));
    flush(&shared, &RecordingSender::with(Mode::StatusAfter(429, 120))).await;
    assert_eq!(pending(&shared), 1);
    assert_eq!(
        shared.lock().expect("lock").backoff(),
        Duration::from_secs(120)
    );
    flush(&shared, &RecordingSender::with(Mode::Confirm)).await;
    let after = shared.lock().expect("lock").backoff();
    assert!(
        after <= Duration::from_secs(BASE_BACKOFF_SECS * 6 / 5)
            && after >= Duration::from_secs(BASE_BACKOFF_SECS * 4 / 5),
        "{after:?}"
    );
}

#[test]
fn the_backoff_is_spread_twenty_per_cent_either_side_and_never_past_the_cap() {
    let nominal = Duration::from_secs(100);
    let cap = Duration::from_secs(300);
    assert_eq!(
        super::send::jittered(nominal, cap, 0),
        Duration::from_secs(80)
    );
    assert_eq!(
        super::send::jittered(nominal, cap, 400),
        Duration::from_secs(120)
    );
    assert_eq!(
        super::send::jittered(nominal, cap, 200),
        Duration::from_secs(100)
    );
    assert_eq!(
        super::send::jittered(Duration::from_secs(300), cap, 400),
        cap
    );
}

#[test]
fn a_retry_after_header_is_capped_at_one_hour() {
    let mut headers = reqwest::header::HeaderMap::new();
    headers.insert(
        reqwest::header::RETRY_AFTER,
        reqwest::header::HeaderValue::from_static("999999"),
    );
    assert_eq!(
        super::send::retry_after_of(&headers),
        Some(Duration::from_secs(3600))
    );
    assert_eq!(
        super::send::retry_after_of(&reqwest::header::HeaderMap::new()),
        None
    );
}

#[tokio::test]
async fn queued_events_and_the_sequence_survive_a_restart_without_reuse() {
    let store = Arc::new(MemoryStore::default());
    {
        let shared = uploader_on(&store);
        enqueue(&shared, &bash_allow_payload("s-restart"));
        enqueue(&shared, &deny_payload("s-restart"));
        flush(&shared, &RecordingSender::with(Mode::Status(503))).await;
        assert_eq!(pending(&shared), 2);
    }
    let restarted = uploader_on(&store);
    assert_eq!(pending(&restarted), 2, "unsent events survive a restart");
    assert_eq!(
        restarted
            .lock()
            .expect("lock")
            .next_sequence_for("device-1"),
        2
    );
}

#[tokio::test]
async fn the_sequence_resumes_exactly_after_a_restart_with_no_gap() {
    let store = Arc::new(MemoryStore::default());
    {
        let shared = uploader_on(&store);
        for _ in 0..3 {
            enqueue(&shared, &bash_allow_payload("s-resume"));
        }
        flush(&shared, &RecordingSender::with(Mode::Confirm)).await;
        assert_eq!(pending(&shared), 0);
    }
    let restarted = uploader_on(&store);
    assert_eq!(
        restarted
            .lock()
            .expect("lock")
            .next_sequence_for("device-1"),
        3
    );
    enqueue(&restarted, &bash_allow_payload("s-resume"));
    let sender = RecordingSender::with(Mode::Confirm);
    flush(&restarted, &sender).await;
    assert_eq!(
        sent_sequences(&sender),
        vec![3],
        "a restart neither reuses nor skips a number"
    );
}

#[tokio::test]
async fn a_restart_on_the_real_file_store_resumes_with_no_gap() {
    let dir = TempDir::new("file-resume");
    {
        let shared = file_uploader(dir.path());
        enqueue(&shared, &bash_allow_payload("s-file"));
        enqueue(&shared, &bash_allow_payload("s-file"));
        flush(&shared, &RecordingSender::with(Mode::Confirm)).await;
    }
    let restarted = file_uploader(dir.path());
    enqueue(&restarted, &deny_payload("s-file"));
    let sender = RecordingSender::with(Mode::Confirm);
    flush(&restarted, &sender).await;
    assert_eq!(sent_sequences(&sender), vec![2]);
}

#[cfg(unix)]
#[test]
fn the_queue_file_is_private_to_the_os_user() {
    use std::os::unix::fs::PermissionsExt;
    let dir = TempDir::new("file-mode");
    let shared = file_uploader(dir.path());
    enqueue(&shared, &bash_allow_payload("s-mode"));
    let mode = std::fs::metadata(dir.path().join(queue::QUEUE_FILE))
        .expect("queue file")
        .permissions()
        .mode();
    assert_eq!(mode & 0o777, 0o600);
}

#[tokio::test]
async fn two_processes_never_lose_or_double_send_events() {
    let dir = TempDir::new("two-processes");
    let first = file_uploader(dir.path());
    let second = file_uploader(dir.path());
    for round in 0..3 {
        enqueue(&first, &bash_allow_payload(&format!("s-a-{round}")));
        enqueue(&second, &deny_payload(&format!("s-b-{round}")));
    }

    let first_sender = RecordingSender::with(Mode::Confirm);
    let second_sender = RecordingSender::with(Mode::Confirm);
    flush(&first, &first_sender).await;
    flush(&second, &second_sender).await;

    let mut from_first = sent_sequences(&first_sender);
    let mut from_second = sent_sequences(&second_sender);
    from_first.sort_unstable();
    from_second.sort_unstable();
    assert_eq!(
        from_first,
        vec![0, 2, 4],
        "each process sends only the events it queued"
    );
    assert_eq!(from_second, vec![1, 3, 5]);

    let mut all: Vec<u64> = from_first.into_iter().chain(from_second).collect();
    all.sort_unstable();
    assert_eq!(
        all,
        (0..6).collect::<Vec<u64>>(),
        "the shared sequence is monotonic with no reuse"
    );

    let quiet = RecordingSender::with(Mode::Confirm);
    flush(&first, &quiet).await;
    flush(&second, &quiet).await;
    assert!(quiet.bodies().is_empty(), "nothing is sent twice");
    assert_eq!(pending(&first), 0);
    assert_eq!(pending(&second), 0);
}

#[test]
fn concurrent_threads_on_the_file_store_keep_every_event_once() {
    let dir = Arc::new(TempDir::new("threads"));
    let handles: Vec<_> = (0..4)
        .map(|worker| {
            let dir = dir.clone();
            std::thread::spawn(move || {
                let shared = file_uploader(dir.path());
                for index in 0..10 {
                    enqueue(&shared, &bash_allow_payload(&format!("s-{worker}-{index}")));
                }
            })
        })
        .collect();
    for handle in handles {
        handle.join().expect("worker");
    }
    let store = sealed_file_store(dir.path());
    let mut sequences: Vec<u64> = Vec::new();
    store.transact(&mut |state: &mut QueueState| {
        sequences = state.pending.iter().map(|entry| entry.sequence).collect();
    });
    sequences.sort_unstable();
    assert_eq!(sequences, (0..40).collect::<Vec<u64>>());
}

#[tokio::test]
async fn a_dead_process_queue_is_adopted_once_its_owner_goes_stale() {
    let store = Arc::new(MemoryStore::default());
    let now = Arc::new(AtomicU64::new(1_000_000));
    let clock = |now: &Arc<AtomicU64>| -> ClockSource {
        let now = now.clone();
        Box::new(move || now.load(Ordering::SeqCst))
    };
    let dead = Mutex::new(Uploader::open_with_clock(
        fixed_identity("device-1", "tui"),
        Box::new(SharedStore(store.clone())),
        clock(&now),
    ));
    enqueue(&dead, &bash_allow_payload("s-orphan"));
    drop(dead);

    let survivor = Mutex::new(Uploader::open_with_clock(
        fixed_identity("device-1", "tui"),
        Box::new(SharedStore(store.clone())),
        clock(&now),
    ));
    let early = RecordingSender::with(Mode::Confirm);
    flush(&survivor, &early).await;
    assert!(
        early.bodies().is_empty(),
        "a live owner's queue is never sent by another process"
    );

    now.fetch_add(ORPHAN_AFTER_MS + 1, Ordering::SeqCst);
    let late = RecordingSender::with(Mode::Confirm);
    flush(&survivor, &late).await;
    assert_eq!(
        sent_sequences(&late),
        vec![0],
        "the orphaned event is adopted and delivered"
    );
    assert_eq!(pending(&survivor), 0);
}

#[tokio::test]
async fn a_change_of_host_client_starts_its_own_device_sequence() {
    let current = Arc::new(Mutex::new(identity("device-tui", "tui")));
    let source = {
        let current = current.clone();
        Box::new(move || {
            current
                .lock()
                .map(|guard| guard.clone())
                .unwrap_or_else(|_| identity("x", "tui"))
        })
    };
    let shared = Mutex::new(Uploader::open(source, Box::new(MemoryStore::default())));
    enqueue(&shared, &bash_allow_payload("s-switch"));
    if let Ok(mut guard) = current.lock() {
        *guard = identity("device-vscode", "vscode");
    }
    enqueue(&shared, &bash_allow_payload("s-switch"));

    let sender = RecordingSender::with(Mode::Confirm);
    flush(&shared, &sender).await;
    let batches: Vec<Value> = sender.bodies().iter().map(|body| parsed(body)).collect();
    assert_eq!(batches.len(), 2, "one batch per device identity");
    assert_eq!(batches[0]["deviceId"], json!("device-tui"));
    assert_eq!(batches[0]["agentType"], json!("tui"));
    assert_eq!(batches[0]["events"][0]["sequence"], json!(0));
    assert_eq!(batches[1]["deviceId"], json!("device-vscode"));
    assert_eq!(batches[1]["agentType"], json!("vscode"));
    assert_eq!(batches[1]["events"][0]["sequence"], json!(0));
    assert_eq!(
        batches[1]["events"][0]["event"]["machine"]["agentType"],
        json!("vscode")
    );
}

#[tokio::test]
async fn a_store_failure_keeps_events_in_memory_rather_than_dropping_them() {
    let shared = Mutex::new(Uploader::open(
        fixed_identity("device-1", "tui"),
        Box::new(FailingStore),
    ));
    enqueue(&shared, &bash_allow_payload("s-fail"));
    assert_eq!(pending(&shared), 1);
    assert_eq!(shared.lock().expect("lock").take_drop_report(), None);
}

#[test]
fn an_unreadable_queue_is_set_aside_and_sequences_restart_above_a_floor() {
    let dir = TempDir::new("corrupt");
    std::fs::write(dir.path().join(queue::QUEUE_FILE), "{not json").expect("corrupt");
    let shared = file_uploader(dir.path());
    enqueue(&shared, &bash_allow_payload("s-corrupt"));
    let next = shared.lock().expect("lock").next_sequence_for("device-1");
    assert!(
        next > 1_000_000,
        "a lost counter must never restart at 0 and collide: {next}"
    );
    let set_aside = std::fs::read_dir(dir.path())
        .expect("dir")
        .filter_map(Result::ok)
        .any(|entry| entry.file_name().to_string_lossy().contains("unreadable"));
    assert!(set_aside, "the unreadable file is preserved for inspection");
}

#[tokio::test]
async fn an_unreachable_console_never_blocks_a_permission_decision() {
    let mut receiver = crate::event_hub::subscribe();
    let session_id = "s-nonblocking";

    let consumer = tokio::spawn(async move {
        let shared = uploader();
        let sender = HangingSender;
        while let Ok(event) = receiver.recv().await {
            if let Ok(mut uploader) = shared.lock() {
                uploader.record(&event.payload, &machine());
            }
            flush(&shared, &sender).await;
        }
    });

    let ruleset = vec![json!({ "permission": "edit", "action": "allow", "pattern": "*" })];
    let decision = tokio::time::timeout(
        Duration::from_secs(2),
        crate::permission::ask(
            "/tmp/audit-nonblocking",
            session_id,
            "edit",
            &[String::from("src/file.ts")],
            &[],
            &ruleset,
        ),
    )
    .await
    .expect("a stalled audit upload must never stall the tool call");
    assert!(matches!(decision, crate::permission::Decision::Allowed));

    consumer.abort();
}

#[test]
fn the_device_id_is_a_stable_domain_separated_hash() {
    let first = derive_device_id(RAW_MACHINE_ID, "alice", "tui");
    assert_eq!(
        first,
        derive_device_id(RAW_MACHINE_ID, "alice", "tui"),
        "stable across calls"
    );
    assert_eq!(first.len(), 64);
    assert!(
        first
            .chars()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
    );
    let mut plain = Sha256::new();
    plain.update(format!("{RAW_MACHINE_ID}alicetui").as_bytes());
    assert_ne!(
        first,
        hex::encode(plain.finalize()),
        "fields are domain separated"
    );
}

#[test]
fn the_device_id_differs_by_os_user_and_by_client_type() {
    let base = derive_device_id(RAW_MACHINE_ID, "alice", "tui");
    assert_ne!(base, derive_device_id(RAW_MACHINE_ID, "bob", "tui"));
    assert_ne!(base, derive_device_id(RAW_MACHINE_ID, "alice", "desktop"));
    assert_ne!(base, derive_device_id(RAW_MACHINE_ID, "alice", "vscode"));
    assert_ne!(
        derive_device_id(RAW_MACHINE_ID, "ab", "ctui"),
        derive_device_id(RAW_MACHINE_ID, "abc", "tui"),
        "length prefixes stop field boundaries from shifting"
    );
}

#[test]
fn the_device_id_never_exposes_the_raw_machine_id() {
    let derived = derive_device_id(RAW_MACHINE_ID, "alice", "tui");
    assert_ne!(derived, RAW_MACHINE_ID);
    assert!(!derived.contains(&RAW_MACHINE_ID.replace('-', "")));
    let live = host_identity();
    assert_ne!(live.device_id, machine_id());
    assert!(!live.device_id.contains(machine_id()));
    assert!(
        live.device_id.len() <= 128,
        "deviceId must fit the console's 128 char limit"
    );
    assert_eq!(
        live.device_id,
        derive_device_id(machine_id(), os_user(), &live.agent_type),
        "the live identity is the derived hash of this host"
    );
}

#[test]
fn machine_id_shapes_are_validated_before_use() {
    assert!(is_machine_id_shaped("0123456789abcdef0123456789abcdef"));
    assert!(is_machine_id_shaped(RAW_MACHINE_ID));
    assert!(!is_machine_id_shaped("my-laptop.local"));
    assert!(!is_machine_id_shaped(""));
}

#[tokio::test(start_paused = true)]
async fn audit_upload_waits_for_an_invalid_console_to_become_valid_instead_of_stopping() {
    use crate::enrollment::console::{AdminConsole, InvalidAdminConsole};
    let attempts = AtomicUsize::new(0);
    let usable = wait_for_console(Duration::from_secs(60), || {
        match attempts.fetch_add(1, Ordering::SeqCst) {
            0 | 1 => Err(InvalidAdminConsole::EnrollmentConfig),
            _ => Ok(AdminConsole::parse("https://console.example").ok()),
        }
    })
    .await;
    assert!(usable);
    assert_eq!(attempts.load(Ordering::SeqCst), 3);
}

#[tokio::test(start_paused = true)]
async fn audit_upload_stays_off_when_no_console_is_configured() {
    let attempts = AtomicUsize::new(0);
    let usable = wait_for_console(Duration::from_secs(60), || {
        attempts.fetch_add(1, Ordering::SeqCst);
        Ok(None)
    })
    .await;
    assert!(!usable);
    assert_eq!(attempts.load(Ordering::SeqCst), 1);
}

fn quota_entry(event: DeviceAuditEvent, sequence: u64) -> Entry {
    Entry {
        device_id: String::from("dev"),
        agent_type: String::from("tui"),
        owner: String::from("owner"),
        sequence,
        event,
        record: None,
        routed: false,
        seal: None,
    }
}

fn policy_decision(sequence: u64) -> Entry {
    let event = map_bus_event(&bash_allow_payload("ses_quota"), &machine(), "tui")
        .expect("a policy decision event");
    quota_entry(DeviceAuditEvent::ToolCall(event), sequence)
}

fn client_submitted(sequence: u64) -> Entry {
    let event = client::engine_policy_violation(
        "socket_peer_refused",
        &machine(),
        AuditAgentType::Desktop,
        1_796_457_600_000,
    );
    quota_entry(event, sequence)
}

#[test]
fn client_submitted_events_never_evict_policy_decisions() {
    let mut state = QueueState::default();
    for sequence in 0..6 {
        state.pending.push(policy_decision(sequence));
    }
    for sequence in 6..40 {
        state.pending.push(client_submitted(sequence));
    }
    let dropped = enforce_bound(&mut state, 8);
    let decisions = state
        .pending
        .iter()
        .filter(|entry| matches!(entry.event, DeviceAuditEvent::ToolCall(_)))
        .count();
    assert_eq!(decisions, 6);
    assert_eq!(state.pending.len(), 8);
    assert_eq!(dropped, 32);
    let clients: Vec<u64> = state
        .pending
        .iter()
        .filter(|entry| matches!(entry.event, DeviceAuditEvent::Client(_)))
        .map(|entry| entry.sequence)
        .collect();
    assert_eq!(clients, vec![38, 39]);
}

#[test]
fn client_events_keep_to_their_quota_even_below_the_bound() {
    let mut state = QueueState::default();
    for sequence in 0..10 {
        state.pending.push(client_submitted(sequence));
    }
    enforce_bound(&mut state, 2_000);
    assert_eq!(state.pending.len(), 10);
    enforce_bound(&mut state, 20);
    assert_eq!(state.pending.len(), client_quota(20));
    assert_eq!(client_quota(2_000), 500);
}

#[test]
fn policy_decisions_alone_still_keep_the_newest_within_the_bound() {
    let mut state = QueueState::default();
    for sequence in 0..12 {
        state.pending.push(policy_decision(sequence));
    }
    assert_eq!(enforce_bound(&mut state, 10), 2);
    assert_eq!(state.pending.first().map(|entry| entry.sequence), Some(2));
}

#[test]
fn the_in_memory_spill_follows_the_same_priority() {
    let mut spill: Vec<(AuditIdentity, DeviceAuditEvent)> = (0..3)
        .map(|sequence| {
            let entry = policy_decision(sequence);
            (identity("dev", "tui"), entry.event)
        })
        .chain((0..10).map(|sequence| {
            let entry = client_submitted(sequence);
            (identity("dev", "desktop"), entry.event)
        }))
        .collect();
    let dropped = bound_spill(&mut spill, 4).total();
    assert_eq!(dropped, 9);
    assert_eq!(
        spill
            .iter()
            .filter(|(_, event)| matches!(event, DeviceAuditEvent::ToolCall(_)))
            .count(),
        3
    );
}

fn denial(sequence: u64) -> Entry {
    let event = map_bus_event(&deny_payload("ses_quota"), &machine(), "tui").expect("a denial");
    quota_entry(DeviceAuditEvent::ToolCall(event), sequence)
}

fn execution(sequence: u64, outcome: &str) -> Entry {
    let payload = json!({
        "type": "enterprise.tool_call.executed",
        "properties": {
            "sessionId": "ses_quota",
            "toolName": "read",
            "outcome": outcome,
            "latencyMs": 7,
        }
    });
    let event = map_bus_event(&payload, &machine(), "tui").expect("an execution");
    quota_entry(DeviceAuditEvent::ToolCall(event), sequence)
}

#[test]
fn routine_allows_and_successful_runs_go_before_denials_and_failed_runs() {
    let mut state = QueueState::default();
    state.pending.push(denial(0));
    state.pending.push(execution(1, "error"));
    state.pending.push(execution(2, "cancelled"));
    for sequence in 3..10 {
        state.pending.push(policy_decision(sequence));
    }
    for sequence in 10..15 {
        state.pending.push(execution(sequence, "success"));
    }
    state.pending.push(client_submitted(15));
    let dropped = enforce_bound(&mut state, 6);
    assert_eq!(dropped, 10);
    let kept: Vec<u64> = state.pending.iter().map(|entry| entry.sequence).collect();
    assert_eq!(kept, vec![0, 1, 2, 13, 14, 15]);
}

fn client_kind(kind: ellmgate_engine_api::client_audit::ClientAuditKind, sequence: u64) -> Entry {
    let event = ellmgate_engine_api::client_audit::ClientAuditEvent {
        kind,
        occurred_at: ellmgate_engine_api::Timestamp::from_millis(1_796_457_600_000),
        reason: None,
    };
    let record = client::to_record(&event, &machine(), AuditAgentType::Tui, 1_796_457_600_000);
    quota_entry(DeviceAuditEvent::Client(record), sequence)
}

#[test]
fn sign_in_records_outlast_routine_tool_records_and_token_refreshes() {
    use ellmgate_engine_api::client_audit::ClientAuditKind;
    let mut state = QueueState::default();
    state
        .pending
        .push(client_kind(ClientAuditKind::TokenRefresh, 0));
    state.pending.push(client_kind(ClientAuditKind::Logout, 1));
    state.pending.push(policy_decision(2));
    state.pending.push(execution(3, "success"));
    state.pending.push(denial(4));
    state.pending.push(execution(5, "error"));
    state.pending.push(denial(6));
    state.pending.push(execution(7, "cancelled"));
    for sequence in 8..11 {
        state.pending.push(denial(sequence));
    }

    assert_eq!(enforce_bound(&mut state, 8), 3);
    let kept: Vec<u64> = state.pending.iter().map(|entry| entry.sequence).collect();
    assert_eq!(kept, vec![1, 4, 5, 6, 7, 8, 9, 10]);

    assert_eq!(enforce_bound(&mut state, 7), 1);
    let kept: Vec<u64> = state.pending.iter().map(|entry| entry.sequence).collect();
    assert_eq!(kept, vec![4, 5, 6, 7, 8, 9, 10]);
}

#[test]
fn over_the_client_quota_token_refreshes_go_before_sign_in_records() {
    use ellmgate_engine_api::client_audit::ClientAuditKind;
    let mut state = QueueState::default();
    state
        .pending
        .push(client_kind(ClientAuditKind::LoginSuccess, 0));
    state
        .pending
        .push(client_kind(ClientAuditKind::TokenRefresh, 1));
    state.pending.push(client_kind(ClientAuditKind::Logout, 2));
    state
        .pending
        .push(client_kind(ClientAuditKind::TokenRefresh, 3));
    assert_eq!(enforce_bound(&mut state, 8), 2);
    let kept: Vec<u64> = state.pending.iter().map(|entry| entry.sequence).collect();
    assert_eq!(kept, vec![0, 2]);
}

#[test]
fn an_execution_record_carries_its_outcome_and_duration_only() {
    for (outcome, expected) in [
        ("success", ToolCallOutcome::Success),
        ("error", ToolCallOutcome::Error),
        ("cancelled", ToolCallOutcome::Cancelled),
    ] {
        let DeviceAuditEvent::ToolCall(event) = execution(0, outcome).event else {
            panic!("an execution is a tool-call record");
        };
        assert_eq!(event.event_id, EVENT_ID_EXECUTED);
        assert_eq!(event.action, ToolCallAction::Executed);
        assert_eq!(event.details.outcome, Some(expected));
        assert_eq!(event.details.latency_ms, Some(7));
        assert_eq!(event.details.pattern, None);
        assert_eq!(event.details.tool_name, "read");
    }
}
