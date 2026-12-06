use std::sync::Mutex as StdMutex;

use uuid::Uuid;

use super::*;
use crate::admin::{WebAccessEventKind, WebAccessOutcome};

#[derive(Default)]
struct RecordingSink {
    batches: StdMutex<Vec<(TenantId, Vec<WebAccessEvent>)>>,
    fail: bool,
}

#[async_trait]
impl WebEventSink for RecordingSink {
    fn identity(&self) -> usize {
        std::ptr::from_ref(self).cast::<()>() as usize
    }

    async fn deliver(
        &self,
        tenant: TenantId,
        events: Vec<WebAccessEvent>,
    ) -> Result<(), GatewayError> {
        self.batches.lock().unwrap().push((tenant, events));
        if self.fail {
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        Ok(())
    }
}

impl RecordingSink {
    fn batch_sizes(&self) -> Vec<usize> {
        self.batches
            .lock()
            .unwrap()
            .iter()
            .map(|(_, events)| events.len())
            .collect()
    }

    fn total(&self) -> usize {
        self.batch_sizes().iter().sum()
    }
}

fn sample(host: &str) -> WebAccessEvent {
    WebAccessEvent {
        occurred_at: String::from("2026-09-26T00:00:00.000Z"),
        user_subject: String::from("user"),
        kind: WebAccessEventKind::Fetch,
        outcome: WebAccessOutcome::Allowed,
        host: Some(host.to_string()),
        query: None,
        category: None,
        result_count: None,
        withheld_count: None,
        detail: None,
        category_id: None,
        client_reported: false,
    }
}

fn tenant() -> TenantId {
    TenantId::new(Uuid::new_v4())
}

fn queued(sink: &Arc<RecordingSink>, tenant: TenantId, host: &str) -> QueuedWebEvent {
    QueuedWebEvent {
        sink: sink.clone(),
        tenant,
        event: sample(host),
    }
}

#[test]
fn batches_are_split_per_tenant_and_capped_at_the_batch_size() {
    let sink = Arc::new(RecordingSink::default());
    let first = tenant();
    let second = tenant();
    let mut pending: Vec<QueuedWebEvent> = (0..5).map(|_| queued(&sink, first, "a.com")).collect();
    pending.push(queued(&sink, second, "b.com"));
    pending.extend((0..2).map(|_| queued(&sink, first, "c.com")));
    let batches = group_batches(pending, 3);
    let shape: Vec<(TenantId, usize)> = batches
        .iter()
        .map(|(_, tenant, events)| (*tenant, events.len()))
        .collect();
    assert_eq!(shape, vec![(first, 3), (first, 3), (second, 1), (first, 1)]);
}

#[test]
fn different_sinks_are_never_merged_into_one_batch() {
    let left = Arc::new(RecordingSink::default());
    let right = Arc::new(RecordingSink::default());
    let shared_tenant = tenant();
    let batches = group_batches(
        vec![
            queued(&left, shared_tenant, "a.com"),
            queued(&right, shared_tenant, "b.com"),
            queued(&left, shared_tenant, "c.com"),
        ],
        100,
    );
    assert_eq!(batches.len(), 2);
    assert_eq!(batches[0].2.len(), 2);
    assert_eq!(batches[1].2.len(), 1);
}

#[tokio::test(start_paused = true)]
async fn events_are_flushed_on_the_interval() {
    let sink = Arc::new(RecordingSink::default());
    let queue = WebEventQueue::start(100, 100, Duration::from_secs(2));
    let owner = tenant();
    for host in ["a.com", "b.com", "c.com"] {
        queue.submit(queued(&sink, owner, host));
    }
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(sink.total(), 0, "nothing is sent before the flush interval");
    tokio::time::sleep(Duration::from_secs(3)).await;
    assert_eq!(sink.batch_sizes(), vec![3]);
    let recorded = sink.batches.lock().unwrap();
    assert_eq!(recorded[0].0, owner);
    let hosts: Vec<_> = recorded[0]
        .1
        .iter()
        .map(|event| event.host.clone().unwrap())
        .collect();
    assert_eq!(hosts, vec!["a.com", "b.com", "c.com"]);
}

#[tokio::test(start_paused = true)]
async fn a_full_batch_is_flushed_without_waiting_for_the_interval() {
    let sink = Arc::new(RecordingSink::default());
    let queue = WebEventQueue::start(1000, 100, Duration::from_secs(3600));
    let owner = tenant();
    for _ in 0..250 {
        queue.submit(queued(&sink, owner, "a.com"));
    }
    for _ in 0..20 {
        tokio::task::yield_now().await;
    }
    tokio::time::sleep(Duration::from_millis(10)).await;
    assert_eq!(sink.batch_sizes(), vec![100, 100]);
}

#[tokio::test(start_paused = true)]
async fn overflow_drops_events_instead_of_blocking_the_caller() {
    let sink = Arc::new(RecordingSink::default());
    let queue = WebEventQueue::start(2, 100, Duration::from_secs(3600));
    let owner = tenant();
    for _ in 0..5 {
        queue.submit(queued(&sink, owner, "a.com"));
    }
    assert_eq!(queue.dropped(), 3);
}

#[tokio::test(start_paused = true)]
async fn a_delivery_failure_is_absorbed_and_later_events_still_flow() {
    let failing = Arc::new(RecordingSink {
        fail: true,
        ..RecordingSink::default()
    });
    let queue = WebEventQueue::start(100, 100, Duration::from_secs(2));
    let owner = tenant();
    queue.submit(queued(&failing, owner, "a.com"));
    tokio::time::sleep(Duration::from_secs(3)).await;
    queue.submit(queued(&failing, owner, "b.com"));
    tokio::time::sleep(Duration::from_secs(3)).await;
    assert_eq!(failing.batch_sizes(), vec![1, 1]);
    assert!(queue.is_running());
}

#[tokio::test(start_paused = true)]
async fn closing_the_queue_delivers_what_is_pending_before_returning() {
    let sink = Arc::new(RecordingSink::default());
    let queue = WebEventQueue::start(100, 100, Duration::from_secs(3600));
    let owner = tenant();
    for host in ["a.com", "b.com"] {
        queue.submit(queued(&sink, owner, host));
    }
    assert!(queue.close(Duration::from_secs(5)).await);
    assert_eq!(sink.batch_sizes(), vec![2]);
    assert!(!queue.is_running());
    queue.submit(queued(&sink, owner, "late.com"));
    assert_eq!(queue.dropped(), 1);
    assert!(queue.close(Duration::from_secs(5)).await);
}

#[tokio::test(start_paused = true)]
async fn an_event_whose_host_the_console_would_refuse_is_queued_without_it() {
    let sink = Arc::new(RecordingSink::default());
    let queue = WebEventQueue::start(100, 100, Duration::from_secs(2));
    let owner = tenant();
    queue.submit(QueuedWebEvent {
        event: WebAccessEvent {
            outcome: WebAccessOutcome::Blocked,
            detail: Some(ellmgate_gateway_api::web::WebAccessDetail::UnrecognisedHost),
            ..sample("a..b.example")
        },
        ..queued(&sink, owner, "unused.example")
    });
    queue.submit(queued(&sink, owner, "Fine.Example"));
    tokio::time::sleep(Duration::from_secs(3)).await;
    let recorded = sink.batches.lock().unwrap();
    let events = &recorded[0].1;
    assert_eq!(events.len(), 2);
    assert!(events[0].host.is_none());
    assert_eq!(events[0].outcome, WebAccessOutcome::Blocked);
    assert_eq!(
        events[0].detail,
        Some(ellmgate_gateway_api::web::WebAccessDetail::UnrecognisedHost)
    );
    assert_eq!(events[1].host.as_deref(), Some("fine.example"));
}
