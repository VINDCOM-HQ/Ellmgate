use serde_json::Value;

use crate::permission::{AskRequest, AskSeverity, Decision};
use crate::prompt::GateRefusal;

pub(crate) const REPEATED_CALLS_PERMISSION: &str = "doom_loop";

const LONGEST_CYCLE: usize = 3;
const WASTED_CALLS_TO_FLAG: usize = 4;
const FEWEST_CYCLE_REPEATS: usize = 2;

#[derive(Debug, Clone, PartialEq)]
struct CallSignature {
    tool: String,
    input: Value,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct RepeatedPattern {
    tools: Vec<String>,
    repeats: usize,
}

impl RepeatedPattern {
    fn describe(&self) -> String {
        match self.tools.as_slice() {
            [tool] => format!(
                "`{tool}` has now been called {} times in a row with the same input",
                self.repeats
            ),
            tools => format!(
                "the same sequence of {} tool calls ({}) has now run {} times in a row with the same inputs",
                tools.len(),
                tools.join(", "),
                self.repeats
            ),
        }
    }
}

fn repeats_to_flag(cycle_length: usize) -> usize {
    WASTED_CALLS_TO_FLAG
        .div_ceil(cycle_length)
        .max(FEWEST_CYCLE_REPEATS)
}

fn history_length() -> usize {
    (1..=LONGEST_CYCLE)
        .map(|cycle_length| cycle_length * repeats_to_flag(cycle_length))
        .max()
        .unwrap_or(WASTED_CALLS_TO_FLAG)
}

#[derive(Debug, Clone, Default, PartialEq)]
pub(crate) struct RepeatTracker {
    recent: Vec<CallSignature>,
}

impl RepeatTracker {
    pub(crate) fn observe(self, tool: &str, input: &Value) -> Self {
        let call = CallSignature {
            tool: tool.to_string(),
            input: input.clone(),
        };
        let combined: Vec<CallSignature> = self
            .recent
            .into_iter()
            .chain(std::iter::once(call))
            .collect();
        let surplus = combined.len().saturating_sub(history_length());
        Self {
            recent: combined.into_iter().skip(surplus).collect(),
        }
    }

    pub(crate) fn repeated_pattern(&self) -> Option<RepeatedPattern> {
        (1..=LONGEST_CYCLE).find_map(|cycle_length| self.cycle_of(cycle_length))
    }

    fn cycle_of(&self, cycle_length: usize) -> Option<RepeatedPattern> {
        let repeats = repeats_to_flag(cycle_length);
        let span = cycle_length * repeats;
        let start = self.recent.len().checked_sub(span)?;
        let tail = &self.recent[start..];
        let cycles = tail
            .iter()
            .zip(tail.iter().skip(cycle_length))
            .all(|(earlier, later)| earlier == later);
        cycles.then(|| RepeatedPattern {
            tools: tail[..cycle_length]
                .iter()
                .map(|call| call.tool.clone())
                .collect(),
            repeats,
        })
    }
}

pub(crate) struct RepeatGate<'a> {
    pub(crate) directory: &'a str,
    pub(crate) session_id: &'a str,
    pub(crate) ruleset: &'a [Value],
    pub(crate) agent_ruleset: &'a [Value],
}

fn denial_message(pattern: &RepeatedPattern) -> String {
    format!(
        "Repeated-call protection stopped this call: {}. Change the approach, or ask the user how to continue.",
        pattern.describe()
    )
}

pub(crate) async fn authorise(
    gate: &RepeatGate<'_>,
    tool: &str,
    pattern: &RepeatedPattern,
) -> Result<(), GateRefusal> {
    let patterns = vec![tool.to_string()];
    let decision = crate::permission::ask_with_agent_ruleset(AskRequest {
        directory: gate.directory,
        session_id: gate.session_id,
        permission: REPEATED_CALLS_PERMISSION,
        patterns: &patterns,
        always: &[],
        ruleset: gate.ruleset,
        is_mcp: false,
        agent_ruleset: Some(gate.agent_ruleset),
        normalised: None,
        severity: AskSeverity::default(),
    })
    .await;
    tracing::info!(
        event = "doom_loop_detected",
        session_id = gate.session_id,
        tool,
        cycle_length = pattern.tools.len(),
        repeats = pattern.repeats,
        allowed = matches!(decision, Decision::Allowed),
        "tool calls are repeating without new input"
    );
    match decision {
        Decision::Denied(_) => Err((anyhow::anyhow!(denial_message(pattern)), false)),
        other => crate::prompt::refusal_from(other),
    }
}

pub(crate) async fn screen(
    gate: &RepeatGate<'_>,
    tracker: RepeatTracker,
    tool: &str,
    input: &Value,
) -> (RepeatTracker, Result<(), GateRefusal>) {
    let tracker = tracker.observe(tool, input);
    let Some(pattern) = tracker.repeated_pattern() else {
        return (tracker, Ok(()));
    };
    let outcome = authorise(gate, tool, &pattern).await;
    (tracker, outcome)
}

#[cfg(test)]
#[path = "repeat_guard_tests.rs"]
mod tests;
