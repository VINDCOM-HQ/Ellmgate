use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::response::{IntoResponse, Json, Response};
use serde_json::{Map, Value, json};

use crate::AppState;

#[path = "permission_rules.rs"]
mod rules;

#[path = "permission_intent.rs"]
mod intent;

#[path = "permission_approvals.rs"]
pub(crate) mod approvals;

#[path = "permission_reply.rs"]
mod reply_refusal;

#[path = "permission_ceiling.rs"]
mod ceiling;

pub(crate) use ceiling::decide_for_session;

pub use reply_refusal::ReplyRefusal;

use intent::{IntentMatch, intent_match};
pub(crate) use intent::{changes_secret_file, globs_overlap};

pub(crate) use rules::AUTHORITY_ONLY;
pub(crate) use rules::governing_rule;
use rules::rule_permission;
pub use rules::{
    PermVal, TargetKind, by_specificity, evaluate, evaluate_rule, evaluate_rule_for, expand,
    from_config, from_config_value, from_ordered_rules, merge, wildcard_match,
};

const HIGH_IMPACT_PERMISSIONS: &[&str] = &["webfetch"];

const AUDITED_PERMISSIONS: &[&str] = &[
    "bash",
    "edit",
    "write",
    "external_directory",
    "webfetch",
    "read",
    "glob",
    "grep",
    "list",
];

fn is_audited(permission: &str, is_mcp: bool) -> bool {
    AUDITED_PERMISSIONS.contains(&permission) || is_mcp
}

pub fn forbids_blanket_always(permission: &str, is_mcp: bool) -> bool {
    if crate::capability::Capability::from_permission(permission).is_some() {
        return true;
    }
    if is_mcp {
        return true;
    }
    HIGH_IMPACT_PERMISSIONS.contains(&permission)
}

pub fn intents_from_config_value(permission_intents: &Value) -> Vec<Value> {
    let Some(array) = permission_intents.as_array() else {
        return Vec::new();
    };
    array
        .iter()
        .filter_map(|rule| {
            let permission = rule.get("permission").and_then(Value::as_str)?;
            let intent = rule.get("intent").and_then(Value::as_str)?;
            let action = rule.get("action").and_then(Value::as_str)?;
            let mut mapped = Map::new();
            mapped.insert(
                String::from("permission"),
                Value::String(permission.to_string()),
            );
            mapped.insert(String::from("pattern"), Value::String(String::from("*")));
            mapped.insert(String::from("intent"), Value::String(intent.to_string()));
            for key in ["pathPattern", "urlPattern", "envPattern"] {
                if let Some(value) = rule.get(key).and_then(Value::as_str) {
                    mapped.insert(key.to_string(), Value::String(value.to_string()));
                }
            }
            for key in ["recursive", "force"] {
                if let Some(value) = rule.get(key).and_then(Value::as_bool) {
                    mapped.insert(key.to_string(), Value::Bool(value));
                }
            }
            if let Some(position) = rule.get("position").and_then(Value::as_u64) {
                mapped.insert(String::from("position"), Value::from(position));
            }
            if let Some(id) = rule.get("ruleId").and_then(Value::as_str) {
                mapped.insert(String::from("ruleId"), Value::from(id));
            }
            if let Some(on_block) = rule.get("onBlock").and_then(Value::as_str) {
                mapped.insert(String::from("onBlock"), Value::from(on_block));
            }
            mapped.insert(String::from("action"), Value::String(action.to_string()));
            Some(Value::Object(mapped))
        })
        .collect()
}

pub fn truncate_glob() -> String {
    let data = crate::storage::data_dir();
    data.join("tool-output")
        .join("*")
        .to_string_lossy()
        .replace('\\', "/")
}

pub fn ensure_truncate_allowed(mut permission: Vec<Value>) -> Vec<Value> {
    let glob = truncate_glob();
    let explicit = permission.iter().any(|rule| {
        rule.get("permission").and_then(Value::as_str) == Some("external_directory")
            && rule.get("action").and_then(Value::as_str) == Some("deny")
            && rule.get("pattern").and_then(Value::as_str) == Some(glob.as_str())
    });
    if !explicit {
        permission.extend(from_config(vec![(
            "external_directory",
            PermVal::Patterns(vec![(glob.clone(), String::from("allow"))]),
        )]));
    }
    permission
}

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use tokio::sync::oneshot;

fn default_ask_rule(permission: &str) -> Value {
    json!({ "action": "ask", "permission": permission, "pattern": "*" })
}

fn protected_path_denies() -> Vec<Value> {
    intent::path_changes(crate::shell_parser::DEFAULT_PROTECTED_PATHS)
}

fn intent_layers<'a>(protected: &'a [Value], rulesets: &[&'a [Value]]) -> Vec<&'a [Value]> {
    std::iter::once(protected)
        .chain(rulesets.iter().copied())
        .collect()
}

fn matching_intent_rule(
    permission: &str,
    intent: &crate::shell_parser::Intent,
    rulesets: &[&[Value]],
    protected: bool,
) -> Option<Value> {
    let builtin = if protected {
        protected_path_denies()
    } else {
        Vec::new()
    };
    let permission = crate::capability::canonical_permission(permission);
    let permission = permission.as_ref();
    let fixed = builtin.iter().find_map(|rule| {
        if !wildcard_match(permission, &rule_permission(rule)) {
            return None;
        }
        match intent_match(rule, intent, true)? {
            IntentMatch::Possible => Some(as_approval(rule)),
            IntentMatch::Exact => Some(rule.clone()),
        }
    });
    if fixed.is_some() {
        return fixed;
    }
    let layers = intent_layers(&[], rulesets);
    let governing = governing_rule(&layers, |rule| {
        wildcard_match(permission, &rule_permission(rule))
            && intent_match(rule, intent, false).is_some()
    })?;
    let allows = governing.get("action").and_then(Value::as_str) == Some("allow");
    match intent_match(governing, intent, false) {
        Some(IntentMatch::Possible) if allows => None,
        Some(IntentMatch::Possible) => Some(as_approval(governing)),
        _ => Some(governing.clone()),
    }
}

pub(crate) fn intent_rule_applies(rule: &Value, intent: &crate::shell_parser::Intent) -> bool {
    intent_match(rule, intent, false).is_some()
}

pub fn evaluate_intent(
    permission: &str,
    intent: &crate::shell_parser::Intent,
    rulesets: &[&[Value]],
) -> Value {
    matching_intent_rule(permission, intent, rulesets, true)
        .unwrap_or_else(|| default_ask_rule(permission))
}

fn is_unscoped_file_change_rule(rule: &Value) -> bool {
    let file_change = matches!(
        rule.get("intent").and_then(Value::as_str),
        Some("delete") | Some("write")
    );
    let unscoped = rule
        .get("pathPattern")
        .and_then(Value::as_str)
        .is_none_or(|pattern| pattern == "*" || pattern == "**");
    file_change && unscoped && rule.get("action").and_then(Value::as_str) != Some("allow")
}

fn as_approval(rule: &Value) -> Value {
    let mut fields = rule.as_object().cloned().unwrap_or_default();
    fields.insert(
        String::from("action"),
        Value::from(approvals::ASK_EVERY_TIME),
    );
    Value::Object(fields)
}

const RULE_IDENTITY_KEYS: [&str; 10] = [
    "permission",
    "pattern",
    "action",
    "intent",
    "pathPattern",
    "urlPattern",
    "envPattern",
    "recursive",
    "force",
    "position",
];

fn rule_identity(rule: &Value) -> String {
    if let Some(id) = rule.get("ruleId").and_then(Value::as_str) {
        return format!("rule:{id}");
    }
    let fields: Vec<Value> = RULE_IDENTITY_KEYS
        .iter()
        .map(|key| match *key {
            "permission" => Value::from(rule_permission(rule).into_owned()),
            "action" if approvals::remembers_for_session(action_of(rule)) => Value::from("ask"),
            other => rule.get(other).cloned().unwrap_or(Value::Null),
        })
        .collect();
    Value::Array(fields).to_string()
}

fn answers(
    entry: &Value,
    kind: TargetKind,
    permission: &str,
    pattern: &str,
    identity: &str,
) -> bool {
    if entry.get("rule").and_then(Value::as_str) != Some(identity) {
        return false;
    }
    if entry.get("exact").and_then(Value::as_bool) == Some(true) {
        let canonical = crate::capability::canonical_permission(permission);
        return rule_permission(entry) == canonical
            && entry.get("pattern").and_then(Value::as_str) == Some(pattern);
    }
    evaluate_rule_for(kind, permission, pattern, &[std::slice::from_ref(entry)]).is_some()
}

fn approved_answer(
    kind: TargetKind,
    permission: &str,
    pattern: &str,
    approved: &[Value],
    decision: Value,
) -> Value {
    if !approvals::remembers_for_session(action_of(&decision)) {
        return decision;
    }
    let identity = rule_identity(&decision);
    let target = pattern.replace('\\', "/");
    approved
        .iter()
        .find(|entry| answers(entry, kind, permission, &target, &identity))
        .cloned()
        .unwrap_or(decision)
}

fn opaque_command_decision(rule: &Value) -> Value {
    if action_of(rule) == "deny" {
        rule.clone()
    } else {
        as_approval(rule)
    }
}

fn opaque_command_rules(permission: &str, rulesets: &[&[Value]]) -> Vec<Value> {
    let permission = crate::capability::canonical_permission(permission);
    let permission = permission.as_ref();
    let (organisation, others): (Vec<&Value>, Vec<&Value>) = rulesets
        .iter()
        .flat_map(|layer| layer.iter())
        .filter(|rule| {
            is_unscoped_file_change_rule(rule) && wildcard_match(permission, &rule_permission(rule))
        })
        .partition(|rule| is_managed(rule));
    organisation
        .into_iter()
        .chain(others)
        .map(opaque_command_decision)
        .collect()
}

fn intent_decisions(
    permission: &str,
    normalised: Option<&crate::shell_parser::NormalisedCommand>,
    rulesets: &[&[Value]],
) -> Vec<Option<Value>> {
    let Some(normalised) = normalised else {
        return Vec::new();
    };
    let protected = normalised.origin == crate::shell_parser::IntentOrigin::Shell;
    let parsed = normalised
        .intents
        .iter()
        .filter(|intent| intent.is_policy_intent())
        .map(|intent| matching_intent_rule(permission, intent, rulesets, protected));
    let scoped = normalised
        .scoped
        .iter()
        .filter(|intent| intent.is_policy_intent())
        .filter_map(|intent| matching_intent_rule(permission, intent, rulesets, protected))
        .map(Some);
    let mut decisions: Vec<Option<Value>> = parsed.chain(scoped).collect();
    if normalised.opaque {
        decisions.extend(
            opaque_command_rules(permission, rulesets)
                .into_iter()
                .map(Some),
        );
    }
    decisions
}

fn ungoverned_intent_rule(permission: &str, deciding: &Value) -> Value {
    intent::catch_all_decision(deciding).unwrap_or_else(|| default_ask_rule(permission))
}

fn settled_intents(permission: &str, intents: &[Option<Value>], deciding: &Value) -> Vec<Value> {
    intents
        .iter()
        .map(|decision| {
            decision
                .clone()
                .unwrap_or_else(|| ungoverned_intent_rule(permission, deciding))
        })
        .collect()
}

fn combine_decisions(decisions: &[Value]) -> Value {
    let Some(first) = decisions.first() else {
        return json!({ "action": "ask", "permission": "*", "pattern": "*" });
    };
    let with_action = |action: &str| {
        decisions
            .iter()
            .find(|d| d.get("action").and_then(Value::as_str) == Some(action))
    };
    with_action("deny")
        .or_else(|| with_action(approvals::ASK_EVERY_TIME))
        .or_else(|| with_action("ask"))
        .or_else(|| with_action(approvals::SESSION_APPROVAL_ACTION))
        .unwrap_or(first)
        .clone()
}

#[derive(Debug, Clone, PartialEq)]
pub enum Reply {
    Once,
    Always,
    Reject(Option<String>),
}

pub fn parse_reply(value: &str) -> Option<Reply> {
    match value {
        "once" => Some(Reply::Once),
        "always" => Some(Reply::Always),
        "reject" => Some(Reply::Reject(None)),
        _ => None,
    }
}

pub fn rejection_error_message(message: Option<&str>) -> String {
    match message {
        Some(reason) => format!(
            "The user rejected permission to use this specific tool call with the following feedback: {reason}"
        ),
        None => String::from("The user rejected permission to use this specific tool call."),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DenialSource {
    Organisation,
    Agent,
    BuiltIn,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Denial {
    pub source: DenialSource,
    pub permission: String,
    pub pattern: String,
}

impl Denial {
    fn from_rule(rule: &Value, permission: &str, is_agent_rule: bool) -> Self {
        let managed = rule.get("managed").and_then(Value::as_bool) == Some(true);
        let source = if managed {
            DenialSource::Organisation
        } else if is_agent_rule {
            DenialSource::Agent
        } else {
            DenialSource::BuiltIn
        };
        let text = |key: &str, fallback: &str| {
            rule.get(key)
                .and_then(Value::as_str)
                .unwrap_or(fallback)
                .to_string()
        };
        Self {
            source,
            permission: text("permission", permission),
            pattern: text("pattern", "*"),
        }
    }
}

#[derive(Debug)]
pub enum Decision {
    Allowed,
    Denied(Denial),
    Rejected(Option<String>),
}

struct Pending {
    sender: oneshot::Sender<Reply>,
    session_id: String,
    permission: String,
    always: Vec<String>,
    directory: String,
    info: Value,
    is_mcp: bool,
    destructive: bool,
    remember: bool,
    rules: Vec<String>,
}

static PENDING: OnceLock<Mutex<HashMap<String, Pending>>> = OnceLock::new();

fn pending() -> &'static Mutex<HashMap<String, Pending>> {
    PENDING.get_or_init(|| Mutex::new(HashMap::new()))
}

#[cfg(test)]
fn approved_snapshot(session_id: &str) -> Vec<Value> {
    approvals::snapshot(&crate::delegation::approval_session(session_id))
}

#[cfg(test)]
pub(crate) static APPROVAL_TEST_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

pub fn revoke_standing_approvals() {
    approvals::revoke_all();
}

pub fn revoke_session_approvals(session_id: &str) {
    approvals::revoke_session(session_id);
}

pub async fn revoke_on_policy_refresh() {
    let mut events = crate::event_hub::subscribe();
    loop {
        match events.recv().await {
            Ok(event) => {
                if event.kind == Some(crate::event_kind::EventKind::SettingsChanged) {
                    revoke_standing_approvals();
                }
            }
            Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => revoke_standing_approvals(),
            Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
        }
    }
}

pub async fn revoke_approvals_after(
    request: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    let response = next.run(request).await;
    revoke_standing_approvals();
    response
}

fn is_managed_deny(rule: &Value) -> bool {
    rule.get("managed").and_then(Value::as_bool) == Some(true)
        && rule.get("action").and_then(Value::as_str) == Some("deny")
}

fn managed_denies(ruleset: &[Value]) -> Vec<Value> {
    ruleset
        .iter()
        .filter(|rule| is_managed_deny(rule))
        .cloned()
        .collect()
}

fn is_managed(rule: &Value) -> bool {
    rule.get("managed").and_then(Value::as_bool) == Some(true)
}

const MANAGED_LAYER: &str = "managedLayer";

fn layer_of(rule: &Value) -> Option<&str> {
    rule.get(MANAGED_LAYER).and_then(Value::as_str)
}

fn without_authority_only(rule: &Value) -> Value {
    let mut fields = rule.as_object().cloned().unwrap_or_default();
    fields.remove(AUTHORITY_ONLY);
    Value::Object(fields)
}

fn managed_layers(ruleset: &[Value]) -> Vec<Vec<Value>> {
    let managed: Vec<&Value> = ruleset.iter().filter(|rule| is_managed(rule)).collect();
    let mut names: Vec<Option<&str>> = Vec::new();
    for rule in &managed {
        if !names.contains(&layer_of(rule)) {
            names.push(layer_of(rule));
        }
    }
    names
        .into_iter()
        .map(|name| {
            managed
                .iter()
                .filter(|rule| layer_of(rule) == name)
                .map(|rule| without_authority_only(rule))
                .collect()
        })
        .collect()
}

fn action_of(rule: &Value) -> &str {
    rule.get("action").and_then(Value::as_str).unwrap_or("ask")
}

fn strictness(rule: &Value) -> u8 {
    match action_of(rule) {
        "allow" => 0,
        approvals::SESSION_APPROVAL_ACTION | "ask" => 1,
        "deny" => 3,
        _ => 2,
    }
}

fn under_organisation_floor(governing: Value, floors: &[Value]) -> Value {
    if layer_of(&governing) != Some(crate::agent::PERSONA_LAYER) {
        return governing;
    }
    floors
        .iter()
        .filter(|floor| strictness(floor) > strictness(&governing))
        .max_by_key(|floor| strictness(floor))
        .cloned()
        .unwrap_or(governing)
}

fn literal_decision(
    kind: TargetKind,
    permission: &str,
    pattern: &str,
    layers: (&[Value], &[Value], &[Vec<Value>]),
) -> Value {
    let (ruleset, approved, managed) = layers;
    let floors: Vec<Value> = managed
        .iter()
        .filter_map(|layer| evaluate_rule_for(kind, permission, pattern, &[layer]).cloned())
        .collect();
    if let Some(denied) = floors.iter().find(|rule| action_of(rule) == "deny") {
        return denied.clone();
    }
    let governing = evaluate_rule_for(kind, permission, pattern, &[ruleset])
        .cloned()
        .unwrap_or_else(|| default_ask_rule(permission));
    let governing = under_organisation_floor(governing, &floors);
    approved_answer(kind, permission, pattern, approved, governing)
}

pub fn decide(kind: TargetKind, permission: &str, pattern: &str, ruleset: &[Value]) -> String {
    let managed = managed_layers(ruleset);
    literal_decision(kind, permission, pattern, (ruleset, &[], &managed))
        .get("action")
        .and_then(Value::as_str)
        .unwrap_or("ask")
        .to_string()
}

pub async fn ask(
    directory: &str,
    session_id: &str,
    permission: &str,
    patterns: &[String],
    always: &[String],
    ruleset: &[Value],
) -> Decision {
    ask_with_metadata(
        directory, session_id, permission, patterns, always, ruleset, false,
    )
    .await
}

pub async fn ask_with_metadata(
    directory: &str,
    session_id: &str,
    permission: &str,
    patterns: &[String],
    always: &[String],
    ruleset: &[Value],
    is_mcp: bool,
) -> Decision {
    ask_with_agent_ruleset(AskRequest {
        directory,
        session_id,
        permission,
        patterns,
        always,
        ruleset,
        is_mcp,
        agent_ruleset: None,
        normalised: None,
        severity: AskSeverity::default(),
    })
    .await
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct AskSeverity {
    pub forced: bool,
    pub destructive: bool,
}

pub struct AskRequest<'a> {
    pub directory: &'a str,
    pub session_id: &'a str,
    pub permission: &'a str,
    pub patterns: &'a [String],
    pub always: &'a [String],
    pub ruleset: &'a [Value],
    pub is_mcp: bool,
    pub agent_ruleset: Option<&'a [Value]>,
    pub normalised: Option<&'a crate::shell_parser::NormalisedCommand>,
    pub severity: AskSeverity,
}

fn external_tool_refused(
    directory: &str,
    session_id: &str,
    tool: &str,
    refusal: crate::capability::controls::Refusal,
) -> Decision {
    let permission = refusal.permission();
    crate::denial_tracker::track(crate::denial_tracker::TrackInput {
        session_id,
        kind: crate::denial_tracker::DenialType::Policy,
        permission: &permission,
        pattern: "*",
        message: Some("Organisation Policy Denial"),
    });
    crate::event_hub::publish(
        directory,
        crate::event_kind::EventKind::EnterprisePermissionDenied,
        serde_json::json!({
            "sessionId": session_id,
            "toolName": tool,
            "patterns": ["*"],
            "matchedRule": serde_json::json!({ "permission": permission, "pattern": "*", "action": "deny", "managed": true }).to_string(),
        }),
    );
    Decision::Denied(Denial {
        source: DenialSource::Organisation,
        permission,
        pattern: String::from("*"),
    })
}

pub async fn ask_with_agent_ruleset(request: AskRequest<'_>) -> Decision {
    let AskRequest {
        directory,
        session_id,
        permission,
        patterns,
        always: _,
        ruleset,
        is_mcp,
        agent_ruleset,
        normalised,
        severity,
    } = request;
    if is_mcp
        && let Some(refusal) =
            crate::capability::gate::external_tool_verdict(session_id, permission)
    {
        return external_tool_refused(directory, session_id, permission, refusal);
    }
    let contexts = build_contexts(
        TargetKind::of_call(is_mcp),
        session_id,
        permission,
        patterns,
        ruleset,
        normalised,
    );

    for (pattern, matched_rule) in &contexts {
        let matched_action = matched_rule
            .get("action")
            .and_then(Value::as_str)
            .unwrap_or("ask");
        let action = if severity.forced && matched_action == "allow" {
            "ask"
        } else {
            matched_action
        };
        match action {
            "deny" => {
                let is_agent_denial = agent_ruleset
                    .map(|agent_rules| agent_rules.iter().any(|rule| rule == matched_rule))
                    .unwrap_or(false)
                    || crate::delegation::is_delegated_restriction(matched_rule);
                let (denial_type, kind, message) = if is_agent_denial {
                    (
                        crate::denial_tracker::DenialType::Agent,
                        crate::event_kind::EventKind::AgentPermissionDenied,
                        "Agent Permission Denied",
                    )
                } else {
                    (
                        crate::denial_tracker::DenialType::Policy,
                        crate::event_kind::EventKind::EnterprisePermissionDenied,
                        "Organisation Policy Denial",
                    )
                };
                let audited = crate::delegation::audited_permission(matched_rule, permission);
                crate::denial_tracker::track(crate::denial_tracker::TrackInput {
                    session_id,
                    kind: denial_type,
                    permission: audited,
                    pattern,
                    message: Some(message),
                });
                crate::event_hub::publish(
                    directory,
                    kind,
                    serde_json::json!({
                        "sessionId": session_id,
                        "toolName": audited,
                        "patterns": patterns,
                        "matchedRule": serde_json::to_string(matched_rule).unwrap_or_default(),
                    }),
                );
                return Decision::Denied(Denial::from_rule(
                    matched_rule,
                    permission,
                    is_agent_denial,
                ));
            }
            "allow" => {
                if is_audited(permission, is_mcp) {
                    publish_allowed(directory, session_id, (permission, patterns), matched_rule);
                }
                continue;
            }
            _ => {
                let remember = approvals::remembers_for_session(action)
                    && !severity.forced
                    && !severity.destructive;
                let asking = ceiling::asking_rules(matched_rule);
                if remember
                    && crate::harness_triggers::label::approved_for_session(session_id, &asking)
                {
                    publish_allowed(directory, session_id, (permission, patterns), matched_rule);
                    continue;
                }
                let exact = vec![pattern.clone()];
                let always: &[String] = if remember { &exact } else { &[] };
                let id = crate::id_mint::mint_string(crate::id_mint::EidKind::Approval);
                let (sender, receiver) = oneshot::channel();
                let info = serde_json::json!({
                    "id": id,
                    "sessionId": session_id,
                    "permission": permission,
                    "patterns": patterns,
                    "metadata": {
                        "mcp": is_mcp,
                        "severity": severity_label(severity),
                        "sessionApproval": remember,
                    },
                    "always": always,
                    "allowForSession": remember,
                });
                let info = crate::delegation::labelled(session_id, info);
                let info = crate::harness_triggers::label::labelled(info);
                if let Ok(mut guard) = pending().lock() {
                    guard.insert(
                        id.clone(),
                        Pending {
                            sender,
                            session_id: session_id.to_string(),
                            permission: permission.to_string(),
                            always: always.to_vec(),
                            directory: directory.to_string(),
                            info: info.clone(),
                            is_mcp,
                            destructive: severity.destructive,
                            remember,
                            rules: asking,
                        },
                    );
                }
                crate::event_hub::publish(
                    directory,
                    crate::event_kind::EventKind::ApprovalRequested,
                    info,
                );
                match crate::delegation::slots::while_waiting(session_id, receiver).await {
                    Ok(Reply::Reject(message)) => return Decision::Rejected(message),
                    Err(_) => return Decision::Rejected(None),
                    Ok(_) => continue,
                }
            }
        }
    }
    Decision::Allowed
}

fn publish_allowed(
    directory: &str,
    session_id: &str,
    asked: (&str, &[String]),
    matched_rule: &Value,
) {
    let (permission, patterns) = asked;
    crate::event_hub::publish(
        directory,
        crate::event_kind::EventKind::EnterprisePermissionAllowed,
        serde_json::json!({
            "sessionId": session_id,
            "toolName": permission,
            "patterns": patterns,
            "matchedRule": serde_json::to_string(matched_rule).unwrap_or_default(),
        }),
    );
}

fn severity_label(severity: AskSeverity) -> &'static str {
    if severity.forced {
        "forced"
    } else if severity.destructive {
        "destructive"
    } else {
        "normal"
    }
}

pub(crate) fn first_denial(
    session_id: &str,
    permission: &str,
    patterns: &[String],
    ruleset: &[Value],
    normalised: Option<&crate::shell_parser::NormalisedCommand>,
) -> Option<Value> {
    build_contexts(
        TargetKind::of_call(false),
        session_id,
        permission,
        patterns,
        ruleset,
        normalised,
    )
    .into_iter()
    .map(|(_, rule)| rule)
    .find(|rule| rule.get("action").and_then(Value::as_str) == Some("deny"))
}

fn build_contexts(
    kind: TargetKind,
    session_id: &str,
    permission: &str,
    patterns: &[String],
    ruleset: &[Value],
    normalised: Option<&crate::shell_parser::NormalisedCommand>,
) -> Vec<(String, Value)> {
    let approved = approvals::snapshot(&crate::delegation::approval_session(session_id));
    let contexts = build_contexts_with(kind, permission, patterns, ruleset, &approved, normalised);
    let ceilings = crate::delegation::ceilings(session_id);
    if ceilings.is_empty() {
        return contexts;
    }
    contexts
        .into_iter()
        .map(|(pattern, decided)| {
            let bounded = ceiling::bounded(
                (kind, permission, &pattern),
                normalised,
                &ceilings,
                &approved,
                decided,
            );
            (pattern, bounded)
        })
        .collect()
}

fn build_contexts_with(
    kind: TargetKind,
    permission: &str,
    patterns: &[String],
    ruleset: &[Value],
    approved: &[Value],
    normalised: Option<&crate::shell_parser::NormalisedCommand>,
) -> Vec<(String, Value)> {
    let managed = managed_denies(ruleset);
    let block = managed_layers(ruleset);
    let intents = intent_decisions(permission, normalised, &[ruleset, approved, &managed]);
    let raw = || {
        normalised
            .map(|n| n.raw.clone())
            .filter(|raw| !raw.is_empty())
            .unwrap_or_else(|| String::from("*"))
    };
    let targets: Vec<String> = if patterns.is_empty() {
        vec![raw()]
    } else {
        patterns.to_vec()
    };
    targets
        .into_iter()
        .map(|pattern| {
            let literal = literal_decision(kind, permission, &pattern, (ruleset, &[], &block));
            let settled = settled_intents(permission, &intents, &literal);
            let decisions: Vec<Value> = std::iter::once(literal).chain(settled).collect();
            let combined = combine_decisions(&decisions);
            let decided = approved_answer(kind, permission, &pattern, approved, combined);
            (pattern, decided)
        })
        .collect()
}

pub fn respond(directory: &str, request_id: &str, reply: Reply) -> Result<(), ReplyRefusal> {
    respond_with_metadata(directory, request_id, reply, false)
}

fn take_pending(request_id: &str, reply: &Reply) -> Result<Pending, ReplyRefusal> {
    let mut guard = pending().lock().map_err(|_| ReplyRefusal::NotPending)?;
    let remember = guard
        .get(request_id)
        .map(|entry| entry.remember)
        .ok_or(ReplyRefusal::NotPending)?;
    if matches!(reply, Reply::Always) && !remember {
        return Err(ReplyRefusal::AlwaysNotPermitted);
    }
    guard.remove(request_id).ok_or(ReplyRefusal::NotPending)
}

pub fn respond_with_metadata(
    directory: &str,
    request_id: &str,
    reply: Reply,
    automated: bool,
) -> Result<(), ReplyRefusal> {
    let entry = take_pending(request_id, &reply)?;
    let reply_label = match reply {
        Reply::Once => "once",
        Reply::Always => "always",
        Reply::Reject(_) => "reject",
    };
    crate::event_hub::publish(
        directory,
        crate::event_kind::EventKind::ApprovalResolved,
        serde_json::json!({
            "sessionId": entry.session_id,
            "requestId": request_id,
            "reply": reply_label,
        }),
    );
    if matches!(reply, Reply::Once | Reply::Always) {
        crate::event_hub::publish(
            directory,
            crate::event_kind::EventKind::EnterprisePermissionApproved,
            serde_json::json!({
                "sessionId": entry.session_id,
                "toolName": entry.permission,
                "patterns": entry.info.get("patterns").cloned().unwrap_or_else(|| json!([])),
                "reply": reply_label,
                "automated": automated,
            }),
        );
    }
    if matches!(reply, Reply::Always) {
        let restricted = forbids_blanket_always(&entry.permission, entry.is_mcp);
        let patterns_to_persist: Vec<&String> = if entry.destructive {
            Vec::new()
        } else {
            entry
                .always
                .iter()
                .filter(|pattern| !restricted || pattern.as_str() != "*")
                .collect()
        };
        let exact = entry
            .info
            .get("patterns")
            .and_then(Value::as_array)
            .is_some_and(|asked| {
                entry
                    .always
                    .iter()
                    .all(|pattern| asked.iter().any(|item| item.as_str() == Some(pattern)))
            });
        let identities = &entry.rules;
        let permission = &entry.permission;
        let rules: Vec<Value> = patterns_to_persist
            .into_iter()
            .flat_map(|pattern| {
                identities.iter().map(move |rule| {
                    serde_json::json!({
                        "permission": permission,
                        "action": "allow",
                        "pattern": if exact { pattern.replace('\\', "/") } else { expand(pattern) },
                        "exact": exact,
                        "rule": rule,
                    })
                })
            })
            .collect();
        approvals::remember(
            &crate::delegation::approval_session(&entry.session_id),
            rules,
        );
        crate::harness_triggers::label::remember_approval(
            &entry.session_id,
            &entry.info,
            &entry.rules,
        );
    }
    if let Reply::Reject(message) = &reply {
        let rejected_patterns: Vec<String> = entry
            .info
            .get("patterns")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|v| v.as_str().map(String::from))
                    .collect()
            })
            .unwrap_or_default();
        for pattern in &rejected_patterns {
            crate::denial_tracker::track(crate::denial_tracker::TrackInput {
                session_id: &entry.session_id,
                kind: crate::denial_tracker::DenialType::User,
                permission: &entry.permission,
                pattern,
                message: message.as_deref(),
            });
        }
        crate::event_hub::publish(
            directory,
            crate::event_kind::EventKind::EnterprisePermissionRejected,
            serde_json::json!({
                "sessionId": entry.session_id,
                "toolName": entry.permission,
                "patterns": entry.info.get("patterns").cloned().unwrap_or_else(|| json!([])),
            }),
        );
        let session_id = entry.session_id.clone();
        let others: Vec<(String, Pending)> = pending()
            .lock()
            .map(|mut guard| {
                let ids: Vec<String> = guard
                    .iter()
                    .filter(|(_, pending)| pending.session_id == session_id)
                    .map(|(id, _)| id.clone())
                    .collect();
                ids.into_iter()
                    .filter_map(|id| guard.remove(&id).map(|pending| (id, pending)))
                    .collect()
            })
            .unwrap_or_default();
        for (id, pending) in others {
            crate::event_hub::publish(
                directory,
                crate::event_kind::EventKind::ApprovalResolved,
                serde_json::json!({ "sessionId": pending.session_id, "requestId": id, "reply": "reject" }),
            );
            let _ = pending.sender.send(Reply::Reject(None));
        }
    }
    let _ = entry.sender.send(reply);
    Ok(())
}

pub fn list() -> Vec<Value> {
    pending()
        .lock()
        .map(|guard| guard.values().map(|entry| entry.info.clone()).collect())
        .unwrap_or_default()
}

pub fn reply(request_id: &str, reply: Reply, automated: bool) -> Result<(), ReplyRefusal> {
    let peek = pending().lock().ok().and_then(|guard| {
        guard
            .get(request_id)
            .map(|entry| (entry.directory.clone(), entry.info.clone()))
    });
    let Some((directory, info)) = peek else {
        return Err(ReplyRefusal::NotPending);
    };
    if automated && !matches!(reply, Reply::Reject(_)) {
        crate::event_hub::publish(
            &directory,
            crate::event_kind::EventKind::EnterprisePermissionAutoApproveBlocked,
            serde_json::json!({
                "sessionId": info.get("sessionId").cloned().unwrap_or(Value::Null),
                "toolName": info.get("permission").cloned().unwrap_or(Value::Null),
                "patterns": info.get("patterns").cloned().unwrap_or_else(|| serde_json::json!([])),
            }),
        );
        return Ok(());
    }
    respond_with_metadata(&directory, request_id, reply, automated)
}

pub async fn permission_list_handler(State(_state): State<AppState>) -> Json<Value> {
    Json(Value::Array(list()))
}

fn build_reply_from_body(input: &Value) -> Option<Reply> {
    let message = input
        .get("message")
        .and_then(Value::as_str)
        .map(String::from);
    input
        .get("reply")
        .and_then(Value::as_str)
        .and_then(parse_reply)
        .map(|value| match value {
            Reply::Reject(_) => Reply::Reject(message),
            other => other,
        })
}

pub async fn permission_reply_handler(
    State(_state): State<AppState>,
    Path(request_id): Path<String>,
    body: Bytes,
) -> Response {
    let input: Value = if body.is_empty() {
        json!({})
    } else {
        serde_json::from_slice(&body).unwrap_or_else(|_| json!({}))
    };
    let Some(reply_value) = build_reply_from_body(&input) else {
        return Json(json!(true)).into_response();
    };
    let automated = input
        .get("automated")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    match reply(&request_id, reply_value, automated) {
        Ok(()) => Json(json!(true)).into_response(),
        Err(refusal) => refusal.into_response(),
    }
}

#[cfg(test)]
#[path = "permission_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "permission_intent_tests.rs"]
mod intent_tests;

#[cfg(test)]
#[path = "permission_cross_engine_parity_fixture_tests.rs"]
mod cross_engine_parity_fixture_tests;

#[cfg(test)]
#[path = "permission_shell_intent_cross_engine_parity_fixture_tests.rs"]
mod shell_intent_cross_engine_parity_fixture_tests;

#[cfg(test)]
#[path = "permission_managed_tests.rs"]
mod managed_tests;

#[cfg(test)]
#[path = "permission_policy_tests.rs"]
mod policy_tests;

#[cfg(test)]
#[path = "permission_session_offer_tests.rs"]
mod session_offer_tests;
