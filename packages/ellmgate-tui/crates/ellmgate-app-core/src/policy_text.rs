use std::sync::OnceLock;

use ellmgate_engine_api::block::{FinishReason, RefusalClass};
use serde_json::Value;

pub use ellmgate_tui_core::state::ENGINE_UPDATE_REQUIRED_MESSAGE;

pub const UNNAMED_ACTION: &str = "an action";

const REFUSAL_CLASSES: &str =
    include_str!("../../../../platform-core/src/schemas/policy-refusal-classes.json");

fn class_labels() -> &'static [(String, String)] {
    static LABELS: OnceLock<Vec<(String, String)>> = OnceLock::new();
    LABELS.get_or_init(|| {
        serde_json::from_str::<Value>(REFUSAL_CLASSES)
            .ok()
            .and_then(|contract| contract.get("classes").and_then(Value::as_array).cloned())
            .unwrap_or_default()
            .iter()
            .filter_map(|entry| {
                let id = entry.get("id")?.as_str()?;
                let label = entry.get("label")?.as_str()?;
                Some((id.to_string(), label.to_string()))
            })
            .collect()
    })
}

pub fn action_label(class: Option<RefusalClass>) -> &'static str {
    class
        .and_then(|class| {
            class_labels()
                .iter()
                .find(|(id, _)| id == class.as_str())
                .map(|(_, label)| label.as_str())
        })
        .unwrap_or(UNNAMED_ACTION)
}

pub fn policy_stop_notice(reason: FinishReason, class: Option<RefusalClass>) -> Option<String> {
    let action = action_label(class);
    match reason {
        FinishReason::PolicyBlocked => Some(format!(
            "Your organisation's policy blocked {action}. The agent stopped so you can review."
        )),
        FinishReason::PolicyBlockLimit => Some(format!(
            "Your organisation's policy blocked {action} again, so the agent stopped."
        )),
        _ => None,
    }
}

pub fn session_hold_notice(class: Option<RefusalClass>) -> String {
    let action = action_label(class);
    format!(
        "Your organisation's policy blocked {action} several times in this chat, so the chat is paused. Choose how to go on before you send another message."
    )
}

#[cfg(test)]
#[path = "policy_text_tests.rs"]
mod tests;
