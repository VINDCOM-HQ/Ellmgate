use std::time::Duration;

use ellmgate_client::AuditDelivery;
use ellmgate_engine_api::client_audit::{
    ClientAuditEventBatch, ClientAuditKind, MAX_CLIENT_AUDIT_EVENTS,
};

use super::*;

fn login_failure(at: u64) -> ellmgate_engine_api::client_audit::ClientAuditEvent {
    event(
        ClientAuditKind::LoginFailure,
        Some("invalid_credentials"),
        at,
    )
}

fn one_event() -> ClientAuditEventBatch {
    ClientAuditEventBatch {
        events: vec![login_failure(1)],
    }
}

#[test]
fn an_event_keeps_only_a_valid_reason_code() {
    let coded = event(ClientAuditKind::Logout, Some("signed_out"), 5);
    assert_eq!(
        coded.reason.as_ref().map(|code| code.as_str()),
        Some("signed_out")
    );
    assert_eq!(coded.occurred_at.as_millis(), 5);
    let text = event(
        ClientAuditKind::LoginFailure,
        Some("Invalid credentials for ada@example.com"),
        5,
    );
    assert!(text.reason.is_none());
}

#[test]
fn events_held_before_the_engine_is_up_leave_in_order_and_in_bounded_batches() {
    let mut queue = Queue::default();
    let total = MAX_CLIENT_AUDIT_EVENTS + 3;
    for at in 0..total {
        assert!(queue.push(login_failure(at as u64)));
    }
    let first = queue.next_batch().expect("a first batch");
    assert_eq!(first.events.len(), MAX_CLIENT_AUDIT_EVENTS);
    assert!(first.within_limits());
    assert_eq!(first.events[0].occurred_at.as_millis(), 0);
    let second = queue.next_batch().expect("a second batch");
    assert_eq!(second.events.len(), 3);
    assert_eq!(
        second.events[0].occurred_at.as_millis(),
        MAX_CLIENT_AUDIT_EVENTS as u64
    );
    assert!(queue.next_batch().is_none());
}

#[test]
fn a_full_outbox_drops_the_oldest_event() {
    let mut queue = Queue::default();
    for at in 0..QUEUE_CAPACITY {
        assert!(queue.push(login_failure(at as u64)));
    }
    assert!(!queue.push(login_failure(QUEUE_CAPACITY as u64)));
    let first = queue.next_batch().expect("a batch");
    assert_eq!(first.events[0].occurred_at.as_millis(), 1);
    let mut held = first.events.len();
    while let Some(batch) = queue.next_batch() {
        held += batch.events.len();
    }
    assert_eq!(held, QUEUE_CAPACITY);
}

#[test]
fn retries_back_off_and_honour_the_engine_within_bounds() {
    assert_eq!(retry_delay(1, None), Duration::from_secs(2));
    assert_eq!(retry_delay(3, None), Duration::from_secs(8));
    assert_eq!(retry_delay(30, None), MAX_RETRY);
    assert_eq!(
        retry_delay(1, Some(Duration::from_secs(7))),
        Duration::from_secs(7)
    );
    assert_eq!(retry_delay(1, Some(Duration::ZERO)), Duration::from_secs(1));
    assert_eq!(retry_delay(1, Some(Duration::from_secs(3_600))), MAX_RETRY);
}

struct Fake {
    replies: std::collections::VecDeque<AuditDelivery>,
    sends: u32,
    pauses: Vec<Duration>,
}

impl Fake {
    fn replying(replies: &[AuditDelivery]) -> Self {
        Self {
            replies: replies.iter().copied().collect(),
            sends: 0,
            pauses: Vec::new(),
        }
    }
}

impl Sink for Fake {
    fn send(
        &mut self,
        _batch: &ClientAuditEventBatch,
    ) -> impl std::future::Future<Output = AuditDelivery> + Send {
        self.sends += 1;
        let reply = if self.replies.len() > 1 {
            self.replies.pop_front()
        } else {
            self.replies.front().copied()
        };
        std::future::ready(reply.unwrap_or(AuditDelivery::Refused))
    }

    fn pause(&mut self, delay: Duration) -> impl std::future::Future<Output = ()> + Send {
        self.pauses.push(delay);
        std::future::ready(())
    }
}

#[tokio::test]
async fn a_rate_limited_batch_waits_as_asked_and_is_sent_again() {
    let mut sink = Fake::replying(&[
        AuditDelivery::Retry(Some(Duration::from_secs(4))),
        AuditDelivery::Delivered,
    ]);
    assert_eq!(deliver(&one_event(), &mut sink).await, Sent::Delivered);
    assert_eq!(sink.sends, 2);
    assert_eq!(sink.pauses, vec![Duration::from_secs(4)]);
}

#[tokio::test]
async fn a_refused_batch_is_dropped_without_retrying() {
    let mut sink = Fake::replying(&[AuditDelivery::Refused]);
    assert_eq!(deliver(&one_event(), &mut sink).await, Sent::Refused);
    assert_eq!(sink.sends, 1);
    assert!(sink.pauses.is_empty());
}

#[tokio::test]
async fn an_unreachable_engine_is_tried_a_bounded_number_of_times() {
    let mut sink = Fake::replying(&[AuditDelivery::Retry(None)]);
    assert_eq!(deliver(&one_event(), &mut sink).await, Sent::GaveUp);
    assert_eq!(sink.sends, MAX_ATTEMPTS);
    assert_eq!(
        sink.pauses,
        vec![
            Duration::from_secs(2),
            Duration::from_secs(4),
            Duration::from_secs(8),
            Duration::from_secs(16)
        ]
    );
}

#[derive(Clone)]
struct Gated {
    started: std::sync::Arc<tokio::sync::Notify>,
    gate: std::sync::Arc<tokio::sync::Notify>,
    delivered: std::sync::Arc<std::sync::atomic::AtomicUsize>,
}

impl Gated {
    fn new() -> Self {
        Self {
            started: std::sync::Arc::default(),
            gate: std::sync::Arc::default(),
            delivered: std::sync::Arc::default(),
        }
    }

    fn delivered(&self) -> usize {
        self.delivered.load(std::sync::atomic::Ordering::SeqCst)
    }
}

impl Sink for Gated {
    fn send(
        &mut self,
        batch: &ClientAuditEventBatch,
    ) -> impl std::future::Future<Output = AuditDelivery> + Send {
        let events = batch.events.len();
        let started = std::sync::Arc::clone(&self.started);
        let gate = std::sync::Arc::clone(&self.gate);
        let delivered = std::sync::Arc::clone(&self.delivered);
        async move {
            started.notify_one();
            gate.notified().await;
            delivered.fetch_add(events, std::sync::atomic::Ordering::SeqCst);
            AuditDelivery::Delivered
        }
    }

    fn pause(&mut self, _delay: Duration) -> impl std::future::Future<Output = ()> + Send {
        std::future::ready(())
    }
}

#[tokio::test]
async fn flush_waits_for_a_batch_the_background_task_is_still_sending() {
    let outbox = std::sync::Arc::new(Outbox::default());
    let background = Gated::new();
    let runner = {
        let outbox = std::sync::Arc::clone(&outbox);
        let mut sink = background.clone();
        tokio::spawn(async move { outbox.run(&mut sink).await })
    };
    outbox.push(event(ClientAuditKind::Logout, Some("signed_out"), 1));
    background.started.notified().await;
    assert_eq!(outbox.snapshot(), (0, 1));

    let gate = std::sync::Arc::clone(&background.gate);
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(50)).await;
        gate.notify_one();
    });
    let mut idle = Fake::replying(&[AuditDelivery::Delivered]);
    let drained = tokio::time::timeout(Duration::from_secs(5), outbox.drain(&mut idle)).await;
    assert!(drained.is_ok(), "flush returned only at its limit");
    assert_eq!(
        background.delivered(),
        1,
        "flush returned before the batch was sent"
    );
    assert_eq!(outbox.snapshot(), (0, 0));
    assert_eq!(idle.sends, 0);
    runner.abort();
}

#[tokio::test]
async fn flush_sends_what_is_queued_and_returns_when_nothing_is_left() {
    let outbox = Outbox::default();
    outbox.push(login_failure(1));
    outbox.push(login_failure(2));
    let mut sink = Fake::replying(&[AuditDelivery::Delivered]);
    tokio::time::timeout(Duration::from_secs(5), outbox.drain(&mut sink))
        .await
        .expect("an idle outbox drains at once");
    assert_eq!(sink.sends, 1);
    assert_eq!(outbox.snapshot(), (0, 0));
}

#[tokio::test]
async fn a_flush_cut_off_at_its_limit_leaves_nothing_counted_in_flight() {
    let outbox = Outbox::default();
    outbox.push(login_failure(1));
    let mut stuck = Gated::new();
    let cut = tokio::time::timeout(Duration::from_millis(50), outbox.drain(&mut stuck)).await;
    assert!(cut.is_err());
    assert_eq!(outbox.snapshot(), (0, 0));
}
