use ellmgate_gateway_api::turn_events::{
    BudgetWarned, ProviderRetryStage, RateLimitSnapshot, TurnUsage,
};
use serde_json::{Value, json};
use tokio::sync::mpsc;

use crate::AppState;
use crate::clock;
use crate::gateway::GatewayEvent;
use crate::gateway_tool_parts::{GatewayToolParts, PartScope};
use crate::id_mint;
use crate::session;

pub const TOOL_ARGUMENTS_NOT_AN_OBJECT: &str = "tool call arguments must be a JSON object";

pub struct ToolInvocation {
    pub part_id: String,
    pub call_id: String,
    pub name: String,
    pub input: Value,
    pub rejection: Option<&'static str>,
}

#[derive(Default)]
pub struct StreamOutcome {
    pub tool_calls: Vec<ToolInvocation>,
    pub finish_reason: String,
    pub error: Option<String>,
    pub error_code: Option<ellmgate_engine_api::turn_error::TurnErrorCode>,
    pub session_error: Option<Value>,
    pub usage: Option<TurnUsage>,
    pub rate_limit: Option<RateLimitSnapshot>,
    pub aborted: bool,
    pub unauthorized: Option<crate::gateway_failure::AuthRejection>,
}

fn publish_provider_retry(directory: &str, session_id: &str, stage: ProviderRetryStage) {
    tracing::info!(session_id, ?stage, "gateway is retrying the provider");
    if stage != ProviderRetryStage::Waiting {
        return;
    }
    crate::event_hub::publish(
        directory,
        crate::event_kind::EventKind::SessionActivityChanged,
        json!({
            "sessionId": session_id,
            "status": {
                "type": "retry",
                "attempt": 1,
                "message": "the model provider is busy; retrying",
                "next": clock::now_ms(),
            }
        }),
    );
}

pub(crate) fn budget_warning_properties(session_id: &str, warned: &BudgetWarned) -> Value {
    json!({
        "sessionId": session_id,
        "scope": warned.scope.as_str(),
        "period": warned.period.as_str(),
        "limit": warned.limit.as_str(),
        "periodStart": u64::try_from(warned.period_start.timestamp_millis()).unwrap_or(0),
    })
}

fn publish_budget_warning(directory: &str, session_id: &str, warned: &BudgetWarned) {
    tracing::info!(
        session_id,
        scope = warned.scope.as_str(),
        period = warned.period.as_str(),
        limit = warned.limit.as_str(),
        "the organisation reached a soft budget"
    );
    crate::event_hub::publish(
        directory,
        crate::event_kind::EventKind::SessionBudgetWarned,
        budget_warning_properties(session_id, warned),
    );
}

fn tool_input(arguments: &str) -> Option<Value> {
    serde_json::from_str::<Value>(arguments)
        .ok()
        .filter(Value::is_object)
}

fn new_text_part(session_id: &str, message_id: &str, kind: &str) -> Value {
    json!({
        "id": id_mint::mint_string(crate::id_mint::EidKind::Block),
        "messageId": message_id,
        "sessionId": session_id,
        "type": kind,
        "text": "",
        "time": { "start": clock::now_ms() },
    })
}

fn append_text(part: &mut Value, delta: &str) {
    if let Some(map) = part.as_object_mut() {
        let existing = map
            .get("text")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        map.insert(String::from("text"), Value::String(existing + delta));
    }
}

fn text_len(part: &Value) -> usize {
    part.get("text").and_then(Value::as_str).unwrap_or("").len()
}

fn finalize_text(part: &mut Value) {
    if let Some(map) = part.as_object_mut() {
        let trimmed = map
            .get("text")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim_end()
            .to_string();
        map.insert(String::from("text"), Value::String(trimmed));
        let start = map
            .get("time")
            .and_then(|time| time.get("start"))
            .cloned()
            .unwrap_or(Value::Null);
        map.insert(
            String::from("time"),
            json!({ "start": start, "end": clock::now_ms() }),
        );
    }
}

pub async fn consume_stream(
    state: &AppState,
    directory: &str,
    session_id: &str,
    message_id: &str,
    mut events: mpsc::Receiver<GatewayEvent>,
    token: tokio_util::sync::CancellationToken,
) -> StreamOutcome {
    let mut text: Option<Value> = None;
    let mut reasoning: Option<Value> = None;
    let mut tool_calls: Vec<ToolInvocation> = Vec::new();
    let mut finish_reason = String::from("unknown");
    let mut error: Option<String> = None;
    let mut error_code = None;
    let mut session_error: Option<Value> = None;
    let mut usage: Option<TurnUsage> = None;
    let mut rate_limit: Option<RateLimitSnapshot> = None;
    let mut aborted = false;
    let mut unauthorized = None;
    let mut gateway_tools = GatewayToolParts::default();
    let scope = PartScope {
        session_id,
        message_id,
    };

    loop {
        let event = tokio::select! {
            biased;
            () = token.cancelled() => {
                aborted = true;
                break;
            }
            event = events.recv() => match event {
                Some(event) => event,
                None => break,
            },
        };
        match event {
            GatewayEvent::Delta(delta) => {
                let part =
                    text.get_or_insert_with(|| new_text_part(session_id, message_id, "text"));
                append_text(part, &delta);
                if text_len(part) > 0 {
                    session::update_part(state, directory, part, Some(&delta));
                }
            }
            GatewayEvent::Reasoning(delta) => {
                let part = reasoning
                    .get_or_insert_with(|| new_text_part(session_id, message_id, "reasoning"));
                append_text(part, &delta);
                if text_len(part) > 0 {
                    session::update_part(state, directory, part, Some(&delta));
                }
            }
            GatewayEvent::ToolCall {
                id,
                name,
                arguments,
            } => {
                let parsed = tool_input(&arguments);
                let rejection = parsed.is_none().then_some(TOOL_ARGUMENTS_NOT_AN_OBJECT);
                let input = parsed.unwrap_or_else(|| json!({}));
                let part_id = id_mint::mint_string(crate::id_mint::EidKind::Block);
                let part = json!({
                    "id": part_id,
                    "messageId": message_id,
                    "sessionId": session_id,
                    "type": "tool",
                    "tool": name,
                    "callId": id,
                    "state": {
                        "status": "running",
                        "input": input,
                        "time": { "start": clock::now_ms() },
                    },
                });
                session::update_part(state, directory, &part, None);
                tool_calls.push(ToolInvocation {
                    part_id,
                    call_id: id,
                    name,
                    input,
                    rejection,
                });
            }
            GatewayEvent::Usage(payload) => usage = Some(payload),
            GatewayEvent::DlpRedactions(count) => {
                crate::event_hub::publish(
                    directory,
                    crate::event_kind::EventKind::SessionDlpRedacted,
                    serde_json::json!({
                        "sessionId": session_id,
                        "redactions": count,
                    }),
                );
            }
            GatewayEvent::AttachmentsOmitted(count) => {
                crate::event_hub::publish(
                    directory,
                    crate::event_kind::EventKind::SessionAttachmentsOmitted,
                    serde_json::json!({
                        "sessionId": session_id,
                        "omitted": count,
                    }),
                );
            }
            GatewayEvent::BudgetWarned(warned) => {
                publish_budget_warning(directory, session_id, &warned);
            }
            GatewayEvent::NoticeSkipped => {}
            GatewayEvent::RateLimit(payload) => rate_limit = Some(payload),
            GatewayEvent::Done(reason) => finish_reason = reason,
            GatewayEvent::ProviderRetry(stage) => {
                publish_provider_retry(directory, session_id, stage);
            }
            GatewayEvent::ContextCompacted => {
                tracing::warn!(
                    session_id,
                    "the gateway compacted the context although this engine compacts its own sessions"
                );
            }
            GatewayEvent::GatewayTool(tool_event) => {
                if let Some(part) = gateway_tools.apply(&scope, tool_event) {
                    session::update_part(state, directory, &part, None);
                }
            }
            GatewayEvent::Error(failure) => {
                error = Some(failure.message);
                error_code = Some(failure.code);
                break;
            }
            GatewayEvent::UsageDenied(payload) | GatewayEvent::Refused(payload) => {
                error = Some(crate::quota_error::message_of(&payload));
                session_error = Some(payload);
                break;
            }
            GatewayEvent::Unauthorized(rejection) => {
                unauthorized = Some(rejection);
                break;
            }
        }
    }

    for part in gateway_tools.abandon() {
        session::update_part(state, directory, &part, None);
    }
    if let Some(mut part) = text {
        finalize_text(&mut part);
        session::update_part(state, directory, &part, None);
    }
    if let Some(mut part) = reasoning {
        finalize_text(&mut part);
        session::update_part(state, directory, &part, None);
    }

    StreamOutcome {
        tool_calls,
        finish_reason,
        error,
        error_code,
        session_error,
        usage,
        rate_limit,
        aborted,
        unauthorized,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_budget_warning_becomes_the_engine_event_properties() {
        let warned: BudgetWarned = serde_json::from_str(
            r#"{"scope":"integration_key","period":"daily","limit":"requests","periodStart":"2026-11-28T00:00:00Z"}"#,
        )
        .expect("budget warning");
        let properties = budget_warning_properties("sn_1", &warned);
        assert_eq!(
            properties,
            json!({
                "sessionId": "sn_1",
                "scope": "integration_key",
                "period": "daily",
                "limit": "requests",
                "periodStart": 1_795_824_000_000_u64,
            })
        );
        let frame = crate::api_v1::events::frame(
            crate::event_kind::EventKind::SessionBudgetWarned,
            None,
            &properties,
        );
        assert!(frame.is_some());
    }

    #[test]
    fn tool_input_accepts_only_a_json_object() {
        assert_eq!(tool_input("{\"a\":1}"), Some(json!({ "a": 1 })));
        assert_eq!(tool_input("not json"), None);
        assert_eq!(tool_input("[1,2]"), None);
        assert_eq!(tool_input("\"string\""), None);
        assert_eq!(tool_input(""), None);
    }

    #[test]
    fn append_and_finalize_trims_trailing_whitespace() {
        let mut part = json!({ "text": "", "time": { "start": 1 } });
        append_text(&mut part, "hello ");
        append_text(&mut part, "world  \n");
        assert_eq!(
            part.get("text").and_then(Value::as_str),
            Some("hello world  \n")
        );
        finalize_text(&mut part);
        assert_eq!(
            part.get("text").and_then(Value::as_str),
            Some("hello world")
        );
        assert!(part.get("time").and_then(|time| time.get("end")).is_some());
    }

    #[tokio::test]
    async fn a_gateway_refusal_ends_the_step_with_its_coded_session_error() {
        let state = AppState {
            client: reqwest::Client::new(),
            storage: crate::storage::Storage::at(std::env::temp_dir().join(format!(
                "ellmgate-stream-refusal-{}-{}",
                std::process::id(),
                clock::now_ms()
            ))),
        };
        let refusal = crate::turn_gate::gateway_refusal(Some("model_not_available"))
            .expect("model_not_available is a refusal");
        let (tx, rx) = mpsc::channel(4);
        tx.send(GatewayEvent::Refused(refusal.clone()))
            .await
            .expect("send");
        drop(tx);
        let outcome = consume_stream(
            &state,
            "/tmp/ellmgate-stream-refusal",
            "ses_refusal",
            "msg_refusal",
            rx,
            tokio_util::sync::CancellationToken::new(),
        )
        .await;
        assert_eq!(outcome.session_error, Some(refusal));
        assert_eq!(
            outcome.error.as_deref(),
            Some(crate::turn_gate::MODEL_NOT_AVAILABLE_MESSAGE)
        );
    }

    #[tokio::test]
    async fn a_tool_call_whose_arguments_are_not_an_object_is_marked_for_refusal() {
        let state = AppState {
            client: reqwest::Client::new(),
            storage: crate::storage::Storage::at(std::env::temp_dir().join(format!(
                "ellmgate-stream-tool-args-{}-{}",
                std::process::id(),
                clock::now_ms()
            ))),
        };
        let (tx, rx) = mpsc::channel(4);
        for (id, arguments) in [("call_bad", "[1,2]"), ("call_good", "{\"path\":\"a\"}")] {
            tx.send(GatewayEvent::ToolCall {
                id: id.to_string(),
                name: String::from("read"),
                arguments: arguments.to_string(),
            })
            .await
            .expect("send");
        }
        drop(tx);
        let outcome = consume_stream(
            &state,
            "/tmp/ellmgate-stream-tool-args",
            "ses_tool_args",
            "msg_tool_args",
            rx,
            tokio_util::sync::CancellationToken::new(),
        )
        .await;
        assert_eq!(outcome.tool_calls.len(), 2);
        assert_eq!(
            outcome.tool_calls[0].rejection,
            Some(TOOL_ARGUMENTS_NOT_AN_OBJECT)
        );
        assert_eq!(outcome.tool_calls[1].rejection, None);
        assert_eq!(outcome.tool_calls[1].input, json!({ "path": "a" }));
    }
}
