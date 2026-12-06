use std::time::Duration;

use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::Deserialize;

use crate::AppState;
use crate::api_v1::extract::V1Query;
use crate::enrollment::console::AdminConsole;
use crate::enrollment::user_key_session::EndReason;

use super::{SESSION_CHANGE, TrustedLocalTransport, bearer, local_session_refusal, revoke};

const REGISTRATIONS_SEGMENTS: [&str; 4] = ["api", "v1", "device", "registrations"];
const DEREGISTER_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct SignOutQuery {
    #[serde(default)]
    pub(crate) end_reason: Option<EndReason>,
}

pub(crate) fn deregistration_url(console: &AdminConsole, hostname: &str) -> Option<String> {
    let mut url = url::Url::parse(console.url()).ok()?;
    url.path_segments_mut()
        .ok()?
        .pop_if_empty()
        .extend(REGISTRATIONS_SEGMENTS)
        .push(hostname);
    Some(url.to_string())
}

async fn deregister(client: &reqwest::Client, console: &AdminConsole, token: &str) {
    let Some(url) = deregistration_url(console, &crate::host_identity::resolve_hostname()) else {
        return;
    };
    let outcome = crate::house_headers::house(client.delete(url))
        .bearer_auth(token)
        .timeout(DEREGISTER_TIMEOUT)
        .send()
        .await;
    match outcome {
        Ok(response) if response.status().is_success() => {}
        Ok(response) => tracing::debug!(
            event = "console_deregistration",
            outcome = "refused",
            status = response.status().as_u16(),
            "the admin console did not record this device as signed out"
        ),
        Err(_) => tracing::debug!(
            event = "console_deregistration",
            outcome = "unreachable",
            "the admin console could not be told this device signed out"
        ),
    }
}

pub(crate) async fn sign_out(
    State(state): State<AppState>,
    axum::Extension(transport): axum::Extension<TrustedLocalTransport>,
    V1Query(input): V1Query<SignOutQuery>,
) -> Response {
    if let Some(refused) = local_session_refusal(transport) {
        return refused;
    }
    let _change = SESSION_CHANGE.lock().await;
    let console = crate::enrollment::console::resolve_admin_console()
        .ok()
        .flatten();
    if let (Some(console), Some(token)) = (console.as_ref(), bearer()) {
        deregister(&state.client, console, &token).await;
    }
    revoke(&state);
    crate::session_timeout::sign_out(crate::clock::now_ms());
    if let (Some(console), Some(reason)) = (console.as_ref(), input.end_reason) {
        crate::enrollment::user_key_session::end(console, reason).await;
    }
    StatusCode::NO_CONTENT.into_response()
}
