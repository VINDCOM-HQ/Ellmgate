use std::sync::{Arc, Mutex};

use super::*;
use axum::Router;
use axum::http::HeaderMap;
use axum::response::IntoResponse;
use axum::routing::get;

type Seen = Arc<Mutex<Vec<(String, Option<String>, Option<String>, String)>>>;

async fn serve(router: Router) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, router).await.unwrap();
    });
    format!("http://{address}")
}

fn owner() -> SessionExportPrincipal {
    SessionExportPrincipal::new(Uuid::nil(), None, &["finance".to_string()])
}

fn view(export_id: Uuid) -> serde_json::Value {
    serde_json::json!({ "data": {
        "exportId": export_id,
        "purpose": "colleague",
        "status": "live",
        "expiresAt": "2030-01-01T00:00:00.000Z",
        "legalHold": false,
        "audience": [{
            "kind": "user", "id": Uuid::nil(), "name": "Bea", "email": "bea@example.test",
            "includeSubDepartments": false
        }]
    }})
}

fn refusal(code: &str, status: u16) -> String {
    format!(r#"{{"error":{{"code":"{code}","message":"Refused","status":{status}}}}}"#)
}

fn console(status: u16, body: String, seen: Seen) -> Router {
    let reply = move |method: &'static str| {
        let seen = seen.clone();
        let body = body.clone();
        move |headers: HeaderMap, request: axum::body::Bytes| async move {
            let header = |name: &str| {
                headers
                    .get(name)
                    .and_then(|value| value.to_str().ok())
                    .map(str::to_string)
            };
            seen.lock().unwrap().push((
                method.to_string(),
                header("x-user-subject"),
                header("x-user-groups"),
                String::from_utf8_lossy(&request).to_string(),
            ));
            (
                StatusCode::from_u16(status).unwrap(),
                [("content-type", "application/json")],
                body,
            )
                .into_response()
        }
    };
    Router::new().route(
        "/internal/v1/gateway/session-exports/{id}/audience",
        get(reply("GET")).patch(reply("PATCH")),
    )
}

async fn endpoint_for(status: u16, body: String) -> (String, Seen) {
    let seen: Seen = Arc::default();
    (serve(console(status, body, seen.clone())).await, seen)
}

fn grants() -> ShareGrants {
    ShareGrants {
        users: vec![Uuid::nil()],
        roles: vec![],
        departments: vec![],
    }
}

async fn read(base: &str, export_id: Uuid) -> Result<Option<SessionExportAudienceView>> {
    let http = reqwest::Client::new();
    access(
        ConsoleEndpoint {
            http: &http,
            base_url: base,
            bearer: "Bearer svc".into(),
        },
        export_id,
        &owner(),
    )
    .await
}

async fn change(base: &str, export_id: Uuid) -> Result<SessionExportAudienceChange> {
    let http = reqwest::Client::new();
    update_access(
        ConsoleEndpoint {
            http: &http,
            base_url: base,
            bearer: "Bearer svc".into(),
        },
        export_id,
        &owner(),
        &grants(),
    )
    .await
}

#[tokio::test]
async fn reading_the_audience_names_the_owner_in_headers_and_sends_no_body() {
    let export_id = Uuid::new_v4();
    let (base, seen) = endpoint_for(200, view(export_id).to_string()).await;
    let read = read(&base, export_id).await.unwrap().unwrap();
    assert_eq!(read.audience[0].name.as_deref(), Some("Bea"));
    let calls = seen.lock().unwrap().clone();
    assert_eq!(
        calls,
        vec![(
            "GET".to_string(),
            Some(Uuid::nil().to_string()),
            Some("finance".to_string()),
            String::new()
        )]
    );
}

#[tokio::test]
async fn reading_maps_missing_to_none_and_a_foreign_or_broken_reply_to_an_outage() {
    let export_id = Uuid::new_v4();
    let (missing, _) = endpoint_for(404, refusal("not_found", 404)).await;
    assert!(read(&missing, export_id).await.unwrap().is_none());
    let (other, _) = endpoint_for(200, view(Uuid::new_v4()).to_string()).await;
    assert!(matches!(
        read(&other, export_id).await,
        Err(GatewayError::AdminConsoleUnavailable)
    ));
    let (broken, _) = endpoint_for(200, r#"{"data":{"nope":1}}"#.to_string()).await;
    assert!(matches!(
        read(&broken, export_id).await,
        Err(GatewayError::AdminConsoleUnavailable)
    ));
    let (down, _) = endpoint_for(503, "{}".to_string()).await;
    assert!(matches!(
        read(&down, export_id).await,
        Err(GatewayError::AdminConsoleUnavailable)
    ));
}

#[tokio::test]
async fn updating_sends_only_the_audience_and_reads_the_new_view() {
    let export_id = Uuid::new_v4();
    let (base, seen) = endpoint_for(200, view(export_id).to_string()).await;
    let outcome = change(&base, export_id).await.unwrap();
    assert!(matches!(outcome, SessionExportAudienceChange::Updated(_)));
    let calls = seen.lock().unwrap().clone();
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0].0, "PATCH");
    let body: serde_json::Value = serde_json::from_str(&calls[0].3).unwrap();
    assert_eq!(
        body,
        serde_json::json!({ "audience": { "users": [Uuid::nil()], "roles": [], "departments": [] } })
    );
}

#[tokio::test]
async fn updating_maps_hold_inactive_missing_and_refusals() {
    let export_id = Uuid::new_v4();
    for (status, code, expected) in [
        (409, "legal_hold", SessionExportAudienceChange::LegalHold),
        (
            409,
            "export_inactive",
            SessionExportAudienceChange::Inactive,
        ),
        (404, "not_found", SessionExportAudienceChange::NotFound),
    ] {
        let (base, _) = endpoint_for(status, refusal(code, status)).await;
        assert_eq!(change(&base, export_id).await.unwrap(), expected);
    }
    let invalid = r#"{"error":{"code":"invalid_request","message":"Invalid","status":400,"details":{"issues":[{"path":"audience","message":"Sharing with users is disabled"}]}}}"#;
    let (base, _) = endpoint_for(400, invalid.to_string()).await;
    assert!(matches!(
        change(&base, export_id).await,
        Err(GatewayError::BadRequest(_))
    ));
    let (base, _) = endpoint_for(403, refusal("session_exports_disabled", 403)).await;
    assert!(matches!(
        change(&base, export_id).await,
        Err(GatewayError::Forbidden(
            ForbiddenReason::SessionExportsDisabled
        ))
    ));
    let (base, _) = endpoint_for(409, refusal("something_else", 409)).await;
    assert!(matches!(
        change(&base, export_id).await,
        Err(GatewayError::AdminConsoleUnavailable)
    ));
}
