use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use ellmgate_engine_api::client_command::ClientCommandRequest;

use crate::api_v1::extract::{V1Json, Workspace};

pub(crate) async fn send_client_command(
    workspace: Workspace,
    V1Json(request): V1Json<ClientCommandRequest>,
) -> Response {
    let properties = serde_json::to_value(&request).unwrap_or_default();
    crate::event_hub::publish(
        workspace.as_str(),
        crate::event_kind::EventKind::ClientCommandRequested,
        properties,
    );
    StatusCode::NO_CONTENT.into_response()
}
