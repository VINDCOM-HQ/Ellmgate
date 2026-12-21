use std::sync::{Arc, Mutex};

use futures_util::future::BoxFuture;
use serde_json::{Value, json};

use super::super::queue::{Entry, QueueState, QueueStore};
use super::super::{AuditIdentity, BatchSender, MachineInfo, Reply, Uploader, flush};
use super::{required_contract, sendable};
use crate::console_contract::{
    AUDIT_HARNESS_ACTIONS, AUDIT_POLICY_ACTIONS, AUDIT_SIGNED_RECORDS, RELEASE_CONTRACT,
};

const OLDER_CONSOLE_ACTIONS: [&str; 5] = [
    "allowed",
    "denied",
    "ask_approved",
    "ask_rejected",
    "executed",
];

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

struct FakeConsole {
    contract: Arc<Mutex<Option<u32>>>,
    received: Mutex<Vec<Value>>,
}

impl FakeConsole {
    fn older() -> Self {
        Self {
            contract: Arc::new(Mutex::new(None)),
            received: Mutex::new(Vec::new()),
        }
    }

    fn upgrade(&self) {
        if let Ok(mut contract) = self.contract.lock() {
            *contract = Some(RELEASE_CONTRACT);
        }
    }

    fn advertised(&self) -> Option<u32> {
        self.contract.lock().ok().and_then(|contract| *contract)
    }

    fn accepts(&self, entry: &Value) -> bool {
        if self.advertised().is_some() {
            return true;
        }
        let action = entry["event"]["action"].as_str().unwrap_or_default();
        entry.get("record").is_none() && OLDER_CONSOLE_ACTIONS.contains(&action)
    }

    fn received_actions(&self) -> Vec<String> {
        self.received
            .lock()
            .map(|received| {
                received
                    .iter()
                    .filter_map(|entry| entry["event"]["action"].as_str().map(str::to_string))
                    .collect()
            })
            .unwrap_or_default()
    }
}

impl BatchSender for FakeConsole {
    fn send(&self, _key: String, body: String) -> BoxFuture<'_, Option<Reply>> {
        Box::pin(async move {
            let batch: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
            let entries = batch["events"].as_array().cloned().unwrap_or_default();
            if !entries.iter().all(|entry| self.accepts(entry)) {
                return Some(Reply {
                    status: 400,
                    body: String::from("{}"),
                    retry_after: None,
                });
            }
            if let Ok(mut received) = self.received.lock() {
                received.extend(entries.iter().cloned());
            }
            Some(Reply {
                status: 200,
                body: json!({ "data": { "accepted": entries.len(), "duplicate": 0 } }).to_string(),
                retry_after: None,
            })
        })
    }
}

fn machine() -> MachineInfo {
    MachineInfo {
        os_version: String::from("testos x86_64"),
        agent_version: String::from("0.0.0-test"),
    }
}

fn uploader_for(console: &FakeConsole, max_buffer: usize) -> Mutex<Uploader> {
    let contract = console.contract.clone();
    Mutex::new(
        Uploader::open(
            Box::new(|| AuditIdentity {
                device_id: String::from("device-compat"),
                agent_type: String::from("desktop"),
            }),
            Box::new(MemoryStore::default()),
        )
        .with_limits(max_buffer, 200)
        .with_console_contract(Box::new(move || {
            contract.lock().ok().and_then(|contract| *contract)
        })),
    )
}

fn denied() -> Value {
    json!({
        "type": "enterprise.permission.denied",
        "properties": {
            "sessionId": "ses_compat",
            "toolName": "bash",
            "patterns": ["rm -rf build"],
            "matchedRule": "{\"permission\":\"bash\",\"action\":\"deny\",\"pattern\":\"*\"}",
        }
    })
}

fn repeated_block() -> Value {
    json!({
        "type": "policy.repeated_block",
        "properties": { "sessionId": "ses_compat", "class": "file_delete", "blocks": 5, "limit": 5 }
    })
}

fn elevated(kind: &str) -> Value {
    json!({
        "type": format!("execution.elevated_{kind}"),
        "properties": { "sessionId": "ses_compat", "toolName": "bash", "class": "elevated_execution", "source": "default" }
    })
}

fn record_all(uploader: &Mutex<Uploader>, payloads: &[Value]) {
    if let Ok(mut uploader) = uploader.lock() {
        for payload in payloads {
            assert!(uploader.record(payload, &machine()), "{payload}");
        }
    }
}

fn counts(uploader: &Mutex<Uploader>) -> (usize, u64) {
    uploader
        .lock()
        .map(|uploader| (uploader.pending_count(), uploader.dropped_count()))
        .unwrap_or((usize::MAX, u64::MAX))
}

#[tokio::test]
async fn an_older_console_gets_what_it_accepts_and_the_rest_waits_in_the_queue() {
    let console = FakeConsole::older();
    let uploader = uploader_for(&console, 2_000);
    record_all(
        &uploader,
        &[
            denied(),
            repeated_block(),
            elevated("refused"),
            elevated("session"),
            denied(),
        ],
    );
    flush(&uploader, &console).await;
    assert_eq!(console.received_actions(), vec!["denied", "denied"]);
    assert_eq!(counts(&uploader), (3, 0));
    flush(&uploader, &console).await;
    assert_eq!(console.received_actions().len(), 2);
    assert_eq!(counts(&uploader), (3, 0));

    console.upgrade();
    flush(&uploader, &console).await;
    assert_eq!(
        console.received_actions(),
        vec![
            "denied",
            "denied",
            "repeated_block",
            "elevated_refused",
            "elevated_session"
        ]
    );
    assert_eq!(counts(&uploader), (0, 0));
}

#[tokio::test]
async fn held_records_reach_the_console_unchanged_once_it_accepts_them() {
    let console = FakeConsole::older();
    let uploader = uploader_for(&console, 2_000);
    record_all(&uploader, &[repeated_block()]);
    flush(&uploader, &console).await;
    assert!(console.received_actions().is_empty());
    console.upgrade();
    flush(&uploader, &console).await;
    let received = console
        .received
        .lock()
        .map(|received| received.clone())
        .unwrap_or_default();
    assert_eq!(received.len(), 1);
    let details = &received[0]["event"]["details"];
    assert_eq!(details["class"], "file_delete");
    assert_eq!(details["blocks"], 5);
    assert_eq!(details["limit"], 5);
    assert_eq!(received[0]["event"]["eventId"], 2005);
}

#[tokio::test]
async fn held_records_stay_within_the_queue_bound_and_count_as_dropped_when_it_overflows() {
    let console = FakeConsole::older();
    let uploader = uploader_for(&console, 3);
    record_all(
        &uploader,
        &[
            repeated_block(),
            repeated_block(),
            repeated_block(),
            repeated_block(),
            repeated_block(),
        ],
    );
    flush(&uploader, &console).await;
    assert!(console.received_actions().is_empty());
    assert_eq!(counts(&uploader), (3, 2));
    let report = uploader
        .lock()
        .ok()
        .and_then(|mut uploader| uploader.take_drop_report());
    assert_eq!(report, Some(2));
}

#[tokio::test]
async fn a_console_without_the_header_never_stops_the_uploader() {
    let console = FakeConsole::older();
    let uploader = uploader_for(&console, 2_000);
    record_all(&uploader, &[elevated("refused")]);
    for _ in 0..3 {
        flush(&uploader, &console).await;
    }
    assert_eq!(counts(&uploader), (1, 0));
    record_all(&uploader, &[denied()]);
    flush(&uploader, &console).await;
    assert_eq!(console.received_actions(), vec!["denied"]);
}

fn entry_of(payload: &Value) -> Option<Entry> {
    let event = super::super::map_bus_event(payload, &machine(), "desktop")?;
    Some(Entry {
        device_id: String::from("device-compat"),
        agent_type: String::from("desktop"),
        owner: String::new(),
        sequence: 0,
        event: crate::device_api::audit_batch::DeviceAuditEvent::ToolCall(event),
        record: None,
        routed: false,
        seal: None,
    })
}

#[test]
fn each_record_names_the_console_contract_it_needs() {
    let Some(legacy) = entry_of(&denied()) else {
        panic!("a denial maps to an audit record");
    };
    assert_eq!(required_contract(&legacy), 0);
    assert!(sendable(&legacy, None));
    for payload in [repeated_block(), elevated("refused"), elevated("session")] {
        let Some(entry) = entry_of(&payload) else {
            panic!("{payload} maps to an audit record");
        };
        assert_eq!(required_contract(&entry), AUDIT_POLICY_ACTIONS, "{payload}");
        assert!(!sendable(&entry, None));
        assert!(sendable(&entry, Some(AUDIT_POLICY_ACTIONS)));
    }
    let signed = Entry {
        record: Some(String::from("signed-line")),
        ..legacy
    };
    assert_eq!(required_contract(&signed), AUDIT_SIGNED_RECORDS);
    assert!(!sendable(&signed, None));
}

#[test]
fn a_harness_record_waits_for_a_console_on_the_harness_contract() {
    assert_eq!(AUDIT_HARNESS_ACTIONS, RELEASE_CONTRACT);
    for action in crate::harness_audit::ACTIONS {
        let payload = json!({
            "type": "harness.audit",
            "properties": crate::harness_audit::payload("ses_compat", action, "check", "passed", None, None),
        });
        let Some(entry) = entry_of(&payload) else {
            panic!("{payload} maps to an audit record");
        };
        assert_eq!(
            required_contract(&entry),
            AUDIT_HARNESS_ACTIONS,
            "{payload}"
        );
        assert!(!sendable(&entry, Some(AUDIT_POLICY_ACTIONS)));
        assert!(sendable(&entry, Some(AUDIT_HARNESS_ACTIONS)));
    }
}
