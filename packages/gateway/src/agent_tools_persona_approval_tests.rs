use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use async_trait::async_trait;
use ellmgate_gateway_api::approvals::{ToolApprovalDecisionKind, ToolApprovalRequested};
use ellmgate_gateway_api::turn_events::TurnEvent;
use uuid::Uuid;

use super::{MANAGED_TOOL_SERVER, PersonaApproval, PersonaCall, REJECTED_MESSAGE};
use crate::admin::{PermissionRule, PersonaPermissions};
use crate::ids::{TenantId, UserId};
use crate::managed_tool_policy::PolicyGate;
use crate::persona_tool_rules::PersonaToolRules;
use crate::tool_approval::audit::{ApprovalAuditSink, AuditEntry, AuditedOutcome};
use crate::tool_approval::gate::{ApprovalChannel, ApprovalScope, TurnApprovals};
use crate::tool_approval::requires_approval;
use crate::tool_approval::store::ApprovalStore;
use crate::tool_approval::store::memory::MemoryApprovalStore;

#[derive(Default)]
struct Recording {
    events: Mutex<Vec<TurnEvent>>,
}

#[async_trait]
impl ApprovalChannel for Recording {
    async fn emit(&self, event: TurnEvent) {
        if let Ok(mut guard) = self.events.lock() {
            guard.push(event);
        }
    }

    fn closed(&self) -> bool {
        false
    }
}

impl Recording {
    fn requested(&self) -> Option<ToolApprovalRequested> {
        self.events.lock().ok().and_then(|events| {
            events.iter().find_map(|event| match event {
                TurnEvent::ApprovalRequested(requested) => Some(requested.clone()),
                _ => None,
            })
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
    fn entries(&self) -> Vec<AuditEntry> {
        self.entries.lock().map(|g| g.clone()).unwrap_or_default()
    }
}

fn rules(entries: Vec<(&str, PermissionRule)>) -> PersonaToolRules {
    let permission: PersonaPermissions = entries
        .into_iter()
        .map(|(key, rule)| (key.to_string(), rule))
        .collect();
    PersonaToolRules::from_permissions(&permission)
}

fn action(value: &str) -> PermissionRule {
    PermissionRule::Action(value.to_string())
}

fn patterns(entries: &[(&str, &str)]) -> PermissionRule {
    PermissionRule::Patterns(
        entries
            .iter()
            .map(|(pattern, action)| ((*pattern).to_string(), (*action).to_string()))
            .collect(),
    )
}

struct Asking {
    store: Arc<MemoryApprovalStore>,
    audit: Arc<Audit>,
    persona: PersonaApproval,
}

fn without_a_prompt(persona: PersonaToolRules) -> Asking {
    let audit = Arc::new(Audit::default());
    Asking {
        store: Arc::new(MemoryApprovalStore::default()),
        audit: audit.clone(),
        persona: PersonaApproval {
            rules: Some(persona),
            approvals: None,
            audit: Some(audit),
        },
    }
}

fn with_a_prompt(persona: PersonaToolRules) -> Asking {
    let store = Arc::new(MemoryApprovalStore::default());
    let audit = Arc::new(Audit::default());
    let approvals = TurnApprovals::new(
        store.clone(),
        audit.clone(),
        ApprovalScope {
            tenant: TenantId::new(Uuid::from_u128(1)),
            user: UserId::new(Uuid::from_u128(2)),
            session_id: Uuid::from_u128(3),
            policy_fingerprint: persona.fingerprint(),
        },
        Duration::from_secs(10),
    )
    .polling_every(Duration::from_millis(5));
    Asking {
        store,
        audit: audit.clone(),
        persona: PersonaApproval {
            rules: Some(persona),
            approvals: Some(Arc::new(approvals)),
            audit: Some(audit),
        },
    }
}

async fn answered(
    asking: &Asking,
    call: PersonaCall<'_>,
    decision: ToolApprovalDecisionKind,
) -> (anyhow::Result<()>, Arc<Recording>) {
    answered_under(asking, call, PolicyGate::Proceed, decision).await
}

async fn answered_under(
    asking: &Asking,
    call: PersonaCall<'_>,
    policy: PolicyGate,
    decision: ToolApprovalDecisionKind,
) -> (anyhow::Result<()>, Arc<Recording>) {
    let channel = Arc::new(Recording::default());
    let answering = tokio::spawn({
        let store = asking.store.clone();
        let channel = channel.clone();
        async move {
            loop {
                if let Some(id) = channel
                    .requested()
                    .and_then(|requested| Uuid::parse_str(&requested.id).ok())
                {
                    let _ = store
                        .record_decision(id, decision, Duration::from_secs(60))
                        .await;
                    return;
                }
                tokio::time::sleep(Duration::from_millis(1)).await;
            }
        }
    });
    let outcome = asking
        .persona
        .authorise_with(call, policy, Some(channel.as_ref() as &dyn ApprovalChannel))
        .await;
    let _ = answering.await;
    (outcome, channel)
}

fn plugin_call(arguments: &str) -> PersonaCall<'_> {
    PersonaCall {
        wire_name: "conformance-plugin_current",
        arguments,
        server_name: "conformance-plugin",
        session_offer: false,
        decided_by: "",
    }
}

#[tokio::test]
async fn a_persona_deny_refuses_a_managed_web_tool_before_it_runs() {
    let asking = without_a_prompt(rules(vec![("webfetch", action("deny"))]));
    let refused = asking
        .persona
        .authorise(
            PersonaCall::managed("webfetch", r#"{"url":"https://example.com"}"#),
            None,
        )
        .await
        .expect_err("denied");
    assert_eq!(
        refused.to_string(),
        "The webfetch tool is denied by this agent's permissions."
    );
}

#[tokio::test]
async fn a_web_fetch_pattern_is_matched_against_the_url_as_on_the_engine() {
    let asking = without_a_prompt(rules(vec![(
        "webfetch",
        patterns(&[("*", "allow"), ("https://evil.example.com/*", "deny")]),
    )]));
    assert!(
        asking
            .persona
            .authorise(
                PersonaCall::managed("webfetch", r#"{"url":"https://docs.example.com/a"}"#),
                None,
            )
            .await
            .is_ok()
    );
    assert!(
        asking
            .persona
            .authorise(
                PersonaCall::managed("webfetch", r#"{"url":"https://evil.example.com/a"}"#),
                None,
            )
            .await
            .is_err()
    );
}

#[tokio::test]
async fn a_persona_deny_refuses_a_plugin_tool_and_the_task_tool() {
    let asking = without_a_prompt(rules(vec![
        ("conformance-plugin_*", action("deny")),
        ("task", patterns(&[("*", "allow"), ("reviewer", "deny")])),
    ]));
    assert!(
        asking
            .persona
            .authorise(plugin_call("{}"), None)
            .await
            .is_err()
    );
    assert!(
        asking
            .persona
            .authorise(
                PersonaCall::managed("task", r#"{"subagent_type":"reviewer"}"#),
                None,
            )
            .await
            .is_err()
    );
    assert!(
        asking
            .persona
            .authorise(
                PersonaCall::managed("task", r#"{"subagent_type":"writer"}"#),
                None,
            )
            .await
            .is_ok()
    );
}

#[tokio::test]
async fn a_caller_that_cannot_be_asked_is_refused_and_the_refusal_is_audited() {
    let asking = without_a_prompt(rules(vec![("conformance-plugin_current", action("ask"))]));
    let refused = asking
        .persona
        .authorise(plugin_call("{}"), None)
        .await
        .expect_err("fails closed");
    assert!(requires_approval(&refused));
    let entries = asking.audit.entries();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].outcome, AuditedOutcome::Unavailable);
    assert_eq!(entries[0].server_name, "conformance-plugin");

    let managed = without_a_prompt(rules(vec![("websearch", action("ask"))]));
    let refused = managed
        .persona
        .authorise(PersonaCall::managed("websearch", r#"{"query":"x"}"#), None)
        .await
        .expect_err("fails closed");
    assert!(requires_approval(&refused));
}

#[tokio::test]
async fn a_managed_tool_asks_the_person_on_the_webui_and_a_deny_refuses_it() {
    let asking = with_a_prompt(rules(vec![("webfetch", action("ask_allow_session"))]));
    let (outcome, channel) = answered(
        &asking,
        PersonaCall::managed("webfetch", r#"{"url":"https://example.com"}"#),
        ToolApprovalDecisionKind::Deny,
    )
    .await;
    assert_eq!(outcome.expect_err("denied").to_string(), REJECTED_MESSAGE);
    let requested = channel.requested().expect("asked");
    assert_eq!(requested.tool_name, "webfetch");
    assert_eq!(requested.server_name, MANAGED_TOOL_SERVER);
    assert!(requested.session_approval);
}

#[tokio::test]
async fn a_plugin_tool_asks_the_person_without_a_session_offer_and_approve_once_runs_it() {
    let asking = with_a_prompt(rules(vec![(
        "conformance-plugin_current",
        action("ask_allow_session"),
    )]));
    let (outcome, channel) = answered(
        &asking,
        plugin_call("{}"),
        ToolApprovalDecisionKind::AllowOnce,
    )
    .await;
    assert!(outcome.is_ok());
    let requested = channel.requested().expect("asked");
    assert_eq!(requested.server_name, "conformance-plugin");
    assert!(
        !requested.session_approval,
        "a plugin tool has no trusted risk, so no session approval is offered"
    );
    assert_eq!(
        asking
            .audit
            .entries()
            .iter()
            .map(|entry| entry.outcome)
            .collect::<Vec<_>>(),
        vec![AuditedOutcome::AllowedOnce]
    );
}

#[tokio::test]
async fn an_approved_call_that_cannot_be_audited_does_not_run() {
    let asking = with_a_prompt(rules(vec![("webfetch", action("ask"))]));
    asking.audit.failing.store(true, Ordering::SeqCst);
    let (outcome, _) = answered(
        &asking,
        PersonaCall::managed("webfetch", r#"{"url":"https://example.com"}"#),
        ToolApprovalDecisionKind::AllowOnce,
    )
    .await;
    assert!(
        outcome
            .expect_err("refused")
            .to_string()
            .contains("could not be recorded in the audit trail")
    );
}

fn fetch_call() -> PersonaCall<'static> {
    PersonaCall::managed("webfetch", r#"{"url":"https://example.com"}"#)
}

#[tokio::test]
async fn a_policy_ask_asks_the_person_on_the_webui_and_approve_once_runs_the_call() {
    let asking = with_a_prompt(PersonaToolRules::default());
    let (outcome, channel) = answered_under(
        &asking,
        fetch_call(),
        PolicyGate::Ask {
            session_approval: false,
        },
        ToolApprovalDecisionKind::AllowOnce,
    )
    .await;
    assert!(outcome.is_ok());
    let requested = channel.requested().expect("asked");
    assert_eq!(requested.tool_name, "webfetch");
    assert_eq!(requested.server_name, MANAGED_TOOL_SERVER);
    assert!(!requested.session_approval);
    assert_eq!(
        asking
            .audit
            .entries()
            .iter()
            .map(|entry| entry.outcome)
            .collect::<Vec<_>>(),
        vec![AuditedOutcome::AllowedOnce]
    );
}

#[tokio::test]
async fn a_policy_ask_the_person_denies_does_not_run() {
    let asking = with_a_prompt(PersonaToolRules::default());
    let (outcome, _) = answered_under(
        &asking,
        fetch_call(),
        PolicyGate::Ask {
            session_approval: true,
        },
        ToolApprovalDecisionKind::Deny,
    )
    .await;
    assert_eq!(outcome.expect_err("denied").to_string(), REJECTED_MESSAGE);
}

#[tokio::test]
async fn a_policy_ask_fails_closed_with_approval_required_where_nobody_can_be_asked() {
    let asking = without_a_prompt(PersonaToolRules::default());
    let refused = asking
        .persona
        .authorise_with(
            fetch_call(),
            PolicyGate::Ask {
                session_approval: false,
            },
            None,
        )
        .await
        .expect_err("fails closed");
    assert!(requires_approval(&refused));
    let persona = without_a_prompt(rules(vec![("webfetch", action("ask"))]));
    let persona_refused = persona
        .persona
        .authorise(fetch_call(), None)
        .await
        .expect_err("fails closed");
    assert_eq!(refused.to_string(), persona_refused.to_string());
    let entries = asking.audit.entries();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].outcome, AuditedOutcome::Unavailable);
}

#[tokio::test]
async fn a_policy_ask_and_a_persona_ask_ask_once_and_offer_the_session_only_when_both_allow_it() {
    for (policy_session, persona_action, offered) in [
        (true, "ask_allow_session", true),
        (false, "ask_allow_session", false),
        (true, "ask", true),
        (true, "ask_every_time", false),
    ] {
        let asking = with_a_prompt(rules(vec![("webfetch", action(persona_action))]));
        let (outcome, channel) = answered_under(
            &asking,
            fetch_call(),
            PolicyGate::Ask {
                session_approval: policy_session,
            },
            ToolApprovalDecisionKind::AllowOnce,
        )
        .await;
        assert!(outcome.is_ok());
        let asked = channel
            .events
            .lock()
            .map(|events| {
                events
                    .iter()
                    .filter(|event| matches!(event, TurnEvent::ApprovalRequested(_)))
                    .count()
            })
            .unwrap_or_default();
        assert_eq!(asked, 1, "{persona_action}");
        assert_eq!(
            channel.requested().expect("asked").session_approval,
            offered,
            "{persona_action}"
        );
    }
}

#[tokio::test]
async fn a_persona_deny_refuses_a_call_the_policy_asks_about_without_asking() {
    let asking = with_a_prompt(rules(vec![("webfetch", action("deny"))]));
    let channel = Recording::default();
    let refused = asking
        .persona
        .authorise_with(
            fetch_call(),
            PolicyGate::Ask {
                session_approval: false,
            },
            Some(&channel as &dyn ApprovalChannel),
        )
        .await
        .expect_err("denied");
    assert_eq!(
        refused.to_string(),
        "The webfetch tool is denied by this agent's permissions."
    );
    assert!(channel.requested().is_none());
}
