use std::sync::Arc;
use std::time::Duration;

use axum::Json;
use axum::extract::State;
use axum::extract::rejection::JsonRejection;
use axum::http::{HeaderMap, HeaderValue, header};
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};

use crate::admin::{AdminClient, DataEnvelope};
use crate::error::{GatewayError, Result};
use crate::routes::admin::require_service_token;
use crate::state::{ConsoleToGatewayToken, DeploymentTenant};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ConnectionRequest {
    model_id: String,
}

#[derive(Serialize)]
pub(crate) struct ConnectionReport {
    pub(crate) status: ConnectionStatus,
}

#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ConnectionStatus {
    Reachable,
    Unavailable,
}

pub(super) async fn check(
    State(token): State<ConsoleToGatewayToken>,
    State(DeploymentTenant(tenant)): State<DeploymentTenant>,
    State(admin): State<Arc<dyn AdminClient>>,
    headers: HeaderMap,
    body: std::result::Result<Json<ConnectionRequest>, JsonRejection>,
) -> Result<Response> {
    require_service_token(&headers, &token)?;
    let Json(body) =
        body.map_err(|_| GatewayError::BadRequest("invalid Ollama connection check".into()))?;
    if body.model_id.is_empty() || body.model_id.len() > 255 {
        return Err(GatewayError::BadRequest(
            "invalid Ollama model identifier".into(),
        ));
    }
    let connected = tokio::time::timeout(Duration::from_secs(8), async {
        let Ok(credential) = admin
            .fetch_model_credential(tenant, "ollama", &body.model_id)
            .await
        else {
            return false;
        };
        crate::providers::ollama::check_connection(&credential, &body.model_id)
            .await
            .is_ok()
    })
    .await
    .unwrap_or(false);
    let status = if connected {
        ConnectionStatus::Reachable
    } else {
        ConnectionStatus::Unavailable
    };
    let mut response = Json(DataEnvelope {
        data: ConnectionReport { status },
    })
    .into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

#[cfg(test)]
#[path = "ollama_connection_tests.rs"]
mod tests;
