use ellmgate_engine_config::TriggerEvent as TriggerKind;
use serde_json::Value;

use crate::harness_triggers::Ending;

pub(crate) const MAX_FILES: usize = 50;
const WRITING_TOOLS: [&str; 3] = ["write", "edit", "office_write"];

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum TriggerEvent {
    FileChanged { files: Vec<String> },
    SubagentFinished { children: Vec<String>, failed: bool },
    CheckFailed { exit: i32, depth: u8 },
    BeforeFinish,
}

impl TriggerEvent {
    pub(crate) const fn kind(&self) -> TriggerKind {
        match self {
            Self::FileChanged { .. } => TriggerKind::FileChanged,
            Self::SubagentFinished { .. } => TriggerKind::SubagentFinished,
            Self::CheckFailed { .. } => TriggerKind::CheckFailed,
            Self::BeforeFinish => TriggerKind::BeforeFinish,
        }
    }

    pub(crate) const fn name(&self) -> &'static str {
        kind_name(self.kind())
    }
}

pub(crate) const fn kind_name(kind: TriggerKind) -> &'static str {
    match kind {
        TriggerKind::FileChanged => "file_changed",
        TriggerKind::SubagentFinished => "subagent_finished",
        TriggerKind::CheckFailed => "check_failed",
        TriggerKind::BeforeFinish => "before_finish",
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct FinishedChild {
    pub(crate) session_id: String,
    pub(crate) failed: bool,
}

pub(crate) struct StepFacts<'a> {
    pub(crate) tool_parts: &'a [Value],
    pub(crate) patch_files: &'a [String],
    pub(crate) worktree: &'a str,
    pub(crate) files_changed: bool,
    pub(crate) ending: Ending,
    pub(crate) background: &'a [FinishedChild],
}

pub(crate) type HeavyCheck<'a> = &'a dyn Fn(&str, &str) -> bool;

pub(crate) fn classify(facts: &StepFacts<'_>, heavy: HeavyCheck<'_>) -> Vec<TriggerEvent> {
    let files = changed_files(facts);
    let children = finished_children(facts);
    let check = failed_check(facts.tool_parts, heavy);
    let before_finish = facts.ending == Ending::ModelFinished;
    let mut events = Vec::new();
    if !files.is_empty() {
        events.push(TriggerEvent::FileChanged { files });
    }
    if !children.is_empty() {
        let failed = children.iter().any(|child| child.failed);
        let children = children.into_iter().map(|child| child.session_id).collect();
        events.push(TriggerEvent::SubagentFinished { children, failed });
    }
    if let Some(exit) = check {
        events.push(TriggerEvent::CheckFailed { exit, depth: 0 });
    }
    if before_finish {
        events.push(TriggerEvent::BeforeFinish);
    }
    events
}

fn completed(part: &Value) -> bool {
    part.pointer("/state/status").and_then(Value::as_str) == Some("completed")
}

fn tool_name(part: &Value) -> &str {
    part.get("tool").and_then(Value::as_str).unwrap_or_default()
}

fn failed_check(parts: &[Value], heavy: HeavyCheck<'_>) -> Option<i32> {
    parts
        .iter()
        .filter(|part| tool_name(part) == "bash" && completed(part))
        .find_map(|part| {
            let exit = part
                .pointer("/state/metadata/exitCode")
                .and_then(Value::as_i64)
                .and_then(|code| i32::try_from(code).ok())
                .filter(|code| *code != 0)?;
            let command = part
                .pointer("/state/input/command")
                .and_then(Value::as_str)?;
            let cwd = part
                .pointer("/state/metadata/cwd")
                .and_then(Value::as_str)
                .unwrap_or_default();
            heavy(command, cwd).then_some(exit)
        })
}

fn launched_in_background(part: &Value) -> bool {
    part.pointer("/state/input/background")
        .and_then(Value::as_bool)
        == Some(true)
}

fn task_child(part: &Value) -> Option<FinishedChild> {
    let failed = part.pointer("/state/status").and_then(Value::as_str) == Some("error");
    if !failed && !completed(part) {
        return None;
    }
    let session_id = part
        .pointer("/state/metadata/sessionId")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    Some(FinishedChild { session_id, failed })
}

fn teammate_children(part: &Value) -> Vec<FinishedChild> {
    part.pointer("/state/metadata/teammates")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|outcome| outcome.get("status").and_then(Value::as_str) != Some("skipped"))
        .map(|outcome| FinishedChild {
            session_id: outcome
                .get("sessionId")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string(),
            failed: outcome.get("status").and_then(Value::as_str) == Some("failed"),
        })
        .collect()
}

fn finished_children(facts: &StepFacts<'_>) -> Vec<FinishedChild> {
    let in_turn = facts
        .tool_parts
        .iter()
        .flat_map(|part| match tool_name(part) {
            "task" if !launched_in_background(part) => task_child(part).into_iter().collect(),
            "teammate" => teammate_children(part),
            _ => Vec::new(),
        });
    in_turn.chain(facts.background.iter().cloned()).collect()
}

fn relative(path: &str, worktree: &str) -> Option<String> {
    let normal = path.replace('\\', "/");
    let root = worktree.replace('\\', "/");
    let root = root.trim_end_matches('/');
    let inside = if cfg!(windows) {
        normal
            .get(..root.len())
            .filter(|prefix| prefix.eq_ignore_ascii_case(root))
            .map(|_| &normal[root.len()..])
    } else {
        normal.strip_prefix(root)
    };
    let rest = match inside {
        Some(rest) => rest.strip_prefix('/')?,
        None if !normal.starts_with('/') && !normal.contains(':') => normal.as_str(),
        None => return None,
    };
    let clean = !rest.is_empty() && !rest.split('/').any(|segment| segment == "..");
    clean.then(|| rest.to_string())
}

fn written_paths(parts: &[Value]) -> impl Iterator<Item = &str> {
    parts
        .iter()
        .filter(|part| completed(part) && WRITING_TOOLS.contains(&tool_name(part)))
        .filter_map(|part| part.pointer("/state/input/filePath")?.as_str())
}

fn changed_files(facts: &StepFacts<'_>) -> Vec<String> {
    if !facts.files_changed {
        return Vec::new();
    }
    let reported: Vec<&str> = if facts.patch_files.is_empty() {
        written_paths(facts.tool_parts).collect()
    } else {
        facts.patch_files.iter().map(String::as_str).collect()
    };
    let mut files: Vec<String> = Vec::new();
    for path in reported {
        if files.len() >= MAX_FILES {
            break;
        }
        if let Some(relative) = relative(path, facts.worktree)
            && !files.contains(&relative)
        {
            files.push(relative);
        }
    }
    files
}
