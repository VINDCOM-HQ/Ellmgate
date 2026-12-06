use std::collections::BTreeSet;
use std::path::PathBuf;

use axum::body::Body;
use axum::http::{HeaderValue, Method, header};
use ellmgate_engine_api::EventFrame;
use serde_json::{Value, json};

use super::{Engine, basic, engine, locked_engine, request, send};
use crate::event_kind::EventKind;
use crate::route_catalog::{ROUTES, Verb};

fn contract_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../sdk/contract/v1")
}

fn read_json(path: PathBuf) -> Value {
    let text = std::fs::read_to_string(&path)
        .unwrap_or_else(|error| panic!("{}: {error}", path.display()));
    serde_json::from_str(&text).unwrap_or_else(|error| panic!("{}: {error}", path.display()))
}

fn exchange(name: &str) -> Value {
    read_json(
        contract_dir()
            .join("exchanges")
            .join(format!("{name}.json")),
    )
}

fn fixture(name: &str) -> Value {
    read_json(contract_dir().join("fixtures").join(format!("{name}.json")))
}

fn names_in(folder: &str) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(contract_dir().join(folder))
        .expect("the contract folder exists")
        .filter_map(Result::ok)
        .filter_map(|entry| {
            entry
                .file_name()
                .to_str()
                .and_then(|name| name.strip_suffix(".json"))
                .map(str::to_string)
        })
        .collect();
    names.sort();
    names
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

async fn replay(engine: &Engine, name: &str) -> (Value, super::Sent) {
    let case = exchange(name);
    let operation = case["operationId"].as_str().expect("operationId");
    let spec = ROUTES
        .iter()
        .find(|spec| spec.operation_id == operation)
        .unwrap_or_else(|| panic!("{operation} is in the catalog"));
    let params = &case["request"]["pathParams"];
    let path = spec
        .path
        .split('/')
        .map(|segment| match segment.strip_prefix(':') {
            Some(param) => params[param].as_str().unwrap_or_default().to_string(),
            None => segment.to_string(),
        })
        .collect::<Vec<_>>()
        .join("/");
    let mut builder = request(method_of(spec.verb), &path).header(header::AUTHORIZATION, basic());
    for (key, value) in case["request"]["headers"].as_object().into_iter().flatten() {
        let value = HeaderValue::from_str(value.as_str().unwrap_or_default()).expect("header");
        builder = builder.header(key.as_str(), value);
    }
    let sent = send(
        &engine.router,
        builder.body(Body::empty()).expect("request"),
    )
    .await;
    (case["response"].clone(), sent)
}

async fn assert_replays(engine: &Engine, name: &str) {
    let (expected, sent) = replay(engine, name).await;
    assert_eq!(
        Value::from(sent.status.as_u16()),
        expected["status"],
        "{name}: {}",
        sent.body
    );
    let echoed = sent
        .headers
        .get(ellmgate_engine_api::request_id::REQUEST_ID_HEADER)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
        .to_string();
    assert!(
        ellmgate_engine_api::request_id::is_uuid_v7(&echoed),
        "{name}: {echoed}"
    );
    let mut body = sent.body.clone();
    if let Some(error) = body.get_mut("error").and_then(Value::as_object_mut) {
        assert_eq!(
            error.remove("requestId"),
            Some(Value::from(echoed)),
            "{name}"
        );
    }
    assert_eq!(body, expected["body"], "{name}");
    assert_eq!(
        sent.headers
            .get("x-ellmgate-error-code")
            .and_then(|value| value.to_str().ok()),
        expected["body"]["error"]["code"].as_str(),
        "{name}"
    );
}

#[tokio::test]
async fn middleware_refusals_match_the_committed_exchanges_exactly() {
    let open = engine("fixture-open");
    for name in [
        "getSession.invalid-id",
        "getSystemVersion.client-api-unsupported",
        "getSystemVersion.client-too-new",
    ] {
        assert_replays(&open, name).await;
    }
    let locked = locked_engine("fixture-locked");
    assert_replays(&locked, "listSessions.storage-locked").await;
}

#[test]
fn every_exchange_names_a_catalog_operation_and_every_operation_has_an_exchange() {
    let exchanged: BTreeSet<String> = names_in("exchanges")
        .iter()
        .map(|name| {
            exchange(name)["operationId"]
                .as_str()
                .expect("operationId")
                .to_string()
        })
        .collect();
    let catalog: BTreeSet<String> = ROUTES
        .iter()
        .map(|spec| spec.operation_id.to_string())
        .collect();
    assert_eq!(exchanged, catalog);
}

#[test]
fn every_committed_event_frame_is_a_public_engine_event_and_back() {
    let fixtures: BTreeSet<String> = names_in("fixtures")
        .iter()
        .filter_map(|name| name.strip_prefix("EventFrame.").map(str::to_string))
        .collect();
    let public: BTreeSet<String> = EventKind::public_names()
        .into_iter()
        .map(str::to_string)
        .collect();
    assert_eq!(fixtures, public);
    for name in &fixtures {
        let committed = fixture(&format!("EventFrame.{name}"));
        let frame: EventFrame =
            serde_json::from_value(committed.clone()).expect("the fixture is a frame");
        assert_eq!(&frame.event, name);
        let decoded = frame
            .decode()
            .expect("the fixture decodes")
            .expect("a known event");
        let reframed = EventFrame::new(frame.workspace.clone(), &decoded).expect("frames");
        assert_eq!(
            serde_json::to_value(&reframed).expect("encodes"),
            committed,
            "{name}"
        );
    }
}

#[tokio::test]
async fn the_secret_preflight_payload_reaches_clients_as_session_secret_detected() {
    let committed = fixture("EventFrame.session.secret.detected");
    let workspace = committed["workspace"].as_str().expect("workspace");
    let data = &committed["data"];
    let published = json!({
        "sessionId": data["sessionId"],
        "reason": data["reason"],
        "blocked": data["blocked"],
        "findings": data["findings"],
    });
    let mut notices = crate::event_hub::subscribe();
    crate::security_api::publish_event(
        workspace,
        crate::security_api::EventKind::SessionSecretDetected,
        published,
    );
    let frame = loop {
        let notice = notices.recv().await.expect("the notice arrives");
        if notice.kind == Some(EventKind::SessionSecretDetected) && notice.directory == workspace {
            break notice.frame.expect("a public kind has a frame");
        }
    };
    assert_eq!(frame.event, "session.secret.detected");
    assert_eq!(serde_json::to_value(&frame).expect("encodes"), committed);
}

fn millis(stamp: &Value) -> u64 {
    stamp
        .as_str()
        .and_then(|text| ellmgate_engine_api::Timestamp::parse(text).ok())
        .map(ellmgate_engine_api::Timestamp::as_millis)
        .expect("fixture timestamp")
}

#[test]
fn a_stored_session_maps_to_the_committed_get_session_body() {
    let expected = exchange("getSession.basic")["response"]["body"]["data"].clone();
    let record = json!({
        "id": expected["id"],
        "projectId": expected["workspaceId"],
        "directory": expected["workspacePath"],
        "slug": expected["slug"],
        "title": expected["title"],
        "version": expected["engineVersion"],
        "time": { "created": millis(&expected["createdAt"]), "updated": millis(&expected["updatedAt"]) },
        "summary": {
            "additions": 1, "deletions": 1, "files": 1,
            "diffs": [{
                "file": "src/app.ts",
                "before": "export const a = 1\n",
                "after": "export const a = 2\n",
                "additions": 1, "deletions": 1, "status": "modified"
            }]
        },
        "permission": [{ "permission": "bash", "pattern": "git *", "action": "ask_allow_session" }],
    });
    let mapped = super::super::map::session::session(&record);
    assert_eq!(serde_json::to_value(&mapped).expect("encodes"), expected);
}

async fn listed_ids(engine: &Engine, path: &str, client: &str, key: &str) -> BTreeSet<String> {
    let directory = engine.root.join("workspace");
    let _ = std::fs::create_dir_all(&directory);
    let sent = send(
        &engine.router,
        request(Method::GET, path)
            .header(header::AUTHORIZATION, basic())
            .header("x-ellmgate-client", client)
            .header(
                "x-ellmgate-workspace",
                crate::api_v1::workspace_header::encode(&directory.to_string_lossy()),
            )
            .body(Body::empty())
            .expect("request"),
    )
    .await;
    assert_eq!(sent.status.as_u16(), 200, "{client} {path}: {}", sent.body);
    sent.body["data"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|item| item[key].as_str().map(str::to_string))
        .collect()
}

#[test]
fn tui_desktop_and_vscode_get_the_same_tools_and_agents_from_one_engine() {
    let _config = crate::config_get::managed_config_test_lock()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("a test runtime")
        .block_on(same_tools_and_agents_for_every_client());
}

async fn same_tools_and_agents_for_every_client() {
    let engine = engine("same-tool-set");
    let clients = [
        "tui/0.1.0; api=1; rev=1",
        "desktop/0.1.0; api=1; rev=1",
        "vscode/0.1.0; api=1; rev=1",
    ];
    let mut tool_sets = Vec::new();
    let mut agent_sets = Vec::new();
    for client in clients {
        tool_sets
            .push(listed_ids(&engine, "/api/v1/tools?modelId=claude-sonnet", client, "id").await);
        agent_sets.push(listed_ids(&engine, "/api/v1/agent-profiles", client, "name").await);
    }
    assert!(tool_sets[0].contains("read"), "{:?}", tool_sets[0]);
    assert!(tool_sets[0].contains("edit"), "{:?}", tool_sets[0]);
    assert!(!agent_sets[0].is_empty());
    assert!(
        tool_sets.iter().all(|set| set == &tool_sets[0]),
        "{tool_sets:?}"
    );
    assert!(
        agent_sets.iter().all(|set| set == &agent_sets[0]),
        "{agent_sets:?}"
    );
}
