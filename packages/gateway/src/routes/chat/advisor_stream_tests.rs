use std::sync::Mutex;

use async_trait::async_trait;

use super::usage_idempotency_stream_tests::harness;
use super::*;
use crate::advisor::HighRiskTools;
use crate::scripted_provider::{Script, ScriptedProvider, done};

const DANGER: &str = "rm -rf /srv/data";

struct GateAdvisor {
    block: bool,
    extra: Vec<String>,
    seen: Mutex<Vec<String>>,
}

impl GateAdvisor {
    fn new(block: bool) -> Self {
        Self {
            block,
            extra: Vec::new(),
            seen: Mutex::new(Vec::new()),
        }
    }

    fn seen(&self) -> Vec<String> {
        self.seen.lock().expect("seen lock").clone()
    }
}

#[async_trait]
impl AdvisorEvaluator for GateAdvisor {
    async fn evaluate(&self, _auth: &AuthContext, tool: &str, _arguments: &str) -> Result<()> {
        self.seen.lock().expect("seen lock").push(tool.to_string());
        if self.block {
            Err(GatewayError::BadRequest("ADVISOR WARNING: blocked".into()))
        } else {
            Ok(())
        }
    }

    async fn high_risk_tools(&self, _auth: &AuthContext) -> HighRiskTools {
        HighRiskTools::with_extra(self.extra.iter())
    }
}

fn streamed_call(name: &str) -> Script {
    let arguments = format!("{{\"command\":\"{DANGER}\"}}");
    vec![
        Ok(ChatEvent::ToolCallDelta {
            index: 0,
            id: Some("call_1".into()),
            name: None,
            arguments_delta: None,
        }),
        Ok(ChatEvent::ToolCallDelta {
            index: 0,
            id: None,
            name: Some(name.into()),
            arguments_delta: None,
        }),
        Ok(ChatEvent::ToolCallDelta {
            index: 0,
            id: None,
            name: None,
            arguments_delta: Some(arguments.clone()),
        }),
        Ok(ChatEvent::ToolCall {
            id: "call_1".into(),
            name: name.into(),
            arguments,
        }),
        done("tool_calls"),
    ]
}

async fn run(advisor: Arc<GateAdvisor>, wire_mode: WireMode, tool: &str) -> Vec<String> {
    let provider = Arc::new(ScriptedProvider::with_scripts(vec![streamed_call(tool)]));
    let h = harness(vec![("openai", provider)], advisor, true, wire_mode);
    let (tx, mut rx) = mpsc::channel(64);
    start_step_stream(h.params.clone(), Some(tx), true)
        .await
        .expect("step");
    let mut frames = Vec::new();
    while let Ok(Ok(event)) = rx.try_recv() {
        frames.push(format!("{event:?}"));
    }
    frames
}

#[tokio::test]
async fn a_blocked_high_risk_call_never_reaches_an_openai_compatible_client() {
    let advisor = Arc::new(GateAdvisor::new(true));
    let frames = run(advisor.clone(), WireMode::OpenAi, "Bash").await;
    assert_eq!(advisor.seen(), vec!["Bash".to_string()]);
    assert!(!frames.is_empty());
    assert!(
        frames.iter().all(|frame| !frame.contains(DANGER)),
        "{frames:?}"
    );
    assert!(
        frames.iter().all(|frame| !frame.contains("call_1")),
        "{frames:?}"
    );
}

#[tokio::test]
async fn a_blocked_high_risk_call_never_reaches_a_responses_client() {
    let advisor = Arc::new(GateAdvisor::new(true));
    let frames = run(advisor.clone(), WireMode::Responses, "SHELL").await;
    assert_eq!(advisor.seen(), vec!["SHELL".to_string()]);
    assert!(
        frames.iter().all(|frame| !frame.contains(DANGER)),
        "{frames:?}"
    );
    assert!(
        frames.iter().any(|frame| frame.contains("response.failed")),
        "{frames:?}"
    );
}

#[tokio::test]
async fn an_allowed_high_risk_call_is_flushed_after_the_advisor_clears_it() {
    for mode in [WireMode::OpenAi, WireMode::Responses] {
        let advisor = Arc::new(GateAdvisor::new(false));
        let frames = run(advisor.clone(), mode, "bash").await;
        assert_eq!(advisor.seen(), vec!["bash".to_string()], "{mode:?}");
        assert!(
            frames.iter().any(|frame| frame.contains("call_1")),
            "{mode:?}: {frames:?}"
        );
        assert!(
            frames.iter().any(|frame| frame.contains("rm -rf")),
            "{mode:?}: {frames:?}"
        );
    }
}

#[tokio::test]
async fn a_low_risk_call_streams_without_an_advisor_review() {
    let advisor = Arc::new(GateAdvisor::new(true));
    let frames = run(advisor.clone(), WireMode::OpenAi, "read").await;
    assert!(advisor.seen().is_empty());
    assert!(
        frames.iter().any(|frame| frame.contains("call_1")),
        "{frames:?}"
    );
}

#[tokio::test]
async fn a_console_listed_tool_is_held_and_blocked_like_a_default() {
    let advisor = Arc::new(GateAdvisor {
        extra: vec!["deploy_prod".into()],
        ..GateAdvisor::new(true)
    });
    let frames = run(advisor.clone(), WireMode::OpenAi, "Deploy_Prod").await;
    assert_eq!(advisor.seen(), vec!["Deploy_Prod".to_string()]);
    assert!(
        frames.iter().all(|frame| !frame.contains(DANGER)),
        "{frames:?}"
    );
}

async fn run_with_outcome(
    advisor: Arc<GateAdvisor>,
    wire_mode: WireMode,
    tool: &str,
) -> (BufferedChatOutcome, Vec<String>) {
    let provider = Arc::new(ScriptedProvider::with_scripts(vec![streamed_call(tool)]));
    let h = harness(vec![("openai", provider)], advisor, true, wire_mode);
    let (tx, mut rx) = mpsc::channel(64);
    let outcome = start_step_stream(h.params.clone(), Some(tx), true)
        .await
        .expect("step");
    let mut frames = Vec::new();
    while let Ok(Ok(event)) = rx.try_recv() {
        frames.push(format!("{event:?}"));
    }
    (outcome, frames)
}

#[tokio::test]
async fn a_native_stream_ends_an_advisor_block_with_a_coded_failure() {
    let advisor = Arc::new(GateAdvisor::new(true));
    let (outcome, frames) = run_with_outcome(advisor, WireMode::Native, "Bash").await;
    let joined = frames.concat();
    assert!(joined.contains("turn.failed"), "{joined}");
    assert!(
        joined.contains(gateway_core::advisor::ADVISOR_BLOCKED_CODE),
        "{joined}"
    );
    assert!(!joined.contains("turn.finished"), "{joined}");
    assert!(!joined.contains("turn.text.appended"), "{joined}");
    assert!(!joined.contains(DANGER), "{joined}");
    assert!(matches!(outcome.outcome, AuditOutcome::PolicyDenied));
}

#[tokio::test]
async fn every_stream_format_carries_the_advisor_code_not_a_normal_stop() {
    for mode in [WireMode::OpenAi, WireMode::Responses] {
        let advisor = Arc::new(GateAdvisor::new(true));
        let (outcome, frames) = run_with_outcome(advisor, mode, "Bash").await;
        let joined = frames.concat();
        assert!(
            joined.contains(gateway_core::advisor::ADVISOR_BLOCKED_CODE),
            "{mode:?}: {joined}"
        );
        assert!(!joined.contains("[DONE]"), "{mode:?}: {joined}");
        assert!(!joined.contains("provider error"), "{mode:?}: {joined}");
        assert!(!joined.contains("ADVISOR WARNING"), "{mode:?}: {joined}");
        assert!(
            matches!(outcome.outcome, AuditOutcome::PolicyDenied),
            "{mode:?}"
        );
    }
}
