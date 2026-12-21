use ellmgate_engine_api::approval::{
    ApprovalMetadata, ApprovalRequest, ApprovalSeverity, QuestionChoice, QuestionItem,
    QuestionPrompt,
};
use ellmgate_engine_api::memory::MemoryFact;
use ellmgate_engine_api::terminal::{Terminal, TerminalStatus};
use ellmgate_engine_api::workspace::{VcsKind, Workspace, WorkspaceCommands, WorkspaceIcon};
use ellmgate_engine_api::{Timestamp, ToolCallRef};
use serde_json::Value;

use super::fields::{number, opt_bool, opt_text, opt_timestamp, strings, text, time};

fn tool_call(value: Option<&Value>) -> Option<ToolCallRef> {
    let tool = value.filter(|tool| tool.is_object())?;
    Some(ToolCallRef {
        message_id: text(tool, "messageId"),
        call_id: text(tool, "callId"),
    })
}

fn approval_metadata(value: Option<&Value>) -> ApprovalMetadata {
    let value = value.unwrap_or(&Value::Null);
    ApprovalMetadata {
        mcp: opt_bool(value, "mcp").unwrap_or(false),
        severity: match value.get("severity").and_then(Value::as_str) {
            Some("forced") => ApprovalSeverity::Forced,
            Some("destructive") => ApprovalSeverity::Destructive,
            _ => ApprovalSeverity::Normal,
        },
        session_approval: opt_bool(value, "sessionApproval").unwrap_or(false),
    }
}

fn sub_agent_label(info: &Value, key: &str) -> Option<String> {
    opt_text(info, key).filter(|label| !label.is_empty())
}

fn allow_for_session(info: &Value) -> bool {
    opt_bool(info, "allowForSession").unwrap_or(false)
}

fn probe_label(info: &Value) -> Option<ellmgate_engine_api::improvement::ProbeLabel> {
    info.get("probe")
        .cloned()
        .and_then(|probe| serde_json::from_value(probe).ok())
}

pub(crate) fn approval(info: &Value) -> ApprovalRequest {
    let checks = super::harness::check_labels(info);
    ApprovalRequest {
        id: text(info, "id"),
        session_id: text(info, "sessionId"),
        root_session_id: sub_agent_label(info, "rootSessionId"),
        agent: sub_agent_label(info, "agent"),
        probe: probe_label(info),
        harness_check: checks.script,
        harness_check_sub_agent: checks.sub_agent,
        permission: text(info, "permission"),
        patterns: strings(info, "patterns"),
        metadata: approval_metadata(info.get("metadata")),
        always_patterns: if allow_for_session(info) {
            strings(info, "always")
        } else {
            Vec::new()
        },
        allow_for_session: allow_for_session(info),
        forced: opt_bool(info, "forced"),
        tool_call: tool_call(info.get("tool")),
    }
}

fn question_item(value: &Value) -> QuestionItem {
    QuestionItem {
        text: text(value, "question"),
        heading: text(value, "header"),
        choices: value
            .get("options")
            .and_then(Value::as_array)
            .map(|options| {
                options
                    .iter()
                    .map(|option| QuestionChoice {
                        label: text(option, "label"),
                        description: text(option, "description"),
                    })
                    .collect()
            })
            .unwrap_or_default(),
        allow_multiple: opt_bool(value, "multiple"),
        allow_custom: opt_bool(value, "custom"),
    }
}

pub(crate) fn question(info: &Value) -> QuestionPrompt {
    let checks = super::harness::check_labels(info);
    QuestionPrompt {
        id: text(info, "id"),
        session_id: text(info, "sessionId"),
        root_session_id: sub_agent_label(info, "rootSessionId"),
        agent: sub_agent_label(info, "agent"),
        probe: probe_label(info),
        harness_check: checks.script,
        harness_check_sub_agent: checks.sub_agent,
        items: info
            .get("questions")
            .and_then(Value::as_array)
            .map(|items| items.iter().map(question_item).collect())
            .unwrap_or_default(),
        tool_call: tool_call(info.get("tool")),
    }
}

pub(crate) fn terminal(info: &Value) -> Terminal {
    Terminal {
        id: text(info, "id"),
        title: text(info, "title"),
        command: text(info, "command"),
        args: strings(info, "args"),
        working_directory: text(info, "cwd"),
        status: match info.get("status").and_then(Value::as_str) {
            Some("exited") => TerminalStatus::Exited,
            _ => TerminalStatus::Running,
        },
        pid: number(info, "pid"),
    }
}

fn icon(record: &Value) -> Option<WorkspaceIcon> {
    let icon = record.get("icon").filter(|icon| icon.is_object())?;
    Some(WorkspaceIcon {
        url: opt_text(icon, "url"),
        r#override: opt_text(icon, "override"),
        color: opt_text(icon, "color"),
    })
}

fn commands(record: &Value) -> Option<WorkspaceCommands> {
    let commands = record.get("commands").filter(|value| value.is_object())?;
    Some(WorkspaceCommands {
        start: opt_text(commands, "start"),
    })
}

pub(crate) fn workspace(record: &Value) -> Workspace {
    Workspace {
        id: text(record, "id"),
        worktree_path: text(record, "worktree"),
        vcs: (record.get("vcs").and_then(Value::as_str) == Some("git")).then_some(VcsKind::Git),
        name: opt_text(record, "name"),
        icon: icon(record),
        commands: commands(record),
        created_at: time(record, "created").unwrap_or_default(),
        updated_at: time(record, "updated").unwrap_or_default(),
        initialized_at: time(record, "initialized"),
        sandbox_paths: strings(record, "sandboxes"),
    }
}

pub(crate) fn memory_fact(fact: &Value) -> MemoryFact {
    MemoryFact {
        id: text(fact, "id"),
        workspace_path: text(fact, "workspace"),
        hall: text(fact, "hall"),
        text: text(fact, "text"),
        source_session_id: opt_text(fact, "sourceSessionId"),
        source_message_id: opt_text(fact, "sourceMessageId"),
        created_at: Timestamp::from_millis(number(fact, "createdAt")),
        updated_at: Timestamp::from_millis(number(fact, "updatedAt")),
        expires_at: opt_timestamp(fact, "ttlAt"),
    }
}
