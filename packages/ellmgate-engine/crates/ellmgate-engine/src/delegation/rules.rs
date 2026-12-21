use super::*;

pub(crate) fn is_delegated_restriction(rule: &Value) -> bool {
    rule.get(DELEGATED_FIELD).and_then(Value::as_bool) == Some(true)
        && rule.get("managed").and_then(Value::as_bool) != Some(true)
}

pub(super) fn delegated(rules: Vec<Value>) -> Vec<Value> {
    rules
        .into_iter()
        .map(|rule| match rule {
            Value::Object(mut fields) => {
                fields.insert(String::from(DELEGATED_FIELD), Value::Bool(true));
                Value::Object(fields)
            }
            other => other,
        })
        .collect()
}

pub(super) fn without_policy_tags(rule: Value) -> Value {
    match rule {
        Value::Object(mut fields) => {
            for tag in POLICY_TAGS {
                fields.remove(tag);
            }
            Value::Object(fields)
        }
        other => other,
    }
}

pub(super) fn stored_rules(record: &Value) -> Vec<Value> {
    record
        .get("permission")
        .and_then(Value::as_array)
        .map(|rules| rules.iter().cloned().map(without_policy_tags).collect())
        .unwrap_or_default()
}

pub(super) fn leaves_writing_to_its_writers(agent_value: &Value) -> bool {
    agent_value
        .get("name")
        .and_then(Value::as_str)
        .is_some_and(crate::harness::tools::hands_writing_down)
}

pub(super) fn is_role_edit_limit(rule: &Value) -> bool {
    rule.get("permission").and_then(Value::as_str) == Some("edit")
        && rule.get("action").and_then(Value::as_str) == Some("deny")
        && rule.get("managed").and_then(Value::as_bool) != Some(true)
}

pub(crate) fn propagated_from(agent_value: &Value) -> Vec<Value> {
    let rules = agent_value
        .get("permission")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    if !leaves_writing_to_its_writers(agent_value) {
        return rules;
    }
    rules
        .into_iter()
        .filter(|rule| !is_role_edit_limit(rule))
        .collect()
}

pub(super) fn propagated_rules(directory: &str, agent: &str) -> Option<Vec<Value>> {
    crate::agent::agent_get(directory, agent).map(|agent_value| propagated_from(&agent_value))
}

pub(crate) fn ceilings_for(
    own: Option<&Value>,
    lineage: &Lineage,
    rules_of: &dyn Fn(&str) -> Option<Vec<Value>>,
) -> Vec<Vec<Value>> {
    let own_layer = own.map(stored_rules).unwrap_or_default();
    let mut layers = vec![own_layer];
    for ancestor in &lineage.ancestors {
        layers.push(stored_rules(&ancestor.record));
        if ancestor.agents.is_empty() {
            layers.push(read_only_rules());
        }
        for agent in &ancestor.agents {
            layers.push(rules_of(agent).unwrap_or_else(read_only_rules));
        }
    }
    if !lineage.complete {
        layers.push(read_only_rules());
    }
    layers
        .into_iter()
        .filter(|layer| !layer.is_empty())
        .map(delegated)
        .collect()
}

pub(crate) struct SessionRules {
    pub ruleset: Vec<Value>,
    pub agent_ruleset: Vec<Value>,
}

pub(crate) fn govern(
    state: &AppState,
    directory: &str,
    session_id: &str,
    agent: &str,
) -> SessionRules {
    govern_with(
        directory,
        session_id,
        agent,
        &lineage_checked(state, directory, session_id),
    )
}

pub(crate) fn govern_with(
    directory: &str,
    session_id: &str,
    agent: &str,
    governed: &Governed,
) -> SessionRules {
    let found = &governed.lineage;
    let record = governed.record.as_ref();
    if found.intact
        && found.ancestors.is_empty()
        && record.is_some_and(|own| !seal::claims_parent(own))
    {
        note_root_turn(session_id, agent);
    }
    if !found.intact {
        audit_refusal(
            directory,
            session_id,
            INTEGRITY_PERMISSION,
            &integrity_message(),
        );
    }
    let mut layers = ceilings_for(record, found, &|name| propagated_rules(directory, name));
    if mode_is_read_only(directory, agent) {
        layers.push(delegated(read_only_core()));
    }
    let ceilings: Arc<[Vec<Value>]> = Arc::from(layers);
    register(
        session_id,
        Scope {
            root: found
                .ancestors
                .last()
                .filter(|_| found.intact)
                .map(|ancestor| ancestor.id.clone()),
            agent: agent.to_string(),
            ceilings,
            delegators: delegating_agents_of(found),
        },
    );
    SessionRules {
        ruleset: crate::agent::agent_permission(directory, agent),
        agent_ruleset: crate::agent::agent_only_permission(directory, agent),
    }
}

const READ_ONLY_CAPABILITIES: [crate::capability::Capability; 11] = [
    crate::capability::Capability::FileWrite,
    crate::capability::Capability::FileDelete,
    crate::capability::Capability::FilePermission,
    crate::capability::Capability::GitDestructive,
    crate::capability::Capability::DestructiveIo,
    crate::capability::Capability::ArbitraryCode,
    crate::capability::Capability::PackageInstall,
    crate::capability::Capability::DiskWriteBulk,
    crate::capability::Capability::ContainerExec,
    crate::capability::Capability::PersistenceWrite,
    crate::capability::Capability::RootDelete,
];

pub(crate) fn read_only_core() -> Vec<Value> {
    vec![
        json!({ "permission": READ_ONLY_SHELL_PERMISSION, "pattern": "*", "action": "deny" }),
        json!({ "permission": "remember", "pattern": "*", "action": "deny" }),
    ]
}

pub(crate) fn read_only_rules() -> Vec<Value> {
    let fixed = [
        json!({ "permission": "edit", "pattern": "*", "action": "deny" }),
        json!({ "permission": "*", "intent": "write", "pathPattern": "*", "pattern": "*", "action": "deny" }),
        json!({ "permission": "*", "intent": "delete", "pathPattern": "*", "pattern": "*", "action": "deny" }),
    ];
    let capabilities = READ_ONLY_CAPABILITIES.iter().map(|capability| {
        json!({ "permission": capability.permission(), "pattern": "*", "action": "deny" })
    });
    read_only_core()
        .into_iter()
        .chain(fixed)
        .chain(capabilities)
        .collect()
}

pub(super) fn mode_is_read_only(directory: &str, agent: &str) -> bool {
    crate::agent::agent_get(directory, agent).is_some_and(|value| delegates_read_only(&value))
}

fn reaches(agent_rules: &[Value], target: &str) -> bool {
    crate::permission::decide(
        crate::permission::TargetKind::Text,
        TASK_PERMISSION,
        target,
        agent_rules,
    ) != "deny"
}

fn named_targets(agent_rules: &[Value]) -> impl Iterator<Item = &str> {
    agent_rules
        .iter()
        .filter(|rule| rule.get("permission").and_then(Value::as_str) == Some(TASK_PERMISSION))
        .filter(|rule| rule.get("action").and_then(Value::as_str) != Some("deny"))
        .filter_map(|rule| rule.get("pattern").and_then(Value::as_str))
}

pub(crate) fn may_delegate(agent_rules: &[Value]) -> bool {
    reaches(agent_rules, "*")
        || named_targets(agent_rules).any(|target| reaches(agent_rules, target))
}

pub(crate) fn delegations_read_only(directory: &str, agent: &str) -> bool {
    crate::harness::limits::delegation(agent).read_only
        || crate::agent::agent_get(directory, agent).is_none_or(|value| delegates_read_only(&value))
}

pub(crate) fn delegates_read_only(agent_value: &Value) -> bool {
    agent_value
        .get("readOnlyDelegation")
        .and_then(Value::as_bool)
        == Some(true)
}

pub(crate) fn child_restrictions(child_agent_rules: &[Value], read_only: bool) -> Value {
    let mut rules = vec![
        json!({ "permission": "todowrite", "pattern": "*", "action": "deny" }),
        json!({ "permission": "todoread", "pattern": "*", "action": "deny" }),
    ];
    if !may_delegate(child_agent_rules) {
        rules.push(json!({ "permission": "task", "pattern": "*", "action": "deny" }));
    }
    if read_only {
        rules.extend(read_only_rules());
    }
    Value::Array(rules)
}

pub(crate) fn narrowed(stored: &Value, recomputed: &Value) -> Value {
    let mut rules = stored.as_array().cloned().unwrap_or_default();
    for rule in recomputed.as_array().into_iter().flatten() {
        if !rules.contains(rule) {
            rules.push(rule.clone());
        }
    }
    Value::Array(rules)
}

pub(crate) fn sealed_child_record(
    key_dir: &std::path::Path,
    mut record: Value,
    delegation: Value,
) -> Value {
    if let Some(fields) = record.as_object_mut() {
        fields.insert(String::from(RECORD_FIELD), delegation);
    }
    seal::seal(key_dir, record)
}

pub(crate) fn owns_child(record: &Value, parent_session_id: &str) -> bool {
    record.get("parentId").and_then(Value::as_str) == Some(parent_session_id)
}
