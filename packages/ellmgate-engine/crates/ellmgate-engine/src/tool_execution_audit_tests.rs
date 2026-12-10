use serde_json::Value;

use super::*;

fn ok() -> anyhow::Result<()> {
    Ok(())
}

#[test]
fn a_finished_tool_is_a_success() {
    assert_eq!(outcome_of(&ok()), Some(ExecutionOutcome::Success));
}

#[test]
fn a_failing_tool_is_an_error() {
    let failed: anyhow::Result<()> = Err(anyhow::anyhow!("disk full"));
    assert_eq!(outcome_of(&failed), Some(ExecutionOutcome::Error));
}

#[test]
fn a_stopped_tool_is_cancelled_and_keeps_its_message() {
    let before: anyhow::Result<()> = Err(stopped_before_run());
    let during: anyhow::Result<()> = Err(stopped_while_running());
    assert_eq!(outcome_of(&before), Some(ExecutionOutcome::Cancelled));
    assert_eq!(outcome_of(&during), Some(ExecutionOutcome::Cancelled));
    assert_eq!(
        stopped_before_run().to_string(),
        "The user stopped the turn before this tool ran."
    );
    assert_eq!(
        stopped_while_running().to_string(),
        "The user stopped the turn while this tool was running."
    );
}

#[test]
fn a_dismissed_question_is_cancelled() {
    let dismissed: anyhow::Result<()> = Err(crate::tool_refusal::question_dismissed());
    assert_eq!(outcome_of(&dismissed), Some(ExecutionOutcome::Cancelled));
}

#[test]
fn a_refused_call_did_not_run_and_has_no_execution_record() {
    let rejected: anyhow::Result<()> = Err(crate::tool_refusal::permission_rejected(None));
    let policy: anyhow::Result<()> = Err(crate::tool_refusal::policy_denied(String::from("no")));
    assert_eq!(outcome_of(&rejected), None);
    assert_eq!(outcome_of(&policy), None);
}

#[test]
fn elapsed_time_never_goes_negative() {
    assert_eq!(elapsed_ms(Some(1_000), 1_250), 250);
    assert_eq!(elapsed_ms(Some(2_000), 1_000), 0);
    assert_eq!(elapsed_ms(None, 1_000), 0);
}

async fn next_executed(
    receiver: &mut tokio::sync::broadcast::Receiver<crate::event_hub::Notice>,
    session_id: &str,
) -> Option<Value> {
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(2);
    loop {
        let notice = tokio::time::timeout_at(deadline, receiver.recv())
            .await
            .ok()?
            .ok()?;
        let payload = notice.payload;
        let matches = payload.get("type").and_then(Value::as_str)
            == Some("enterprise.tool_call.executed")
            && payload
                .get("properties")
                .and_then(|properties| properties.get("sessionId"))
                .and_then(Value::as_str)
                == Some(session_id);
        if matches {
            return payload.get("properties").cloned();
        }
    }
}

#[tokio::test]
async fn a_run_publishes_name_outcome_and_duration_but_no_arguments() {
    let session_id = "execution-audit-run";
    let mut receiver = crate::event_hub::subscribe();
    record("/tmp/execution-audit", session_id, "read", &ok(), 42);
    let properties = next_executed(&mut receiver, session_id).await;
    assert_eq!(
        properties,
        Some(serde_json::json!({
            "sessionId": session_id,
            "toolName": "read",
            "outcome": "success",
            "latencyMs": 42,
        }))
    );
}

#[tokio::test]
async fn a_refused_call_publishes_nothing() {
    let session_id = "execution-audit-refused";
    let mut receiver = crate::event_hub::subscribe();
    let rejected: anyhow::Result<()> = Err(crate::tool_refusal::permission_rejected(None));
    record("/tmp/execution-audit", session_id, "bash", &rejected, 5);
    assert_eq!(next_executed(&mut receiver, session_id).await, None);
}
