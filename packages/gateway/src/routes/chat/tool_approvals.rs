use std::sync::Arc;

use uuid::Uuid;

use crate::admin::AdminClient;
use crate::auth_context::{AuthContext, AuthMethod};
use crate::routes::compat::WireMode;
use crate::tool_approval::audit::{AdminApprovalAudit, ApprovalAuditSink};
use crate::tool_approval::gate::{ApprovalScope, TurnApprovals};
use crate::tool_approval::store::ApprovalStore;

#[must_use]
pub(crate) fn caller_can_ask(authed: &AuthContext, wire_mode: WireMode) -> bool {
    wire_mode == WireMode::Native
        && authed.auth_method() == AuthMethod::Oidc
        && !authed.claims_delegation()
        && !authed.claims_engine_client()
}

pub(crate) struct ApprovalSetup<'a> {
    pub admin: &'a Arc<dyn AdminClient>,
    pub store: Arc<dyn ApprovalStore>,
    pub authed: &'a AuthContext,
    pub wire_mode: WireMode,
    pub session_id: Uuid,
    pub request_id: Uuid,
    pub policy_fingerprint: String,
}

pub(crate) struct TurnApprovalSetup {
    pub approvals: Option<TurnApprovals>,
    pub audit: Arc<dyn ApprovalAuditSink>,
}

#[must_use]
pub(crate) fn turn_approvals(setup: ApprovalSetup<'_>) -> TurnApprovalSetup {
    let can_ask = caller_can_ask(setup.authed, setup.wire_mode);
    let audit: Arc<dyn ApprovalAuditSink> = Arc::new(AdminApprovalAudit::new(
        setup.admin.clone(),
        setup.authed.clone(),
        setup.request_id,
        can_ask.then_some(setup.session_id),
    ));
    let approvals = can_ask.then(|| {
        TurnApprovals::new(
            setup.store,
            audit.clone(),
            ApprovalScope {
                tenant: setup.authed.tenant(),
                user: setup.authed.user(),
                session_id: setup.session_id,
                policy_fingerprint: setup.policy_fingerprint,
            },
            crate::tool_approval::approval_timeout(),
        )
    });
    TurnApprovalSetup { approvals, audit }
}

#[cfg(test)]
#[path = "tool_approvals_tests.rs"]
mod tests;
