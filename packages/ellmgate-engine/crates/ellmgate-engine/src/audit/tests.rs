use super::*;
use serde_json::json;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};

const LEAKED_COMMAND: &str =
    "curl -H 'Authorization: Bearer sk-live-SUPERSECRETVALUE' https://example.invalid";
const LEAKED_SECRET: &str = "sk-live-SUPERSECRETVALUE";
const RAW_MACHINE_ID: &str = "3f2504e0-4f89-11d3-9a0c-0305e82c3301";

fn test_fingerprint_key() -> fingerprint::FingerprintKey {
    fingerprint::FingerprintKey::from_wire(&ellmgate_engine_config::AuditFingerprintKey {
        scheme: ellmgate_engine_config::AUDIT_FINGERPRINT_SCHEME,
        version: 3,
        key: String::from("AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"),
    })
    .expect("a valid key")
}

fn use_test_fingerprint_key() {
    let secrets = crate::managed_secrets::Secrets::default().with_audit_fingerprint(Some(
        ellmgate_engine_config::AuditFingerprintKey {
            scheme: ellmgate_engine_config::AUDIT_FINGERPRINT_SCHEME,
            version: 3,
            key: String::from("AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"),
        },
    ));
    crate::managed_secrets::persist(&secrets).expect("the test key is stored");
}

fn map_bus_value(payload: &Value, machine: &MachineInfo, agent_type: &str) -> Option<Value> {
    map_bus_event_keyed(payload, machine, agent_type, Some(&test_fingerprint_key()))
        .map(|event| serde_json::to_value(event).expect("event serialises"))
}

fn machine() -> MachineInfo {
    MachineInfo {
        os_version: String::from("testos x86_64"),
        agent_version: String::from("0.0.0-test"),
    }
}

fn identity(device_id: &str, agent_type: &str) -> AuditIdentity {
    AuditIdentity {
        device_id: device_id.to_string(),
        agent_type: agent_type.to_string(),
    }
}

fn fixed_identity(device_id: &'static str, agent_type: &'static str) -> IdentitySource {
    Box::new(move || identity(device_id, agent_type))
}

fn bash_allow_payload(session_id: &str) -> Value {
    let command =
        format!("curl -H 'Authorization: Bearer {LEAKED_SECRET}' https://example.invalid");
    json!({
        "type": "enterprise.permission.allowed",
        "properties": {
            "sessionId": session_id,
            "toolName": "bash",
            "patterns": [command.clone()],
            "matchedRule": serde_json::to_string(&json!({
                "permission": "bash",
                "action": "allow",
                "pattern": command,
            }))
            .unwrap_or_default(),
        }
    })
}

fn deny_payload(session_id: &str) -> Value {
    json!({
        "type": "enterprise.permission.denied",
        "properties": {
            "sessionId": session_id,
            "toolName": "bash",
            "patterns": [format!("aws configure set aws_secret_access_key {LEAKED_SECRET}")],
            "matchedRule": "{\"permission\":\"bash\",\"action\":\"deny\",\"pattern\":\"*\"}",
        }
    })
}

#[derive(Default)]
struct MemoryStore {
    state: Mutex<QueueState>,
}

impl QueueStore for MemoryStore {
    fn transact(&self, apply: &mut dyn FnMut(&mut QueueState)) -> bool {
        let Ok(mut guard) = self.state.lock() else {
            return false;
        };
        let mut next = guard.clone();
        apply(&mut next);
        *guard = next;
        true
    }
}

struct SharedStore(Arc<MemoryStore>);

impl QueueStore for SharedStore {
    fn transact(&self, apply: &mut dyn FnMut(&mut QueueState)) -> bool {
        self.0.transact(apply)
    }
}

struct FailingStore;

impl QueueStore for FailingStore {
    fn transact(&self, _apply: &mut dyn FnMut(&mut QueueState)) -> bool {
        false
    }
}

#[derive(Clone, Copy)]
enum Mode {
    Confirm,
    AllDuplicate,
    Short(u64),
    Status(u16),
    StatusAfter(u16, u64),
    Body(&'static str),
    RefuseLargerThan(u16, usize),
    Unreachable,
}

struct RecordingSender {
    bodies: Mutex<Vec<String>>,
    keys: Mutex<Vec<String>>,
    mode: Mode,
}

impl RecordingSender {
    fn with(mode: Mode) -> Self {
        Self {
            bodies: Mutex::new(Vec::new()),
            keys: Mutex::new(Vec::new()),
            mode,
        }
    }

    fn keys(&self) -> Vec<String> {
        self.keys
            .lock()
            .map(|guard| guard.clone())
            .unwrap_or_default()
    }

    fn bodies(&self) -> Vec<String> {
        self.bodies
            .lock()
            .map(|guard| guard.clone())
            .unwrap_or_default()
    }

    fn reply_for(&self, body: &str) -> Option<Reply> {
        let sent = serde_json::from_str::<Value>(body)
            .ok()
            .and_then(|value| value["events"].as_array().map(Vec::len))
            .unwrap_or_default() as u64;
        let ok = |payload: Value| {
            Some(Reply {
                status: 200,
                body: payload.to_string(),
                retry_after: None,
            })
        };
        let status = |status: u16, retry_after: Option<Duration>| {
            Some(Reply {
                status,
                body: String::from("{}"),
                retry_after,
            })
        };
        match self.mode {
            Mode::Confirm => ok(json!({ "data": { "accepted": sent, "duplicate": 0 } })),
            Mode::RefuseLargerThan(code, largest) if sent as usize > largest => status(code, None),
            Mode::RefuseLargerThan(..) => {
                ok(json!({ "data": { "accepted": sent, "duplicate": 0 } }))
            }
            Mode::StatusAfter(code, seconds) => status(code, Some(Duration::from_secs(seconds))),
            Mode::AllDuplicate => ok(json!({ "data": { "accepted": 0, "duplicate": sent } })),
            Mode::Short(missing) => {
                ok(json!({ "data": { "accepted": sent.saturating_sub(missing), "duplicate": 0 } }))
            }
            Mode::Status(code) => status(code, None),
            Mode::Body(raw) => Some(Reply {
                status: 200,
                body: raw.to_string(),
                retry_after: None,
            }),
            Mode::Unreachable => None,
        }
    }
}

impl BatchSender for RecordingSender {
    fn send(&self, key: String, body: String) -> BoxFuture<'_, Option<Reply>> {
        Box::pin(async move {
            let reply = self.reply_for(&body);
            if let Ok(mut guard) = self.bodies.lock() {
                guard.push(body);
            }
            if let Ok(mut guard) = self.keys.lock() {
                guard.push(key);
            }
            reply
        })
    }
}

struct HangingSender;

impl BatchSender for HangingSender {
    fn send(&self, _key: String, _body: String) -> BoxFuture<'_, Option<Reply>> {
        Box::pin(async {
            std::future::pending::<()>().await;
            None
        })
    }
}

struct TempDir(PathBuf);

impl TempDir {
    fn new(label: &str) -> Self {
        static COUNTER: AtomicUsize = AtomicUsize::new(0);
        let path = std::env::temp_dir().join(format!(
            "ellmgate-audit-test-{label}-{}-{}-{}",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::SeqCst),
            crate::clock::now_ms()
        ));
        std::fs::create_dir_all(&path).expect("temp dir");
        Self(path)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn uploader() -> Mutex<Uploader> {
    Mutex::new(Uploader::open(
        fixed_identity("device-1", "desktop"),
        Box::new(MemoryStore::default()),
    ))
}

fn uploader_on(store: &Arc<MemoryStore>) -> Mutex<Uploader> {
    Mutex::new(Uploader::open(
        fixed_identity("device-1", "desktop"),
        Box::new(SharedStore(store.clone())),
    ))
}

fn sealed_file_store(dir: &Path) -> FileQueueStore {
    FileQueueStore::with_sealer(dir, seal::Sealer::new(String::from("test-device-key")))
}

fn file_uploader(dir: &Path) -> Mutex<Uploader> {
    Mutex::new(Uploader::open(
        fixed_identity("device-1", "tui"),
        Box::new(sealed_file_store(dir)),
    ))
}

fn enqueue(shared: &Mutex<Uploader>, payload: &Value) {
    let recorded = shared.lock().expect("lock").record(payload, &machine());
    assert!(recorded, "payload must map to an audit event");
}

fn pending(shared: &Mutex<Uploader>) -> usize {
    shared.lock().expect("lock").pending_count()
}

fn parsed(body: &str) -> Value {
    serde_json::from_str(body).expect("body must be valid JSON")
}

fn first_batch(sender: &RecordingSender) -> Value {
    let bodies = sender.bodies();
    assert!(!bodies.is_empty(), "a batch should have been sent");
    parsed(&bodies[0])
}

fn sent_sequences(sender: &RecordingSender) -> Vec<u64> {
    sender
        .bodies()
        .iter()
        .flat_map(|body| {
            parsed(body)["events"]
                .as_array()
                .cloned()
                .unwrap_or_default()
                .into_iter()
                .filter_map(|entry| entry["sequence"].as_u64())
        })
        .collect()
}

#[test]
fn the_fingerprint_is_keyed_and_never_contains_the_plaintext() {
    let patterns = json!([LEAKED_COMMAND]);
    let digest = fingerprint::pattern_fingerprint(Some(&test_fingerprint_key()), Some(&patterns))
        .expect("a digest");
    assert!(digest.starts_with("hkdf-hmac-sha256:v3:"));
    assert!(!digest.contains("sk-live-SUPERSECRETVALUE"));
    assert!(!digest.contains("Authorization"));
}

#[test]
fn without_a_key_a_decision_is_recorded_without_any_fingerprint() {
    let event =
        map_bus_event_keyed(&bash_allow_payload("s-nokey"), &machine(), "tui", None).expect("maps");
    assert_eq!(event.details.pattern, None);
}

#[tokio::test]
async fn a_permission_decision_produces_an_upload() {
    let shared = uploader();
    enqueue(&shared, &bash_allow_payload("s-upload"));
    assert_eq!(pending(&shared), 1);

    let sender = RecordingSender::with(Mode::Confirm);
    flush(&shared, &sender).await;

    assert_eq!(sender.bodies().len(), 1, "one batch should have been sent");
    let batch = first_batch(&sender);
    assert_eq!(batch["deviceId"], json!("device-1"));
    assert_eq!(batch["agentType"], json!("desktop"));
    assert_eq!(batch["events"][0]["sequence"], json!(0));
    assert_eq!(batch["events"][0]["event"]["category"], json!("tool_call"));
    assert_eq!(batch["events"][0]["event"]["action"], json!("allowed"));
    assert_eq!(
        batch["events"][0]["event"]["machine"]["agentType"],
        json!("desktop")
    );
    assert_eq!(
        batch["events"][0]["event"]["details"]["toolName"],
        json!("bash")
    );
    assert_eq!(
        batch["events"][0]["event"]["details"]["sessionId"],
        json!("s-upload")
    );
    assert!(
        batch["events"][0].get("owner").is_none(),
        "queue bookkeeping never goes on the wire"
    );
    assert_eq!(
        pending(&shared),
        0,
        "confirmed events are removed from the queue"
    );
}

#[tokio::test]
async fn a_denial_is_uploaded_as_well_as_an_approval() {
    let shared = uploader();
    enqueue(&shared, &deny_payload("s-deny"));
    enqueue(
        &shared,
        &json!({
            "type": "enterprise.permission.approved",
            "properties": { "sessionId": "s-deny", "toolName": "edit", "patterns": ["src/a.ts"] }
        }),
    );

    let sender = RecordingSender::with(Mode::Confirm);
    flush(&shared, &sender).await;

    let batch = first_batch(&sender);
    let actions: Vec<String> = batch["events"]
        .as_array()
        .expect("events array")
        .iter()
        .map(|entry| {
            entry["event"]["action"]
                .as_str()
                .unwrap_or_default()
                .to_string()
        })
        .collect();
    assert_eq!(
        actions,
        vec![String::from("denied"), String::from("ask_approved")]
    );
    assert_eq!(
        batch["events"][0]["event"]["eventId"],
        json!(EVENT_ID_DENIED)
    );
    assert_eq!(
        batch["events"][1]["event"]["eventId"],
        json!(EVENT_ID_ASK_APPROVED)
    );
}

#[test]
fn an_agent_sourced_denial_is_attributed_to_the_agent_not_admin_policy() {
    let event = map_bus_value(
        &json!({
            "type": "agent.permission.denied",
            "properties": { "sessionId": "s1", "toolName": "bash", "patterns": ["rm -rf /"] }
        }),
        &machine(),
        "tui",
    )
    .expect("agent denial must map");
    assert_eq!(event["action"], json!("denied"));
    assert_eq!(event["details"]["ruleSource"], json!("default"));
}

#[test]
fn the_event_reports_the_real_host_client_type() {
    for kind in ["tui", "desktop", "vscode"] {
        let event = map_bus_value(&deny_payload("s-kind"), &machine(), kind).expect("maps");
        assert_eq!(event["machine"]["agentType"], json!(kind));
    }
}

#[test]
fn unmappable_bus_events_are_ignored() {
    assert!(
        map_bus_value(
            &json!({ "type": "approval.requested", "properties": {} }),
            &machine(),
            "tui"
        )
        .is_none()
    );
    assert!(
        map_bus_value(
            &json!({ "type": "enterprise.permission.auto_approve_blocked", "properties": {} }),
            &machine(),
            "tui"
        )
        .is_none(),
        "an action the console schema does not accept must never be uploaded"
    );
}

#[tokio::test]
async fn no_secret_material_appears_in_the_serialised_body() {
    use_test_fingerprint_key();
    let shared = uploader();
    enqueue(&shared, &bash_allow_payload("s-secret"));
    enqueue(&shared, &deny_payload("s-secret"));

    let sender = RecordingSender::with(Mode::Confirm);
    flush(&shared, &sender).await;

    let body = sender.bodies().join("");
    assert!(!body.is_empty(), "a body must actually have been produced");
    for forbidden in [
        LEAKED_SECRET,
        "Authorization",
        "Bearer",
        "curl",
        "aws_secret_access_key",
        "example.invalid",
    ] {
        assert!(
            !body.contains(forbidden),
            "serialised audit body leaked {forbidden}: {body}"
        );
    }

    let batch = first_batch(&sender);
    let pattern = batch["events"][0]["event"]["details"]["pattern"]
        .as_str()
        .expect("a non-reversible pattern fingerprint is still sent for correlation");
    assert!(
        pattern.starts_with("hkdf-hmac-sha256:v3:"),
        "pattern must be a keyed digest, got {pattern}"
    );
    assert!(
        batch["events"][0]["event"]["details"]
            .get("matchedRule")
            .is_none(),
        "matchedRule can embed a user-approved raw command and must not be transmitted"
    );
}

#[test]
fn the_actor_block_carries_no_identity_because_the_console_takes_it_from_the_token() {
    let event = map_bus_value(&bash_allow_payload("s-actor"), &machine(), "tui").expect("maps");
    assert_eq!(event["tenantId"], json!(NIL_TENANT_ID));
    assert_eq!(event["actor"]["email"], json!(UNATTRIBUTED_ACTOR_EMAIL));
    assert_eq!(
        event["actor"]["entraObjectId"],
        json!(UNATTRIBUTED_ACTOR_ID)
    );
    assert_eq!(event["machine"]["hostname"], json!(WITHHELD));
}

#[test]
fn the_same_command_produces_a_stable_fingerprint_and_a_different_one_does_not() {
    let a = map_bus_value(&bash_allow_payload("s1"), &machine(), "tui").expect("maps");
    let b = map_bus_value(&bash_allow_payload("s2"), &machine(), "tui").expect("maps");
    let c = map_bus_value(&deny_payload("s3"), &machine(), "tui").expect("maps");
    assert_eq!(a["details"]["pattern"], b["details"]["pattern"]);
    assert_ne!(a["details"]["pattern"], c["details"]["pattern"]);
}

#[tokio::test]
async fn buffer_overflow_is_reported_rather_than_silent() {
    let shared = Mutex::new(
        Uploader::open(
            fixed_identity("device-1", "tui"),
            Box::new(MemoryStore::default()),
        )
        .with_limits(3, 200),
    );
    for _ in 0..5 {
        enqueue(&shared, &bash_allow_payload("s-overflow"));
    }
    assert_eq!(pending(&shared), 3, "the buffer is bounded");
    {
        let mut guard = shared.lock().expect("lock");
        assert_eq!(
            guard.dropped_count(),
            2,
            "overflow is counted, not silently discarded"
        );
        assert_eq!(guard.take_drop_report(), Some(2));
        assert_eq!(
            guard.take_drop_report(),
            None,
            "a report is only handed out once"
        );
    }

    let sender = RecordingSender::with(Mode::Confirm);
    flush(&shared, &sender).await;
    assert_eq!(
        sent_sequences(&sender),
        vec![2, 3, 4],
        "sequence numbers are assigned at enqueue, so a dropped event leaves a server-visible hole"
    );
}

#[tokio::test]
async fn retries_are_bounded_by_a_capped_backoff() {
    let shared = uploader();
    enqueue(&shared, &bash_allow_payload("s-retry"));
    let sender = RecordingSender::with(Mode::Status(503));

    let backoff = |shared: &Mutex<Uploader>| shared.lock().expect("lock").nominal_backoff();
    assert_eq!(backoff(&shared), Duration::from_secs(BASE_BACKOFF_SECS));

    let mut seen: Vec<Duration> = Vec::new();
    for _ in 0..10 {
        flush(&shared, &sender).await;
        seen.push(backoff(&shared));
    }
    assert!(
        seen.windows(2).all(|pair| pair[1] >= pair[0]),
        "backoff must not shrink: {seen:?}"
    );
    assert!(
        seen.iter()
            .all(|delay| *delay <= Duration::from_secs(MAX_BACKOFF_SECS))
    );
    assert_eq!(
        seen.last().copied(),
        Some(Duration::from_secs(MAX_BACKOFF_SECS))
    );
    assert_eq!(
        sender.bodies().len(),
        10,
        "each pass makes exactly one attempt before backing off"
    );
    assert_eq!(
        pending(&shared),
        1,
        "a retryable failure keeps the event queued"
    );

    flush(&shared, &RecordingSender::with(Mode::Confirm)).await;
    assert_eq!(backoff(&shared), Duration::from_secs(BASE_BACKOFF_SECS));
}

#[tokio::test]
async fn a_single_flush_pass_sends_a_bounded_number_of_batches() {
    let shared = Mutex::new(
        Uploader::open(
            fixed_identity("device-1", "tui"),
            Box::new(MemoryStore::default()),
        )
        .with_limits(DEFAULT_MAX_BUFFER, 1),
    );
    for _ in 0..(MAX_BATCHES_PER_FLUSH + 5) {
        enqueue(&shared, &bash_allow_payload("s-bounded"));
    }
    let sender = RecordingSender::with(Mode::Confirm);
    flush(&shared, &sender).await;
    assert_eq!(sender.bodies().len(), MAX_BATCHES_PER_FLUSH);
    assert_eq!(
        pending(&shared),
        5,
        "the remainder stays queued for the next pass"
    );
}

#[path = "more_tests.rs"]
mod more;

#[path = "drop_cause_tests.rs"]
mod drop_cause;

#[test]
fn an_executed_tool_call_maps_to_event_2004_with_its_outcome_and_latency() {
    let payload = json!({
        "type": "enterprise.tool_call.executed",
        "properties": { "sessionId": "ses_preview", "toolName": "office_preview", "outcome": "error", "latencyMs": 812 }
    });
    let value = map_bus_value(&payload, &machine(), "tui").expect("mapped");
    assert_eq!(value["eventId"], 2004);
    assert_eq!(value["action"], "executed");
    assert_eq!(value["details"]["toolName"], "office_preview");
    assert_eq!(value["details"]["outcome"], "error");
    assert_eq!(value["details"]["latencyMs"], 812);
    assert_eq!(value["details"]["ruleSource"], "default");
}

#[test]
fn permission_events_carry_no_outcome_or_latency() {
    let value = map_bus_value(&deny_payload("ses_denied"), &machine(), "tui").expect("mapped");
    assert!(value["details"].get("outcome").is_none());
    assert!(value["details"].get("latencyMs").is_none());
}

#[test]
fn a_repeated_block_maps_to_event_2005_with_its_class_and_counts_but_no_tool_or_pattern() {
    let payload = json!({
        "type": "policy.repeated_block",
        "properties": {
            "sessionId": "sn_repeated",
            "class": "file_delete",
            "blocks": 5,
            "limit": 5,
            "toolName": "bash",
            "patterns": ["rm -rf /"],
        }
    });
    let event = map_bus_value(&payload, &machine(), "tui").expect("maps");
    assert_eq!(event["eventId"], json!(2005));
    assert_eq!(event["action"], json!("repeated_block"));
    assert_eq!(event["category"], json!("tool_call"));
    assert_eq!(event["details"]["sessionId"], json!("sn_repeated"));
    assert_eq!(event["details"]["class"], json!("file_delete"));
    assert_eq!(event["details"]["blocks"], json!(5));
    assert_eq!(event["details"]["limit"], json!(5));
    assert_eq!(event["details"]["toolName"], json!(""));
    assert!(event["details"].get("pattern").is_none());
    assert!(!event.to_string().contains("rm -rf"));
}
