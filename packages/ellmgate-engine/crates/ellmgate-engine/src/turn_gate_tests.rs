use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::{HeaderValue, StatusCode};
use serde_json::{Value, json};

use super::*;
use crate::AppState;
use crate::gateway::ERROR_CODE_HEADER;
use crate::turn_gate_fixture::ManagedFixture;

fn model(provider: &str, model: &str) -> ModelRef {
    ModelRef {
        provider_id: provider.to_string(),
        model_id: model.to_string(),
    }
}

fn catalogue_config() -> Value {
    json!({
        "model": "beta/b-configured",
        "provider": {
            "alpha": { "defaultModel": "gpt-5", "models": { "a-first": {}, "gpt-5": {}, "a-third": {} } },
            "beta": { "models": { "b-first": {}, "b-configured": {} } }
        }
    })
}

fn suggestion_ids(refusal: &Refusal) -> Vec<String> {
    match refusal {
        Refusal::ModelNotAvailable(suggestions) | Refusal::AgentModelNotAvailable(suggestions) => {
            suggestions
                .iter()
                .map(|entry| format!("{}/{}", entry.provider_id, entry.model_id))
                .collect()
        }
        Refusal::ConfigPending
        | Refusal::ConfigOfflineExpired
        | Refusal::DeviceKeyUnavailable(_)
        | Refusal::AgentNotAvailable
        | Refusal::EffortNotPermitted
        | Refusal::SignInRequired => Vec::new(),
    }
}

#[test]
fn an_offered_model_is_allowed() {
    let catalogue = Catalogue::from_config(&catalogue_config());
    assert_eq!(
        decide(Readiness::Ready, &catalogue, &[model("alpha", "a-third")]),
        None
    );
}

#[test]
fn a_turn_without_a_requested_model_is_allowed_once_configuration_is_ready() {
    let catalogue = Catalogue::from_config(&catalogue_config());
    assert_eq!(decide(Readiness::Ready, &catalogue, &[]), None);
}

#[test]
fn pending_configuration_refuses_before_the_model_is_considered() {
    let catalogue = Catalogue::from_config(&catalogue_config());
    assert_eq!(
        decide(Readiness::Pending, &catalogue, &[model("alpha", "a-first")]),
        Some(Refusal::ConfigPending)
    );
    assert_eq!(
        decide(Readiness::Pending, &catalogue, &[]),
        Some(Refusal::ConfigPending)
    );
}

#[test]
fn an_unoffered_model_is_refused_with_the_deployment_default_first() {
    let catalogue = Catalogue::from_config(&catalogue_config());
    let refusal = decide(Readiness::Ready, &catalogue, &[model("alpha", "gone")])
        .expect("an unoffered model must be refused");
    assert_eq!(
        suggestion_ids(&refusal),
        vec![
            "beta/b-configured",
            "alpha/gpt-5",
            "alpha/a-first",
            "beta/b-first",
            "alpha/a-third",
        ]
    );
}

#[test]
fn without_a_configured_model_the_provider_default_leads() {
    let mut config = catalogue_config();
    config["model"] = json!("retired/model");
    let catalogue = Catalogue::from_config(&config);
    let refusal = decide(Readiness::Ready, &catalogue, &[model("x", "y")]).expect("refused");
    assert_eq!(suggestion_ids(&refusal)[0], "alpha/gpt-5");
}

#[test]
fn a_model_offered_by_another_provider_is_still_refused() {
    let catalogue = Catalogue::from_config(&catalogue_config());
    assert!(decide(Readiness::Ready, &catalogue, &[model("beta", "a-first")]).is_some());
}

#[test]
fn every_requested_model_must_be_offered() {
    let catalogue = Catalogue::from_config(&catalogue_config());
    assert!(
        decide(
            Readiness::Ready,
            &catalogue,
            &[model("alpha", "a-first"), model("alpha", "gone")]
        )
        .is_some()
    );
}

#[test]
fn suggestions_are_capped_at_ten() {
    let models: serde_json::Map<String, Value> = (0..25)
        .map(|index| (format!("m{index:02}"), json!({})))
        .collect();
    let config = json!({ "provider": { "p": { "models": models } } });
    let catalogue = Catalogue::from_config(&config);
    let refusal = decide(Readiness::Ready, &catalogue, &[model("p", "zz")]).expect("refused");
    let ids = suggestion_ids(&refusal);
    assert_eq!(ids.len(), MAX_SUGGESTIONS);
    let unique: std::collections::HashSet<&String> = ids.iter().collect();
    assert_eq!(unique.len(), ids.len());
}

#[test]
fn an_empty_catalogue_refuses_with_no_suggestions() {
    let catalogue = Catalogue::from_config(&json!({}));
    let refusal = decide(Readiness::Ready, &catalogue, &[model("p", "m")]).expect("refused");
    assert_eq!(refusal, Refusal::ModelNotAvailable(Vec::new()));
}

#[test]
fn a_prompt_body_names_its_model_and_empty_model_ids_are_ignored() {
    assert_eq!(
        ModelRef::from_prompt(&json!({ "model": { "providerId": "p", "modelId": "m" } })),
        Some(model("p", "m"))
    );
    assert_eq!(
        ModelRef::from_prompt(&json!({ "model": { "providerId": "p", "modelId": "" } })),
        None
    );
    assert_eq!(ModelRef::from_prompt(&json!({ "model": null })), None);
    assert_eq!(ModelRef::from_prompt(&json!({ "model": "p/m" })), None);
    assert_eq!(ModelRef::from_prompt(&json!({})), None);
}

async fn body_json(response: axum::response::Response) -> Value {
    let bytes = axum::body::to_bytes(response.into_body(), 1024 * 1024)
        .await
        .expect("body");
    serde_json::from_slice(&bytes).expect("json")
}

#[tokio::test]
async fn a_model_refusal_answers_409_with_the_contract_body_and_header() {
    let refusal = Refusal::ModelNotAvailable(vec![model("beta", "b-configured")]);
    let response = refusal.into_response();
    assert_eq!(response.status(), StatusCode::CONFLICT);
    assert_eq!(
        response.headers().get(ERROR_CODE_HEADER),
        Some(&HeaderValue::from_static(MODEL_NOT_AVAILABLE_CODE))
    );
    assert_eq!(
        response.headers().get("cache-control"),
        Some(&HeaderValue::from_static("no-store"))
    );
    assert_eq!(
        body_json(response).await,
        json!({
            "error": {
                "code": "model_not_available",
                "message": MODEL_NOT_AVAILABLE_MESSAGE,
                "status": 409,
                "details": { "suggestions": [{ "providerId": "beta", "modelId": "b-configured" }] }
            }
        })
    );
}

#[tokio::test]
async fn a_pending_refusal_answers_503_with_the_contract_body_and_header() {
    let response = Refusal::ConfigPending.into_response();
    assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(
        response.headers().get(ERROR_CODE_HEADER),
        Some(&HeaderValue::from_static(CONFIG_PENDING_CODE))
    );
    assert_eq!(
        body_json(response).await,
        json!({ "error": { "code": "config_pending", "message": CONFIG_PENDING_MESSAGE, "status": 503, "retryAfterSeconds": 5 } })
    );
}

#[test]
fn a_gateway_model_refusal_becomes_a_coded_session_error() {
    assert_eq!(
        gateway_refusal(Some("model_not_available")),
        Some(json!({
            "name": "ModelNotAvailableError",
            "data": { "message": MODEL_NOT_AVAILABLE_MESSAGE, "code": "model_not_available" }
        }))
    );
    assert_eq!(gateway_refusal(Some("policy_denied")), None);
    assert_eq!(gateway_refusal(None), None);
}

#[test]
fn a_pending_refusal_has_a_coded_session_error() {
    assert_eq!(
        Refusal::ConfigPending.session_error(),
        json!({
            "name": "ConfigPendingError",
            "data": { "message": CONFIG_PENDING_MESSAGE, "code": "config_pending" }
        })
    );
}

fn prompt_body(provider: &str, model: &str) -> Bytes {
    Bytes::from(
        json!({
            "model": { "providerId": provider, "modelId": model },
            "parts": [{ "type": "text", "text": "hello" }]
        })
        .to_string(),
    )
}

#[tokio::test]
async fn the_prompt_route_refuses_an_unoffered_model_before_writing_the_turn() {
    let fixture = ManagedFixture::new("prompt-409", false);
    let state = fixture.state();
    let response = crate::prompt::session_prompt(
        State(state.clone()),
        Path(String::from("ses_turn_gate_409")),
        fixture.headers(),
        prompt_body("gateway", "<script>opus</script>"),
    )
    .await;
    assert_eq!(response.status(), StatusCode::CONFLICT);
    assert_eq!(
        response.headers().get(ERROR_CODE_HEADER),
        Some(&HeaderValue::from_static(MODEL_NOT_AVAILABLE_CODE))
    );
    let body = body_json(response).await;
    assert_eq!(body["error"]["code"], "model_not_available");
    assert_eq!(
        body["error"]["details"]["suggestions"],
        json!([
            { "providerId": "gateway", "modelId": "sonnet" },
            { "providerId": "gateway", "modelId": "haiku" }
        ])
    );
    assert!(!body.to_string().contains("script"));
    assert!(crate::session::assemble_messages(&state, "", "ses_turn_gate_409").is_empty());
}

#[tokio::test]
async fn the_prompt_route_lets_an_offered_model_through_the_gate() {
    let fixture = ManagedFixture::new("prompt-ok", false);
    let response = crate::prompt::session_prompt(
        State(fixture.state()),
        Path(String::from("ses_turn_gate_ok")),
        fixture.headers(),
        prompt_body("gateway", "haiku"),
    )
    .await;
    assert_ne!(response.status(), StatusCode::CONFLICT);
    assert_ne!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert!(response.headers().get(ERROR_CODE_HEADER).is_none());
}

#[tokio::test]
async fn the_async_prompt_route_refuses_an_unoffered_model() {
    let fixture = ManagedFixture::new("async-409", false);
    let state = fixture.state();
    let response = crate::prompt::session_prompt_async(
        State(state.clone()),
        Path(String::from("ses_turn_gate_async")),
        fixture.headers(),
        prompt_body("gateway", "opus"),
    )
    .await;
    assert_eq!(response.status(), StatusCode::CONFLICT);
    assert_eq!(
        body_json(response).await["error"]["code"],
        "model_not_available"
    );
    assert!(crate::session::assemble_messages(&state, "", "ses_turn_gate_async").is_empty());
}

#[tokio::test]
async fn the_prompt_routes_answer_503_while_enrolled_configuration_is_pending() {
    let fixture = ManagedFixture::new("pending", true);
    let state = fixture.state();
    let sync = crate::prompt::session_prompt(
        State(state.clone()),
        Path(String::from("ses_turn_gate_pending")),
        fixture.headers(),
        prompt_body("gateway", "sonnet"),
    )
    .await;
    assert_eq!(sync.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(
        sync.headers().get(ERROR_CODE_HEADER),
        Some(&HeaderValue::from_static(CONFIG_PENDING_CODE))
    );
    assert_eq!(body_json(sync).await["error"]["code"], "config_pending");

    let asynchronous = crate::prompt::session_prompt_async(
        State(state.clone()),
        Path(String::from("ses_turn_gate_pending")),
        fixture.headers(),
        prompt_body("gateway", "sonnet"),
    )
    .await;
    assert_eq!(asynchronous.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert!(crate::session::assemble_messages(&state, "", "ses_turn_gate_pending").is_empty());
}

#[tokio::test]
async fn the_command_route_refuses_an_unoffered_model_and_pending_configuration() {
    let fixture = ManagedFixture::new("command-409", false);
    let state = fixture.state();
    let body = Bytes::from(
        json!({ "command": "review", "arguments": "", "model": "gateway/opus" }).to_string(),
    );
    let response = crate::prompt::session_command(
        State(state.clone()),
        Path(String::from("ses_turn_gate_command")),
        fixture.headers(),
        body,
    )
    .await;
    assert_eq!(response.status(), StatusCode::CONFLICT);
    assert_eq!(
        body_json(response).await["error"]["code"],
        "model_not_available"
    );
    assert!(crate::session::assemble_messages(&state, "", "ses_turn_gate_command").is_empty());
    drop(fixture);

    let pending = ManagedFixture::new("command-503", true);
    let response = crate::prompt::session_command(
        State(pending.state()),
        Path(String::from("ses_turn_gate_command_pending")),
        pending.headers(),
        Bytes::from(json!({ "command": "review", "arguments": "" }).to_string()),
    )
    .await;
    assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
}

#[tokio::test]
async fn the_command_route_accepts_an_offered_model_and_names_the_turn_message_at_once() {
    let fixture = ManagedFixture::new("command-accepted", false);
    crate::store::test_support::ensure_session(
        &fixture.state().storage,
        &directory_of(&fixture),
        "ses_turn_gate_command_ok",
    );
    let message_id = crate::id_mint::mint_string(crate::id_mint::EidKind::Message);
    let body = Bytes::from(
        json!({
            "command": "review",
            "arguments": "",
            "model": "gateway/haiku",
            "messageId": message_id,
        })
        .to_string(),
    );
    let response = crate::prompt::session_command(
        State(fixture.state()),
        Path(String::from("ses_turn_gate_command_ok")),
        fixture.headers(),
        body,
    )
    .await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(body_json(response).await["id"], message_id.as_str());
}

#[tokio::test]
async fn the_command_route_mints_the_turn_message_id_when_none_is_proposed() {
    let fixture = ManagedFixture::new("command-minted", false);
    crate::store::test_support::ensure_session(
        &fixture.state().storage,
        &directory_of(&fixture),
        "ses_turn_gate_command_minted",
    );
    let body = Bytes::from(
        json!({ "command": "review", "arguments": "", "model": "gateway/haiku" }).to_string(),
    );
    let response = crate::prompt::session_command(
        State(fixture.state()),
        Path(String::from("ses_turn_gate_command_minted")),
        fixture.headers(),
        body,
    )
    .await;
    assert_eq!(response.status(), StatusCode::OK);
    let id = body_json(response).await["id"]
        .as_str()
        .unwrap_or_default()
        .to_string();
    assert!(
        ellmgate_eid::is_eid(&id, ellmgate_eid::EidKind::Message),
        "{id}"
    );
}

fn steer_body(provider: &str, model: &str) -> Bytes {
    Bytes::from(
        json!({ "text": "also this", "model": { "providerId": provider, "modelId": model } })
            .to_string(),
    )
}

#[tokio::test]
async fn the_steer_route_refuses_an_unoffered_model_and_pending_configuration() {
    let fixture = ManagedFixture::new("steer-409", false);
    let state = fixture.state();
    let response = crate::prompt::session_steer(
        State(state.clone()),
        Path(String::from("ses_turn_gate_steer")),
        fixture.headers(),
        steer_body("gateway", "opus"),
    )
    .await;
    assert_eq!(response.status(), StatusCode::CONFLICT);
    assert_eq!(
        response.headers().get(ERROR_CODE_HEADER),
        Some(&HeaderValue::from_static(MODEL_NOT_AVAILABLE_CODE))
    );
    assert!(crate::session::assemble_messages(&state, "", "ses_turn_gate_steer").is_empty());
    drop(fixture);

    let pending = ManagedFixture::new("steer-503", true);
    let response = crate::prompt::session_steer(
        State(pending.state()),
        Path(String::from("ses_turn_gate_steer_pending")),
        pending.headers(),
        steer_body("gateway", "sonnet"),
    )
    .await;
    assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
}

#[tokio::test]
async fn the_steer_route_lets_an_offered_model_through() {
    let fixture = ManagedFixture::new("steer-ok", false);
    let state = fixture.state();
    crate::store::test_support::ensure_session(
        &state.storage,
        &directory_of(&fixture),
        "ses_turn_gate_steer_ok",
    );
    let response = crate::prompt::session_steer(
        State(state.clone()),
        Path(String::from("ses_turn_gate_steer_ok")),
        fixture.headers(),
        steer_body("gateway", "haiku"),
    )
    .await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        crate::session::assemble_messages(
            &state,
            &directory_of(&fixture),
            "ses_turn_gate_steer_ok"
        )
        .len(),
        1
    );
}

async fn store_turn(fixture: &ManagedFixture, session_id: &str, model: &str) {
    crate::store::test_support::ensure_session(
        &fixture.state().storage,
        &directory_of(fixture),
        session_id,
    );
    let body = Bytes::from(
        json!({
            "noReply": true,
            "model": { "providerId": "gateway", "modelId": model },
            "parts": [{ "type": "text", "text": "hello" }]
        })
        .to_string(),
    );
    let response = crate::prompt::session_prompt_async(
        State(fixture.state()),
        Path(session_id.to_string()),
        fixture.headers(),
        body,
    )
    .await;
    assert_eq!(response.status(), StatusCode::OK);
}

fn directory_of(fixture: &ManagedFixture) -> String {
    fixture.root.join("project").to_string_lossy().to_string()
}

async fn session_error_for(
    receiver: &mut tokio::sync::broadcast::Receiver<crate::event_hub::Notice>,
    session_id: &str,
) -> Value {
    loop {
        let event = receiver.recv().await.expect("bus event");
        if event.payload["type"] == "session.turn.failed"
            && event.payload["properties"]["sessionId"] == session_id
        {
            return event.payload["properties"]["error"].clone();
        }
    }
}

#[tokio::test]
async fn a_direct_turn_for_an_unoffered_model_fails_with_a_coded_session_error() {
    let fixture = ManagedFixture::new("loop-409", false);
    let session_id = "ses_turn_gate_loop";
    store_turn(&fixture, session_id, "opus").await;
    let directory = directory_of(&fixture);
    let mut receiver = crate::event_hub::subscribe();
    let error = crate::prompt::drive_session(
        &fixture.state(),
        &directory,
        session_id,
        &directory,
        &directory,
    )
    .await
    .expect_err("an unoffered model must not run");
    assert_eq!(
        refusal_of(&error),
        Some(&Refusal::ModelNotAvailable(vec![
            model("gateway", "sonnet"),
            model("gateway", "haiku"),
        ]))
    );
    let published = session_error_for(&mut receiver, session_id).await;
    assert_eq!(published["name"], "ModelNotAvailableError");
    assert_eq!(published["data"]["code"], "model_not_available");
}

#[tokio::test]
async fn a_direct_turn_while_configuration_is_pending_fails_with_config_pending() {
    let fixture = ManagedFixture::new("loop-503", true);
    let session_id = "ses_turn_gate_loop_pending";
    let directory = directory_of(&fixture);
    let state = fixture.state();
    crate::store::test_support::seed_message(
        &state.storage,
        &directory,
        &json!({
            "id": "msg_turn_gate_pending",
            "role": "user",
            "sessionId": session_id,
            "agent": "build",
            "model": { "providerId": "gateway", "modelId": "sonnet" },
            "time": { "created": 1 }
        }),
    );
    let mut receiver = crate::event_hub::subscribe();
    let error =
        crate::prompt::drive_session(&state, &directory, session_id, &directory, &directory)
            .await
            .expect_err("pending configuration must not run");
    assert_eq!(refusal_of(&error), Some(&Refusal::ConfigPending));
    assert_eq!(
        session_error_for(&mut receiver, session_id).await["name"],
        "ConfigPendingError"
    );
}

fn seed_parent_model(state: &AppState, directory: &str, session_id: &str, model_id: &str) {
    crate::store::test_support::seed_message(
        &state.storage,
        directory,
        &json!({
            "id": format!("msg_{session_id}"),
            "role": "assistant",
            "sessionId": session_id,
            "providerId": "gateway",
            "modelId": model_id,
            "time": { "created": 1 }
        }),
    );
}

fn child_sessions(state: &AppState, directory: &str, parent: &str) -> usize {
    crate::store::test_support::repo(&state.storage)
        .sessions(&crate::store::workspace_of(directory))
        .unwrap_or_default()
        .into_iter()
        .filter(|session| session.get("id").and_then(Value::as_str) != Some(parent))
        .count()
}

#[tokio::test]
async fn a_subagent_task_for_an_unoffered_model_returns_the_refusal_to_the_parent() {
    let fixture = ManagedFixture::new("task-409", false);
    let state = fixture.state();
    let directory = directory_of(&fixture);
    let parent = "ses_turn_gate_task_parent";
    seed_parent_model(&state, &directory, parent, "opus");
    let Err(error) = crate::tools::task_teammate::execute_task(
        &state,
        &directory,
        parent,
        &directory,
        &directory,
        &format!("msg_{parent}"),
        &json!({ "subagent_type": "general", "prompt": "do it", "description": "work" }),
    )
    .await
    else {
        panic!("the task must be refused");
    };
    assert!(matches!(
        refusal_of(&error),
        Some(Refusal::ModelNotAvailable(_))
    ));
    assert!(error.to_string().starts_with(MODEL_NOT_AVAILABLE_CODE));
    assert_eq!(child_sessions(&state, &directory, parent), 0);
}

#[tokio::test]
async fn a_subagent_task_while_configuration_is_pending_returns_config_pending() {
    let fixture = ManagedFixture::new("task-503", true);
    let state = fixture.state();
    let directory = directory_of(&fixture);
    let Err(error) = crate::tools::task_teammate::execute_task(
        &state,
        &directory,
        "ses_turn_gate_task_pending",
        &directory,
        &directory,
        "msg_pending",
        &json!({ "subagent_type": "general", "prompt": "do it" }),
    )
    .await
    else {
        panic!("the task must be refused");
    };
    assert_eq!(refusal_of(&error), Some(&Refusal::ConfigPending));
    assert_eq!(
        child_sessions(&state, &directory, "ses_turn_gate_task_pending"),
        0
    );
}

#[test]
fn a_refused_turn_error_carries_its_code_and_fixed_message() {
    let error = anyhow::Error::new(TurnRefused(Refusal::ConfigPending));
    assert_eq!(
        error.to_string(),
        format!("{CONFIG_PENDING_CODE}: {CONFIG_PENDING_MESSAGE}")
    );
    assert_eq!(refusal_of(&error), Some(&Refusal::ConfigPending));
    assert_eq!(refusal_of(&anyhow::anyhow!("other")), None);
}

#[tokio::test]
async fn teammates_for_an_unoffered_model_report_the_refusal_to_the_parent() {
    let fixture = ManagedFixture::new("teammate-409", false);
    let state = fixture.state();
    let directory = directory_of(&fixture);
    let parent = "ses_turn_gate_teammate_parent";
    seed_parent_model(&state, &directory, parent, "opus");
    let result = crate::tools::task_teammate::execute_teammate(
        &state,
        &directory,
        parent,
        &directory,
        &directory,
        &format!("msg_{parent}"),
        &json!({
            "tasks": [
                { "id": "a", "description": "one", "prompt": "x", "subagent_type": "general" },
                { "id": "b", "description": "two", "prompt": "y", "subagent_type": "general" }
            ]
        }),
    )
    .await
    .expect("teammate reports per-task outcomes");
    let refusal = format!("{MODEL_NOT_AVAILABLE_CODE}: {MODEL_NOT_AVAILABLE_MESSAGE}");
    assert_eq!(result.output.matches(&refusal).count(), 2);
    assert_eq!(child_sessions(&state, &directory, parent), 0);
}

#[test]
fn a_machine_admin_overlay_never_makes_an_unprovisioned_managed_device_ready() {
    use crate::managed_overlay::{ManagedState, Provisioned};
    let overlay_only = ManagedState::Managed(Provisioned {
        config: serde_json::json!({ "permission": { "bash": "deny" } }),
        applied: false,
        refused: None,
        offline_expired: false,
    });
    assert_eq!(readiness_of(&overlay_only), Readiness::Pending);
    let provisioned = ManagedState::Managed(Provisioned {
        config: serde_json::json!({ "model": "provider/model" }),
        applied: true,
        refused: None,
        offline_expired: false,
    });
    assert_eq!(readiness_of(&provisioned), Readiness::Ready);
    assert_eq!(readiness_of(&ManagedState::Invalid), Readiness::Pending);
    assert_eq!(
        readiness_of(&ManagedState::Unmanaged(serde_json::json!({}))),
        Readiness::Pending
    );
    assert_eq!(
        readiness_of(&ManagedState::Unmanaged(
            serde_json::json!({ "model": "provider/model" })
        )),
        if cfg!(debug_assertions) {
            Readiness::Ready
        } else {
            Readiness::Pending
        }
    );
}

const ENROLLED_DEPLOYMENT: &str = "11111111-1111-4111-8111-111111111111";
const ENROLLED_ENROLLMENT: &str = "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f";

fn write_signed_meta(managed: &std::path::Path, meta: Value) {
    std::fs::write(
        managed.join(crate::local_integrity::TEST_KEY_FILE),
        "device-integrity-key-0000000000000000",
    )
    .expect("key");
    crate::provision::write_meta(managed, meta.as_object().expect("object")).expect("meta");
}

fn write_enrolled_meta(managed: &std::path::Path, bootstrapped_at: u64, ttl_hours: u64) {
    write_signed_meta(
        managed,
        json!({
            "formatVersion": 2,
            "deploymentId": ENROLLED_DEPLOYMENT,
            "enrollmentId": ENROLLED_ENROLLMENT,
            "bootstrappedAt": bootstrapped_at,
            "configTtlHours": ttl_hours
        }),
    );
}

fn write_signed_cache(managed: &std::path::Path) {
    let key = "device-integrity-key-0000000000000000";
    let content = json!({ "provider": { "gateway": { "models": { "sonnet": {} } } } }).to_string();
    std::fs::write(managed.join(crate::local_integrity::TEST_KEY_FILE), key).expect("key");
    std::fs::write(managed.join("ellmgate.json"), &content).expect("config");
    std::fs::write(
        managed.join("ellmgate.json.sig"),
        crate::provision::hmac_sign(crate::provision::MacPurpose::ManagedConfig, &content, key)
            .expect("signature"),
    )
    .expect("signature file");
}

fn with_enrolled_anchor<T>(check: impl FnOnce() -> T) -> T {
    let console =
        crate::enrollment::console::AdminConsole::parse("http://127.0.0.1:9").expect("console");
    let store = crate::config_trust::trust_store().expect("store");
    let public_key =
        crate::enrollment::protocol::DeviceSigningKey::from_test_seed([9; 32]).public_key();
    let base =
        crate::enrollment::anchor::TrustAnchor::from_key(crate::config_signature::PublicKey {
            kid: crate::config_signature::derive_kid(&public_key).expect("kid"),
            public_key,
        });
    let anchor = crate::enrollment::anchor::TrustAnchor {
        deployment_id: Some(String::from(ENROLLED_DEPLOYMENT)),
        pinned_from: base
            .pinned_from
            .clone()
            .map(|pinned| crate::enrollment::anchor::PinnedFrom {
                enrollment_id: Some(String::from(ENROLLED_ENROLLMENT)),
                ..pinned
            }),
        ..base
    };
    crate::enrollment::console_scoped::write_console_scoped(
        &store,
        crate::config_trust::ANCHOR_NAMESPACES,
        &console,
        &anchor,
    )
    .expect("anchor");
    let result = check();
    crate::enrollment::console_scoped::forget_console_scoped(
        &store,
        crate::config_trust::ANCHOR_NAMESPACES,
        &console,
    )
    .expect("forget");
    result
}

#[test]
fn an_enrolled_device_is_ready_once_its_verified_provisioned_config_is_applied() {
    let fixture = ManagedFixture::new("e2e-ready", true);
    let managed = fixture.root.join("managed");
    let project = fixture.root.join("project");
    let directory = project.to_string_lossy().into_owned();
    let requested = vec![ModelRef::named("gateway", "sonnet").expect("model")];
    assert_eq!(
        check_turn(&directory, &requested),
        Some(Refusal::ConfigPending),
        "an unsigned cache is never applied"
    );
    write_signed_cache(&managed);
    write_enrolled_meta(&managed, crate::clock::now_ms(), 72);
    let (ready, unknown) = with_enrolled_anchor(|| {
        (
            check_turn(&directory, &requested),
            check_turn(
                &directory,
                &[ModelRef::named("gateway", "opus").expect("model")],
            ),
        )
    });
    assert_eq!(ready, None);
    assert!(matches!(unknown, Some(Refusal::ModelNotAvailable(_))));
}

#[test]
fn only_a_fresh_signed_config_lifts_the_offline_ttl_refusal() {
    let fixture = ManagedFixture::new("e2e-offline-expired", true);
    let managed = fixture.root.join("managed");
    let project = fixture.root.join("project");
    let directory = project.to_string_lossy().into_owned();
    let requested = vec![ModelRef::named("gateway", "sonnet").expect("model")];
    write_signed_cache(&managed);
    let hour = 3_600_000;
    let now = crate::clock::now_ms();
    write_enrolled_meta(&managed, now - 2 * hour, 1);
    let expired = with_enrolled_anchor(|| check_turn(&directory, &requested));
    write_enrolled_meta(&managed, now - 2 * hour, 3);
    let within_ttl = with_enrolled_anchor(|| check_turn(&directory, &requested));
    write_signed_meta(
        &managed,
        json!({
            "formatVersion": 2,
            "deploymentId": ENROLLED_DEPLOYMENT,
            "enrollmentId": ENROLLED_ENROLLMENT,
            "bootstrappedAt": now - 2 * hour,
            "confirmedAt": now,
            "configTtlHours": 1
        }),
    );
    let unsigned_confirmation = with_enrolled_anchor(|| check_turn(&directory, &requested));
    write_enrolled_meta(&managed, now, 1);
    let signed_refresh = with_enrolled_anchor(|| check_turn(&directory, &requested));
    assert_eq!(expired, Some(Refusal::ConfigOfflineExpired));
    assert_eq!(within_ttl, None);
    assert_eq!(unsigned_confirmation, Some(Refusal::ConfigOfflineExpired));
    assert_eq!(signed_refresh, None);
}

#[test]
fn an_offline_expired_config_refuses_before_the_model_is_considered() {
    use crate::managed_overlay::{ManagedState, Provisioned};
    let expired = ManagedState::Managed(Provisioned {
        config: serde_json::json!({ "model": "provider/model" }),
        applied: true,
        refused: None,
        offline_expired: true,
    });
    assert_eq!(readiness_of(&expired), Readiness::OfflineExpired);
    assert_eq!(
        decide(
            Readiness::OfflineExpired,
            &Catalogue::from_config(&catalogue_config()),
            &[model("alpha", "a-default")]
        ),
        Some(Refusal::ConfigOfflineExpired)
    );
}

#[tokio::test]
async fn an_offline_expired_refusal_answers_503_and_tells_the_user_to_reconnect() {
    let response = Refusal::ConfigOfflineExpired.into_response();
    assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(
        response.headers().get(ERROR_CODE_HEADER),
        Some(&HeaderValue::from_static(CONFIG_OFFLINE_EXPIRED_CODE))
    );
    assert_eq!(
        body_json(response).await,
        json!({ "error": { "code": "config_offline_expired", "message": CONFIG_OFFLINE_EXPIRED_MESSAGE, "status": 503, "retryAfterSeconds": 5 } })
    );
    assert!(CONFIG_OFFLINE_EXPIRED_MESSAGE.contains("Reconnect to your organisation"));
    assert_eq!(
        Refusal::ConfigOfflineExpired.session_error(),
        json!({
            "name": "ConfigOfflineExpiredError",
            "data": { "message": CONFIG_OFFLINE_EXPIRED_MESSAGE, "code": "config_offline_expired" }
        })
    );
}
