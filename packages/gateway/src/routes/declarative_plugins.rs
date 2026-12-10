use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, State};
use ellmgate_gateway_api::catalogue::{
    DeclarativePluginList, DeclarativeToolCallRequest, DeclarativeToolCallResult,
};
use ellmgate_gateway_api::common::Data;

use crate::admin::AdminClient;
use crate::auth::AuthedUser;
use crate::auth_context::AuthContext;
use crate::error::{ForbiddenReason, GatewayError, Result};
use crate::routes::house_reply::data;
use crate::tool_approval::audit::{
    AdminApprovalAudit, ApprovalAuditSink, AuditEntry, AuditedOutcome,
};

pub async fn list_declarative_plugins(
    authed: AuthedUser,
    State(admin): State<Arc<dyn AdminClient>>,
) -> Result<Json<DeclarativePluginList>> {
    let data = admin.list_declarative_plugins(&authed).await?;
    crate::routes::console_reply::decode::<DeclarativePluginList>(data).map(Json)
}

pub async fn execute_declarative_tool(
    authed: AuthContext,
    State(admin): State<Arc<dyn AdminClient>>,
    Path(plugin_name): Path<String>,
    Json(body): Json<DeclarativeToolCallRequest>,
) -> Result<Json<Data<DeclarativeToolCallResult>>> {
    let wires = admin
        .resolve_declarative_plugins(authed.tenant(), std::slice::from_ref(&plugin_name))
        .await?;

    let mut resolved = Vec::new();
    for wire in wires {
        if let Ok(plugin) = crate::declarative::resolved_plugin(wire) {
            resolved.push(plugin);
        }
    }

    let registry = crate::declarative::DeclarativeRegistry::from_resolved(resolved);
    if !registry.find_tool(&body.tool) {
        return Err(GatewayError::BadRequest(
            format!("unknown declarative tool: {}", body.tool).into(),
        ));
    }

    refuse_unattended_caller(&admin, &authed, &body.tool, &plugin_name).await?;

    crate::tool_policy_gate::authorise_direct_call(
        &admin,
        &authed,
        &crate::tool_policy::GatewayTool {
            name: &body.tool,
            kind: crate::tool_policy::GatewayToolKind::Plugin,
            effect: crate::tool_policy::ToolEffect::Unknown,
        },
        &plugin_name,
        &body.arguments,
    )
    .await?;

    crate::web::tool_args::guard_tool_arguments(
        &admin,
        authed.tenant(),
        authed.user(),
        &body.arguments,
    )
    .await
    .map_err(|error| crate::web::tool_args::refusal_error(&error))?;

    let executor = crate::declarative::ReqwestExecutor::new();
    let result = registry
        .call_tool(&body.tool, &body.arguments, &executor)
        .await?;

    Ok(data(DeclarativeToolCallResult { result }))
}

pub(crate) async fn refuse_unattended_caller(
    admin: &Arc<dyn AdminClient>,
    authed: &AuthContext,
    tool: &str,
    plugin_name: &str,
) -> Result<()> {
    if !authed.is_integration() && !authed.is_service() {
        return Ok(());
    }
    tracing::warn!(
        tool = %tool,
        plugin = %plugin_name,
        "declarative plugin call refused: integration keys and service callers cannot call plugin tools directly"
    );
    AdminApprovalAudit::new(
        admin.clone(),
        authed.clone(),
        crate::tool_policy_gate::request_id(),
        None,
    )
    .record(AuditEntry {
        approval_id: uuid::Uuid::new_v4(),
        outcome: AuditedOutcome::Unavailable,
        tool_name: tool.to_string(),
        server_name: plugin_name.to_string(),
        policy: None,
    })
    .await;
    Err(GatewayError::Forbidden(ForbiddenReason::ToolNotAllowed))
}

#[cfg(test)]
#[path = "declarative_plugins_tests.rs"]
mod tests;
