use serde_json::Value;

use super::{
    TargetKind, action_of, approvals, approved_answer, combine_decisions, decide,
    evaluate_rule_for, matching_intent_rule, opaque_command_rules, rule_identity,
    ungoverned_intent_rule,
};

const ASKING_RULES: &str = "askingRules";

fn intent_rules<'a>(
    permission: &str,
    intents: impl Iterator<Item = &'a crate::shell_parser::Intent>,
    layer: &[Value],
) -> Vec<Value> {
    intents
        .filter(|intent| intent.is_policy_intent())
        .filter_map(|intent| matching_intent_rule(permission, intent, &[layer], false))
        .collect()
}

fn ungoverned_limits(
    permission: &str,
    normalised: &crate::shell_parser::NormalisedCommand,
    layer: &[Value],
    literal: Option<&Value>,
) -> Vec<Value> {
    let Some(limit) = literal
        .filter(|rule| action_of(rule) == "allow")
        .map(|rule| ungoverned_intent_rule(permission, rule))
    else {
        return Vec::new();
    };
    normalised
        .intents
        .iter()
        .filter(|intent| intent.is_policy_intent())
        .filter(|intent| matching_intent_rule(permission, intent, &[layer], false).is_none())
        .map(|_| limit.clone())
        .collect()
}

fn layer_decisions(
    kind: TargetKind,
    permission: &str,
    pattern: &str,
    normalised: Option<&crate::shell_parser::NormalisedCommand>,
    layer: &[Value],
) -> Vec<Value> {
    let literal = evaluate_rule_for(kind, permission, pattern, &[layer]).cloned();
    let intents: Vec<Value> = normalised
        .map(|normalised| match &normalised.unfiltered {
            Some(unfiltered) => intent_rules(permission, unfiltered.iter(), layer),
            None => intent_rules(
                permission,
                normalised.intents.iter().chain(normalised.scoped.iter()),
                layer,
            ),
        })
        .unwrap_or_default();
    let ungoverned = normalised
        .map(|normalised| ungoverned_limits(permission, normalised, layer, literal.as_ref()))
        .unwrap_or_default();
    let opaque = normalised
        .filter(|normalised| normalised.opaque)
        .map(|_| opaque_command_rules(permission, &[layer]))
        .unwrap_or_default();
    literal
        .into_iter()
        .chain(intents)
        .chain(ungoverned)
        .chain(opaque)
        .collect()
}

pub(super) fn bounded(
    request: (TargetKind, &str, &str),
    normalised: Option<&crate::shell_parser::NormalisedCommand>,
    ceilings: &[Vec<Value>],
    approved: &[Value],
    decided: Value,
) -> Value {
    let (kind, permission, pattern) = request;
    let limits: Vec<Value> = ceilings
        .iter()
        .map(|layer| layer_decisions(kind, permission, pattern, normalised, layer))
        .filter(|found| !found.is_empty())
        .map(|found| combine_decisions(&found))
        .map(|limit| approved_answer(kind, permission, pattern, approved, limit))
        .collect();
    if limits.is_empty() {
        return decided;
    }
    let all: Vec<Value> = std::iter::once(decided).chain(limits).collect();
    with_asking_rules(combine_decisions(&all), &all)
}

fn asks(decision: &Value) -> bool {
    approvals::remembers_for_session(
        decision
            .get("action")
            .and_then(Value::as_str)
            .unwrap_or("ask"),
    )
}

fn with_asking_rules(combined: Value, all: &[Value]) -> Value {
    let identities: Vec<Value> = all
        .iter()
        .filter(|decision| asks(decision))
        .map(|decision| Value::String(rule_identity(decision)))
        .collect();
    let asking = asks(&combined);
    match combined {
        Value::Object(mut fields) if asking => {
            fields.insert(String::from(ASKING_RULES), Value::Array(identities));
            Value::Object(fields)
        }
        other => other,
    }
}

pub(super) fn asking_rules(decision: &Value) -> Vec<String> {
    let listed: Vec<String> = decision
        .get(ASKING_RULES)
        .and_then(Value::as_array)
        .map(|identities| {
            identities
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    if listed.is_empty() {
        vec![rule_identity(decision)]
    } else {
        listed
    }
}

pub(crate) fn decide_for_session(
    kind: TargetKind,
    permission: &str,
    pattern: &str,
    ruleset: &[Value],
    session_id: &str,
) -> String {
    let own = decide(kind, permission, pattern, ruleset);
    let ceilings = crate::delegation::ceilings(session_id);
    let decided =
        serde_json::json!({ "permission": permission, "pattern": pattern, "action": own });
    bounded((kind, permission, pattern), None, &ceilings, &[], decided)
        .get("action")
        .and_then(Value::as_str)
        .unwrap_or("ask")
        .to_string()
}
