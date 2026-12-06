use axum::body::Body;
use axum::http::{Method, StatusCode, header};
use ellmgate_eid::EidKind;
use serde_json::{Value, json};

use super::{Engine, Sent, authorised, engine, send};
use crate::ids::IdKind;
use crate::route_catalog::{Param, ROUTES, Verb};

fn workspace(engine: &Engine, name: &str, project: &str) -> String {
    let directory = engine.root.join(name);
    std::fs::create_dir_all(directory.join(".git")).expect("workspace");
    std::fs::write(directory.join(".git").join("ellmgate"), project).expect("project id");
    crate::api_v1::workspace_header::encode(&directory.to_string_lossy())
}

async fn call(engine: &Engine, method: Method, path: &str, ws: &str, body: Option<Value>) -> Sent {
    let builder = authorised(method, path).header("x-ellmgate-workspace", ws);
    let (builder, body) = match body {
        Some(value) => (
            builder.header(header::CONTENT_TYPE, "application/json"),
            Body::from(value.to_string()),
        ),
        None => (builder, Body::empty()),
    };
    send(&engine.router, builder.body(body).expect("request")).await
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

fn exchange_body(operation: &str) -> Option<Value> {
    let folder = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../../sdk/contract/v1/exchanges");
    let mut names: Vec<std::path::PathBuf> = std::fs::read_dir(folder)
        .ok()?
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| {
            path.file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name.starts_with(&format!("{operation}.")))
        })
        .collect();
    names.sort();
    names.iter().find_map(|path| {
        let text = std::fs::read_to_string(path).ok()?;
        let case: Value = serde_json::from_str(&text).ok()?;
        case["request"].get("body").cloned()
    })
}

fn sample_id(kind: IdKind) -> Option<String> {
    let eid = match kind {
        IdKind::Message => EidKind::Message,
        IdKind::Part => EidKind::Block,
        IdKind::Checkpoint => EidKind::Checkpoint,
        _ => return None,
    };
    Some(crate::id_mint::mint_string(eid))
}

#[tokio::test]
async fn every_session_route_refuses_a_session_from_another_workspace() {
    let engine = engine("idor");
    let home = workspace(&engine, "home", &"a1".repeat(20));
    let other = workspace(&engine, "other", &"b2".repeat(20));
    let created = call(
        &engine,
        Method::POST,
        "/api/v1/sessions",
        &home,
        Some(json!({ "title": "Home only" })),
    )
    .await;
    assert_eq!(created.status, StatusCode::CREATED, "{}", created.body);
    let session = created.body["data"]["id"]
        .as_str()
        .unwrap_or_default()
        .to_string();
    assert_eq!(created.body["data"]["workspaceId"], "a1".repeat(20));
    let mut checked = 0usize;
    for spec in ROUTES
        .iter()
        .filter(|spec| spec.id_params.iter().any(|(name, _)| *name == "sessionId"))
    {
        let path = spec
            .path
            .split('/')
            .map(|segment| match segment.strip_prefix(':') {
                Some("sessionId") => Some(session.clone()),
                Some(name) => spec
                    .id_params
                    .iter()
                    .find(|(param, _)| *param == name)
                    .and_then(|(_, param)| match param {
                        Param::Id(kind) => sample_id(*kind),
                        _ => None,
                    }),
                None => Some(segment.to_string()),
            })
            .collect::<Option<Vec<_>>>();
        let Some(path) = path.map(|segments| segments.join("/")) else {
            continue;
        };
        let body = match spec.verb {
            Verb::Get | Verb::Delete => None,
            _ => Some(exchange_body(spec.operation_id).unwrap_or_else(|| json!({}))),
        };
        let sent = call(&engine, method_of(spec.verb), &path, &other, body).await;
        assert!(
            !sent.body.to_string().contains("Home only"),
            "{} leaked the session",
            spec.operation_id
        );
        let refused_by_policy = matches!(
            spec.operation_id,
            "previewSessionExport" | "createSessionExport"
        );
        let (status, code) = if refused_by_policy {
            (StatusCode::FORBIDDEN, "session_exports_disabled")
        } else {
            (StatusCode::NOT_FOUND, "not_found")
        };
        assert_eq!(sent.status, status, "{} {}", spec.operation_id, sent.body);
        assert_eq!(sent.body["error"]["code"], code, "{}", spec.operation_id);
        checked += 1;
    }
    assert!(checked > 20, "{checked}");
    let still = call(
        &engine,
        Method::GET,
        &format!("/api/v1/sessions/{session}"),
        &home,
        None,
    )
    .await;
    assert_eq!(still.status, StatusCode::OK, "{}", still.body);
    assert_eq!(still.body["data"]["title"], "Home only");
    assert_eq!(still.body["data"]["archivedAt"], Value::Null);
    let messages = call(
        &engine,
        Method::GET,
        &format!("/api/v1/sessions/{session}/messages"),
        &home,
        None,
    )
    .await;
    assert_eq!(messages.body["data"], json!([]), "{}", messages.body);
}
