use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use async_trait::async_trait;
use ellmgate_gateway_api::approvals::{ToolApprovalDecisionKind, ToolApprovalOutcome};
use ellmgate_gateway_api::turn_events::TurnEvent;
use uuid::Uuid;

use super::{
    Answer, ApprovalAsk, ApprovalChannel, ApprovalScope, TurnApprovals, arguments_summary,
};
use crate::ids::{TenantId, UserId};
use crate::tool_approval::audit::{ApprovalAuditSink, AuditEntry, AuditedOutcome};
use crate::tool_approval::store::ApprovalStore;
use crate::tool_approval::store::memory::MemoryApprovalStore;

#[derive(Default)]
struct Recording {
    events: Mutex<Vec<TurnEvent>>,
    closed: AtomicBool,
}

#[async_trait]
impl ApprovalChannel for Recording {
    async fn emit(&self, event: TurnEvent) {
        if let Ok(mut guard) = self.events.lock() {
            guard.push(event);
        }
    }

    fn closed(&self) -> bool {
        self.closed.load(Ordering::SeqCst)
    }
}

impl Recording {
    fn events(&self) -> Vec<TurnEvent> {
        self.events.lock().map(|g| g.clone()).unwrap_or_default()
    }

    fn requested_id(&self) -> Option<Uuid> {
        self.events().iter().find_map(|event| match event {
            TurnEvent::ApprovalRequested(requested) => Uuid::parse_str(&requested.id).ok(),
            _ => None,
        })
    }
}

#[derive(Default)]
struct Audit {
    entries: Mutex<Vec<AuditEntry>>,
    failing: AtomicBool,
}

#[async_trait]
impl ApprovalAuditSink for Audit {
    async fn record(&self, entry: AuditEntry) -> bool {
        if self.failing.load(Ordering::SeqCst) {
            return false;
        }
        if let Ok(mut guard) = self.entries.lock() {
            guard.push(entry);
        }
        true
    }
}

impl Audit {
    fn outcomes(&self) -> Vec<AuditedOutcome> {
        self.entries
            .lock()
            .map(|g| g.iter().map(|entry| entry.outcome).collect())
            .unwrap_or_default()
    }
}

struct Turn {
    store: Arc<MemoryApprovalStore>,
    audit: Arc<Audit>,
    approvals: TurnApprovals,
}

fn scope(session: Uuid, fingerprint: &str) -> ApprovalScope {
    ApprovalScope {
        tenant: TenantId::new(Uuid::from_u128(1)),
        user: UserId::new(Uuid::from_u128(2)),
        session_id: session,
        policy_fingerprint: fingerprint.to_string(),
    }
}

fn turn_with(store: Arc<MemoryApprovalStore>, scope: ApprovalScope) -> Turn {
    let audit = Arc::new(Audit::default());
    let approvals =
        TurnApprovals::new(store.clone(), audit.clone(), scope, Duration::from_secs(10))
            .polling_every(Duration::from_millis(5));
    Turn {
        store,
        audit,
        approvals,
    }
}

fn turn() -> Turn {
    turn_with(
        Arc::new(MemoryApprovalStore::default()),
        scope(Uuid::from_u128(3), "policy-a"),
    )
}

fn ask(session_approval: bool) -> ApprovalAsk<'static> {
    ApprovalAsk {
        wire_name: "lookup_find",
        server_name: "lookup",
        arguments: r#"{"q": "needle"}"#,
        session_approval,
        decided_by: "id:rule-1",
    }
}

async fn answer_when_asked(
    store: Arc<MemoryApprovalStore>,
    channel: Arc<Recording>,
    decision: ToolApprovalDecisionKind,
) {
    loop {
        if let Some(id) = channel.requested_id() {
            let _ = store
                .record_decision(id, decision, Duration::from_secs(60))
                .await;
            return;
        }
        tokio::time::sleep(Duration::from_millis(1)).await;
    }
}

async fn asked_and_answered(
    turn: &Turn,
    session_approval: bool,
    decision: ToolApprovalDecisionKind,
) -> (Answer, Arc<Recording>) {
    let channel = Arc::new(Recording::default());
    let answering = tokio::spawn(answer_when_asked(
        turn.store.clone(),
        channel.clone(),
        decision,
    ));
    let answer = turn
        .approvals
        .ask(ask(session_approval), channel.as_ref())
        .await;
    let _ = answering.await;
    (answer, channel)
}

fn resolved_outcome(channel: &Recording) -> Option<ToolApprovalOutcome> {
    channel.events().iter().find_map(|event| match event {
        TurnEvent::ApprovalResolved(resolved) => Some(resolved.outcome),
        _ => None,
    })
}

#[tokio::test]
async fn approve_once_runs_the_call_and_reports_the_request_and_the_resolution() {
    let turn = turn();
    let (answer, channel) =
        asked_and_answered(&turn, true, ToolApprovalDecisionKind::AllowOnce).await;
    assert_eq!(answer, Answer::AllowedOnce);
    assert!(answer.allows());
    let events = channel.events();
    let Some(TurnEvent::ApprovalRequested(requested)) = events.first() else {
        panic!("the request comes first: {events:?}");
    };
    assert_eq!(requested.tool_name, "lookup_find");
    assert_eq!(requested.server_name, "lookup");
    assert_eq!(requested.arguments_summary, r#"{"q":"needle"}"#);
    assert!(requested.session_approval);
    assert!(requested.expires_at > crate::clock::now());
    assert_eq!(
        resolved_outcome(&channel),
        Some(ToolApprovalOutcome::AllowedOnce)
    );
    assert_eq!(turn.audit.outcomes(), vec![AuditedOutcome::AllowedOnce]);
    assert!(
        turn.store.pending_ids().is_empty(),
        "the pending approval is closed"
    );
    assert!(turn.store.remembered().is_empty(), "once is not remembered");
}

#[tokio::test]
async fn deny_refuses_the_call_and_is_audited() {
    let turn = turn();
    let (answer, channel) = asked_and_answered(&turn, false, ToolApprovalDecisionKind::Deny).await;
    assert_eq!(answer, Answer::Denied);
    assert!(!answer.allows());
    assert_eq!(
        resolved_outcome(&channel),
        Some(ToolApprovalOutcome::Denied)
    );
    assert_eq!(turn.audit.outcomes(), vec![AuditedOutcome::Denied]);
}

#[tokio::test]
async fn a_session_approval_covers_the_same_call_in_that_session_only() {
    let store = Arc::new(MemoryApprovalStore::default());
    let session = Uuid::from_u128(3);
    let first = turn_with(store.clone(), scope(session, "policy-a"));
    let (answer, _) = asked_and_answered(&first, true, ToolApprovalDecisionKind::AllowAlways).await;
    assert_eq!(answer, Answer::AllowedForSession);

    let later = turn_with(store.clone(), scope(session, "policy-a"));
    let channel = Recording::default();
    assert_eq!(
        later.approvals.ask(ask(true), &channel).await,
        Answer::CoveredBySession
    );
    assert!(channel.events().is_empty(), "a covered call asks nothing");
    assert_eq!(
        later.audit.outcomes(),
        vec![AuditedOutcome::CoveredBySession],
        "every call made under a session approval is audited"
    );

    let other_session = turn_with(store.clone(), scope(Uuid::from_u128(4), "policy-a"));
    let (answer, channel) =
        asked_and_answered(&other_session, true, ToolApprovalDecisionKind::AllowOnce).await;
    assert_eq!(answer, Answer::AllowedOnce, "a new session asks again");
    assert!(channel.requested_id().is_some());
}

#[tokio::test]
async fn a_policy_change_revokes_the_session_approval() {
    let store = Arc::new(MemoryApprovalStore::default());
    let session = Uuid::from_u128(3);
    let before = turn_with(store.clone(), scope(session, "policy-a"));
    let _ = asked_and_answered(&before, true, ToolApprovalDecisionKind::AllowAlways).await;
    let after = turn_with(store.clone(), scope(session, "policy-b"));
    let (answer, channel) = asked_and_answered(&after, true, ToolApprovalDecisionKind::Deny).await;
    assert_eq!(answer, Answer::Denied);
    assert!(channel.requested_id().is_some());
}

#[tokio::test]
async fn a_session_approval_is_scoped_to_the_rule_that_decided_the_ask() {
    let turn = turn();
    let arguments = r#"{"q":"needle"}"#;
    assert_ne!(
        turn.approvals
            .session_key("lookup", "lookup_find", arguments, "id:rule-1"),
        turn.approvals
            .session_key("lookup", "lookup_find", arguments, "id:rule-2")
    );
}

#[tokio::test]
async fn a_session_approval_covers_only_the_same_arguments_on_the_same_server() {
    let turn = turn();
    let key = |server: &str, arguments: &str| {
        turn.approvals
            .session_key(server, "lookup_find", arguments, "id:rule-1")
    };
    assert_ne!(
        key("lookup", r#"{"q":"needle"}"#),
        key("lookup", r#"{"q":"other"}"#)
    );
    assert_eq!(
        key("lookup", r#"{"q":"needle","n":1}"#),
        key("lookup", r#"{ "n" : 1, "q" : "needle" }"#)
    );
    assert_ne!(
        key("lookup", r#"{"argv":["ls"]}"#),
        key("lookup", r#"{"argv":["rm","-rf","~"]}"#),
        "array contents are part of the key"
    );
    assert_ne!(
        key("lookup", r#"{"query":{"select":"a"}}"#),
        key("lookup", r#"{"query":{"delete":"a"}}"#),
        "object contents are part of the key"
    );
    assert_ne!(
        key("lookup", r#"{"a":"x;b=y"}"#),
        key("lookup", r#"{"a":"x","b":"y"}"#)
    );
    assert_ne!(
        key("lookup", r#"{"q":"needle"}"#),
        key("other", r#"{"q":"needle"}"#)
    );
}

#[tokio::test]
async fn a_truncated_summary_never_offers_a_session_approval() {
    let turn = turn();
    let channel = Arc::new(Recording::default());
    let long = format!(
        r#"{{"q":"{}","then":"delete everything"}}"#,
        "a".repeat(3000)
    );
    let answering = tokio::spawn(answer_when_asked(
        turn.store.clone(),
        channel.clone(),
        ToolApprovalDecisionKind::AllowAlways,
    ));
    let answer = turn
        .approvals
        .ask(
            ApprovalAsk {
                wire_name: "lookup_find",
                server_name: "lookup",
                arguments: &long,
                session_approval: true,
                decided_by: "id:rule-1",
            },
            channel.as_ref(),
        )
        .await;
    let _ = answering.await;
    let offered = channel.events().iter().find_map(|event| match event {
        TurnEvent::ApprovalRequested(requested) => Some(requested.session_approval),
        _ => None,
    });
    assert_eq!(offered, Some(false));
    assert_eq!(answer, Answer::AllowedOnce);
    assert!(turn.store.remembered().is_empty());
}

#[tokio::test]
async fn a_decision_recorded_after_the_approval_closed_is_refused() {
    let turn = turn();
    let (_, channel) = asked_and_answered(&turn, true, ToolApprovalDecisionKind::AllowOnce).await;
    let id = channel.requested_id().unwrap_or_else(|| panic!("asked"));
    assert_eq!(
        turn.store
            .record_decision(
                id,
                ToolApprovalDecisionKind::AllowOnce,
                Duration::from_secs(5)
            )
            .await,
        crate::tool_approval::store::Recorded::NotPending
    );
}

#[tokio::test]
async fn allow_always_without_a_session_offer_counts_once() {
    let turn = turn();
    let (answer, _) = asked_and_answered(&turn, false, ToolApprovalDecisionKind::AllowAlways).await;
    assert_eq!(answer, Answer::AllowedOnce);
    assert!(turn.store.remembered().is_empty());
}

#[tokio::test(start_paused = true)]
async fn an_unanswered_approval_times_out_as_a_deny() {
    let turn = turn();
    let channel = Recording::default();
    let answer = turn.approvals.ask(ask(true), &channel).await;
    assert_eq!(answer, Answer::TimedOut);
    assert!(!answer.allows());
    assert_eq!(
        resolved_outcome(&channel),
        Some(ToolApprovalOutcome::TimedOut)
    );
    assert_eq!(turn.audit.outcomes(), vec![AuditedOutcome::TimedOut]);
    assert!(turn.store.pending_ids().is_empty());
}

#[tokio::test]
async fn a_closed_stream_abandons_the_approval_as_a_deny() {
    let turn = turn();
    let channel = Recording::default();
    channel.closed.store(true, Ordering::SeqCst);
    let answer = turn.approvals.ask(ask(true), &channel).await;
    assert_eq!(answer, Answer::Abandoned);
    assert!(!answer.allows());
    assert_eq!(resolved_outcome(&channel), None);
    assert_eq!(turn.audit.outcomes(), vec![AuditedOutcome::Abandoned]);
    assert!(turn.store.pending_ids().is_empty());
}

#[tokio::test]
async fn an_unreachable_store_refuses_the_call_without_asking() {
    let turn = turn_with(
        Arc::new(MemoryApprovalStore::unavailable()),
        scope(Uuid::from_u128(3), "policy-a"),
    );
    let channel = Recording::default();
    let answer = turn.approvals.ask(ask(true), &channel).await;
    assert_eq!(answer, Answer::Unavailable);
    assert!(!answer.allows());
    assert!(channel.events().is_empty());
    assert_eq!(turn.audit.outcomes(), vec![AuditedOutcome::Unavailable]);
}

#[tokio::test]
async fn an_approval_that_cannot_be_audited_refuses_the_call() {
    let turn = turn();
    turn.audit.failing.store(true, Ordering::SeqCst);
    let (answer, channel) =
        asked_and_answered(&turn, true, ToolApprovalDecisionKind::AllowOnce).await;
    assert_eq!(answer, Answer::Unaudited);
    assert!(!answer.allows());
    assert_eq!(
        resolved_outcome(&channel),
        Some(ToolApprovalOutcome::Denied),
        "the person sees the call refused"
    );
}

#[tokio::test]
async fn a_session_approval_that_cannot_be_audited_is_refused_and_not_remembered() {
    let turn = turn();
    turn.audit.failing.store(true, Ordering::SeqCst);
    let (answer, _) = asked_and_answered(&turn, true, ToolApprovalDecisionKind::AllowAlways).await;
    assert_eq!(answer, Answer::Unaudited);
    assert!(turn.store.remembered().is_empty());
}

#[tokio::test]
async fn a_call_covered_by_a_session_approval_that_cannot_be_audited_is_refused() {
    let store = Arc::new(MemoryApprovalStore::default());
    let session = Uuid::from_u128(3);
    let first = turn_with(store.clone(), scope(session, "policy-a"));
    let (answer, _) = asked_and_answered(&first, true, ToolApprovalDecisionKind::AllowAlways).await;
    assert_eq!(answer, Answer::AllowedForSession);
    let later = turn_with(store.clone(), scope(session, "policy-a"));
    later.audit.failing.store(true, Ordering::SeqCst);
    let channel = Recording::default();
    let answer = later.approvals.ask(ask(true), &channel).await;
    assert_eq!(answer, Answer::Unaudited);
    assert!(!answer.allows());
    assert!(channel.events().is_empty());
}

#[tokio::test]
async fn a_refusal_that_cannot_be_audited_stays_a_refusal() {
    let turn = turn();
    turn.audit.failing.store(true, Ordering::SeqCst);
    let (answer, channel) = asked_and_answered(&turn, false, ToolApprovalDecisionKind::Deny).await;
    assert_eq!(answer, Answer::Denied);
    assert_eq!(
        resolved_outcome(&channel),
        Some(ToolApprovalOutcome::Denied)
    );
}

#[test]
fn every_audited_outcome_has_its_own_action() {
    assert_eq!(
        AuditedOutcome::CoveredBySession.action(),
        "gateway.tool_approval.covered_by_session"
    );
    assert_eq!(
        AuditedOutcome::AllowedOnce.action(),
        "gateway.tool_approval.allowed_once"
    );
}

#[test]
fn the_arguments_summary_is_compact_bounded_and_says_when_it_is_cut() {
    let short = arguments_summary(r#"{ "q" : "x" }"#);
    assert_eq!(short.text, r#"{"q":"x"}"#);
    assert!(!short.truncated);
    assert_eq!(arguments_summary("  not json  ").text, "not json");
    let long = format!(r#"{{"q":"{}"}}"#, "a".repeat(5000));
    let summary = arguments_summary(&long);
    assert!(summary.truncated);
    assert_eq!(summary.text.chars().count(), 2000);
    assert!(summary.text.ends_with('\u{2026}'));
}
