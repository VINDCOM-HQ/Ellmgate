use std::collections::HashMap;

use ellmgate_engine_api::sub_agent::{SubAgentRun, SubAgentStatus};

use super::cost::usd;
use super::labels::{probe_label, safe_name};
use crate::untrusted_text::plain_text;

const MAX_DEPTH: usize = 6;
const TITLE_LIMIT: usize = 80;
const SCOPE_LIMIT: usize = 60;

pub fn status_word(status: SubAgentStatus) -> &'static str {
    match status {
        SubAgentStatus::Queued => "queued",
        SubAgentStatus::Running => "running",
        SubAgentStatus::Waiting => "waiting on you",
        SubAgentStatus::Finished => "finished",
        SubAgentStatus::Failed => "failed",
        SubAgentStatus::Stopped => "stopped",
    }
}

pub fn status_glyph(status: SubAgentStatus) -> &'static str {
    match status {
        SubAgentStatus::Queued => "◌",
        SubAgentStatus::Running => "▸",
        SubAgentStatus::Waiting => "⚠",
        SubAgentStatus::Finished => "✔",
        SubAgentStatus::Failed => "✖",
        SubAgentStatus::Stopped => "■",
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct SubAgentRow {
    pub session_id: String,
    pub depth: usize,
    pub status: SubAgentStatus,
    pub name: String,
    pub title: String,
    pub scope: Option<String>,
    pub cost: Option<f64>,
}

impl SubAgentRow {
    pub fn label(&self) -> String {
        let indent = "  ".repeat(self.depth);
        format!(
            "{indent}{} {} · {}",
            status_glyph(self.status),
            self.name,
            self.title
        )
    }

    pub fn detail(&self) -> String {
        let scope = self
            .scope
            .as_ref()
            .map(|scope| format!(" · {scope}"))
            .unwrap_or_default();
        let cost = self
            .cost
            .map(|cost| format!(" · {}", usd(cost)))
            .unwrap_or_default();
        format!("{}{cost}{scope}", status_word(self.status))
    }
}

fn name_of(run: &SubAgentRun) -> String {
    run.agent
        .as_deref()
        .and_then(safe_name)
        .or_else(|| run.probe.as_ref().map(probe_label))
        .unwrap_or_else(|| String::from("sub-agent"))
}

fn scope_of(run: &SubAgentRun) -> Option<String> {
    let entries: Vec<String> = run
        .scope
        .as_ref()?
        .iter()
        .filter_map(|entry| plain_text(entry, SCOPE_LIMIT))
        .collect();
    (!entries.is_empty()).then(|| entries.join(", "))
}

pub fn rows(root: &str, runs: &[SubAgentRun]) -> Vec<SubAgentRow> {
    let mut depths: HashMap<&str, usize> = HashMap::new();
    runs.iter()
        .map(|run| {
            let depth = if run.parent_id == root {
                0
            } else {
                depths
                    .get(run.parent_id.as_str())
                    .map_or(0, |parent| (parent + 1).min(MAX_DEPTH))
            };
            depths.insert(run.session_id.as_str(), depth);
            SubAgentRow {
                session_id: run.session_id.clone(),
                depth,
                status: run.status,
                name: name_of(run),
                title: plain_text(&run.title, TITLE_LIMIT).unwrap_or_default(),
                scope: scope_of(run),
                cost: run.usage.as_ref().map(|usage| usage.subtree.cost_usd),
            }
        })
        .collect()
}

pub fn waiting_count(runs: &[SubAgentRun]) -> usize {
    runs.iter()
        .filter(|run| run.status == SubAgentStatus::Waiting)
        .count()
}
