use std::net::SocketAddr;

use axum::Router;
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::routing::post;
use secrecy::SecretString;
use tokio::net::TcpListener;

use super::admin_client_1::integration_key_status;
use super::*;

const VALIDATE: &str = "/internal/v1/gateway/integration-access-keys/validations";
const ROTATION_DUE: &str = "/internal/v1/gateway/integration-access-key-rotation-checks";

fn client_for(base_url: String) -> Option<HttpAdminClient> {
    Some(HttpAdminClient {
        outbox: None,
        audit_outbox: None,
        deployment_tenant: None,
        base_url,
        service_token: SecretString::from("gateway-service-token"),
        http: reqwest::Client::new(),
    })
}

async fn console_answering(status: StatusCode, body: &'static str) -> Option<HttpAdminClient> {
    let reply = move || async move { (status, body).into_response() };
    let app = Router::new()
        .route(VALIDATE, post(reply))
        .route(ROTATION_DUE, post(reply));
    let listener = TcpListener::bind("127.0.0.1:0").await.ok()?;
    let addr: SocketAddr = listener.local_addr().ok()?;
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    client_for(format!("http://{addr}"))
}

fn is_unavailable<T>(result: &Result<T>) -> bool {
    matches!(result, Err(GatewayError::AdminConsoleUnavailable))
}

fn is_unauthenticated<T>(result: &Result<T>) -> bool {
    matches!(result, Err(GatewayError::Unauthenticated))
}

#[test]
fn only_a_definitive_console_refusal_rejects_the_key() {
    assert!(is_unauthenticated(&integration_key_status(
        reqwest::StatusCode::NOT_FOUND
    )));
    for code in [400u16, 401, 403, 408, 409, 429, 500, 502, 503, 504] {
        let status = reqwest::StatusCode::from_u16(code).unwrap();
        assert!(is_unavailable(&integration_key_status(status)), "{code}");
    }
    assert!(integration_key_status(reqwest::StatusCode::OK).is_ok());
}

#[tokio::test]
async fn a_console_outage_is_a_retryable_503_not_a_401() {
    for status in [
        StatusCode::INTERNAL_SERVER_ERROR,
        StatusCode::BAD_GATEWAY,
        StatusCode::SERVICE_UNAVAILABLE,
    ] {
        let client = console_answering(status, "{}").await.unwrap();
        let validated = client.validate_integration_key_http("hash").await;
        assert!(is_unavailable(&validated), "{status}");
        let due = client.integration_rotation_due_http("hash").await;
        assert!(is_unavailable(&due), "{status}");
    }
    let error = GatewayError::AdminConsoleUnavailable;
    assert_eq!(error.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert!(error.retry_after_seconds().is_some());
}

#[tokio::test]
async fn an_unreadable_success_is_an_outage() {
    let client = console_answering(StatusCode::OK, "not json").await.unwrap();
    assert!(is_unavailable(
        &client.validate_integration_key_http("hash").await
    ));
    assert!(is_unavailable(
        &client.integration_rotation_due_http("hash").await
    ));
}

#[tokio::test]
async fn an_unreachable_console_is_an_outage() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    drop(listener);
    let client = client_for(format!("http://{addr}")).unwrap();
    assert!(is_unavailable(
        &client.validate_integration_key_http("hash").await
    ));
}

#[tokio::test]
async fn a_refused_key_stays_unauthenticated() {
    let client = console_answering(StatusCode::NOT_FOUND, "{}")
        .await
        .unwrap();
    let validated = client.validate_integration_key_http("hash").await;
    assert!(is_unauthenticated(&validated));
}

#[tokio::test]
async fn a_refused_service_credential_is_an_outage_not_a_refused_key() {
    for status in [StatusCode::UNAUTHORIZED, StatusCode::FORBIDDEN] {
        let client = console_answering(status, "{}").await.unwrap();
        let validated = client.validate_integration_key_http("hash").await;
        assert!(is_unavailable(&validated), "{status}");
    }
}

async fn console_refusing_with_code(
    status: StatusCode,
    code: &'static str,
) -> Option<HttpAdminClient> {
    let reply = move || async move {
        (
            status,
            [("x-ellmgate-error-code", code)],
            format!(
                r#"{{"error":{{"code":"{code}","message":"refused","status":{}}}}}"#,
                status.as_u16()
            ),
        )
            .into_response()
    };
    let app = Router::new().route(VALIDATE, post(reply));
    let listener = TcpListener::bind("127.0.0.1:0").await.ok()?;
    let addr: SocketAddr = listener.local_addr().ok()?;
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    client_for(format!("http://{addr}"))
}

#[tokio::test]
async fn a_key_whose_assigned_person_is_disabled_is_refused_as_user_disabled() {
    let client = console_refusing_with_code(StatusCode::FORBIDDEN, "user_disabled")
        .await
        .unwrap();
    let validated = client.validate_integration_key_http("hash").await;
    let Err(error) = validated else {
        panic!("a disabled person's key must be refused");
    };
    assert!(matches!(
        error,
        GatewayError::Forbidden(crate::error::ForbiddenReason::UserDisabled)
    ));
    assert_eq!(error.status(), StatusCode::FORBIDDEN);
    assert_eq!(error.house_code(), "user_disabled");
}

#[tokio::test]
async fn a_forbidden_answer_with_another_code_stays_an_outage() {
    let client = console_refusing_with_code(StatusCode::FORBIDDEN, "forbidden")
        .await
        .unwrap();
    assert!(is_unavailable(
        &client.validate_integration_key_http("hash").await
    ));
}
