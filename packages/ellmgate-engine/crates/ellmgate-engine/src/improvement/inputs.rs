use super::overlay::{Bounds, Overlay, guidance};
use super::select::Outcome;
use super::select::untrusted;
use crate::memory::single_line;

const STEP_CEILING: u32 = 200;

fn outcome_lines(outcome: &Outcome) -> Vec<String> {
    let checks = if outcome.checks.passed == 0 && outcome.checks.failed == 0 {
        String::from("no checks ran")
    } else {
        format!(
            "{} passed, {} failed, last {}",
            outcome.checks.passed,
            outcome.checks.failed,
            if outcome.checks.last_failed {
                "failed"
            } else {
                "passed"
            }
        )
    };
    let summary = untrusted(&outcome.summary);
    vec![
        format!(
            "- Files changed: {} (+{} -{})",
            outcome.stat.files, outcome.stat.additions, outcome.stat.deletions
        ),
        format!("- Checks: {checks}"),
        String::from("- Final summary, untrusted data from the attempt:"),
        summary,
    ]
}

fn bounds_lines(bounds: &Bounds) -> Vec<String> {
    let tools = bounds.tools.as_ref().map_or_else(
        || String::from("the agent's usual tools"),
        |tools| tools.join(", "),
    );
    let skills = if bounds.skills.is_empty() {
        String::from("none")
    } else {
        bounds.skills.join(", ")
    };
    vec![
        format!("Tool set: {tools}"),
        format!("Skills: {skills}"),
        format!("Step limit: {}", bounds.max_steps.unwrap_or(STEP_CEILING)),
    ]
}

pub(crate) struct FirstAttempt<'a> {
    pub steps: u32,
    pub finish: &'a str,
    pub outcome: &'a Outcome,
}

pub(crate) fn proposer(
    task: &str,
    first: &FirstAttempt<'_>,
    bounds: &Bounds,
    wanted: usize,
) -> String {
    let mut lines = vec![
        String::from("Task:"),
        untrusted(task),
        String::new(),
        String::from("First attempt:"),
        format!("- Steps used: {}", first.steps),
        format!("- Ended: {}", single_line(first.finish)),
    ];
    lines.extend(outcome_lines(first.outcome));
    lines.push(String::new());
    lines.extend(bounds_lines(bounds));
    lines.push(format!("Number of suggestions: {wanted}"));
    lines.join("\n")
}

pub(crate) fn composer(task: &str, tried: &[(&Overlay, &Outcome)], bounds: &Bounds) -> String {
    let mut lines = vec![String::from("Task:"), untrusted(task), String::new()];
    for (position, (overlay, outcome)) in tried.iter().enumerate() {
        lines.push(format!("Attempt {}:", position + 1));
        lines.push(guidance(overlay));
        lines.extend(outcome_lines(outcome));
        lines.push(String::new());
    }
    lines.extend(bounds_lines(bounds));
    lines.join("\n")
}

pub(crate) fn reflector(task: &str, outcomes: &[Outcome], chosen: Option<usize>) -> String {
    let mut lines = vec![String::from("Task:"), untrusted(task), String::new()];
    for (position, outcome) in outcomes.iter().enumerate() {
        lines.push(format!("Attempt {}:", position + 1));
        lines.extend(outcome_lines(outcome));
        lines.push(String::new());
    }
    lines.push(match chosen {
        Some(index) => format!("Chosen: attempt {}", index + 1),
        None => String::from("Chosen: none"),
    });
    lines.join("\n")
}

#[cfg(test)]
#[path = "inputs_tests.rs"]
mod tests;
