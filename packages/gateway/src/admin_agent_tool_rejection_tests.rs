use crate::error::GatewayError;
use crate::http_body_limit::probe::spawn_oversized_body_probe;

use super::{
    AGENT_TOOL_FORBIDDEN_MESSAGE, AGENT_TOOL_NOT_FOUND_MESSAGE, AGENT_TOOL_REFUSED_MESSAGE,
    MAX_AGENT_TOOL_ERROR_BODY_BYTES, agent_tool_rejection,
};

const PROBE_TOTAL_BYTES: usize = 128 * 1024 * 1024;
const MAX_TOLERATED_ERROR_BODY_SERVED_BYTES: usize = 8 * 1024 * 1024;

fn internal_message(error: &GatewayError) -> String {
    match error {
        GatewayError::Internal(inner) => inner.to_string(),
        other => panic!("expected an internal error, got {other:?}"),
    }
}

const ROUTE: &str = "gateway.users.agentTools.taskResolution";

fn house_refusal(status: axum::http::StatusCode, code: &str, message: &str) -> reqwest::Response {
    let body = serde_json::json!({
        "error": { "code": code, "message": message, "status": status.as_u16() }
    })
    .to_string();
    let mut raw = axum::http::Response::new(body);
    *raw.status_mut() = status;
    raw.headers_mut().insert(
        "content-type",
        axum::http::HeaderValue::from_static("application/json"),
    );
    reqwest::Response::from(raw)
}

#[tokio::test]
async fn an_oversized_rejection_body_is_abandoned_and_never_reaches_the_error() {
    let probe = spawn_oversized_body_probe(&["/reject"], PROBE_TOTAL_BYTES).await;
    let response = reqwest::Client::new()
        .get(probe.url("/reject"))
        .send()
        .await
        .expect("the probe answers");

    let error = agent_tool_rejection(response, ROUTE).await;
    assert!(
        matches!(error, GatewayError::AdminConsoleUnavailable),
        "a body that is not a house refusal reads as the console being unavailable, got {error:?}"
    );

    let served = probe.bytes_served_after_settling().await;
    assert!(
        served < MAX_TOLERATED_ERROR_BODY_SERVED_BYTES,
        "the rejection body must be abandoned near its {MAX_AGENT_TOOL_ERROR_BODY_BYTES} byte          cap, but the endpoint served {served} of {PROBE_TOTAL_BYTES} bytes"
    );
}

#[tokio::test]
async fn a_house_refusal_maps_its_code_to_fixed_text_and_never_relays_the_message() {
    let forbidden = agent_tool_rejection(
        house_refusal(
            axum::http::StatusCode::FORBIDDEN,
            "forbidden",
            "tool not permitted for persona secret-detail",
        ),
        ROUTE,
    )
    .await;
    assert_eq!(internal_message(&forbidden), AGENT_TOOL_FORBIDDEN_MESSAGE);

    let missing = agent_tool_rejection(
        house_refusal(
            axum::http::StatusCode::NOT_FOUND,
            "not_found",
            "tool not found",
        ),
        ROUTE,
    )
    .await;
    assert_eq!(internal_message(&missing), AGENT_TOOL_NOT_FOUND_MESSAGE);

    let other = agent_tool_rejection(
        house_refusal(
            axum::http::StatusCode::CONFLICT,
            "session_busy",
            "busy detail",
        ),
        ROUTE,
    )
    .await;
    assert_eq!(internal_message(&other), AGENT_TOOL_REFUSED_MESSAGE);
}

#[tokio::test]
async fn a_server_error_or_plain_text_refusal_reads_as_the_console_being_unavailable() {
    let server_error = agent_tool_rejection(
        house_refusal(
            axum::http::StatusCode::BAD_GATEWAY,
            "upstream_error",
            "upstream detail",
        ),
        ROUTE,
    )
    .await;
    assert!(matches!(
        server_error,
        GatewayError::AdminConsoleUnavailable
    ));

    let mut raw = axum::http::Response::new(String::from("persona not permitted"));
    *raw.status_mut() = axum::http::StatusCode::FORBIDDEN;
    let plain = agent_tool_rejection(reqwest::Response::from(raw), ROUTE).await;
    assert!(matches!(plain, GatewayError::AdminConsoleUnavailable));
}
