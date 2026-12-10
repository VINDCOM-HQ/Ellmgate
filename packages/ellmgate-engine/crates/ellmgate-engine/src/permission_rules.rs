use ellmgate_engine_config::rule_resolution::RuleAction;
use serde_json::{Map, Value};

pub enum PermVal {
    Action(&'static str),
    Patterns(Vec<(String, String)>),
}

const EVERY_TARGET: &str = "*";
const HOME_TOKENS: &[&str] = &["~", "$HOME"];

fn home_relative(pattern: &str) -> Option<String> {
    HOME_TOKENS.iter().find_map(|token| {
        let rest = pattern.strip_prefix(token)?;
        (rest.is_empty() || rest.starts_with('/'))
            .then(|| format!("{}{rest}", crate::config::home()))
    })
}

pub fn expand(pattern: &str) -> String {
    home_relative(pattern)
        .unwrap_or_else(|| pattern.to_string())
        .replace('\\', "/")
}

fn blanket_rule(permission: &str, action: &str) -> Value {
    let mut fields = Map::new();
    fields.insert(String::from("permission"), Value::from(permission));
    fields.insert(String::from("action"), Value::from(action));
    fields.insert(String::from("pattern"), Value::from(EVERY_TARGET));
    Value::Object(fields)
}

fn scoped_rule(permission: &str, pattern: &str, action: &str) -> Value {
    let mut fields = Map::new();
    fields.insert(String::from("permission"), Value::from(permission));
    fields.insert(String::from("pattern"), Value::from(expand(pattern)));
    fields.insert(String::from("action"), Value::from(action));
    Value::Object(fields)
}

pub fn from_config(config: Vec<(&str, PermVal)>) -> Vec<Value> {
    config
        .into_iter()
        .flat_map(|(permission, value)| match value {
            PermVal::Action(action) => vec![blanket_rule(permission, action)],
            PermVal::Patterns(scoped) => scoped
                .iter()
                .map(|(pattern, action)| scoped_rule(permission, pattern, action))
                .collect(),
        })
        .collect()
}

fn rules_for_entry(permission: &str, value: &Value) -> Vec<Value> {
    match value {
        Value::String(action) => vec![blanket_rule(permission, action)],
        Value::Object(scoped) => scoped
            .iter()
            .filter_map(|(pattern, action)| {
                action
                    .as_str()
                    .map(|action| scoped_rule(permission, pattern, action))
            })
            .collect(),
        _ => Vec::new(),
    }
}

fn ordered_rule(entry: &Value) -> Option<Value> {
    let permission = entry.get("permission").and_then(Value::as_str)?;
    let action = entry.get("action").and_then(Value::as_str)?;
    let pattern = entry
        .get("pattern")
        .and_then(Value::as_str)
        .unwrap_or(EVERY_TARGET);
    let mut rule = scoped_rule(permission, pattern, action);
    if let Some(fields) = rule.as_object_mut() {
        if let Some(position) = entry.get("position").and_then(Value::as_u64) {
            fields.insert(String::from("position"), Value::from(position));
        }
        if let Some(id) = entry.get("ruleId").and_then(Value::as_str) {
            fields.insert(String::from("ruleId"), Value::from(id));
        }
        if let Some(on_block) = entry.get("onBlock").and_then(Value::as_str) {
            fields.insert(String::from("onBlock"), Value::from(on_block));
        }
    }
    Some(rule)
}

pub fn from_ordered_rules(rules: &Value) -> Vec<Value> {
    rules
        .as_array()
        .map(|entries| entries.iter().filter_map(ordered_rule).collect())
        .unwrap_or_default()
}

pub fn by_specificity(rules: Vec<Value>) -> Vec<Value> {
    let mut ranked = rules;
    ranked.sort_by_key(|rule| {
        ellmgate_engine_config::rule_resolution::rule_rank(
            &rule_permission(rule),
            field(rule, "pattern"),
            RuleAction::parse(field(rule, "action")),
        )
    });
    ranked
}

pub fn from_config_value(permission: &Value) -> Vec<Value> {
    permission
        .as_object()
        .map(|entries| {
            entries
                .iter()
                .flat_map(|(key, value)| rules_for_entry(key, value))
                .collect()
        })
        .unwrap_or_default()
}

pub fn merge(rulesets: Vec<Vec<Value>>) -> Vec<Value> {
    rulesets.concat()
}

pub fn wildcard_match(text: &str, pattern: &str) -> bool {
    ellmgate_engine_config::tool_argument_key::text_pattern_matches(text, pattern)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TargetKind {
    Text,
    ArgumentKey,
    Url,
}

impl TargetKind {
    #[must_use]
    pub const fn of_call(is_mcp: bool) -> Self {
        if is_mcp {
            Self::ArgumentKey
        } else {
            Self::Text
        }
    }

    fn matches(self, target: &str, pattern: &str, action: &str) -> bool {
        match self {
            Self::Text => wildcard_match(target, pattern),
            Self::Url => ellmgate_engine_config::url_rule::url_rule_matches(
                target,
                pattern,
                RuleAction::parse(action),
            ),
            Self::ArgumentKey => ellmgate_engine_config::tool_argument_key::argument_rule_matches(
                target,
                pattern,
                RuleAction::parse(action),
            ),
        }
    }
}

fn field<'a>(rule: &'a Value, key: &str) -> &'a str {
    rule.get(key).and_then(Value::as_str).unwrap_or("")
}

pub(crate) fn rule_permission(rule: &Value) -> std::borrow::Cow<'_, str> {
    crate::capability::canonical_permission(field(rule, "permission"))
}

fn is_intent_rule(rule: &Value) -> bool {
    rule.get("intent").is_some_and(|intent| !intent.is_null())
}

pub(crate) const AUTHORITY_ONLY: &str = "authorityOnly";

fn is_authority_only(rule: &Value) -> bool {
    rule.get(AUTHORITY_ONLY).and_then(Value::as_bool) == Some(true)
}

fn is_path_permission(permission: &str) -> bool {
    matches!(permission, "external_directory" | "read" | "edit" | "list")
}

fn has_traversal_segment(path: &str) -> bool {
    path.split('/')
        .any(|segment| segment == ".." || segment == ".")
}

fn traversal_blocks_allow(permission: &str, target: &str, rule: &Value) -> bool {
    is_path_permission(permission)
        && has_traversal_segment(target)
        && field(rule, "action") == "allow"
}

pub(crate) fn governing_rule<'a>(
    layers: &[&'a [Value]],
    applies: impl Fn(&Value) -> bool,
) -> Option<&'a Value> {
    layers
        .iter()
        .flat_map(|layer| layer.iter())
        .fold(
            None,
            |governing, rule| {
                if applies(rule) { Some(rule) } else { governing }
            },
        )
}

fn url_kind(kind: TargetKind, permission: &str, target: &str) -> TargetKind {
    let network = permission == crate::capability::Capability::NetworkOutbound.permission();
    let url_tool = ellmgate_engine_config::tool_argument_key::is_url_target(permission);
    if kind == TargetKind::Text && (url_tool || (network && target.contains("://"))) {
        TargetKind::Url
    } else {
        kind
    }
}

pub fn evaluate_rule<'a>(
    permission: &str,
    pattern: &str,
    rulesets: &[&'a [Value]],
) -> Option<&'a Value> {
    evaluate_rule_for(TargetKind::Text, permission, pattern, rulesets)
}

pub fn evaluate_rule_for<'a>(
    kind: TargetKind,
    permission: &str,
    pattern: &str,
    rulesets: &[&'a [Value]],
) -> Option<&'a Value> {
    let target = pattern.replace('\\', "/");
    let permission = crate::capability::canonical_permission(permission);
    let permission = permission.as_ref();
    let kind = url_kind(kind, permission, &target);
    governing_rule(rulesets, |rule| {
        !is_intent_rule(rule)
            && !is_authority_only(rule)
            && !traversal_blocks_allow(permission, &target, rule)
            && wildcard_match(permission, &rule_permission(rule))
            && kind.matches(&target, field(rule, "pattern"), field(rule, "action"))
    })
}

pub fn evaluate(permission: &str, pattern: &str, rulesets: &[&[Value]]) -> String {
    evaluate_rule(permission, pattern, rulesets)
        .and_then(|rule| rule.get("action").and_then(Value::as_str))
        .unwrap_or("ask")
        .to_string()
}

#[cfg(test)]
#[path = "permission_rules_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "url_rule_parity_tests.rs"]
mod url_rule_parity_tests;
