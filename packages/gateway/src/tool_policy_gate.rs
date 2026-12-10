use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use async_trait::async_trait;
use ellmgate_engine_config::tool_argument_key::RuleTarget;
use tracing::warn;
use uuid::Uuid;

use crate::admin::AdminClient;
use crate::auth_context::AuthContext;
use crate::error::{ForbiddenReason, GatewayError};
use crate::managed_tool_policy::PolicyGate;
use crate::persona_tool_rules::rule_target;
use crate::tool_approval::audit::{
    AdminApprovalAudit, ApprovalAuditSink, AuditEntry, AuditedOutcome, PolicyBlockDetail,
};
use crate::tool_policy::{
    CallerToolPolicy, GatewayTool, GatewayToolKind, PolicyAction, ToolDecision, ToolEffect,
    ToolPolicyRefusal,
};
use crate::web::WebError;
use crate::web::fetch::HopGuard;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct GatedCall {
    pub gate: PolicyGate,
    pub rule_key: String,
}

pub(crate) struct DeniedCall<'a> {
    pub tool: &'a GatewayTool<'a>,
    pub server_name: &'a str,
    pub decision: &'a ToolDecision,
}

fn denied_class(decision: &ToolDecision) -> String {
    crate::tool_policy::contract_refusal_class(
        decision
            .refusal_class
            .as_deref()
            .unwrap_or(crate::tool_policy::TOOL_CLASS),
    )
    .to_string()
}

async fn record_policy_denied(
    audit: Option<&dyn ApprovalAuditSink>,
    tool_name: &str,
    server_name: &str,
    refusal_class: String,
) {
    if let Some(audit) = audit {
        audit
            .record(AuditEntry {
                approval_id: Uuid::new_v4(),
                outcome: AuditedOutcome::PolicyDenied,
                tool_name: tool_name.to_string(),
                server_name: server_name.to_string(),
                policy: Some(PolicyBlockDetail {
                    refusal_class,
                    repeated: None,
                }),
            })
            .await;
    }
}

pub(crate) async fn audit_denied(audit: Option<&dyn ApprovalAuditSink>, denied: &DeniedCall<'_>) {
    let refusal_class = denied_class(denied.decision);
    warn!(
        tool = %denied.tool.name,
        refusal_class = %refusal_class,
        source = denied.decision.source.name(),
        action = denied.decision.action.name(),
        "tool call refused by the organisation's Tool Access policy"
    );
    record_policy_denied(audit, denied.tool.name, denied.server_name, refusal_class).await;
}

#[must_use]
pub(crate) fn web_access_refusal(tool_name: &str, server_name: &str) -> ToolPolicyRefusal {
    ToolPolicyRefusal {
        tool_name: tool_name.to_string(),
        server_name: server_name.to_string(),
        refusal_class: crate::tool_policy::NETWORK_OUTBOUND.to_string(),
        on_block: None,
    }
}

pub(crate) struct WebAccessCall<'a> {
    pub tool_name: &'a str,
    pub server_name: &'a str,
    pub audit: Option<&'a dyn ApprovalAuditSink>,
}

pub(crate) async fn web_access_block(error: WebError, call: &WebAccessCall<'_>) -> anyhow::Error {
    if error.code() != crate::web::error::WEB_ACCESS_DENIED {
        return anyhow::Error::new(error);
    }
    let refusal = web_access_refusal(call.tool_name, call.server_name);
    warn!(
        tool = %call.tool_name,
        refusal_class = %refusal.refusal_class,
        "tool call refused by the organisation's web access policy"
    );
    record_policy_denied(
        call.audit,
        call.tool_name,
        call.server_name,
        refusal.refusal_class.clone(),
    )
    .await;
    anyhow::Error::new(error).context(refusal)
}

#[must_use]
pub(crate) fn refusal_of(
    tool: &GatewayTool<'_>,
    server_name: &str,
    decision: &ToolDecision,
) -> ToolPolicyRefusal {
    ToolPolicyRefusal {
        tool_name: tool.name.to_string(),
        server_name: server_name.to_string(),
        refusal_class: denied_class(decision),
        on_block: decision.on_block,
    }
}

#[must_use]
pub(crate) fn gate_of(decision: &ToolDecision) -> Option<GatedCall> {
    let gate = match decision.action {
        PolicyAction::Allow => PolicyGate::Proceed,
        PolicyAction::Ask => PolicyGate::Ask {
            session_approval: decision.allow_for_session,
        },
        PolicyAction::AskEveryTime => PolicyGate::Ask {
            session_approval: false,
        },
        PolicyAction::Deny => return None,
    };
    Some(GatedCall {
        gate,
        rule_key: decision.rule_key.clone(),
    })
}

pub(crate) async fn gate_call(
    policy: &CallerToolPolicy,
    tool: &GatewayTool<'_>,
    server_name: &str,
    arguments: &str,
    audit: Option<&dyn ApprovalAuditSink>,
) -> anyhow::Result<GatedCall> {
    let decision = policy.decide(tool, &rule_target(tool.name, arguments));
    if let Some(gated) = gate_of(&decision) {
        return Ok(gated);
    }
    audit_denied(
        audit,
        &DeniedCall {
            tool,
            server_name,
            decision: &decision,
        },
    )
    .await;
    Err(anyhow::Error::new(refusal_of(tool, server_name, &decision)))
}

pub(crate) fn request_id() -> Uuid {
    crate::request_correlation::current_request_id()
        .and_then(|raw| Uuid::parse_str(&raw).ok())
        .unwrap_or_else(Uuid::now_v7)
}

#[derive(Debug, Clone)]
pub(crate) struct DirectCall {
    pub policy: CallerToolPolicy,
    pub rule_key: String,
}

pub(crate) async fn authorise_direct_call(
    admin: &Arc<dyn AdminClient>,
    authed: &AuthContext,
    tool: &GatewayTool<'_>,
    server_name: &str,
    arguments: &str,
) -> Result<DirectCall, GatewayError> {
    let policy = admin.fetch_tool_policy(authed).await.map_err(|error| {
        warn!(
            tool = %tool.name,
            error = %error,
            "tool call refused: the organisation's tool policy could not be loaded"
        );
        GatewayError::AdminConsoleUnavailable
    })?;
    let policy = CallerToolPolicy::new(policy);
    let decision = policy.decide(tool, &rule_target(tool.name, arguments));
    let accepted = DirectCall {
        rule_key: decision.rule_key.clone(),
        policy: policy.clone(),
    };
    match decision.action {
        PolicyAction::Allow => Ok(accepted),
        PolicyAction::Ask | PolicyAction::AskEveryTime
            if crate::routes::mcp::persona_call::caller_asks_itself(authed) =>
        {
            Ok(accepted)
        }
        PolicyAction::Ask | PolicyAction::AskEveryTime => {
            warn!(
                tool = %tool.name,
                "tool call refused: the organisation's policy asks and this caller cannot be asked"
            );
            Err(GatewayError::Refused(
                crate::tool_approval::APPROVAL_REQUIRED,
            ))
        }
        PolicyAction::Deny => {
            let audit = AdminApprovalAudit::new(admin.clone(), authed.clone(), request_id(), None);
            audit_denied(
                Some(&audit),
                &DeniedCall {
                    tool,
                    server_name,
                    decision: &decision,
                },
            )
            .await;
            Err(GatewayError::Forbidden(ForbiddenReason::ToolPolicyBlocked))
        }
    }
}

const FETCH_HOP: GatewayTool<'static> = GatewayTool {
    name: crate::agent_tools::WEB_FETCH_TOOL,
    kind: GatewayToolKind::WebFetch,
    effect: ToolEffect::Unknown,
};

pub(crate) struct PolicyHops<'a> {
    policy: &'a CallerToolPolicy,
    start_rule_key: String,
    server_name: &'a str,
    audit: Option<&'a dyn ApprovalAuditSink>,
    refusal: Mutex<Option<ToolPolicyRefusal>>,
}

impl<'a> PolicyHops<'a> {
    #[must_use]
    pub(crate) fn new(
        policy: &'a CallerToolPolicy,
        start_rule_key: String,
        server_name: &'a str,
        audit: Option<&'a dyn ApprovalAuditSink>,
    ) -> Self {
        Self {
            policy,
            start_rule_key,
            server_name,
            audit,
            refusal: Mutex::new(None),
        }
    }

    #[must_use]
    pub(crate) fn refusal(&self) -> Option<ToolPolicyRefusal> {
        self.refusal
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    fn keep(&self, refusal: ToolPolicyRefusal) {
        *self.refusal.lock().unwrap_or_else(PoisonError::into_inner) = Some(refusal);
    }
}

#[async_trait]
impl HopGuard for PolicyHops<'_> {
    async fn check(&self, url: &reqwest::Url) -> Result<(), WebError> {
        let decision = self
            .policy
            .decide(&FETCH_HOP, &RuleTarget::Text(url.as_str().to_string()));
        match decision.action {
            PolicyAction::Allow => Ok(()),
            PolicyAction::Ask | PolicyAction::AskEveryTime
                if decision.rule_key == self.start_rule_key =>
            {
                Ok(())
            }
            PolicyAction::Ask | PolicyAction::AskEveryTime => {
                warn!(
                    "web fetch redirect refused: the organisation's policy asks about the next address and nobody approved it"
                );
                Err(WebError::refused(crate::tool_approval::APPROVAL_REQUIRED))
            }
            PolicyAction::Deny => {
                audit_denied(
                    self.audit,
                    &DeniedCall {
                        tool: &FETCH_HOP,
                        server_name: self.server_name,
                        decision: &decision,
                    },
                )
                .await;
                self.keep(refusal_of(&FETCH_HOP, self.server_name, &decision));
                Err(WebError::tool_policy_blocked())
            }
        }
    }
}

pub(crate) struct ContentFetchGuard<'a> {
    policy: &'a CallerToolPolicy,
    server_name: &'a str,
    audit: Option<&'a dyn ApprovalAuditSink>,
    audited: &'a AtomicBool,
}

impl<'a> ContentFetchGuard<'a> {
    #[must_use]
    pub(crate) fn new(
        policy: &'a CallerToolPolicy,
        server_name: &'a str,
        audit: Option<&'a dyn ApprovalAuditSink>,
        audited: &'a AtomicBool,
    ) -> Self {
        Self {
            policy,
            server_name,
            audit,
            audited,
        }
    }
}

#[async_trait]
impl HopGuard for ContentFetchGuard<'_> {
    async fn check(&self, url: &reqwest::Url) -> Result<(), WebError> {
        let decision = self
            .policy
            .decide(&FETCH_HOP, &RuleTarget::Text(url.as_str().to_string()));
        match decision.action {
            PolicyAction::Allow => Ok(()),
            PolicyAction::Ask | PolicyAction::AskEveryTime => {
                Err(WebError::refused(crate::tool_approval::APPROVAL_REQUIRED))
            }
            PolicyAction::Deny => {
                if !self.audited.swap(true, Ordering::SeqCst) {
                    audit_denied(
                        self.audit,
                        &DeniedCall {
                            tool: &FETCH_HOP,
                            server_name: self.server_name,
                            decision: &decision,
                        },
                    )
                    .await;
                }
                Err(WebError::tool_policy_blocked())
            }
        }
    }
}

#[cfg(test)]
#[path = "tool_policy_gate_tests.rs"]
mod tests;
