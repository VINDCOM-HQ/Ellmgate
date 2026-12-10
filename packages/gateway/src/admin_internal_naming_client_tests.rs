use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};

use axum::Router;
use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, Method, StatusCode, Uri};
use axum::response::IntoResponse;
use secrecy::SecretString;
use tokio::net::TcpListener;

use super::*;
use crate::auth::AuthedUser;
use crate::ids::{TenantId, UserId};

const DEPLOYMENT_TENANT: uuid::Uuid =
    uuid::Uuid::from_u128(0x1111_0000_0000_4000_8000_0000_0000_0001);
const PERSONA_ID: &str = "22220000-0000-4000-8000-000000000002";

#[derive(Debug, Clone)]
struct Seen {
    method: Method,
    uri: String,
    headers: HeaderMap,
}

#[derive(Clone, Default)]
struct Console {
    replies: Arc<HashMap<String, (StatusCode, serde_json::Value)>>,
    seen: Arc<Mutex<Vec<Seen>>>,
}

impl Console {
    fn calls(&self) -> Vec<Seen> {
        self.seen
            .lock()
            .map(|seen| seen.clone())
            .unwrap_or_default()
    }
}

async fn record(
    State(console): State<Console>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    _body: Bytes,
) -> impl IntoResponse {
    if let Ok(mut seen) = console.seen.lock() {
        seen.push(Seen {
            method,
            uri: uri.to_string(),
            headers,
        });
    }
    let (status, body) = console
        .replies
        .get(uri.path())
        .cloned()
        .unwrap_or((StatusCode::NOT_FOUND, serde_json::json!({})));
    (status, axum::Json(body))
}

async fn client_with(
    replies: &[(&str, StatusCode, serde_json::Value)],
) -> (HttpAdminClient, Console) {
    let console = Console {
        replies: Arc::new(
            replies
                .iter()
                .map(|(path, status, body)| ((*path).to_string(), (*status, body.clone())))
                .collect(),
        ),
        seen: Arc::default(),
    };
    let app = Router::new().fallback(record).with_state(console.clone());
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr: SocketAddr = listener.local_addr().expect("addr");
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    let client = HttpAdminClient {
        outbox: None,
        audit_outbox: None,
        deployment_tenant: Some(TenantId::new(DEPLOYMENT_TENANT)),
        base_url: format!("http://{addr}"),
        service_token: SecretString::from("gateway-service-token"),
        http: reqwest::Client::new(),
    };
    (client, console)
}

fn persona(name: &str, hidden: bool) -> serde_json::Value {
    serde_json::json!({
        "id": PERSONA_ID,
        "name": name,
        "description": "Engineering",
        "mode": "primary",
        "color": null,
        "systemPrompt": "You help.",
        "enabled": true,
        "hidden": hidden,
        "model": null,
        "permission": {}
    })
}

fn tenant() -> TenantId {
    TenantId::new(DEPLOYMENT_TENANT)
}

fn web_user() -> AuthedUser {
    AuthedUser::for_test_with_client(
        tenant(),
        UserId::new(uuid::Uuid::new_v4()),
        "ellmgate-webui",
    )
}

fn accepted() -> serde_json::Value {
    serde_json::json!({ "data": { "accepted": 1 } })
}

#[tokio::test]
async fn mcp_access_carries_the_persona_and_key_in_the_query_and_no_custom_headers() {
    let reply = serde_json::json!({ "data": {
        "policyVersion": "1",
        "policySource": "grants",
        "principalStatus": "active",
        "servers": [],
        "allowedTools": []
    } });
    let (client, console) =
        client_with(&[("/internal/v1/gateway/mcp-access", StatusCode::OK, reply)]).await;
    let auth = AuthContext::oidc(web_user());
    client
        .fetch_mcp_access(&auth, " build agent ")
        .await
        .expect("mcp access");
    let calls = console.calls();
    assert_eq!(calls.len(), 1);
    assert_eq!(
        calls[0].uri,
        "/internal/v1/gateway/mcp-access?personaName=build+agent"
    );
    assert!(calls[0].headers.get("x-agent-persona-name").is_none());
    assert!(
        calls[0]
            .headers
            .get("x-integration-access-key-id")
            .is_none()
    );
}

#[tokio::test]
async fn a_persona_by_name_is_a_filtered_collection_and_an_empty_one_is_not_found() {
    let (client, console) = client_with(&[(
        "/internal/v1/gateway/personas",
        StatusCode::OK,
        serde_json::json!({ "data": [persona("build", false)] }),
    )])
    .await;
    let found = client
        .persona_by_name(tenant(), "build")
        .await
        .expect("persona");
    assert_eq!(found.name, "build");
    assert_eq!(found.mode.as_deref(), Some("primary"));
    assert_eq!(
        console.calls()[0].uri,
        "/internal/v1/gateway/personas?name=build"
    );
    assert!(matches!(
        client.persona_by_name(tenant(), "other").await,
        Err(GatewayError::NotFound)
    ));

    let (empty, _) = client_with(&[(
        "/internal/v1/gateway/personas",
        StatusCode::OK,
        serde_json::json!({ "data": [] }),
    )])
    .await;
    assert!(matches!(
        empty.persona_by_name(tenant(), "build").await,
        Err(GatewayError::NotFound)
    ));
}

#[tokio::test]
async fn the_default_persona_is_its_own_resource_with_the_app_in_the_query() {
    let (client, console) = client_with(&[(
        "/internal/v1/gateway/default-persona",
        StatusCode::OK,
        serde_json::json!({ "data": persona("build", false) }),
    )])
    .await;
    let found = client
        .default_persona(tenant(), PersonaApp::Tui)
        .await
        .expect("default persona");
    assert_eq!(found.name, "build");
    assert_eq!(
        console.calls()[0].uri,
        "/internal/v1/gateway/default-persona?app=tui"
    );
}

#[tokio::test]
async fn selectable_personas_read_only_the_filtered_list() {
    let (client, console) = client_with(&[(
        "/internal/v1/gateway/personas",
        StatusCode::OK,
        serde_json::json!({ "data": [persona("build", false)] }),
    )])
    .await;
    let selectable = client
        .selectable_personas(&web_user())
        .await
        .expect("selectable");
    assert_eq!(selectable.len(), 1);
    assert_eq!(selectable[0].name, "build");
    let uris: Vec<String> = console.calls().into_iter().map(|call| call.uri).collect();
    assert_eq!(
        uris,
        vec!["/internal/v1/gateway/personas?selectable=true".to_string()]
    );
}

#[tokio::test]
async fn every_ingest_post_carries_an_idempotency_key_and_a_replay_counts_as_delivered() {
    let (client, console) = client_with(&[
        (
            "/internal/v1/gateway/dlp-events",
            StatusCode::ACCEPTED,
            accepted(),
        ),
        (
            "/internal/v1/gateway/session-retention-audit-events",
            StatusCode::OK,
            accepted(),
        ),
        (
            "/internal/v1/gateway/session-delete-audit-events",
            StatusCode::ACCEPTED,
            accepted(),
        ),
        (
            "/internal/v1/gateway/audit-dropped-events",
            StatusCode::ACCEPTED,
            accepted(),
        ),
        (
            "/internal/v1/gateway/session-download-audit-events",
            StatusCode::ACCEPTED,
            accepted(),
        ),
    ])
    .await;
    client
        .record_dlp_event(DlpEventRecord {
            surface: "chat".into(),
            category: "pii".into(),
            action: "redact".into(),
            match_count: 1,
            actor_id: None,
            integration_key_id: None,
            request_id: None,
            session_id: None,
            matched_kinds: Vec::new(),
        })
        .await
        .expect("dlp event");
    let retention = SessionRetentionAuditEvent {
        request_id: uuid::Uuid::new_v4(),
        action: SESSION_RETENTION_PURGE_ACTION.into(),
        initiated_by: SESSION_RETENTION_SYSTEM_INITIATOR.into(),
        cutoff: chrono::Utc::now(),
        retention_days: 30,
        sessions_purged: 1,
        users: Vec::new(),
        users_truncated: false,
    };
    client
        .post_session_retention_audit(retention.clone())
        .await
        .expect("a 200 replay is a delivered audit");
    let calls = console.calls();
    let key_of = |index: usize| {
        calls[index]
            .headers
            .get("idempotency-key")
            .and_then(|value| value.to_str().ok())
            .map(str::to_string)
    };
    let dlp_key = key_of(0).expect("dlp key");
    assert!(dlp_key.len() >= 16);
    assert_eq!(key_of(1), Some(retention.request_id.to_string()));
    let deletion = SessionDeleteAuditEvent::new(
        UserId::new(uuid::Uuid::new_v4()),
        SessionDeleteScope::All,
        2,
        1,
    );
    client
        .post_session_delete_audit(deletion.clone())
        .await
        .expect("a delete audit is delivered");
    let calls = console.calls();
    assert_eq!(
        calls[2].uri,
        "/internal/v1/gateway/session-delete-audit-events"
    );
    assert_eq!(
        calls[2]
            .headers
            .get("idempotency-key")
            .and_then(|value| value.to_str().ok()),
        Some(deletion.request_id.to_string().as_str())
    );
    let download =
        SessionDownloadAuditEvent::new(UserId::new(uuid::Uuid::new_v4()), uuid::Uuid::new_v4(), 3);
    client
        .post_session_download_audit(download.clone())
        .await
        .expect("a download audit is delivered");
    let calls = console.calls();
    assert_eq!(
        calls[3].uri,
        "/internal/v1/gateway/session-download-audit-events"
    );
    assert_eq!(
        calls[3]
            .headers
            .get("idempotency-key")
            .and_then(|value| value.to_str().ok()),
        Some(download.request_id.to_string().as_str())
    );
    let summary = AuditDroppedEvent::summarise(
        uuid::Uuid::new_v4(),
        vec![AuditDroppedEntry {
            kind: "chat_outcome".into(),
            reason: "outbox_full".into(),
            dropped: 2,
            first_dropped_at: chrono::Utc::now(),
            last_dropped_at: chrono::Utc::now(),
        }],
    )
    .expect("a summary");
    client
        .post_audit_dropped(summary.clone())
        .await
        .expect("a drop summary is delivered");
    let calls = console.calls();
    assert_eq!(calls[4].uri, "/internal/v1/gateway/audit-dropped-events");
    assert_eq!(
        calls[4]
            .headers
            .get("idempotency-key")
            .and_then(|value| value.to_str().ok()),
        Some(summary.request_id.to_string().as_str())
    );
}

#[tokio::test]
async fn the_observed_catalogue_is_replaced_with_put() {
    let (client, console) = client_with(&[]).await;
    let submission = ObservedMcpCatalogueSubmission {
        observed_by_user_id: uuid::Uuid::new_v4(),
        protocol_version: None,
        server_info: None,
        instructions: None,
        capabilities: None,
        tools: vec![serde_json::json!({ "name": "issues" })],
    };
    let _ = client
        .submit_observed_mcp_catalogue(tenant(), "srv-1", &submission)
        .await;
    let calls = console.calls();
    assert_eq!(calls[0].method, Method::PUT);
    assert_eq!(
        calls[0].uri,
        "/internal/v1/gateway/mcp-servers/srv-1/observed-catalogue"
    );
}
