use std::cell::RefCell;

use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use serde_json::{Value, json};

use super::*;
use crate::turn_gate_fixture::ManagedFixture;

const MARKER: &str = "MARKER-";

thread_local! {
    static SEEN: RefCell<Vec<String>> = const { RefCell::new(Vec::new()) };
}

struct MarkerHooks;

fn texts_of(input: &Value) -> Vec<String> {
    input
        .get("parts")
        .and_then(Value::as_array)
        .map(|parts| {
            parts
                .iter()
                .filter_map(|part| part.get("text").and_then(Value::as_str))
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

impl SecurityHooks for MarkerHooks {
    fn prompt_preflight(
        &self,
        _directory: &str,
        _session_id: &str,
        input: &Value,
    ) -> PromptPreflight {
        let texts = texts_of(input);
        let blocked = texts.iter().any(|text| text.contains(MARKER));
        SEEN.with(|seen| seen.borrow_mut().extend(texts));
        if blocked {
            PromptPreflight::Block(PreflightBlock::Findings(vec![BlockedFinding {
                kind: String::from("custom_pattern"),
                severity: String::from("high"),
                line: 1,
                occurrences: 1,
            }]))
        } else {
            PromptPreflight::Proceed
        }
    }

    fn memory_rejection(&self, _text: &str, _config: &Value) -> Option<String> {
        None
    }

    fn redact_tool_output(&self, output: String) -> String {
        output
    }
}

static MARKER_HOOKS: MarkerHooks = MarkerHooks;

fn seen() -> Vec<String> {
    SEEN.with(|seen| seen.borrow().clone())
}

fn directory_of(fixture: &ManagedFixture) -> String {
    fixture.root.join("project").to_string_lossy().to_string()
}

fn with_command(fixture: &ManagedFixture, template: &str, subtask: bool) {
    std::fs::write(
        fixture.root.join("managed").join("ellmgate.json"),
        json!({
            "provider": { "gateway": { "models": { "sonnet": {}, "haiku": {} } } },
            "command": { "deploy": { "template": template, "subtask": subtask } }
        })
        .to_string(),
    )
    .expect("managed config");
}

async fn status_and_code(response: axum::response::Response) -> (StatusCode, Value) {
    let status = response.status();
    let bytes = axum::body::to_bytes(response.into_body(), 1024 * 1024)
        .await
        .expect("body");
    let body: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    (status, body["error"]["code"].clone())
}

fn steer(text: &str) -> Bytes {
    Bytes::from(
        json!({ "parts": [{ "type": "text", "text": text }], "model": { "providerId": "gateway", "modelId": "haiku" } })
            .to_string(),
    )
}

fn command(arguments: &str) -> Bytes {
    Bytes::from(
        json!({ "command": "deploy", "arguments": arguments, "model": "gateway/haiku" })
            .to_string(),
    )
}

async fn run_steer(label: &str, text: &str) -> (StatusCode, Value, bool) {
    let fixture = ManagedFixture::new(label, false);
    let state = fixture.state();
    let session = format!("ses_{}", label.replace('-', "_"));
    crate::store::test_support::ensure_session(&state.storage, &directory_of(&fixture), &session);
    let _hooks = HooksScope::enter(&MARKER_HOOKS);
    let response = crate::prompt::session_steer(
        State(state.clone()),
        Path(session.clone()),
        fixture.headers(),
        steer(text),
    )
    .await;
    let (status, code) = status_and_code(response).await;
    let stored =
        !crate::session::assemble_messages(&state, &directory_of(&fixture), &session).is_empty();
    (status, code, stored)
}

async fn run_command(
    label: &str,
    template: &str,
    subtask: bool,
    arguments: &str,
) -> (StatusCode, Value, bool) {
    let fixture = ManagedFixture::new(label, false);
    with_command(&fixture, template, subtask);
    let state = fixture.state();
    let session = format!("ses_{}", label.replace('-', "_"));
    crate::store::test_support::ensure_session(&state.storage, &directory_of(&fixture), &session);
    let _hooks = HooksScope::enter(&MARKER_HOOKS);
    let response = crate::prompt::session_command(
        State(state.clone()),
        Path(session.clone()),
        fixture.headers(),
        command(arguments),
    )
    .await;
    let (status, code) = status_and_code(response).await;
    let stored =
        !crate::session::assemble_messages(&state, &directory_of(&fixture), &session).is_empty();
    (status, code, stored)
}

#[tokio::test]
async fn steering_text_goes_through_the_preflight_and_a_block_answers_422_unstored() {
    let (status, code, stored) = run_steer("steer-dlp-block", "also use MARKER-key").await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(code, json!("dlp_blocked"));
    assert!(!stored);
    assert!(seen().iter().any(|text| text == "also use MARKER-key"));
}

#[tokio::test]
async fn steering_text_the_preflight_passes_is_stored() {
    let (status, _, stored) = run_steer("steer-dlp-pass", "also check the tests").await;
    assert_eq!(status, StatusCode::OK);
    assert!(stored);
    assert!(seen().iter().any(|text| text == "also check the tests"));
}

#[tokio::test]
async fn command_arguments_go_through_the_preflight_and_a_block_answers_422_unstored() {
    let (status, code, stored) =
        run_command("command-dlp-args", "Deploy $1", false, "MARKER-prod").await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(code, json!("dlp_blocked"));
    assert!(!stored);
}

#[tokio::test]
async fn the_expanded_command_template_is_scanned_not_only_the_raw_arguments() {
    for subtask in [false, true] {
        let label = format!("command-dlp-expanded-{subtask}");
        let (status, code, stored) =
            run_command(&label, "Deploy with MARKER-$1 today", subtask, "prod").await;
        assert_eq!(
            status,
            StatusCode::UNPROCESSABLE_ENTITY,
            "subtask {subtask}"
        );
        assert_eq!(code, json!("dlp_blocked"));
        assert!(!stored);
        assert!(
            seen()
                .iter()
                .any(|text| text == "Deploy with MARKER-prod today"),
            "{:?}",
            seen()
        );
    }
}

#[tokio::test]
async fn a_command_the_preflight_passes_is_scanned_on_what_the_model_receives() {
    let (status, _, _) =
        run_command("command-dlp-pass", "Deploy $1 carefully", false, "prod").await;
    assert_eq!(status, StatusCode::OK);
    let seen = seen();
    assert!(
        seen.iter().any(|text| text == "Deploy prod carefully"),
        "{seen:?}"
    );
    assert!(seen.iter().any(|text| text == "/deploy prod"), "{seen:?}");
}

#[test]
fn a_block_found_after_the_template_ran_is_refused_as_dlp_blocked() {
    let _hooks = HooksScope::enter(&MARKER_HOOKS);
    let input = json!({ "parts": [{ "type": "text", "text": "output MARKER-shell" }] });
    let refused = crate::prompt::rendered_command_refusal(
        "/tmp",
        "ses_1",
        "Deploy $1",
        "output MARKER-shell",
        &input,
    );
    assert!(matches!(refused, Some(PreflightBlock::Findings(_))));
    assert_eq!(
        crate::prompt::rendered_command_refusal("/tmp", "ses_1", "same text", "same text", &input),
        None
    );
}

#[test]
fn a_command_refused_after_it_started_fails_the_turn_with_the_dlp_code() {
    let failure = crate::prompt_gate::CommandFailure::DlpBlocked(PreflightBlock::PolicyUnreadable);
    assert_eq!(
        crate::prompt::command_turn_error(&failure),
        Some(json!({ "name": "DlpBlocked", "data": { "reason": "policy_unreadable" } }))
    );
    assert_eq!(
        axum::response::IntoResponse::into_response(failure).status(),
        StatusCode::UNPROCESSABLE_ENTITY
    );
}
