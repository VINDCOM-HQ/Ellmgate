use crate::admin::AdminClient;
use crate::auth_context::AuthContext;
use crate::error::{ForbiddenReason, GatewayError, Result};
use crate::persona_tool_rules::{PersonaToolRules, ToolVerdict};
use crate::routes::chat::system_context::{PersonaSelector, caller_persona_app, resolve_persona};
use crate::tool_approval::APPROVAL_REQUIRED;

pub(crate) const PERSONA_DENIED_OUTCOME: &str = "persona_denied";
pub(crate) const APPROVAL_REQUIRED_OUTCOME: &str = "approval_required";

#[must_use]
pub(crate) fn caller_asks_itself(authed: &AuthContext) -> bool {
    authed.claims_engine_client() || authed.claims_delegation()
}

pub(crate) fn persona_call_refusal(
    rules: &PersonaToolRules,
    wire_name: &str,
    arguments: &str,
    asks_itself: bool,
) -> Option<(GatewayError, &'static str)> {
    match rules.verdict(wire_name, arguments) {
        ToolVerdict::Allow => None,
        ToolVerdict::Deny => Some((
            GatewayError::Forbidden(ForbiddenReason::McpToolDenied),
            PERSONA_DENIED_OUTCOME,
        )),
        ToolVerdict::Ask { .. } if asks_itself => None,
        ToolVerdict::Ask { .. } => Some((
            GatewayError::Refused(APPROVAL_REQUIRED),
            APPROVAL_REQUIRED_OUTCOME,
        )),
    }
}

pub(crate) async fn persona_rules_for_call(
    admin: &dyn AdminClient,
    authed: &AuthContext,
    persona: Option<&str>,
) -> Result<PersonaToolRules> {
    let info = resolve_persona(
        admin,
        authed.tenant(),
        PersonaSelector {
            id: None,
            name: persona,
            app: caller_persona_app(authed),
        },
    )
    .await?;
    Ok(PersonaToolRules::from_permissions(&info.permission))
}
