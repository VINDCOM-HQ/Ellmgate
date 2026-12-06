use std::collections::BTreeSet;
use std::path::PathBuf;

use axum::http::Method;
use serde_json::Value;

use super::*;

const WRITE_CATALOG_ENV: &str = "ELLMGATE_WRITE_ROUTE_CATALOG";

fn sdk_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../sdk")
}

fn catalog_file() -> PathBuf {
    sdk_dir().join("contract/v1/route-catalog.json")
}

fn read_json(path: &PathBuf) -> Value {
    let text = std::fs::read_to_string(path).unwrap_or_default();
    serde_json::from_str(&text).unwrap_or(Value::Null)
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

fn concrete(pattern: &str) -> String {
    pattern
        .split('/')
        .map(|segment| match segment.strip_prefix(':') {
            Some(name) => format!("sample-{name}"),
            None => segment.to_string(),
        })
        .collect::<Vec<_>>()
        .join("/")
}

#[test]
fn the_committed_route_catalog_is_the_one_the_engine_writes() {
    let rendered = export::rendered();
    if std::env::var(WRITE_CATALOG_ENV).as_deref() == Ok("1") {
        std::fs::write(catalog_file(), &rendered).expect("the route catalog is written");
    }
    let committed = read_json(&catalog_file());
    let written: Value = serde_json::from_str(&rendered).expect("the catalog renders as JSON");
    assert_eq!(
        committed, written,
        "packages/sdk/contract/v1/route-catalog.json differs from route_catalog.rs; rerun with {WRITE_CATALOG_ENV}=1"
    );
}

#[test]
fn every_catalog_operation_is_an_openapi_operation_and_back() {
    let spec = read_json(&sdk_dir().join("openapi.v1.json"));
    let mut documented = BTreeSet::new();
    for (path, methods) in spec["paths"].as_object().into_iter().flatten() {
        for (method, operation) in methods.as_object().into_iter().flatten() {
            if let Some(id) = operation.get("operationId").and_then(Value::as_str) {
                documented.insert((method.to_uppercase(), path.to_string(), id.to_string()));
            }
        }
    }
    let catalogued: BTreeSet<(String, String, String)> = ROUTES
        .iter()
        .map(|spec| {
            (
                spec.verb.as_str().to_string(),
                export::catalog_json()["routes"]
                    .as_array()
                    .and_then(|routes| {
                        routes
                            .iter()
                            .find(|route| route["operationId"] == spec.operation_id)
                    })
                    .and_then(|route| route["path"].as_str())
                    .unwrap_or_default()
                    .to_string(),
                spec.operation_id.to_string(),
            )
        })
        .collect();
    assert_eq!(catalogued, documented);
}

#[test]
fn every_catalog_entry_is_unique_and_has_a_handler() {
    let ids: BTreeSet<&str> = ROUTES.iter().map(|spec| spec.operation_id).collect();
    assert_eq!(ids.len(), ROUTES.len(), "duplicate operation ids");
    let routes: BTreeSet<(&str, &str)> = ROUTES
        .iter()
        .map(|spec| (spec.verb.as_str(), spec.path))
        .collect();
    assert_eq!(routes.len(), ROUTES.len(), "duplicate method and path");
    assert_eq!(crate::api_v1::unrouted_operations(), Vec::<&str>::new());
}

#[test]
fn every_catalog_path_resolves_to_itself() {
    for spec in ROUTES {
        assert_eq!(
            pattern_for(&concrete(spec.path)),
            Some(spec.path),
            "{}",
            spec.path
        );
        assert_eq!(
            find(&method_of(spec.verb), &concrete(spec.path)),
            Some(spec),
            "{}",
            spec.path
        );
    }
}

#[test]
fn every_route_lives_under_the_v1_base_and_names_its_parameters() {
    for spec in ROUTES {
        assert!(spec.path.starts_with("/api/v1/"), "{}", spec.path);
        let named: BTreeSet<&str> = spec
            .path
            .split('/')
            .filter_map(|segment| segment.strip_prefix(':'))
            .collect();
        let classified: BTreeSet<&str> = spec.id_params.iter().map(|(name, _)| *name).collect();
        assert_eq!(named, classified, "{}", spec.path);
    }
}

#[test]
fn only_terminal_creation_needs_a_sign_in_and_reads_are_not_user_actions() {
    for spec in ROUTES {
        assert_eq!(
            spec.needs_signed_in_session,
            spec.operation_id == "createTerminal",
            "{}",
            spec.operation_id
        );
        if spec.verb == Verb::Get {
            assert_ne!(spec.activity, Activity::UserAction, "{}", spec.operation_id);
        }
    }
}

#[test]
fn the_bot_worker_subset_is_exactly_what_the_bot_host_serves() {
    let worker: BTreeSet<&str> = ROUTES
        .iter()
        .filter(|spec| spec.bot_worker)
        .map(|spec| spec.operation_id)
        .collect();
    assert_eq!(
        worker,
        BTreeSet::from([
            "getSystemHealth",
            "streamWorkspaceEvents",
            "createSession",
            "cancelTurn",
            "startTurn",
            "getMessage",
            "decideApproval",
            "answerQuestion",
            "dismissQuestion",
        ])
    );
}

#[test]
fn the_bot_worker_lookup_answers_only_catalogued_bot_routes() {
    let session = "sn_01jcz8k3m5n6p7q8r9s0t00001";
    assert_eq!(
        bot_worker_operation(&Method::POST, &format!("/api/v1/sessions/{session}/turns")),
        Some("startTurn")
    );
    assert_eq!(
        bot_worker_operation(
            &Method::POST,
            &format!("/api/v1/sessions/{session}/messages")
        ),
        None
    );
    assert_eq!(
        bot_worker_operation(
            &Method::GET,
            &format!("/api/v1/sessions/{session}/messages/mg_01jcz8k3m5n6p7q8r9s0t00002")
        ),
        Some("getMessage")
    );
    assert_eq!(
        bot_worker_operation(&Method::GET, "/api/v1/events"),
        Some("streamWorkspaceEvents")
    );
    assert_eq!(
        bot_worker_operation(
            &Method::GET,
            &format!("/api/v1/sessions/{session}/messages")
        ),
        None
    );
    assert_eq!(
        bot_worker_operation(&Method::GET, &format!("/api/v1/sessions/{session}")),
        None
    );
    assert_eq!(
        bot_worker_operation(&Method::POST, "/api/v1/sessions/"),
        None
    );
    assert_eq!(
        bot_worker_operation(&Method::POST, "/api/v1//sessions"),
        None
    );
    let listed: BTreeSet<&str> = bot_worker_operations().into_iter().collect();
    let flagged: BTreeSet<&str> = ROUTES
        .iter()
        .filter(|spec| spec.bot_worker)
        .map(|spec| spec.operation_id)
        .collect();
    assert_eq!(listed, flagged);
}

#[test]
fn static_segments_win_over_parameters() {
    assert_eq!(
        pattern_for("/api/v1/workspaces/current"),
        Some("/api/v1/workspaces/current")
    );
    assert_eq!(
        pattern_for("/api/v1/sessions/sn_1"),
        Some("/api/v1/sessions/:sessionId")
    );
    assert_eq!(
        pattern_for("/api/v1/session-activity"),
        Some("/api/v1/session-activity")
    );
    assert_eq!(
        pattern_for("/api/v1/mcp-inventory"),
        Some("/api/v1/mcp-inventory")
    );
}

fn free_text_parameter(spec: &RouteSpec, name: &str) -> bool {
    spec.id_params
        .iter()
        .any(|(param, kind)| *param == name && matches!(kind, Param::Opaque(_)))
}

#[test]
fn no_literal_segment_sits_beside_a_free_text_parameter() {
    let clashes: Vec<(&str, &str)> = ROUTES
        .iter()
        .flat_map(|spec| {
            let segments: Vec<&str> = spec.path.split('/').collect();
            segments
                .iter()
                .enumerate()
                .filter_map(|(index, segment)| {
                    let name = segment.strip_prefix(':')?;
                    free_text_parameter(spec, name).then_some(index)
                })
                .flat_map(|index| {
                    let prefix = segments[..index].join("/");
                    ROUTES.iter().filter_map(move |other| {
                        let theirs: Vec<&str> = other.path.split('/').collect();
                        let literal = theirs
                            .get(index)
                            .is_some_and(|segment| !segment.starts_with(':'));
                        (literal && theirs.len() > index && theirs[..index].join("/") == prefix)
                            .then_some((spec.path, other.path))
                    })
                })
                .collect::<Vec<_>>()
        })
        .collect();
    assert!(clashes.is_empty(), "{clashes:?}");
}

#[test]
fn unrouted_paths_have_no_entry_and_no_policy_of_their_own() {
    for path in [
        "/",
        "/session",
        "/global/health",
        "/tui/publish",
        "/session/sn_1/share",
        "/api/v1/sessions//cancel",
        "/api/v1/sessions/a/b/c/d/e/f",
    ] {
        assert_eq!(pattern_for(path), None, "{path}");
        assert!(!locked_when_expired(&Method::GET, path), "{path}");
        assert!(!storage_guarded(&Method::GET, path), "{path}");
        assert!(!is_user_action(&Method::POST, path), "{path}");
    }
}

#[test]
fn commands_are_noun_sub_resources_never_verbs() {
    for spec in ROUTES {
        let last = spec.path.rsplit('/').next().unwrap_or_default();
        assert!(
            !matches!(
                last,
                "refresh" | "reset" | "rewind-preview" | "export-preview"
            ),
            "{}",
            spec.path
        );
    }
    for (verb, path, operation) in [
        (
            Verb::Post,
            "/api/v1/provisioning/refreshes",
            "refreshProvisioning",
        ),
        (
            Verb::Post,
            "/api/v1/workspaces/current/worktrees/:worktreeName/resets",
            "resetWorktree",
        ),
        (
            Verb::Post,
            "/api/v1/sessions/:sessionId/rewind-previews",
            "previewRewind",
        ),
        (
            Verb::Post,
            "/api/v1/sessions/:sessionId/export-previews",
            "previewSessionExport",
        ),
    ] {
        let spec = ROUTES
            .iter()
            .find(|spec| spec.operation_id == operation)
            .unwrap_or_else(|| panic!("{operation} is catalogued"));
        assert_eq!((spec.verb, spec.path), (verb, path));
    }
}
