use std::sync::Arc;

use async_trait::async_trait;
use uuid::Uuid;

use crate::admin::{AdminClient, ToolApprovalAuditEvent};
use crate::auth_context::{AuthContext, AuthMethod};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AuditedOutcome {
    CoveredBySession,
    AllowedOnce,
    AllowedForSession,
    Denied,
    TimedOut,
    Abandoned,
    Unavailable,
}

impl AuditedOutcome {
    #[must_use]
    pub const fn action(self) -> &'static str {
        match self {
            Self::CoveredBySession => "gateway.tool_approval.covered_by_session",
            Self::AllowedOnce => "gateway.tool_approval.allowed_once",
            Self::AllowedForSession => "gateway.tool_approval.allowed_for_session",
            Self::Denied => "gateway.tool_approval.denied",
            Self::TimedOut => "gateway.tool_approval.timed_out",
            Self::Abandoned => "gateway.tool_approval.abandoned",
            Self::Unavailable => "gateway.tool_approval.unavailable",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuditEntry {
    pub approval_id: Uuid,
    pub outcome: AuditedOutcome,
    pub tool_name: String,
    pub server_name: String,
}

#[async_trait]
pub trait ApprovalAuditSink: Send + Sync {
    async fn record(&self, entry: AuditEntry) -> bool;
}

pub struct AdminApprovalAudit {
    admin: Arc<dyn AdminClient>,
    authed: AuthContext,
    request_id: Uuid,
    session_id: Option<Uuid>,
}

impl AdminApprovalAudit {
    #[must_use]
    pub fn new(
        admin: Arc<dyn AdminClient>,
        authed: AuthContext,
        request_id: Uuid,
        session_id: Option<Uuid>,
    ) -> Self {
        Self {
            admin,
            authed,
            request_id,
            session_id,
        }
    }
}

#[must_use]
pub const fn auth_method_label(method: AuthMethod) -> &'static str {
    match method {
        AuthMethod::Oidc => "oidc",
        AuthMethod::IntegrationKey => "integration_key",
        AuthMethod::Service => "service",
        AuthMethod::ConsoleAssertion => "console_assertion",
    }
}

#[must_use]
pub fn audit_event(
    authed: &AuthContext,
    request_id: Uuid,
    session_id: Option<Uuid>,
    entry: AuditEntry,
) -> ToolApprovalAuditEvent {
    ToolApprovalAuditEvent {
        approval_id: entry.approval_id,
        request_id,
        action: entry.outcome.action(),
        user_id: authed.user(),
        session_id,
        tool_name: entry.tool_name,
        server_name: entry.server_name,
        auth_method: auth_method_label(authed.auth_method()),
        integration_key_id: authed.integration_key_id(),
        occurred_at: crate::clock::now(),
    }
}

#[async_trait]
impl ApprovalAuditSink for AdminApprovalAudit {
    async fn record(&self, entry: AuditEntry) -> bool {
        let event = audit_event(&self.authed, self.request_id, self.session_id, entry);
        match self.admin.post_tool_approval_audit(event).await {
            Ok(()) => true,
            Err(error) => {
                tracing::warn!(
                    event = "tool_approval_audit",
                    error = %error,
                    "a tool approval decision could not be audited"
                );
                false
            }
        }
    }
}
