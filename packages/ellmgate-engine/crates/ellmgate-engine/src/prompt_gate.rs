use axum::response::{IntoResponse, Response};
use serde_json::{Value, json};

use crate::turn_gate::{self, ModelRef, Refusal};

pub(crate) enum CommandFailure {
    NotFound(String),
    Failed(anyhow::Error),
    Refused(Refusal),
    DlpBlocked(crate::security_seam::PreflightBlock),
}

impl From<anyhow::Error> for CommandFailure {
    fn from(error: anyhow::Error) -> Self {
        match turn_gate::refusal_of(&error) {
            Some(refusal) => Self::Refused(refusal.clone()),
            None => Self::Failed(error),
        }
    }
}

fn command_failed_response(error: &anyhow::Error) -> Response {
    tracing::warn!(error = %error, "a turn or command failed before it could start");
    crate::api_errors::ApiError::new(crate::api_errors::ErrorCode::TurnFailed)
        .with_status(axum::http::StatusCode::INTERNAL_SERVER_ERROR)
        .into_response()
}

fn command_not_found_response(name: &str) -> Response {
    crate::api_errors::ApiError::new(crate::api_errors::ErrorCode::CommandNotFound)
        .with_detail("command", Value::String(name.to_string()))
        .into_response()
}

impl IntoResponse for CommandFailure {
    fn into_response(self) -> Response {
        match self {
            Self::NotFound(name) => command_not_found_response(&name),
            Self::Failed(error) => command_failed_response(&error),
            Self::Refused(refusal) => refusal.into_response(),
            Self::DlpBlocked(block) => block.api_error().into_response(),
        }
    }
}

async fn off_runtime<T: Send + 'static>(
    operation: impl FnOnce() -> T + Send + 'static,
    unavailable: T,
) -> T {
    crate::blocking::spawn_blocking(operation)
        .await
        .unwrap_or(unavailable)
}

pub(crate) async fn turn_refusal(directory: &str, requested: Vec<ModelRef>) -> Option<Refusal> {
    let directory = directory.to_string();
    off_runtime(
        move || turn_gate::check_turn(&directory, &requested),
        Some(Refusal::ConfigPending),
    )
    .await
}

pub(crate) async fn prompt_refusal(directory: &str, input: &Value) -> Option<Refusal> {
    let directory = directory.to_string();
    let input = input.clone();
    off_runtime(
        move || turn_gate::check_prompt(&directory, &input),
        Some(Refusal::ConfigPending),
    )
    .await
}

pub(crate) async fn steer_refusal(directory: &str, input: &Value) -> Option<Refusal> {
    turn_refusal(
        directory,
        ModelRef::from_prompt(input).into_iter().collect(),
    )
    .await
}

pub(crate) async fn model_refusal(
    directory: &str,
    provider_id: &str,
    model_id: &str,
) -> Option<Refusal> {
    turn_refusal(
        directory,
        ModelRef::named(provider_id, model_id).into_iter().collect(),
    )
    .await
}

pub(crate) async fn command_refusal(
    directory: &str,
    task: (&str, &str),
    user: (&str, &str),
) -> Option<Refusal> {
    let requested = [
        ModelRef::named(task.0, task.1),
        ModelRef::named(user.0, user.1),
    ]
    .into_iter()
    .flatten()
    .collect();
    turn_refusal(directory, requested).await
}

pub(crate) async fn gate_session_turn(
    directory: &str,
    session_id: &str,
    user_message: &Value,
) -> anyhow::Result<()> {
    let owned_directory = directory.to_string();
    let owned_session = session_id.to_string();
    let user_message = user_message.clone();
    let joined = crate::blocking::spawn_blocking(move || {
        turn_gate::gate_session_turn(&owned_directory, &owned_session, &user_message)
    })
    .await;
    finish_gate(directory, session_id, joined)
}

pub(crate) async fn gate_agent_turn(
    directory: &str,
    session_id: &str,
    pinned: &ModelRef,
) -> anyhow::Result<ModelRef> {
    let owned_directory = directory.to_string();
    let owned_session = session_id.to_string();
    let pinned = pinned.clone();
    let joined = crate::blocking::spawn_blocking(move || {
        turn_gate::gate_agent_turn(&owned_directory, &owned_session, &pinned)
    })
    .await;
    finish_gate(directory, session_id, joined)
}

pub(crate) async fn gate_routed_turn(
    directory: &str,
    session_id: &str,
    agent: &Value,
    routing: &crate::persona_routing::RoutingRequest,
) -> anyhow::Result<ModelRef> {
    let owned_directory = directory.to_string();
    let owned_session = session_id.to_string();
    let agent = agent.clone();
    let routing = routing.clone();
    let joined = crate::blocking::spawn_blocking(move || {
        crate::routed_model::gate_routed_turn(&owned_directory, &owned_session, &agent, &routing)
    })
    .await;
    finish_gate(directory, session_id, joined)
}

fn finish_gate<T>(
    directory: &str,
    session_id: &str,
    joined: Result<anyhow::Result<T>, tokio::task::JoinError>,
) -> anyhow::Result<T> {
    joined.unwrap_or_else(|_| {
        let refusal = Refusal::ConfigPending;
        crate::event_hub::publish(
            directory,
            crate::event_kind::EventKind::TurnFailed,
            json!({ "sessionId": session_id, "error": refusal.session_error() }),
        );
        Err(anyhow::Error::new(turn_gate::TurnRefused(refusal)))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_refusal_error_becomes_its_own_response_and_others_stay_generic() {
        let refused = CommandFailure::from(anyhow::Error::new(turn_gate::TurnRefused(
            Refusal::ConfigPending,
        )));
        assert_eq!(
            refused.into_response().status(),
            axum::http::StatusCode::SERVICE_UNAVAILABLE
        );
        let failed = CommandFailure::from(anyhow::anyhow!("boom"));
        assert_eq!(
            failed.into_response().status(),
            axum::http::StatusCode::INTERNAL_SERVER_ERROR
        );
    }

    async fn error_body(response: Response) -> Value {
        let bytes = axum::body::to_bytes(response.into_body(), 64 * 1024)
            .await
            .expect("body");
        serde_json::from_slice(&bytes).expect("json")
    }

    #[tokio::test]
    async fn an_internal_command_failure_answers_a_fixed_message_without_the_error_text() {
        let failed = CommandFailure::from(anyhow::anyhow!(
            r"could not read C:\Users\someone\secret.txt: permission denied"
        ));
        let response = failed.into_response();
        assert_eq!(
            response.status(),
            axum::http::StatusCode::INTERNAL_SERVER_ERROR
        );
        let body = error_body(response).await;
        assert_eq!(body["error"]["code"], "turn_failed");
        assert_eq!(
            body["error"]["message"],
            crate::api_errors::ErrorCode::TurnFailed.message()
        );
        let text = body.to_string();
        assert!(!text.contains("secret"), "{text}");
        assert!(!text.contains("permission denied"), "{text}");
    }

    #[tokio::test]
    async fn an_unknown_command_is_a_422_with_the_name_in_details() {
        let response = CommandFailure::NotFound(String::from("deploy")).into_response();
        assert_eq!(
            response.status(),
            axum::http::StatusCode::UNPROCESSABLE_ENTITY
        );
        let body = error_body(response).await;
        assert_eq!(body["error"]["code"], "command_not_found");
        assert_eq!(
            body["error"]["message"],
            crate::api_errors::ErrorCode::CommandNotFound.message()
        );
        assert_eq!(body["error"]["details"], json!({ "command": "deploy" }));
    }

    #[tokio::test]
    async fn a_failed_session_gate_publishes_a_config_pending_session_error() {
        let mut events = crate::event_hub::subscribe();
        let joined = crate::blocking::spawn_blocking(|| -> anyhow::Result<()> {
            std::panic::panic_any("isolated")
        })
        .await;
        let error = finish_gate("prompt-gate-dir", "ses_join", joined).expect_err("refused");
        assert_eq!(turn_gate::refusal_of(&error), Some(&Refusal::ConfigPending));
        let published = std::iter::from_fn(|| events.try_recv().ok()).find(|event| {
            event.directory == "prompt-gate-dir"
                && event.payload["properties"]["sessionId"] == "ses_join"
        });
        let published = published.expect("session.error published");
        assert_eq!(published.payload["type"], "session.turn.failed");
        assert_eq!(
            published.payload["properties"]["error"]["name"],
            turn_gate::CONFIG_PENDING_ERROR_NAME
        );
        assert!(finish_gate("prompt-gate-dir", "ses_ok", Ok(Ok(()))).is_ok());
    }

    #[tokio::test]
    async fn a_failed_blocking_check_fails_closed_as_config_pending() {
        let refusal = off_runtime(
            || -> Option<Refusal> { std::panic::panic_any("isolated") },
            Some(Refusal::ConfigPending),
        )
        .await;
        assert_eq!(refusal, Some(Refusal::ConfigPending));
    }
}
