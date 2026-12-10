use super::*;
use axum::Router;
use axum::http::HeaderMap;
use axum::response::IntoResponse;
use axum::routing::{delete, get, post};

async fn serve(router: Router) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, router).await.unwrap();
    });
    format!("http://{address}")
}

fn viewer() -> SessionExportPrincipal {
    SessionExportPrincipal::new(Uuid::nil(), None, &[])
}

async fn authorize_against(
    status: u16,
    body: serde_json::Value,
    id: Uuid,
) -> Result<Option<SessionExportAuthorization>> {
    let router = Router::new().route(
        "/internal/v1/gateway/session-exports/{id}/access-checks",
        post(move || async move { (StatusCode::from_u16(status).unwrap(), axum::Json(body)) }),
    );
    let base = serve(router).await;
    let http = reqwest::Client::new();
    authorize(
        ConsoleEndpoint {
            http: &http,
            base_url: &base,
            bearer: "Bearer svc".into(),
        },
        id,
        &viewer(),
    )
    .await
}

#[tokio::test]
async fn authorize_maps_allow_deny_and_outage() {
    let id = Uuid::new_v4();
    let allowed = serde_json::json!({ "data": {
        "exportId": id, "allowed": true, "via": "grant", "ownerUserId": Uuid::nil(),
        "purpose": "colleague", "expiresAt": "2030-01-01T00:00:00Z", "ownerDisplayName": "Ann"
    }});
    let decision = authorize_against(200, allowed.clone(), id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(decision.owner_display_name.as_deref(), Some("Ann"));
    assert!(
        authorize_against(200, allowed, Uuid::new_v4())
            .await
            .unwrap()
            .is_none()
    );
    assert!(
        authorize_against(404, serde_json::json!({}), id)
            .await
            .unwrap()
            .is_none()
    );
    assert!(matches!(
        authorize_against(503, serde_json::json!({}), id).await,
        Err(GatewayError::AdminConsoleUnavailable)
    ));
    assert!(matches!(
        authorize_against(200, serde_json::json!({ "data": { "nope": 1 } }), id).await,
        Err(GatewayError::AdminConsoleUnavailable)
    ));
}

#[tokio::test]
async fn an_unreachable_console_fails_closed() {
    let http = reqwest::Client::new();
    let outcome = authorize(
        ConsoleEndpoint {
            http: &http,
            base_url: "http://127.0.0.1:1",
            bearer: "Bearer svc".into(),
        },
        Uuid::new_v4(),
        &viewer(),
    )
    .await;
    assert!(matches!(
        outcome,
        Err(GatewayError::AdminConsoleUnavailable)
    ));
}

#[tokio::test]
async fn delete_maps_hold_and_missing() {
    for (status, expected) in [
        (200, SessionExportDeletion::Deleted),
        (404, SessionExportDeletion::NotFound),
        (409, SessionExportDeletion::LegalHold),
        (403, SessionExportDeletion::Refused { status: 403 }),
        (400, SessionExportDeletion::Refused { status: 400 }),
    ] {
        let router = Router::new().route(
            "/internal/v1/gateway/session-exports/{id}",
            delete(move || async move {
                let status = StatusCode::from_u16(status).unwrap();
                if status == StatusCode::CONFLICT {
                    return (
                        status,
                        [("content-type", "application/json")],
                        r#"{"error":{"code":"legal_hold","message":"On hold","status":409}}"#,
                    )
                        .into_response();
                }
                status.into_response()
            }),
        );
        let base = serve(router).await;
        let http = reqwest::Client::new();
        let outcome = super::delete(
            ConsoleEndpoint {
                http: &http,
                base_url: &base,
                bearer: "Bearer svc".into(),
            },
            Uuid::new_v4(),
            &viewer(),
        )
        .await
        .unwrap();
        assert_eq!(outcome, expected);
    }
}

#[tokio::test]
async fn delete_reports_a_console_wide_failure_as_unavailable() {
    for status in [401u16, 408, 429, 500, 503] {
        let router = Router::new().route(
            "/internal/v1/gateway/session-exports/{id}",
            delete(move || async move {
                StatusCode::from_u16(status)
                    .unwrap_or(StatusCode::INTERNAL_SERVER_ERROR)
                    .into_response()
            }),
        );
        let base = serve(router).await;
        let http = reqwest::Client::new();
        let outcome = super::delete(
            ConsoleEndpoint {
                http: &http,
                base_url: &base,
                bearer: "Bearer svc".into(),
            },
            Uuid::new_v4(),
            &viewer(),
        )
        .await;
        assert!(
            matches!(outcome, Err(GatewayError::AdminConsoleUnavailable)),
            "{status}"
        );
    }
}

#[tokio::test]
async fn delete_names_the_viewer_in_headers_and_sends_no_body() {
    let seen = std::sync::Arc::new(std::sync::Mutex::new(None));
    let record = seen.clone();
    let router = Router::new().route(
        "/internal/v1/gateway/session-exports/{id}",
        delete(move |headers: HeaderMap, body: axum::body::Bytes| {
            let record = record.clone();
            async move {
                let header = |name: &str| {
                    headers
                        .get(name)
                        .and_then(|value| value.to_str().ok())
                        .map(str::to_string)
                };
                *record.lock().unwrap() = Some((
                    header("x-user-subject"),
                    header("x-user-groups"),
                    header("content-type"),
                    body.len(),
                    header("x-request-id"),
                    header("x-ellmgate-client"),
                ));
                StatusCode::NO_CONTENT
            }
        }),
    );
    let base = serve(router).await;
    let http = reqwest::Client::new();
    let viewer = SessionExportPrincipal::new(
        Uuid::nil(),
        None,
        &["finance".to_string(), "staff".to_string()],
    );
    let outcome = super::delete(
        ConsoleEndpoint {
            http: &http,
            base_url: &base,
            bearer: "Bearer svc".into(),
        },
        Uuid::new_v4(),
        &viewer,
    )
    .await
    .unwrap();
    assert_eq!(outcome, SessionExportDeletion::Deleted);
    let (subject, groups, content_type, body_len, request_id, client) =
        seen.lock().unwrap().clone().unwrap();
    assert_eq!(subject.as_deref(), Some(Uuid::nil().to_string().as_str()));
    assert_eq!(groups.as_deref(), Some("finance,staff"));
    assert_eq!(content_type, None);
    assert_eq!(body_len, 0);
    assert!(
        request_id.is_some_and(|id| id.len() == 36),
        "the console delete carries the house x-request-id"
    );
    assert!(client.is_some_and(|value| value.starts_with("gateway/")));
}

#[tokio::test]
async fn audience_forwards_the_caller_identity_and_merges_the_policy() {
    let router = Router::new()
        .route(
            "/api/v1/session-export-audience",
            get(|headers: HeaderMap, query: axum::extract::RawQuery| async move {
                assert_eq!(headers.get("authorization").unwrap(), "Bearer caller-token");
                assert_eq!(query.0.as_deref(), Some("query=ann+b"));
                axum::Json(serde_json::json!({ "data": {
                    "users": [{ "id": Uuid::nil(), "displayName": "Ann", "email": "ann@example.test" }],
                    "roles": [], "departments": [], "supportRoles": [],
                    "audience": { "users": true }
                }}))
            }),
        )
        .route(
            "/api/v1/session-export-policy",
            get(|headers: HeaderMap| async move {
                assert_eq!(headers.get("authorization").unwrap(), "Bearer caller-token");
                axum::Json(serde_json::json!({ "data": { "policy": {
                    "enabled": true, "maxBundleBytes": 1,
                    "defaultTtlDays": 30, "maxTtlDays": 90,
                    "allowedPurposes": ["colleague"],
                    "audience": { "users": true, "roles": true, "departments": false, "includeSubDepartments": false },
                    "supportRoleIds": [], "includeReasoning": false, "toolOutput": "none",
                    "secretHandling": "redact", "ownerCanDelete": true, "adminContentAccess": "full",
                    "ownerCanDownload": true
                }, "viewer": { "isAdmin": true } }}))
            }),
        );
    let base = serve(router).await;
    let http = reqwest::Client::new();
    let response = audience(
        ConsoleEndpoint {
            http: &http,
            base_url: &base,
            bearer: "Bearer caller-token".into(),
        },
        "ann b",
    )
    .await
    .unwrap();
    assert_eq!(response.users.len(), 1);
    assert_eq!(response.policy.max_ttl_days, 90);
    assert!(response.policy.owner_can_download);
    let wire = serde_json::to_value(&response).unwrap();
    assert!(wire.get("viewer").is_none());
    assert!(wire["policy"].get("adminContentAccess").is_none());
    assert_eq!(wire["users"][0]["displayName"], "Ann");
}

#[tokio::test]
async fn the_policy_carries_the_console_download_setting() {
    let router = Router::new().route(
        "/api/v1/session-export-policy",
        get(|| async {
            axum::Json(serde_json::json!({ "data": { "policy": {
                "enabled": false, "maxBundleBytes": 1,
                "defaultTtlDays": 30, "maxTtlDays": 90,
                "allowedPurposes": ["colleague"],
                "audience": { "users": true, "roles": true, "departments": false, "includeSubDepartments": false },
                "supportRoleIds": [], "includeReasoning": false, "toolOutput": "none",
                "secretHandling": "redact", "ownerCanDelete": true, "adminContentAccess": "full",
                "ownerCanDownload": false
            }}}))
        }),
    );
    let base = serve(router).await;
    let http = reqwest::Client::new();
    let summary = policy(ConsoleEndpoint {
        http: &http,
        base_url: &base,
        bearer: "Bearer caller-token".into(),
    })
    .await
    .unwrap();
    assert!(!summary.owner_can_download);
    assert!(!summary.enabled);
}

#[tokio::test]
async fn a_policy_without_the_download_setting_refuses_downloads() {
    let router = Router::new().route(
        "/api/v1/session-export-policy",
        get(|| async {
            axum::Json(serde_json::json!({ "data": { "policy": {
                "enabled": true, "maxBundleBytes": 1,
                "defaultTtlDays": 30, "maxTtlDays": 90,
                "allowedPurposes": ["colleague"],
                "audience": { "users": true, "roles": true, "departments": false, "includeSubDepartments": false },
                "supportRoleIds": [], "includeReasoning": false, "toolOutput": "none",
                "secretHandling": "redact", "ownerCanDelete": true, "adminContentAccess": "full"
            }}}))
        }),
    );
    let base = serve(router).await;
    let http = reqwest::Client::new();
    let summary = policy(ConsoleEndpoint {
        http: &http,
        base_url: &base,
        bearer: "Bearer caller-token".into(),
    })
    .await
    .unwrap();
    assert!(!summary.owner_can_download);
    assert!(summary.enabled);
}

#[tokio::test]
async fn register_sends_one_idempotency_key_per_share() {
    let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let record = seen.clone();
    let router = Router::new().route(
        "/internal/v1/gateway/session-exports",
        post(move |headers: HeaderMap| {
            let record = record.clone();
            async move {
                record.lock().unwrap().push(
                    headers
                        .get("idempotency-key")
                        .and_then(|value| value.to_str().ok())
                        .map(str::to_string),
                );
                (
                    StatusCode::CREATED,
                    axum::Json(serde_json::json!({ "data": {
                        "exportId": Uuid::nil(), "ownerUserId": Uuid::nil(),
                        "purpose": "colleague", "expiresAt": "2030-01-01T00:00:00Z"
                    }})),
                )
            }
        }),
    );
    let base = serve(router).await;
    let http = reqwest::Client::new();
    let request = gateway_core::session_export::SessionExportRegisterRequest::new(
        viewer(),
        String::from("Title"),
        ellmgate_gateway_api::share::SharePurpose::Colleague,
        None,
        ellmgate_gateway_api::share::ShareGrants::default(),
    );
    for _ in 0..2 {
        register(
            ConsoleEndpoint {
                http: &http,
                base_url: &base,
                bearer: "Bearer svc".into(),
            },
            &request,
        )
        .await
        .unwrap();
    }
    let keys = seen.lock().unwrap().clone();
    assert_eq!(keys.len(), 2);
    for key in &keys {
        assert!(
            key.as_deref()
                .is_some_and(|key| Uuid::parse_str(key).is_ok_and(|id| id.get_version_num() == 7))
        );
    }
    assert_ne!(keys[0], keys[1], "each share action mints its own key");
}
