use axum::extract::State;
use axum::http::HeaderMap;
use axum::response::Json;
use serde_json::{Map, Value, json};

use crate::AppState;
use crate::config;
use crate::permission::{self, PermVal};

fn action(pattern: &str, action: &str) -> (String, String) {
    (pattern.to_string(), action.to_string())
}

fn defaults(skill_dirs: &[String]) -> Vec<Value> {
    let mut external = vec![
        action("*", "ask"),
        (permission::truncate_glob(), String::from("allow")),
    ];
    for dir in skill_dirs {
        external.push((format!("{dir}/*"), String::from("allow")));
    }
    permission::from_config(with_extension_allows(vec![
        ("glob", PermVal::Action("allow")),
        ("grep", PermVal::Action("allow")),
        (crate::repository_index::NAME, PermVal::Action("allow")),
        ("list", PermVal::Action("allow")),
        ("todoread", PermVal::Action("allow")),
        (crate::tools::session_view::NAME, PermVal::Action("allow")),
        ("session_search", PermVal::Action("allow")),
        ("todowrite", PermVal::Action("allow")),
        ("webfetch", PermVal::Action("allow")),
        ("websearch", PermVal::Action("allow")),
        ("recall", PermVal::Action("allow")),
        ("task", PermVal::Action("allow")),
        ("skill", PermVal::Action("allow")),
        (
            "read",
            PermVal::Patterns(vec![
                action("*", "allow"),
                action("*.env", "ask"),
                action("*.env.*", "ask"),
                action("*.env.example", "allow"),
            ]),
        ),
        ("edit", PermVal::Action("ask")),
        ("bash", PermVal::Action("ask")),
        ("doom_loop", PermVal::Action("ask")),
        ("external_directory", PermVal::Patterns(external)),
        ("question", PermVal::Action("allow")),
        ("plan_enter", PermVal::Action("deny")),
        ("plan_exit", PermVal::Action("deny")),
        ("spec_enter", PermVal::Action("deny")),
        ("spec_exit", PermVal::Action("deny")),
        ("harness_enter", PermVal::Action("deny")),
        ("harness_exit", PermVal::Action("deny")),
    ]))
}

pub(crate) fn with_extension_allows(rules: Vec<(&str, PermVal)>) -> Vec<(&str, PermVal)> {
    with_extension_allows_from(crate::tool_seam::hooks(), rules)
}

fn with_extension_allows_from<'a>(
    hooks: &dyn crate::tool_seam::ExtensionToolHooks,
    rules: Vec<(&'a str, PermVal)>,
) -> Vec<(&'a str, PermVal)> {
    let position = rules
        .iter()
        .position(|(name, _)| *name == "websearch")
        .map_or(rules.len(), |index| index + 1);
    let mut rules = rules;
    rules.splice(
        position..position,
        hooks
            .allowed_by_default()
            .iter()
            .map(|name| (*name, PermVal::Action("allow"))),
    );
    rules
}

fn build_agents(
    ctx: &crate::agent_builtins::Context<'_>,
    custom_agents: Option<&Map<String, Value>>,
) -> Value {
    let mut result = crate::agent_builtins::agents(ctx);
    if let Some(custom) = custom_agents {
        merge_custom_agents(&mut result, custom, ctx.defaults, ctx.user);
    }
    ensure_truncate_glob_allowed(&mut result);
    Value::Array(result.into_values().collect())
}

const MANAGED_OVERRIDABLE_FIELDS: [&str; 2] = ["model", "variant"];
const CUSTOM_AGENT_FIELDS: [&str; 13] = [
    "model",
    "modelStrategy",
    "routingRules",
    "variant",
    "prompt",
    "description",
    "specialty",
    "readOnlyDelegation",
    "temperature",
    "topP",
    "mode",
    "color",
    "hidden",
];

const STATIC_BUILT_IN_FIELDS: [&str; 1] = ["prompt"];

fn keeps_managed_model(result: &mut Map<String, Value>, key: &str, value: &Value) {
    let strategy = result
        .get(key)
        .and_then(|entry| entry.get("modelStrategy"))
        .and_then(Value::as_str);
    if strategy == Some("fixed") || strategy == Some("routed") {
        return;
    }
    if let Some(item) = result.get_mut(key).and_then(Value::as_object_mut) {
        for field in MANAGED_OVERRIDABLE_FIELDS {
            if let Some(field_value) = value.get(field).filter(|v| !v.is_null()) {
                item.insert(field.to_string(), field_value.clone());
            }
        }
    }
}

fn is_static_built_in(key: &str, item: &Map<String, Value>) -> bool {
    item.get("native").and_then(Value::as_bool) == Some(true) && crate::harness::is_builtin(key)
}

fn apply_fields(key: &str, item: &mut Map<String, Value>, value: &Value) {
    let read_only_mode = item.get("readOnlyDelegation").and_then(Value::as_bool) == Some(true)
        && item.get("native").and_then(Value::as_bool) == Some(true);
    let fixed = is_static_built_in(key, item);
    for field in CUSTOM_AGENT_FIELDS {
        if fixed && STATIC_BUILT_IN_FIELDS.contains(&field) {
            continue;
        }
        if let Some(field_value) = value.get(field).filter(|v| !v.is_null()) {
            item.insert(field.to_string(), field_value.clone());
        }
    }
    if read_only_mode {
        item.insert(String::from("readOnlyDelegation"), json!(true));
    }
    if let Some(top_p) = value.get("top_p").filter(|v| !v.is_null()) {
        item.insert(String::from("topP"), top_p.clone());
    }
    if let Some(options) = value.get("options") {
        let existing_options = item.get("options").cloned().unwrap_or_else(|| json!({}));
        item.insert(
            "options".into(),
            config::merge_deep(existing_options, options.clone()),
        );
    }
}

fn merge_persona_permission(item: &mut Map<String, Value>, value: &Value, is_managed: bool) {
    let existing_permission = item
        .get("permission")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let persona_permission = value
        .get("permission")
        .cloned()
        .unwrap_or_else(|| json!({}));
    let persona_rules = permission::from_config_value(&persona_permission);
    let persona_rules = if is_managed {
        permission::by_specificity(persona_rules)
    } else {
        persona_rules
    };
    item.insert(
        "permission".into(),
        Value::Array(permission::merge(vec![existing_permission, persona_rules])),
    );
}

fn new_custom_entry(key: &str, defaults: &[Value], user: &[Value]) -> Value {
    json!({
        "name": key,
        "mode": "all",
        "permission": Value::Array(permission::merge(vec![defaults.to_vec(), user.to_vec()])),
        "options": {},
        "native": false,
    })
}

fn merge_custom_agents(
    result: &mut Map<String, Value>,
    custom: &Map<String, Value>,
    defaults: &[Value],
    user: &[Value],
) {
    for (key, value) in custom {
        let existing_managed = result
            .get(key)
            .and_then(|entry| entry.get("managed"))
            .and_then(Value::as_bool)
            .unwrap_or(false);
        if existing_managed {
            keeps_managed_model(result, key, value);
            continue;
        }
        if value.get("disable").and_then(Value::as_bool) == Some(true) {
            result.remove(key);
            continue;
        }
        let is_managed = value.get("managed").and_then(Value::as_bool) == Some(true);
        let entry = result
            .entry(key.clone())
            .or_insert_with(|| new_custom_entry(key, defaults, user));
        let Some(item) = entry.as_object_mut() else {
            continue;
        };
        if is_managed {
            item.insert("managed".into(), json!(true));
        }
        apply_fields(key, item, value);
        merge_persona_permission(item, value, is_managed);
    }
}

fn ensure_truncate_glob_allowed(result: &mut Map<String, Value>) {
    let glob = permission::truncate_glob();
    for entry in result.values_mut() {
        let Some(item) = entry.as_object_mut() else {
            continue;
        };
        let permission_rules = item
            .get("permission")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let explicitly_denied = permission_rules.iter().any(|rule| {
            rule.get("permission").and_then(Value::as_str) == Some("external_directory")
                && rule.get("action").and_then(Value::as_str) == Some("deny")
                && rule.get("pattern").and_then(Value::as_str) == Some(glob.as_str())
        });
        if explicitly_denied {
            continue;
        }
        item.insert(
            "permission".into(),
            Value::Array(permission::merge(vec![
                permission_rules,
                permission::from_config(vec![(
                    "external_directory",
                    PermVal::Patterns(vec![(glob.clone(), String::from("allow"))]),
                )]),
            ])),
        );
    }
}

fn build_all_with_user(
    directory: &str,
    merged: &Value,
    user: Vec<Value>,
    include_managed: bool,
) -> Value {
    let worktree = crate::project::worktree(directory);
    let skill_dirs = crate::skills::scan_skill_dirs(directory);
    let defaults = defaults(&skill_dirs);

    let local_agent = merged.get("agent").cloned().unwrap_or_else(|| json!({}));
    let effective_agent = if include_managed {
        match crate::config_get::managed_agent_override() {
            Some(managed_agent) => config::merge_deep(local_agent, managed_agent),
            None => local_agent,
        }
    } else {
        local_agent
    };
    let ctx = crate::agent_builtins::Context {
        defaults: &defaults,
        user: &user,
        worktree: &worktree,
    };
    build_agents(&ctx, effective_agent.as_object())
}

struct LocalConfig {
    merged: Value,
    permission: Value,
    agents: Value,
}

fn local_config(directory: &str, governed: bool) -> LocalConfig {
    let mut merged =
        crate::config_keys::without_managed_only_keys(config::merged_config(directory));
    let raw_permission = merged
        .get("permission")
        .cloned()
        .unwrap_or_else(|| json!({}));
    let raw_agents = merged.get("agent").cloned().unwrap_or_else(|| json!({}));
    let (permission, agents) = if governed {
        (
            crate::managed_authority::narrowing_only(&raw_permission),
            crate::managed_authority::local_agents_for_enterprise(&raw_agents),
        )
    } else {
        (raw_permission, raw_agents)
    };
    if let Some(object) = merged.as_object_mut() {
        object.insert(String::from("permission"), permission.clone());
        object.insert(String::from("agent"), agents.clone());
    }
    LocalConfig {
        merged,
        permission,
        agents,
    }
}

fn user_rules(local_permission: &Value, managed: &ManagedPolicy<'_>) -> Vec<Value> {
    let mut user = match managed.rules {
        Some(ordered) => permission::merge(vec![
            permission::from_config_value(local_permission),
            permission::from_ordered_rules(ordered),
        ]),
        None => permission::from_config_value(&match managed.permission {
            Some(policy) => config::merge_deep(local_permission.clone(), policy.clone()),
            None => local_permission.clone(),
        }),
    };
    if let Some(intents) = managed.intents {
        user.extend(permission::intents_from_config_value(intents));
    }
    user
}

fn build_all(directory: &str) -> Value {
    let managed_permission = crate::config_get::managed_permission_override();
    let managed_agents = crate::config_get::managed_agent_override();
    let managed_intents = crate::config_get::managed_permission_intents_override();
    let managed_rules = crate::config_get::managed_permission_rules_override();
    let managed = ManagedPolicy {
        permission: managed_permission.as_ref(),
        rules: managed_rules.as_ref(),
        agents: managed_agents.as_ref(),
        intents: managed_intents.as_ref(),
    };
    let governed = managed.permission.is_some()
        || managed.rules.is_some()
        || managed.agents.is_some()
        || managed.intents.is_some();
    let local = local_config(directory, governed);
    let user = user_rules(&local.permission, &managed);
    let built = build_all_with_user(directory, &local.merged, user, true);
    if !governed {
        return built;
    }
    append_authoritative_rules(built, managed, &local.permission, &local.agents)
}

fn agent_permission_rules(agents: Option<&Value>, name: &str) -> Vec<Value> {
    agents
        .and_then(|agents| agents.get(name))
        .and_then(|agent| agent.get("permission"))
        .map(permission::from_config_value)
        .unwrap_or_default()
}

struct ManagedPolicy<'a> {
    permission: Option<&'a Value>,
    rules: Option<&'a Value>,
    agents: Option<&'a Value>,
    intents: Option<&'a Value>,
}

pub(crate) const PERSONA_LAYER: &str = "persona";
const POLICY_LAYER: &str = "policy";

fn tagged_managed(rules: Vec<Value>) -> Vec<Value> {
    rules
        .into_iter()
        .map(|mut rule| {
            if let Some(object) = rule.as_object_mut() {
                object.insert(String::from("managed"), Value::Bool(true));
            }
            rule
        })
        .collect()
}

fn tagged_layer(rules: Vec<Value>, layer: &str, authority_only: bool) -> Vec<Value> {
    tagged_managed(rules)
        .into_iter()
        .map(|mut rule| {
            if let Some(object) = rule.as_object_mut() {
                object.insert(String::from("managedLayer"), Value::from(layer));
                if authority_only {
                    object.insert(String::from(permission::AUTHORITY_ONLY), Value::Bool(true));
                }
            }
            rule
        })
        .collect()
}

fn policy_layer(managed: &ManagedPolicy<'_>) -> Vec<Value> {
    match managed.rules {
        Some(ordered) => permission::from_ordered_rules(ordered),
        None => managed
            .permission
            .map(permission::from_config_value)
            .unwrap_or_default(),
    }
}

fn append_authoritative_rules(
    built: Value,
    managed: ManagedPolicy<'_>,
    local_permission: &Value,
    local_agents: &Value,
) -> Value {
    let Value::Array(mut agents) = built else {
        return built;
    };
    let policy = policy_layer(&managed);
    let intent_denies = crate::managed_authority::deny_rules(
        &managed
            .intents
            .map(permission::intents_from_config_value)
            .unwrap_or_default(),
    );
    let local_top = permission::from_config_value(local_permission);
    let delivered = crate::harness::targets::delivered_in(managed.agents);
    for agent in agents.iter_mut() {
        let Some(item) = agent.as_object_mut() else {
            continue;
        };
        let name = item
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let mut trailing = tagged_layer(
            permission::by_specificity(agent_permission_rules(managed.agents, &name)),
            PERSONA_LAYER,
            false,
        );
        trailing.extend(crate::harness::rules::builtin_rules(&name, &delivered));
        trailing.extend(tagged_layer(policy.clone(), POLICY_LAYER, true));
        trailing.extend(tagged_managed(intent_denies.clone()));
        trailing.extend(crate::managed_authority::narrowing_rules(&local_top));
        trailing.extend(crate::managed_authority::narrowing_rules(
            &agent_permission_rules(Some(local_agents), &name),
        ));
        let existing = item
            .get("permission")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        item.insert(
            String::from("permission"),
            Value::Array(permission::merge(vec![existing, trailing])),
        );
    }
    Value::Array(agents)
}

fn switched_on_agents(directory: &str) -> Vec<Value> {
    match build_all(directory) {
        Value::Array(list) => crate::agent_controls::without_disabled_natives(
            list,
            &crate::agent_controls::managed_disabled_native_agents(),
        ),
        _ => Vec::new(),
    }
}

fn enabled_agents(directory: &str) -> Vec<Value> {
    crate::agent_controls::offered_in_this_app(switched_on_agents(directory))
}

pub(crate) fn withheld_from_this_app(directory: &str, name: &str) -> bool {
    switched_on_agents(directory)
        .iter()
        .find(|agent| agent.get("name").and_then(Value::as_str) == Some(name))
        .is_some_and(|agent| !crate::agent_controls::offers_in_this_app(agent))
}

pub(crate) fn agents_all(directory: &str) -> Vec<Value> {
    enabled_agents(directory)
}

pub(crate) fn agent_get(directory: &str, name: &str) -> Option<Value> {
    agents_all(directory)
        .into_iter()
        .find(|agent| agent.get("name").and_then(Value::as_str) == Some(name))
}

fn find_permission(list: Vec<Value>, name: &str) -> Vec<Value> {
    for agent in list {
        if agent.get("name").and_then(Value::as_str) == Some(name) {
            return agent
                .get("permission")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
        }
    }
    Vec::new()
}

pub fn agent_permission(directory: &str, name: &str) -> Vec<Value> {
    find_permission(enabled_agents(directory), name)
}

pub fn agent_only_permission(directory: &str, name: &str) -> Vec<Value> {
    let merged = crate::config_keys::without_managed_only_keys(config::merged_config(directory));
    let local_permission = merged
        .get("permission")
        .cloned()
        .unwrap_or_else(|| json!({}));
    let user = permission::from_config_value(&local_permission);
    match build_all_with_user(directory, &merged, user, false) {
        Value::Array(list) => find_permission(list, name),
        _ => Vec::new(),
    }
}

pub async fn agent_list(State(_state): State<AppState>, headers: HeaderMap) -> Json<Value> {
    let directory = config::request_directory(&headers);
    let client = crate::agent_controls::request_client(&headers);
    let agents = crate::blocking::spawn_blocking(move || agents_for_client(&directory, client))
        .await
        .unwrap_or_default();
    Json(Value::Array(agents))
}

pub(crate) fn agents_for_client(
    directory: &str,
    client: Option<ellmgate_engine_config::ClientApp>,
) -> Vec<Value> {
    let agents = enabled_agents(directory);
    let default = crate::agent_controls::resolve_default(
        &agents,
        &crate::agent_controls::managed_default_agents(),
        client,
    );
    crate::agent_controls::mark_default(agents, default.as_deref())
}

#[cfg(test)]
#[path = "agent_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "agent_persona_resolution_tests.rs"]
mod persona_resolution_tests;
