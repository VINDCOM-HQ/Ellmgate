use std::sync::{Arc, Mutex};

use futures_util::future::BoxFuture;
use serde_json::{Value, json};

use super::queue::{QueueState, QueueStore};
use super::record::RecordSigner;
use super::record::tests::verify_line;
use super::routing::{Forward, REPORT_INTERVAL_MS, Routing};
use super::{AuditIdentity, BatchSender, MachineInfo, Reply, Uploader, flush, flush_reports};
use crate::audit_sink_seam::AuditDestination;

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

#[derive(Default)]
struct Captured {
    batches: Mutex<Vec<String>>,
    reports: Mutex<Vec<String>>,
}

impl BatchSender for Captured {
    fn send(&self, _key: String, body: String) -> BoxFuture<'_, Option<Reply>> {
        let count = serde_json::from_str::<Value>(&body)
            .ok()
            .and_then(|value| value["events"].as_array().map(Vec::len))
            .unwrap_or_default();
        if let Ok(mut batches) = self.batches.lock() {
            batches.push(body);
        }
        Box::pin(async move {
            Some(Reply {
                status: 202,
                body: json!({ "data": { "accepted": count, "duplicate": 0 } }).to_string(),
                retry_after: None,
            })
        })
    }

    fn send_report(&self, body: String) -> BoxFuture<'_, Option<Reply>> {
        if let Ok(mut reports) = self.reports.lock() {
            reports.push(body);
        }
        Box::pin(async {
            Some(Reply {
                status: 202,
                body: String::from("{\"data\":{\"recorded\":true}}"),
                retry_after: None,
            })
        })
    }
}

const DEVICE: &str = "1111111111111111111111111111111111111111111111111111111111111111";

fn machine() -> MachineInfo {
    MachineInfo {
        os_version: String::from("testos x86_64"),
        agent_version: String::from("0.0.0-test"),
    }
}

fn payload(kind: &str) -> Value {
    json!({ "type": kind, "properties": { "sessionId": "ses_1", "toolName": "bash" } })
}

fn signed(destination: AuditDestination, full_detail: bool) -> Routing {
    Routing {
        destination,
        full_detail,
        signer: Some(Arc::new(RecordSigner::from_seed(&[4u8; 32]))),
        subject: None,
    }
}

type Seen = Arc<Mutex<Vec<Forward>>>;

fn uploader_with(routing: Routing, clock: Arc<Mutex<u64>>) -> (Mutex<Uploader>, Seen) {
    let seen: Seen = Arc::new(Mutex::new(Vec::new()));
    let sink = seen.clone();
    let uploader = Uploader::open_with_clock(
        Box::new(|| AuditIdentity {
            device_id: DEVICE.to_string(),
            agent_type: String::from("tui"),
        }),
        Box::new(MemoryStore::default()),
        Box::new(move || clock.lock().map(|now| *now).unwrap_or_default()),
    )
    .with_routing(
        Box::new(move || routing.clone()),
        Box::new(move |item: &Forward| {
            if let Ok(mut seen) = sink.lock() {
                seen.push(item.clone());
            }
        }),
    );
    (Mutex::new(uploader), seen)
}

fn record(shared: &Mutex<Uploader>, kind: &str) -> bool {
    shared
        .lock()
        .map(|mut uploader| uploader.record(&payload(kind), &machine()))
        .unwrap_or(false)
}

#[tokio::test]
async fn both_uploads_and_writes_the_same_signed_chained_lines() {
    let (shared, seen) = uploader_with(signed(AuditDestination::Both, true), Arc::default());
    assert!(record(&shared, "enterprise.permission.denied"));
    assert!(record(&shared, "enterprise.permission.allowed"));
    let sender = Captured::default();
    flush(&shared, &sender).await;
    let batches = sender.batches.lock().map(|b| b.clone()).unwrap_or_default();
    let body: Value = serde_json::from_str(&batches[0]).expect("batch");
    let lines: Vec<String> = body["events"]
        .as_array()
        .expect("events")
        .iter()
        .map(|entry| {
            assert!(entry.get("event").is_none());
            entry["record"].as_str().expect("record").to_string()
        })
        .collect();
    let written: Vec<String> = seen
        .lock()
        .map(|seen| seen.iter().map(|item| item.record.clone()).collect())
        .unwrap_or_default();
    assert_eq!(lines, written);
    let (first_hash, _) = verify_line(&lines[0]).expect("first verifies");
    let (_, second_prev) = verify_line(&lines[1]).expect("second verifies");
    assert_eq!(second_prev, first_hash);
}

#[tokio::test]
async fn console_only_never_writes_the_os_log_and_community_drops_allowed_calls() {
    let (shared, seen) = uploader_with(signed(AuditDestination::Console, false), Arc::default());
    assert!(record(&shared, "enterprise.permission.denied"));
    assert!(record(&shared, "enterprise.permission.allowed"));
    assert_eq!(shared.lock().map(|u| u.pending_count()).unwrap_or(0), 1);
    let sender = Captured::default();
    flush(&shared, &sender).await;
    assert!(seen.lock().map(|seen| seen.is_empty()).unwrap_or(false));
    let batches = sender.batches.lock().map(|b| b.clone()).unwrap_or_default();
    assert_eq!(batches.len(), 1);
    assert!(batches[0].contains("\\\"action\\\":\\\"denied\\\""));
    assert!(!batches[0].contains("allowed"));
}

#[tokio::test]
async fn os_log_only_uploads_nothing_and_reports_counts_once_due() {
    let clock = Arc::new(Mutex::new(1_000u64));
    let (shared, seen) = uploader_with(signed(AuditDestination::OsLog, true), clock.clone());
    assert!(record(&shared, "enterprise.permission.denied"));
    assert!(record(&shared, "enterprise.permission.rejected"));
    let sender = Captured::default();
    flush(&shared, &sender).await;
    flush_reports(&shared, &sender).await;
    assert!(sender.batches.lock().map(|b| b.is_empty()).unwrap_or(false));
    assert_eq!(seen.lock().map(|seen| seen.len()).unwrap_or(0), 2);
    let liveness_only: Vec<Value> = sender
        .reports
        .lock()
        .map(|r| {
            r.iter()
                .filter_map(|b| serde_json::from_str(b).ok())
                .collect()
        })
        .unwrap_or_default();
    assert!(liveness_only.is_empty());
    if let Ok(mut now) = clock.lock() {
        *now += REPORT_INTERVAL_MS;
    }
    flush_reports(&shared, &sender).await;
    let reports: Vec<Value> = sender
        .reports
        .lock()
        .map(|r| {
            r.iter()
                .filter_map(|b| serde_json::from_str(b).ok())
                .collect()
        })
        .unwrap_or_default();
    assert_eq!(reports.len(), 1);
    assert_eq!(reports[0]["records"], 2);
    assert_eq!(reports[0]["deviceId"], DEVICE);
    assert_eq!(
        reports[0]["lastSequence"].as_u64(),
        reports[0]["firstSequence"].as_u64().map(|first| first + 1)
    );
    assert!(reports[0].get("event").is_none());
    assert!(
        reports[0]["signature"]
            .as_str()
            .is_some_and(|signature| signature.len() == 86)
    );
    flush_reports(&shared, &sender).await;
    assert_eq!(sender.reports.lock().map(|r| r.len()).unwrap_or(0), 1);
}
