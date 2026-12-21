use super::*;

use axum::http::StatusCode;
use axum::response::IntoResponse;

const FLOW: &str = "0a4b1c2d-3e4f-4a5b-8c9d-0e1f2a3b4c5d";

struct StatusGateway {
    base_url: String,
    task: tokio::task::JoinHandle<()>,
}

impl StatusGateway {
    fn endpoint(&self) -> crate::gateway::Endpoint {
        crate::gateway::Endpoint {
            base_url: self.base_url.clone(),
            token: String::from("test-session-token"),
        }
    }
}

impl Drop for StatusGateway {
    fn drop(&mut self) {
        self.task.abort();
    }
}

async fn status_gateway(status: StatusCode, body: &str) -> StatusGateway {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("stub gateway binds");
    let address = listener.local_addr().expect("stub gateway address");
    let payload = body.to_string();
    let router = axum::Router::new().route(
        "/api/v1/mcp-servers/:server/authorizations/:flow",
        axum::routing::get(
            move |axum::extract::Path((server, flow)): axum::extract::Path<(String, String)>| {
                let payload = payload.clone();
                async move {
                    if server != "jira" || flow != FLOW {
                        return StatusCode::NOT_FOUND.into_response();
                    }
                    (
                        status,
                        [(header::CONTENT_TYPE, "application/json")],
                        payload,
                    )
                        .into_response()
                }
            },
        ),
    );
    let task = tokio::spawn(async move {
        let _ = axum::serve(listener, router).await;
    });
    StatusGateway {
        base_url: crate::gateway_device::fixture_url(address),
        task,
    }
}

fn flow_id() -> uuid::Uuid {
    uuid::Uuid::parse_str(FLOW).expect("flow id")
}

#[tokio::test]
async fn the_flow_state_is_relayed_from_the_gateway_as_the_engine_dto() {
    let gateway = status_gateway(
        StatusCode::OK,
        &format!(r#"{{"data":{{"authorizationId":"{FLOW}","status":"completed"}}}}"#),
    )
    .await;
    let status = fetch_authorization_status(
        &reqwest::Client::new(),
        Some(&gateway.endpoint()),
        "jira",
        flow_id(),
    )
    .await
    .expect("the state is read");
    assert_eq!(status.flow_id, FLOW);
    assert_eq!(status.server_name, "jira");
    assert_eq!(
        status.status,
        ellmgate_engine_api::mcp::McpAuthorizationState::Completed
    );
}

#[tokio::test]
async fn an_unknown_flow_is_not_found_and_a_mismatched_answer_is_unusable() {
    let missing = status_gateway(StatusCode::OK, "{}").await;
    let refused = fetch_authorization_status(
        &reqwest::Client::new(),
        Some(&missing.endpoint()),
        "github",
        flow_id(),
    )
    .await
    .expect_err("an unknown flow is refused");
    assert_eq!(refused.into_response().status(), StatusCode::NOT_FOUND);

    let other = status_gateway(
        StatusCode::OK,
        r#"{"data":{"authorizationId":"11111111-1111-4111-8111-111111111111","status":"completed"}}"#,
    )
    .await;
    let refused = fetch_authorization_status(
        &reqwest::Client::new(),
        Some(&other.endpoint()),
        "jira",
        flow_id(),
    )
    .await
    .expect_err("another flow's answer is refused");
    assert_eq!(refused.into_response().status(), StatusCode::BAD_GATEWAY);

    let extra = status_gateway(
        StatusCode::OK,
        &format!(
            r#"{{"data":{{"authorizationId":"{FLOW}","status":"completed","launchUrl":"x"}}}}"#
        ),
    )
    .await;
    let refused = fetch_authorization_status(
        &reqwest::Client::new(),
        Some(&extra.endpoint()),
        "jira",
        flow_id(),
    )
    .await
    .expect_err("an answer outside the contract is refused");
    assert_eq!(refused.into_response().status(), StatusCode::BAD_GATEWAY);
}

#[tokio::test]
async fn no_gateway_is_unreachable() {
    let refused = fetch_authorization_status(&reqwest::Client::new(), None, "jira", flow_id())
        .await
        .expect_err("no gateway");
    assert_eq!(
        refused.into_response().status(),
        StatusCode::SERVICE_UNAVAILABLE
    );
}

#[test]
fn the_flow_path_the_created_location_names_is_registered() {
    let route = crate::route_catalog::ROUTES
        .iter()
        .find(|spec| spec.operation_id == "getMcpServerAuthorization")
        .expect("the operation is catalogued");
    assert_eq!(
        route.path,
        "/api/v1/mcp-servers/:serverName/authorizations/:flowId"
    );
    assert!(
        include_str!("api_v1/routes/mod.rs")
            .contains("crate::mcp_authorization::authorization_status")
    );
}
