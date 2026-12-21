use ellmgate_engine_api::session::{
    AgentSession, ChangeSummary, Checkpoint, FileChange, FileChangeStatus, PlanItem, SessionRewind,
    ToolRule, ToolRuleEffect, ToolRuleIntent, ToolRuleSet,
};
use serde_json::{Map, Value, json};

use super::fields::{number, opt_bool, opt_text, text, time};

fn change_status(value: &Value) -> Option<FileChangeStatus> {
    match value.get("status").and_then(Value::as_str)? {
        "added" => Some(FileChangeStatus::Added),
        "deleted" => Some(FileChangeStatus::Deleted),
        "modified" => Some(FileChangeStatus::Modified),
        _ => None,
    }
}

pub(crate) fn file_change(value: &Value) -> FileChange {
    FileChange {
        path: opt_text(value, "file").unwrap_or_else(|| text(value, "path")),
        before: text(value, "before"),
        after: text(value, "after"),
        additions: number(value, "additions"),
        deletions: number(value, "deletions"),
        status: change_status(value),
    }
}

pub(crate) fn file_changes(value: Option<&Value>) -> Vec<FileChange> {
    value
        .and_then(Value::as_array)
        .map(|items| items.iter().map(file_change).collect())
        .unwrap_or_default()
}

fn change_summary(session: &Value) -> Option<ChangeSummary> {
    let summary = session.get("summary").filter(|value| value.is_object())?;
    Some(ChangeSummary {
        additions: number(summary, "additions"),
        deletions: number(summary, "deletions"),
        files: number(summary, "files"),
        changes: summary.get("diffs").map(|diffs| file_changes(Some(diffs))),
    })
}

fn effect(value: &Value) -> Option<ToolRuleEffect> {
    match value.get("action").and_then(Value::as_str)? {
        "allow" => Some(ToolRuleEffect::Allow),
        "deny" => Some(ToolRuleEffect::Deny),
        "ask" | "ask_allow_session" | "ask_every_time" => Some(ToolRuleEffect::Ask),
        _ => None,
    }
}

fn intent(value: &Value) -> Option<ToolRuleIntent> {
    match value.get("intent").and_then(Value::as_str)? {
        "delete" => Some(ToolRuleIntent::Delete),
        "write" => Some(ToolRuleIntent::Write),
        "read" => Some(ToolRuleIntent::Read),
        "network" => Some(ToolRuleIntent::Network),
        "env" => Some(ToolRuleIntent::Env),
        _ => None,
    }
}

pub(crate) fn tool_rule(value: &Value) -> Option<ToolRule> {
    Some(ToolRule {
        permission: value.get("permission")?.as_str()?.to_string(),
        pattern: opt_text(value, "pattern"),
        intent: intent(value),
        path_pattern: opt_text(value, "pathPattern"),
        recursive: opt_bool(value, "recursive"),
        force: opt_bool(value, "force"),
        url_pattern: opt_text(value, "urlPattern"),
        env_pattern: opt_text(value, "envPattern"),
        effect: effect(value)?,
    })
}

fn is_authority_only(value: &Value) -> bool {
    value
        .get(crate::permission::AUTHORITY_ONLY)
        .and_then(Value::as_bool)
        == Some(true)
}

pub(crate) fn tool_rules(value: Option<&Value>) -> Option<ToolRuleSet> {
    let rules = value?.as_array()?;
    Some(
        rules
            .iter()
            .filter(|rule| !is_authority_only(rule))
            .filter_map(tool_rule)
            .collect(),
    )
}

fn effect_name(effect: ToolRuleEffect) -> &'static str {
    match effect {
        ToolRuleEffect::Allow => "allow",
        ToolRuleEffect::Deny => "deny",
        ToolRuleEffect::Ask => "ask",
    }
}

pub(crate) fn tool_rule_record(rule: &ToolRule) -> Value {
    let mut record = Map::new();
    record.insert("permission".into(), json!(rule.permission));
    record.insert("action".into(), json!(effect_name(rule.effect)));
    record.insert(
        "pattern".into(),
        json!(rule.pattern.clone().unwrap_or_else(|| String::from("*"))),
    );
    let optional = [
        ("pathPattern", rule.path_pattern.clone().map(Value::from)),
        ("urlPattern", rule.url_pattern.clone().map(Value::from)),
        ("envPattern", rule.env_pattern.clone().map(Value::from)),
        ("recursive", rule.recursive.map(Value::from)),
        ("force", rule.force.map(Value::from)),
        (
            "intent",
            rule.intent
                .and_then(|intent| serde_json::to_value(intent).ok()),
        ),
    ];
    for (key, value) in optional {
        if let Some(value) = value {
            record.insert(key.into(), value);
        }
    }
    Value::Object(record)
}

fn rewind(session: &Value) -> Option<SessionRewind> {
    let revert = session.get("revert").filter(|value| value.is_object())?;
    Some(SessionRewind {
        message_id: text(revert, "messageId"),
        block_id: opt_text(revert, "partId"),
        snapshot_ref: opt_text(revert, "snapshot"),
        diff: opt_text(revert, "diff"),
    })
}

pub(crate) fn session(record: &Value) -> AgentSession {
    AgentSession {
        id: text(record, "id"),
        workspace_id: text(record, "projectId"),
        workspace_path: text(record, "directory"),
        parent_id: opt_text(record, "parentId"),
        slug: text(record, "slug"),
        title: text(record, "title"),
        engine_version: text(record, "version"),
        created_at: time(record, "created").unwrap_or_default(),
        updated_at: time(record, "updated").unwrap_or_default(),
        archived_at: time(record, "archived"),
        compacting_since: time(record, "compacting"),
        change_summary: change_summary(record),
        tool_rules: tool_rules(record.get("permission")),
        rewind: rewind(record),
        policy_hold: crate::policy_block::hold_of(record),
        usage: super::usage::session_usage(record),
    }
}

pub(crate) fn plan_item(value: &Value) -> Option<PlanItem> {
    Some(PlanItem {
        id: text(value, "id"),
        content: text(value, "content"),
        status: ellmgate_engine_api::session::PlanItemStatus::parse(&text(value, "status"))?,
        priority: ellmgate_engine_api::session::PlanItemPriority::parse(&text(value, "priority"))?,
    })
}

pub(crate) fn checkpoint(value: &Value) -> Checkpoint {
    Checkpoint {
        id: text(value, "id"),
        session_id: text(value, "sessionId"),
        snapshot_ref: text(value, "hash"),
        message_id: text(value, "messageId"),
        name: text(value, "name"),
        created_at: time(value, "created").unwrap_or_default(),
    }
}
