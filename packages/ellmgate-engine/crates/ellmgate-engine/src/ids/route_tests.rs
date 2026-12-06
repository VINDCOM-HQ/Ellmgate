use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode};
use ellmgate_safe_remove::ScratchDir;
use serde_json::{Value, json};
use tower::ServiceExt;

use super::route_guard::{Param, routes};
use super::*;
use crate::AppState;
use crate::storage::Storage;

const VALID_SESSION: &str = "sn_01jcz00000000000000000test";
const VALID_MESSAGE: &str = "mg_01jcz00000000000000000test";
const VALID_PART: &str = "bk_01jcz00000000000000000test";
const VALID_CHECKPOINT: &str = "cp_01jcz00000000000000000test";
const VALID_PTY: &str = "tm_01jcz00000000000000000test";
const VALID_APPROVAL: &str = "ap_01jcz00000000000000000test";
const VALID_QUESTION: &str = "qn_01jcz00000000000000000test";
const VALID_PROJECT: &str = "0123456789abcdef0123456789abcdef01234567";
const VALID_FACT: &str = "mem_0123456789abcdef";
const SENTINEL: &str = "sentinel-record";

const HOSTILE_SEGMENTS: [(&str, &str); 16] = [
    ("dot-dot", "%2E%2E"),
    ("dot", "%2E"),
    ("encoded-slash", "a%2Fb"),
    ("encoded-backslash", "a%5Cb"),
    ("traversal", "%2E%2E%2F%2E%2E%2Fetc"),
    ("windows-traversal", "%2E%2E%5C%2E%2E%5Cetc"),
    ("nul-byte", "ses_0123456789abABCDEFGHIJ01%003"),
    ("newline", "ses_0123456789abABCDEFGHIJ01%0A3"),
    ("escape", "%1B%5B31m"),
    ("device-con", "CON"),
    ("device-nul", "nul"),
    ("device-com1", "COM1.txt"),
    ("drive", "C%3A"),
    ("cyrillic-s", "%D1%95es_0123456789abABCDEFGHIJ0123"),
    ("fullwidth-dots", "%EF%BC%8E%EF%BC%8E"),
    ("zero-width", "ses_0123456789abABCDEFGHIJ0123%E2%80%8B"),
];

struct Fixture {
    _scratch: ScratchDir,
    state: AppState,
    app: Router,
    directory: String,
}

impl Fixture {
    fn new(label: &str) -> Self {
        let scratch = ScratchDir::new(label).unwrap_or_else(|error| panic!("{error}"));
        let state = AppState {
            client: reqwest::Client::new(),
            storage: Storage::at(scratch.path().join("storage")),
        };
        crate::store::test_support::put_project(
            &state.storage,
            &json!({ "id": SENTINEL, "kept": true }),
        );
        let workspace = scratch.path().join("workspace");
        std::fs::create_dir_all(&workspace).unwrap_or_else(|error| panic!("{error}"));
        let app = crate::api_v1::v1_routes().with_state(state.clone());
        Self {
            directory: workspace.to_string_lossy().into_owned(),
            _scratch: scratch,
            state,
            app,
        }
    }

    async fn send(&self, method: &str, uri: &str, body: Value) -> (StatusCode, String) {
        let request = Request::builder()
            .method(method)
            .uri(uri)
            .header("content-type", "application/json")
            .header(
                "x-ellmgate-workspace",
                crate::api_v1::workspace_header::encode(&self.directory),
            )
            .body(Body::from(body.to_string()))
            .unwrap_or_else(|error| panic!("{error}"));
        let response = self
            .app
            .clone()
            .oneshot(request)
            .await
            .unwrap_or_else(|error| panic!("{error}"));
        let status = response.status();
        let bytes = axum::body::to_bytes(response.into_body(), 1024 * 1024)
            .await
            .unwrap_or_default();
        (status, String::from_utf8_lossy(&bytes).into_owned())
    }

    fn storage_untouched(&self) {
        assert!(self.state.storage.ensure_access().is_ok());
        assert_eq!(
            crate::store::test_support::project(&self.state.storage, SENTINEL),
            Some(json!({ "id": SENTINEL, "kept": true }))
        );
    }

    async fn create_session(&self, body: Value) -> String {
        let (status, text) = self.send("POST", "/api/v1/sessions", body).await;
        assert_eq!(status, StatusCode::CREATED, "{text}");
        let value: Value = serde_json::from_str(&text).unwrap_or_else(|error| panic!("{error}"));
        value["data"]["id"].as_str().unwrap_or_default().to_string()
    }
}

fn valid_for(param: Param) -> &'static str {
    match param {
        Param::Opaque(_) => "opaque",
        Param::Id(IdKind::Session) => VALID_SESSION,
        Param::Id(IdKind::Message) => VALID_MESSAGE,
        Param::Id(IdKind::Part) => VALID_PART,
        Param::Id(IdKind::Checkpoint) => VALID_CHECKPOINT,
        Param::Id(IdKind::Pty) => VALID_PTY,
        Param::Id(IdKind::Project) => VALID_PROJECT,
        Param::Id(IdKind::Worktree) => "brave-otter",
        Param::Id(IdKind::MemoryFact) => VALID_FACT,
        Param::Id(IdKind::Approval) => VALID_APPROVAL,
        Param::Id(IdKind::Question) => VALID_QUESTION,
    }
}

fn fill(route: &str, params: &[(&str, Param)], target: &str, value: &str) -> String {
    route
        .split('/')
        .map(|segment| match segment.strip_prefix(':') {
            Some(name) if name == target => value.to_string(),
            Some(name) => params
                .iter()
                .find(|(param, _)| *param == name)
                .map(|(_, kind)| valid_for(*kind).to_string())
                .unwrap_or_default(),
            None => segment.to_string(),
        })
        .collect::<Vec<_>>()
        .join("/")
}

fn methods_of(route: &str) -> Vec<&'static str> {
    crate::route_catalog::ROUTES
        .iter()
        .filter(|spec| spec.path == route)
        .map(|spec| spec.verb.as_str())
        .collect()
}

fn invalid_id_field(text: &str) -> Value {
    let body: Value = serde_json::from_str(text).unwrap_or_else(|_| panic!("{text}"));
    assert_eq!(body["error"]["code"], INVALID_ID_CODE, "{text}");
    body["error"]["details"]["field"].clone()
}

#[tokio::test]
async fn every_engine_id_path_parameter_on_every_route_rejects_hostile_values_with_a_generic_400() {
    let fixture = Fixture::new("ids-route-hostile");
    let overlong = format!("ses_{}", "a".repeat(5000));
    let mut checked = 0;
    for (route, params) in routes() {
        for (name, param) in params.iter() {
            let Param::Id(_) = param else {
                continue;
            };
            let field = name;
            for method in methods_of(route) {
                let mut cases: Vec<(&str, String)> = HOSTILE_SEGMENTS
                    .iter()
                    .map(|(label, value)| (*label, value.to_string()))
                    .collect();
                cases.push(("overlong", overlong.clone()));
                for (label, value) in cases {
                    let uri = fill(route, params, name, &value);
                    let (status, text) = fixture.send(method, &uri, json!({})).await;
                    assert_eq!(
                        status,
                        StatusCode::BAD_REQUEST,
                        "{method} {route} {name} {label}: {text}"
                    );
                    assert_eq!(invalid_id_field(&text), *field, "{route} {label}");
                    assert!(!text.contains("etc") && !text.contains("aaaa"), "{text}");
                    checked += 1;
                }
            }
        }
    }
    assert!(checked > 400, "only {checked} cases ran");
    fixture.storage_untouched();
}

#[tokio::test]
async fn an_unclassified_parameter_fails_closed() {
    let app: Router = Router::new()
        .route(
            "/unclassified/:thing",
            axum::routing::get(|| async { "reached" }),
        )
        .route_layer(axum::middleware::from_fn(guard));
    let response = app
        .oneshot(
            Request::builder()
                .uri("/unclassified/anything")
                .body(Body::empty())
                .unwrap_or_else(|error| panic!("{error}")),
        )
        .await
        .unwrap_or_else(|error| panic!("{error}"));
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn body_identifiers_are_rejected_before_any_storage_call() {
    let fixture = Fixture::new("ids-route-body");
    let session = fixture.create_session(json!({})).await;
    let hostile = [
        "",
        "..",
        "a/b",
        "a\\b",
        "CON",
        "x\u{0}y",
        "\u{0455}es",
        "ses_legacy",
    ];
    for value in hostile {
        let base = format!("/api/v1/sessions/{session}");
        let cases: Vec<(&str, String, Value, &str)> = vec![
            (
                "POST",
                String::from("/api/v1/sessions"),
                json!({ "parentId": value }),
                "parentId",
            ),
            (
                "POST",
                format!("{base}/turns"),
                json!({ "messageId": value, "blocks": [] }),
                "messageId",
            ),
            (
                "POST",
                format!("{base}/turns"),
                json!({ "blocks": [{ "id": value, "type": "text", "text": "hi" }] }),
                "blocks.id",
            ),
            (
                "POST",
                format!("{base}/turns"),
                json!({ "messageId": value, "blocks": [] }),
                "messageId",
            ),
            (
                "POST",
                format!("{base}/commands"),
                json!({ "commandName": "review", "arguments": "", "messageId": value }),
                "messageId",
            ),
            (
                "POST",
                format!("{base}/commands"),
                json!({ "commandName": "review", "arguments": "", "invocationBlockId": value }),
                "invocationBlockId",
            ),
            (
                "POST",
                format!("{base}/rewind"),
                json!({ "messageId": value }),
                "messageId",
            ),
            (
                "POST",
                format!("{base}/rewind"),
                json!({ "messageId": VALID_MESSAGE, "blockId": value }),
                "blockId",
            ),
            (
                "POST",
                format!("{base}/rewind-previews"),
                json!({ "messageId": value }),
                "messageId",
            ),
            (
                "POST",
                format!("{base}/forks"),
                json!({ "messageId": value }),
                "messageId",
            ),
            (
                "POST",
                format!("{base}/checkpoints"),
                json!({ "messageId": value, "name": "cp" }),
                "messageId",
            ),
        ];
        for (method, uri, body, field) in cases {
            let (status, text) = fixture.send(method, &uri, body).await;
            assert_eq!(
                status,
                StatusCode::BAD_REQUEST,
                "{uri} {field} {value:?}: {text}"
            );
            assert_eq!(invalid_id_field(&text), field, "{uri}");
        }
    }
    let messages = crate::session::assemble_messages(&fixture.state, &fixture.directory, &session);
    assert!(
        messages.is_empty(),
        "no message may be written: {messages:?}"
    );
    fixture.storage_untouched();
}

#[tokio::test]
async fn valid_identifiers_still_reach_their_handlers() {
    let fixture = Fixture::new("ids-route-valid");
    let session = fixture.create_session(json!({ "title": "kept" })).await;
    assert!(IdKind::Session.accepts(&session), "{session}");
    let base = format!("/api/v1/sessions/{session}");
    for (method, uri, body, expected) in [
        ("GET", base.clone(), json!({}), StatusCode::OK),
        (
            "PATCH",
            base.clone(),
            json!({ "title": "renamed" }),
            StatusCode::OK,
        ),
        ("GET", format!("{base}/messages"), json!({}), StatusCode::OK),
        ("GET", format!("{base}/children"), json!({}), StatusCode::OK),
        ("GET", format!("{base}/plan"), json!({}), StatusCode::OK),
        (
            "GET",
            format!("{base}/checkpoints"),
            json!({}),
            StatusCode::OK,
        ),
        (
            "POST",
            format!("{base}/turns/current/cancellation"),
            json!({}),
            StatusCode::NO_CONTENT,
        ),
    ] {
        let (status, text) = fixture.send(method, &uri, body).await;
        assert_eq!(status, expected, "{method} {uri}: {text}");
    }

    let child = fixture
        .create_session(json!({ "parentId": session.clone() }))
        .await;
    assert!(IdKind::Session.accepts(&child));

    let message = crate::id_mint::mint_string(crate::id_mint::EidKind::Message);
    let part = crate::id_mint::mint_string(crate::id_mint::EidKind::Block);
    let (status, text) = fixture
        .send(
            "POST",
            &format!("{base}/turns"),
            json!({ "messageId": message, "blocks": [{ "id": part, "type": "text", "text": "hello" }], "noReply": true }),
        )
        .await;
    assert_eq!(status, StatusCode::ACCEPTED, "{text}");
    assert!(
        crate::store::test_support::part(&fixture.state.storage, &fixture.directory, &part)
            .is_some()
    );
    let (status, text) = fixture
        .send("GET", &format!("{base}/messages/{message}"), json!({}))
        .await;
    assert_eq!(status, StatusCode::OK, "{text}");

    crate::store::test_support::put_project(&fixture.state.storage, &json!({ "id": "global" }));
    let (status, text) = fixture
        .send(
            "PATCH",
            "/api/v1/workspaces/global",
            json!({ "name": "home" }),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{text}");

    let (status, _) = fixture.send("DELETE", &base, json!({})).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    fixture.storage_untouched();
}

#[tokio::test]
async fn valid_but_unknown_identifiers_answer_404() {
    let fixture = Fixture::new("ids-route-unknown");
    let session = fixture.create_session(json!({})).await;
    let unknown = format!("/api/v1/sessions/{VALID_SESSION}");
    for (method, uri, body) in [
        ("GET", unknown.clone(), json!({})),
        ("PATCH", unknown.clone(), json!({ "title": "x" })),
        ("POST", format!("{unknown}/forks"), json!({})),
        (
            "POST",
            format!("{unknown}/rewind"),
            json!({ "messageId": VALID_MESSAGE }),
        ),
        (
            "POST",
            String::from("/api/v1/sessions"),
            json!({ "parentId": VALID_SESSION }),
        ),
        (
            "GET",
            format!("/api/v1/sessions/{session}/messages/{VALID_MESSAGE}"),
            json!({}),
        ),
        (
            "DELETE",
            format!("/api/v1/sessions/{session}/messages/{VALID_MESSAGE}/blocks/{VALID_PART}"),
            json!({}),
        ),
        (
            "PATCH",
            format!("/api/v1/workspaces/{VALID_PROJECT}"),
            json!({ "name": "x" }),
        ),
        ("GET", format!("/api/v1/terminals/{VALID_PTY}"), json!({})),
    ] {
        let (status, text) = fixture.send(method, &uri, body).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{method} {uri}: {text}");
    }
    assert!(
        crate::store::test_support::project(&fixture.state.storage, VALID_PROJECT).is_none(),
        "an unknown workspace must not be created by PATCH"
    );
    fixture.storage_untouched();
}

#[tokio::test]
async fn worktree_names_are_validated_before_git_or_storage() {
    let fixture = Fixture::new("ids-route-worktree");
    let overlong = "a".repeat(300);
    for name in [
        "..",
        "../..",
        "..\\..",
        "CON",
        "nul",
        "lpt1",
        "a\u{0}b",
        "line\nbreak",
        "\u{ff43}\u{ff4f}\u{ff4e}",
        "\u{0455}\u{0435}\u{0455}",
        overlong.as_str(),
    ] {
        let (status, text) = fixture
            .send(
                "POST",
                "/api/v1/workspaces/current/worktrees",
                json!({ "name": name }),
            )
            .await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{name:?}: {text}");
        assert_eq!(invalid_id_field(&text), "name", "{name:?}");
    }
    for name in ["My Feature", "feature/login", "../../escape"] {
        let (status, text) = fixture
            .send(
                "POST",
                "/api/v1/workspaces/current/worktrees",
                json!({ "name": name }),
            )
            .await;
        assert_eq!(status, StatusCode::CONFLICT, "{text}");
        let body: Value = serde_json::from_str(&text).unwrap_or_else(|_| panic!("{text}"));
        assert_eq!(body["error"]["code"], "worktree_failed", "{name}: {text}");
    }
    fixture.storage_untouched();
}
