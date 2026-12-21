use axum::body::Body;
use axum::http::{Method, Request, StatusCode};
use ellmgate_engine_api::catalog::AgentProfile;
use serde_json::{Value, json};
use tower::ServiceExt;

use super::CONFIG_FILE;
use super::test_support::transform_value;
use crate::AppState;
use crate::storage::Storage;

const PERSONA: &str = "colour-reviewer";
const PERSONA_COLOUR: &str = "#3DF5A7";

fn provisioned_config() -> Value {
    transform_value(&json!({
        "config": {
            "personas": [
                {
                    "name": PERSONA,
                    "role": "primary",
                    "prompt": "Review changes.",
                    "color": PERSONA_COLOUR,
                    "modelStrategy": "inherit",
                    "routingRules": [],
                    "permissions": []
                },
                {
                    "name": "plain-helper",
                    "role": "primary",
                    "prompt": "Help out.",
                    "modelStrategy": "inherit",
                    "routingRules": [],
                    "permissions": []
                }
            ]
        }
    }))
}

async fn agent_profiles(root: &std::path::Path) -> Vec<AgentProfile> {
    let project = root.join("project");
    std::fs::create_dir_all(&project).unwrap_or_else(|error| panic!("{error}"));
    let state = AppState {
        client: reqwest::Client::new(),
        storage: Storage::at(root.join("storage")),
    };
    let request = Request::builder()
        .method(Method::GET)
        .uri("/api/v1/agent-profiles")
        .header(
            "x-ellmgate-workspace",
            crate::api_v1::workspace_header::encode(&project.to_string_lossy()),
        )
        .body(Body::empty())
        .unwrap_or_else(|error| panic!("{error}"));
    let response = crate::api_v1::v1_routes()
        .with_state(state)
        .oneshot(request)
        .await
        .unwrap_or_else(|error| panic!("{error}"));
    assert_eq!(response.status(), StatusCode::OK);
    let bytes = axum::body::to_bytes(response.into_body(), 1024 * 1024)
        .await
        .unwrap_or_else(|error| panic!("{error}"));
    let body: Value = serde_json::from_slice(&bytes).unwrap_or_else(|error| panic!("{error}"));
    serde_json::from_value(body["data"].clone()).unwrap_or_else(|error| panic!("{body}: {error}"))
}

fn profile<'a>(profiles: &'a [AgentProfile], name: &str) -> &'a AgentProfile {
    profiles
        .iter()
        .find(|profile| profile.name == name)
        .unwrap_or_else(|| panic!("{name} is listed: {profiles:?}"))
}

#[test]
fn a_provisioned_persona_colour_reaches_the_agent_profiles() {
    let _lock = crate::config_get::managed_config_test_lock()
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let scratch = ellmgate_safe_remove::ScratchDir::new("persona-colour")
        .unwrap_or_else(|error| panic!("{error}"));
    let root = dunce::simplified(scratch.path()).to_path_buf();
    let managed = root.join("managed");
    std::fs::create_dir_all(&managed).unwrap_or_else(|error| panic!("{error}"));
    std::fs::write(managed.join(CONFIG_FILE), provisioned_config().to_string())
        .unwrap_or_else(|error| panic!("{error}"));
    let _scope = crate::enrollment::console::ManagedDirScope::enter(&managed);

    let profiles = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap_or_else(|error| panic!("{error}"))
        .block_on(agent_profiles(&root));

    let coloured = profile(&profiles, PERSONA);
    assert_eq!(coloured.color.as_deref(), Some(PERSONA_COLOUR));
    assert_eq!(coloured.managed, Some(true));
    assert_eq!(profile(&profiles, "plain-helper").color, None);
}
