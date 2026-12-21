use axum::Router;
use axum::body::Body;
use axum::http::{Method, Request, StatusCode, header};
use base64::Engine as _;
use serde_json::Value;
use tower::ServiceExt;

use crate::AppState;
use crate::auth::ExpectedCredentials;
use crate::origin_guard::AllowedOrigins;
use crate::route_catalog::{ROUTES, RouteSpec, StorageGuard, Verb};
use crate::serve_layers::{ServeSecurity, secured};
use crate::storage::Storage;

#[path = "http_sessions_tests.rs"]
mod sessions;

#[path = "http_fixture_tests.rs"]
mod fixtures;

#[path = "http_idor_tests.rs"]
mod idor;

#[path = "http_correlation_tests.rs"]
mod correlation;

#[path = "http_commands_tests.rs"]
mod commands;

#[path = "http_lists_tests.rs"]
mod lists;

#[path = "http_policy_tests.rs"]
mod policy;

#[path = "http_lessons_tests.rs"]
mod lessons;

#[path = "http_sub_agents_tests.rs"]
mod sub_agents;

#[path = "http_trigger_results_tests.rs"]
mod trigger_results;

pub(super) const CLIENT: &str = "desktop/0.1.0; api=1; rev=1";
const USER: &str = "ellmgate:test-password";

pub(super) struct Engine {
    pub(super) router: Router,
    pub(super) root: std::path::PathBuf,
    pub(super) state: AppState,
}

impl Drop for Engine {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

fn scratch(label: &str) -> std::path::PathBuf {
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_nanos())
        .unwrap_or_default();
    std::env::temp_dir().join(format!("ellmgate-api-v1-{label}-{nonce}"))
}

fn engine_with(storage: Storage, root: std::path::PathBuf) -> Engine {
    let state = AppState {
        client: reqwest::Client::new(),
        storage,
    };
    let security = ServeSecurity {
        credentials: ExpectedCredentials::exactly(USER.to_string()),
        origins: AllowedOrigins::for_engine(Some(4096), None)
            .expect("origins")
            .shared(),
        trusted_transport: true,
    };
    Engine {
        router: secured(super::v1_routes(), state.clone(), security),
        root,
        state,
    }
}

pub(super) fn engine(label: &str) -> Engine {
    let root = scratch(label);
    engine_with(Storage::at(root.join("storage")), root)
}

fn locked_engine(label: &str) -> Engine {
    let root = scratch(label);
    engine_with(Storage::enterprise_at(root.join("storage")), root)
}

pub(super) fn basic() -> String {
    format!(
        "Basic {}",
        base64::engine::general_purpose::STANDARD.encode(USER)
    )
}

fn method_of(verb: Verb) -> Method {
    match verb {
        Verb::Get => Method::GET,
        Verb::Post => Method::POST,
        Verb::Put => Method::PUT,
        Verb::Patch => Method::PATCH,
        Verb::Delete => Method::DELETE,
    }
}

fn sample_path(spec: &RouteSpec, id: &str) -> String {
    spec.path
        .split('/')
        .map(|segment| match segment.strip_prefix(':') {
            Some(_) => id.to_string(),
            None => segment.to_string(),
        })
        .collect::<Vec<_>>()
        .join("/")
}

pub(super) struct Sent {
    pub(super) status: StatusCode,
    pub(super) headers: axum::http::HeaderMap,
    pub(super) body: Value,
}

pub(super) async fn send(router: &Router, request: Request<Body>) -> Sent {
    let response = router
        .clone()
        .oneshot(request)
        .await
        .expect("the router answers");
    let status = response.status();
    let headers = response.headers().clone();
    let bytes = axum::body::to_bytes(response.into_body(), 1024 * 1024)
        .await
        .unwrap_or_default();
    Sent {
        status,
        headers,
        body: serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    }
}

pub(super) fn request(method: Method, path: &str) -> axum::http::request::Builder {
    Request::builder()
        .method(method)
        .uri(path)
        .header(header::HOST, "127.0.0.1:4096")
}

pub(super) fn authorised(method: Method, path: &str) -> axum::http::request::Builder {
    request(method, path)
        .header(header::AUTHORIZATION, basic())
        .header("x-ellmgate-client", CLIENT)
}

fn assert_envelope(sent: &Sent, code: &str, context: &str) {
    assert_eq!(sent.body["error"]["code"], code, "{context}: {}", sent.body);
    assert_eq!(
        sent.body["error"]["status"],
        sent.status.as_u16(),
        "{context}"
    );
    assert_eq!(
        sent.headers
            .get("x-ellmgate-error-code")
            .and_then(|value| value.to_str().ok()),
        Some(code),
        "{context}"
    );
    assert!(
        sent.body["error"]["message"]
            .as_str()
            .is_some_and(|text| !text.is_empty())
    );
}

#[tokio::test]
async fn every_route_needs_credentials_and_answers_with_the_envelope() {
    let engine = engine("unauthenticated");
    for spec in ROUTES {
        let path = sample_path(spec, "sn_00000000000000000000000000");
        let sent = send(
            &engine.router,
            request(method_of(spec.verb), &path)
                .header("x-ellmgate-client", CLIENT)
                .body(Body::empty())
                .expect("request"),
        )
        .await;
        assert_eq!(
            sent.status,
            StatusCode::UNAUTHORIZED,
            "{}",
            spec.operation_id
        );
        assert_envelope(&sent, "unauthorized", spec.operation_id);
        assert!(
            sent.headers
                .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
                .is_none()
        );
        assert_eq!(
            sent.headers
                .get("x-ellmgate-api-revision")
                .and_then(|value| value.to_str().ok()),
            Some(super::API_REVISION.to_string().as_str())
        );
        assert_eq!(
            sent.headers
                .get(header::CACHE_CONTROL)
                .and_then(|value| value.to_str().ok()),
            Some("no-store")
        );
    }
}

#[tokio::test]
async fn every_route_refuses_a_foreign_origin() {
    let engine = engine("origin");
    for spec in ROUTES {
        let path = sample_path(spec, "sn_00000000000000000000000000");
        let sent = send(
            &engine.router,
            authorised(method_of(spec.verb), &path)
                .header(header::ORIGIN, "https://evil.example")
                .body(Body::empty())
                .expect("request"),
        )
        .await;
        assert_eq!(sent.status, StatusCode::FORBIDDEN, "{}", spec.operation_id);
        assert_envelope(&sent, "origin_forbidden", spec.operation_id);
        assert!(
            sent.headers
                .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
                .is_none()
        );
    }
}

#[tokio::test]
async fn the_client_handshake_refuses_missing_foreign_and_newer_clients() {
    let engine = engine("handshake");
    for (client, code) in [
        (None, "client_api_unsupported"),
        (Some("vscode/2.0.0; api=2; rev=1"), "client_api_unsupported"),
        (Some("tui/0.1.0; api=1"), "client_api_unsupported"),
        (Some("tui/0.1.0; api=1; rev=999"), "engine_update_required"),
    ] {
        let mut builder =
            request(Method::GET, "/api/v1/system/version").header(header::AUTHORIZATION, basic());
        if let Some(client) = client {
            builder = builder.header("x-ellmgate-client", client);
        }
        let sent = send(
            &engine.router,
            builder.body(Body::empty()).expect("request"),
        )
        .await;
        assert_eq!(sent.status, StatusCode::CONFLICT, "{client:?}");
        assert_envelope(&sent, code, code);
    }
}

#[tokio::test]
async fn the_version_reports_the_release_api_revision_and_health_reports_no_version() {
    let engine = engine("version");
    let version = send(
        &engine.router,
        authorised(Method::GET, "/api/v1/system/version")
            .body(Body::empty())
            .expect("request"),
    )
    .await;
    assert_eq!(version.status, StatusCode::OK);
    assert_eq!(version.body["data"]["product"], "ellmgate");
    assert_eq!(
        version.body["data"]["api"]["revision"],
        ellmgate_product_version::API_REVISION
    );
    assert_eq!(version.body["data"]["api"]["version"], 1);
    let health = send(
        &engine.router,
        authorised(Method::GET, "/api/v1/system/health")
            .body(Body::empty())
            .expect("request"),
    )
    .await;
    assert_eq!(health.status, StatusCode::OK);
    assert_eq!(health.body["data"]["status"], "ok");
    assert_eq!(health.body["data"]["storage"]["state"], "ready");
    assert!(!health.body.to_string().contains("version"));
}

#[tokio::test]
async fn every_workspace_scoped_route_refuses_a_bad_workspace() {
    let engine = engine("workspace");
    for spec in ROUTES.iter().filter(|spec| spec.workspace_scoped) {
        let path = sample_path(spec, "sn_00000000000000000000000000");
        for workspace in [
            "relative%2Fpath",
            "%2Fhome%2F..%2Fetc",
            "%2Fhome%00",
            "%2Fbad%2",
        ] {
            let sent = send(
                &engine.router,
                authorised(method_of(spec.verb), &path)
                    .header("x-ellmgate-workspace", workspace)
                    .body(Body::empty())
                    .expect("request"),
            )
            .await;
            assert_eq!(
                sent.status,
                StatusCode::BAD_REQUEST,
                "{} {workspace}",
                spec.operation_id
            );
            assert_envelope(&sent, "invalid_workspace", spec.operation_id);
        }
    }
}

#[tokio::test]
async fn unmatched_paths_still_need_credentials_and_then_answer_not_found() {
    let engine = engine("unmatched");
    for path in [
        "/global/health",
        "/session",
        "/tui/publish",
        "/api/v1/nope",
        "/api/v2/sessions",
    ] {
        let anonymous = send(
            &engine.router,
            request(Method::GET, path)
                .body(Body::empty())
                .expect("request"),
        )
        .await;
        assert_eq!(anonymous.status, StatusCode::UNAUTHORIZED, "{path}");
        let sent = send(
            &engine.router,
            authorised(Method::GET, path)
                .body(Body::empty())
                .expect("request"),
        )
        .await;
        assert_eq!(sent.status, StatusCode::NOT_FOUND, "{path}");
        assert_envelope(&sent, "not_found", path);
        assert_eq!(sent.body["error"]["details"]["resource"], "route");
    }
}

#[tokio::test]
async fn every_identifier_route_rejects_a_malformed_id() {
    let engine = engine("ids");
    for spec in ROUTES.iter().filter(|spec| {
        spec.id_params
            .iter()
            .any(|(_, param)| matches!(param, crate::route_catalog::Param::Id(_)))
    }) {
        let path = sample_path(spec, "ses_legacy_1");
        let sent = send(
            &engine.router,
            authorised(method_of(spec.verb), &path)
                .body(Body::empty())
                .expect("request"),
        )
        .await;
        assert_eq!(
            sent.status,
            StatusCode::BAD_REQUEST,
            "{}",
            spec.operation_id
        );
        assert_envelope(&sent, "invalid_id", spec.operation_id);
    }
}

#[tokio::test]
async fn every_guarded_route_answers_storage_locked_while_storage_is_locked() {
    let engine = locked_engine("locked");
    for spec in ROUTES
        .iter()
        .filter(|spec| spec.storage == StorageGuard::Guarded)
    {
        let path = sample_path(spec, "sn_00000000000000000000000000");
        let sent = send(
            &engine.router,
            authorised(method_of(spec.verb), &path)
                .body(Body::empty())
                .expect("request"),
        )
        .await;
        assert_eq!(
            sent.status,
            StatusCode::UNAUTHORIZED,
            "{}",
            spec.operation_id
        );
        if spec.needs_signed_in_session {
            assert_envelope(&sent, "sign_in_required", spec.operation_id);
            continue;
        }
        assert_envelope(&sent, "storage_locked", spec.operation_id);
        assert_eq!(sent.body["error"]["details"]["reason"], "no_active_sign_in");
    }
}

#[tokio::test]
async fn a_body_over_the_route_limit_is_payload_too_large() {
    let engine = engine("limit");
    let oversized = "x".repeat(8 * 1024);
    let sent = send(
        &engine.router,
        authorised(
            Method::POST,
            "/api/v1/sessions/sn_00000000000000000000000000/export-previews",
        )
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(format!(
            "{{\"surface\":\"desktop\",\"tag\":\"{oversized}\"}}"
        )))
        .expect("request"),
    )
    .await;
    assert_eq!(sent.status, StatusCode::PAYLOAD_TOO_LARGE, "{}", sent.body);
    assert_envelope(&sent, "payload_too_large", "previewSessionExport");
}
