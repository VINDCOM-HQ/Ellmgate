use serde_json::Value;

use super::wildcard_match;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum IntentMatch {
    Exact,
    Possible,
}

fn is_dynamic(path: &str) -> bool {
    path.contains(['$', '`']) || path.matches('%').count() >= 2
}

fn has_glob(path: &str) -> bool {
    path.contains(['*', '?', '['])
}

fn as_wildcards(text: &str) -> Vec<char> {
    let mut out = Vec::new();
    let mut in_class = false;
    for character in text.chars() {
        match character {
            '[' if !in_class => {
                in_class = true;
                out.push('?');
            }
            ']' if in_class => in_class = false,
            _ if in_class => {}
            other => out.push(other),
        }
    }
    out
}

fn overlap(
    left: &[char],
    right: &[char],
    seen: &mut std::collections::HashSet<(usize, usize)>,
) -> bool {
    let mut stack = vec![(0usize, 0usize)];
    while let Some((i, j)) = stack.pop() {
        if !seen.insert((i, j)) {
            continue;
        }
        match (left.get(i), right.get(j)) {
            (None, None) => return true,
            (Some('*'), _) | (_, Some('*')) => {
                if left.get(i) == Some(&'*') {
                    stack.push((i + 1, j));
                    if j < right.len() {
                        stack.push((i, j + 1));
                    }
                }
                if right.get(j) == Some(&'*') {
                    stack.push((i, j + 1));
                    if i < left.len() {
                        stack.push((i + 1, j));
                    }
                }
            }
            (Some(a), Some(b)) if a == b || *a == '?' || *b == '?' => stack.push((i + 1, j + 1)),
            _ => {}
        }
    }
    false
}

pub(crate) fn globs_overlap(left: &str, right: &str) -> bool {
    overlap(
        &as_wildcards(left),
        &as_wildcards(right),
        &mut std::collections::HashSet::new(),
    )
}

fn path_match(strict: bool, path: &str, pattern: &str) -> Option<IntentMatch> {
    let path = path.replace('\\', "/");
    if wildcard_match(&path, pattern) {
        return Some(IntentMatch::Exact);
    }
    if strict {
        return None;
    }
    if is_dynamic(&path) {
        return Some(IntentMatch::Possible);
    }
    (has_glob(&path) && globs_overlap(&path, pattern)).then_some(IntentMatch::Exact)
}

fn path_rule(rule: &Value, path: &str, strict: bool) -> Option<IntentMatch> {
    match rule.get("pathPattern").and_then(Value::as_str) {
        None => Some(IntentMatch::Exact),
        Some(pattern) => path_match(strict, path, pattern),
    }
}

fn flag_holds(rule: &Value, key: &str, actual: bool) -> bool {
    rule.get(key)
        .and_then(Value::as_bool)
        .is_none_or(|expected| expected == actual)
}

pub(super) fn intent_match(
    rule: &Value,
    intent: &crate::shell_parser::Intent,
    strict: bool,
) -> Option<IntentMatch> {
    use crate::shell_parser::Intent;
    let rule_intent = rule.get("intent").and_then(Value::as_str)?;
    match intent {
        Intent::Delete {
            path,
            recursive,
            force,
        } => (rule_intent == "delete"
            && flag_holds(rule, "recursive", *recursive)
            && flag_holds(rule, "force", *force))
        .then(|| path_rule(rule, path, strict))
        .flatten(),
        Intent::Write { path } => (rule_intent == "write")
            .then(|| path_rule(rule, path, strict))
            .flatten(),
        Intent::Read { path } => (rule_intent == "read")
            .then(|| path_rule(rule, path, strict))
            .flatten(),
        Intent::Network { url, .. } => {
            if rule_intent != "network" {
                return None;
            }
            match rule.get("urlPattern").and_then(Value::as_str) {
                None => Some(IntentMatch::Exact),
                Some(pattern) => url
                    .as_deref()
                    .is_some_and(|u| {
                        ellmgate_engine_config::url_rule::url_rule_matches(
                            u,
                            pattern,
                            ellmgate_engine_config::rule_resolution::RuleAction::parse(
                                rule.get("action")
                                    .and_then(Value::as_str)
                                    .unwrap_or_default(),
                            ),
                        )
                    })
                    .then_some(IntentMatch::Exact),
            }
        }
        Intent::Env { name, .. } => {
            if rule_intent != "env" {
                return None;
            }
            match rule.get("envPattern").and_then(Value::as_str) {
                None => Some(IntentMatch::Exact),
                Some(pattern) => wildcard_match(name, pattern).then_some(IntentMatch::Exact),
            }
        }
        Intent::Exec { .. } | Intent::Unknown { .. } => None,
    }
}
