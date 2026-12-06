use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, State};
use ellmgate_gateway_api::catalogue::{
    DeclarativePluginList, DeclarativeToolCallRequest, DeclarativeToolCallResult,
};
use ellmgate_gateway_api::common::Data;

use crate::admin::AdminClient;
use crate::auth::AuthedUser;
use crate::error::{GatewayError, Result};
use crate::routes::house_reply::data;

pub async fn list_declarative_plugins(
    authed: AuthedUser,
    State(admin): State<Arc<dyn AdminClient>>,
) -> Result<Json<DeclarativePluginList>> {
    let data = admin.list_declarative_plugins(&authed).await?;
    crate::routes::console_reply::decode::<DeclarativePluginList>(data).map(Json)
}

pub async fn execute_declarative_tool(
    authed: AuthedUser,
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
