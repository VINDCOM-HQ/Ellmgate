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
mod approvals;

#[path = "permission_reply.rs"]
mod reply_refusal;

pub use reply_refusal::ReplyRefusal;

use intent::intent_matches;

pub(crate) use rules::AUTHORITY_ONLY;
pub(crate) use rules::governing_rule;
pub use rules::{
    PermVal, TargetKind, by_specificity, evaluate, evaluate_rule, evaluate_rule_for, expand,
    from_config, from_config_value, from_ordered_rules, merge, wildcard_match,
};

const HIGH_IMPACT_PERMISSIONS: &[&str] = &["webfetch"];

const AUDITED_PERMISSIONS: &[&str] = &["bash", "edit", "write", "external_directory", "webfetch"];

fn is_audited(permission: &str, is_mcp: bool) -> bool {
    AUDITED_PERMISSIONS.contains(&permission) || is_mcp
}

pub fn forbids_blanket_always(permission: &str, is_mcp: bool) -> bool {
    if crate::command_safety::Category::from_permission(permission).is_some() {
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
    crate::shell_parser::DEFAULT_PROTECTED_PATHS
        .iter()
        .flat_map(|p| {
            [
                json!({ "permission": "*", "intent": "delete", "pathPattern": p, "pattern": "*", "action": "deny" }),
                json!({ "permission": "*", "intent": "write", "pathPattern": p, "pattern": "*", "action": "deny" }),
            ]
        })
        .collect()
}

pub fn evaluate_intent(
    permission: &str,
    intent: &crate::shell_parser::Intent,
    rulesets: &[&[Value]],
) -> Value {
    let protected = protected_path_denies();
    let layers: Vec<&[Value]> = std::iter::once(protected.as_slice())
        .chain(rulesets.iter().copied())
        .collect();
    governing_rule(&layers, |rule| {
        let rule_permission = rule.get("permission").and_then(Value::as_str).unwrap_or("");
        wildcard_match(permission, rule_permission) && intent_matches(rule, intent)
    })
    .cloned()
    .unwrap_or_else(|| default_ask_rule(permission))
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
}

static PENDING: OnceLock<Mutex<HashMap<String, Pending>>> = OnceLock::new();

fn pending() -> &'static Mutex<HashMap<String, Pending>> {
    PENDING.get_or_init(|| Mutex::new(HashMap::new()))
}

#[cfg(test)]
fn approved_snapshot(session_id: &str) -> Vec<Value> {
    approvals::snapshot(session_id)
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

fn literal_decision(
    kind: TargetKind,
    permission: &str,
    pattern: &str,
    layers: (&[Value], &[Value], &[Vec<Value>]),
) -> Value {
    let (ruleset, approved, managed) = layers;
    let authoritative = managed.iter().find_map(|layer| {
        evaluate_rule_for(kind, permission, pattern, &[layer])
            .filter(|rule| rule.get("action").and_then(Value::as_str) == Some("deny"))
            .cloned()
    });
    authoritative
        .or_else(|| evaluate_rule_for(kind, permission, pattern, &[ruleset, approved]).cloned())
        .unwrap_or_else(|| default_ask_rule(permission))
}

pub fn decide(kind: TargetKind, permission: &str, pattern: &str, ruleset: &[Value]) -> String {
    let managed = managed_layers(ruleset);
    literal_decision(kind, permission, pattern, (ruleset, &[], &managed))
        .get("action")
        .and_then(Value::as_str)
        .unwrap_or("ask")
        .to_string()
}

fn offered_always(
    permission: &str,
    always: &[String],
    patterns: &[String],
    ruleset: &[Value],
) -> Vec<String> {
    let governed = ruleset.iter().any(|rule| {
        is_managed_deny(rule)
            && wildcard_match(
                permission,
                rule.get("permission").and_then(Value::as_str).unwrap_or(""),
            )
    });
    if !governed {
        return always.to_vec();
    }
    let mut offered: Vec<String> = Vec::new();
    for pattern in always {
        let replacement: Vec<String> = if pattern == "*" {
            patterns.to_vec()
        } else {
            vec![pattern.clone()]
        };
        for entry in replacement {
            if !offered.contains(&entry) {
                offered.push(entry);
            }
        }
    }
    offered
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

pub async fn ask_with_agent_ruleset(request: AskRequest<'_>) -> Decision {
    let AskRequest {
        directory,
        session_id,
        permission,
        patterns,
        always,
        ruleset,
        is_mcp,
        agent_ruleset,
        normalised,
        severity,
    } = request;
    let contexts = build_contexts(
        TargetKind::of_call(is_mcp),
        session_id,
        permission,
        patterns,
        ruleset,
        normalised,
    );
    let offered = if severity.destructive {
        Vec::new()
    } else {
        offered_always(permission, always, patterns, ruleset)
    };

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
                    .unwrap_or(false);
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
                crate::denial_tracker::track(crate::denial_tracker::TrackInput {
                    session_id,
                    kind: denial_type,
                    permission,
                    pattern,
                    message: Some(message),
                });
                crate::event_hub::publish(
                    directory,
                    kind,
                    serde_json::json!({
                        "sessionId": session_id,
                        "toolName": permission,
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
                continue;
            }
            _ => {
                let remember = approvals::remembers_for_session(action)
                    && !severity.forced
                    && !severity.destructive;
                let always: &[String] = if remember { &offered } else { &[] };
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
                });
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
                        },
                    );
                }
                crate::event_hub::publish(
                    directory,
                    crate::event_kind::EventKind::ApprovalRequested,
                    info,
                );
                match receiver.await {
                    Ok(Reply::Reject(message)) => return Decision::Rejected(message),
                    Err(_) => return Decision::Rejected(None),
                    Ok(_) => continue,
                }
            }
        }
    }
    Decision::Allowed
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

fn build_contexts(
    kind: TargetKind,
    session_id: &str,
    permission: &str,
    patterns: &[String],
    ruleset: &[Value],
    normalised: Option<&crate::shell_parser::NormalisedCommand>,
) -> Vec<(String, Value)> {
    let approved = approvals::snapshot(session_id);
    build_contexts_with(kind, permission, patterns, ruleset, &approved, normalised)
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
    let policy_intents: Vec<&crate::shell_parser::Intent> = normalised
        .map(|n| n.intents.iter().filter(|i| i.is_policy_intent()).collect())
        .unwrap_or_default();

    let mut contexts: Vec<(String, Value)> = Vec::new();
    for pattern in patterns {
        let literal = literal_decision(kind, permission, pattern, (ruleset, approved, &block));
        let mut decisions = vec![literal];
        for intent in &policy_intents {
            decisions.push(evaluate_intent(
                permission,
                intent,
                &[ruleset, approved, &managed],
            ));
        }
        contexts.push((pattern.clone(), combine_decisions(&decisions)));
    }

    if contexts.is_empty() && !policy_intents.is_empty() {
        let decisions: Vec<Value> = policy_intents
            .iter()
            .map(|intent| evaluate_intent(permission, intent, &[ruleset, approved, &managed]))
            .collect();
        let raw = normalised
            .map(|n| n.raw.clone())
            .unwrap_or_else(|| String::from("*"));
        contexts.push((raw, combine_decisions(&decisions)));
    } else if contexts.is_empty() {
        let raw = normalised
            .map(|n| n.raw.clone())
            .unwrap_or_else(|| String::from("*"));
        let literal = literal_decision(kind, permission, &raw, (ruleset, approved, &block));
        contexts.push((raw, literal));
    }
    contexts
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
        let rules: Vec<Value> = patterns_to_persist
            .into_iter()
            .map(|pattern| {
                serde_json::json!({
                    "permission": entry.permission,
                    "action": "allow",
                    "pattern": expand(pattern),
                })
            })
            .collect();
        approvals::remember(&entry.session_id, rules);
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
