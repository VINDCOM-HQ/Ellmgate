use std::path::{Path, PathBuf};

use ellmgate_engine_config::rule_resolution::RuleAction;
use ellmgate_engine_config::url_rule::url_rule_matches;
use serde_json::Value;

use super::analysis::{Analysis, TARGETED_CAPABILITIES, is_resolvable_target};
use super::precedence::position_of;
use super::shell_targets::{absolute_path, canonical_url};
use super::{Capability, canonical_permission, is_capability_permission};
use crate::shell_parser::Intent;

const MAX_EXPANSIONS: usize = 512;
const MAX_ENTRIES_READ: usize = 8_192;
const EVERY_TARGET: &str = "*";

#[derive(Debug, Clone, PartialEq, Eq)]
enum Candidate {
    Path { written: String, forms: Vec<String> },
    Url { primary: String, forms: Vec<String> },
    Glob(String),
    Unknown,
}

struct OrganisationRule<'a> {
    position: u64,
    action: &'a str,
    pattern: &'a str,
}

const fn folds_case() -> bool {
    cfg!(any(target_os = "windows", target_os = "macos"))
}

fn folded(text: &str) -> String {
    if folds_case() {
        text.to_lowercase()
    } else {
        text.to_string()
    }
}

fn loose_match(text: &str, pattern: &str) -> bool {
    crate::permission::wildcard_match(&folded(text), &folded(pattern))
}

fn rules_for<'a>(ruleset: &'a [Value], capability: Capability) -> Vec<OrganisationRule<'a>> {
    let permission = capability.permission();
    ruleset
        .iter()
        .filter(|rule| rule.get("intent").is_none_or(Value::is_null))
        .filter_map(|rule| {
            let named = rule.get("permission").and_then(Value::as_str)?;
            let canonical = canonical_permission(named);
            let applies = is_capability_permission(&canonical)
                && crate::permission::wildcard_match(&permission, &canonical);
            applies.then_some(())?;
            Some(OrganisationRule {
                position: position_of(rule)?,
                action: rule.get("action").and_then(Value::as_str).unwrap_or("ask"),
                pattern: rule
                    .get("pattern")
                    .and_then(Value::as_str)
                    .unwrap_or(EVERY_TARGET),
            })
        })
        .collect()
}

fn targeted_deny(rule: &OrganisationRule<'_>) -> bool {
    rule.action == "deny" && rule.pattern != EVERY_TARGET
}

fn deny_matches(pattern: &str, candidate: &Candidate) -> bool {
    match candidate {
        Candidate::Path { forms, .. } => forms.iter().any(|form| loose_match(form, pattern)),
        Candidate::Url { forms, .. } => forms
            .iter()
            .any(|form| url_rule_matches(form, pattern, RuleAction::Deny)),
        Candidate::Glob(glob) => crate::permission::globs_overlap(&folded(glob), &folded(pattern)),
        Candidate::Unknown => true,
    }
}

fn other_matches(rule: &OrganisationRule<'_>, candidate: &Candidate) -> bool {
    let pattern = rule.pattern;
    if pattern == EVERY_TARGET {
        return true;
    }
    match candidate {
        Candidate::Path { written, .. } => crate::permission::wildcard_match(written, pattern),
        Candidate::Url { primary, .. } => {
            url_rule_matches(primary, pattern, RuleAction::parse(rule.action))
        }
        Candidate::Glob(_) | Candidate::Unknown => false,
    }
}

fn refused_by(
    rules: &[OrganisationRule<'_>],
    covering: Option<u64>,
    candidate: &Candidate,
) -> bool {
    let top = rules
        .iter()
        .filter(|rule| {
            if rule.action == "deny" {
                rule.pattern == EVERY_TARGET || deny_matches(rule.pattern, candidate)
            } else {
                other_matches(rule, candidate)
            }
        })
        .max_by_key(|rule| rule.position);
    match (top, covering) {
        (Some(rule), Some(literal)) if literal > rule.position => false,
        (Some(rule), _) => targeted_deny(rule),
        (None, _) => false,
    }
}

fn home() -> Option<String> {
    ["HOME", "USERPROFILE"]
        .into_iter()
        .filter_map(|name| std::env::var(name).ok())
        .find(|value| !value.is_empty())
}

fn without_tilde(path: &str) -> Option<String> {
    if !path.starts_with('~') {
        return Some(path.to_string());
    }
    let rest = &path[1..];
    if !(rest.is_empty() || rest.starts_with(['/', '\\'])) {
        return None;
    }
    Some(format!("{}{rest}", home()?))
}

fn has_glob(text: &str) -> bool {
    text.contains(['*', '?', '['])
}

fn canonical_forms(absolute: &str) -> Vec<String> {
    let path = Path::new(absolute);
    let whole = dunce::canonicalize(path).ok();
    let through_parent = path.parent().and_then(|parent| {
        let resolved = dunce::canonicalize(parent).ok()?;
        Some(resolved.join(path.file_name()?))
    });
    whole
        .into_iter()
        .chain(through_parent)
        .map(|resolved| resolved.to_string_lossy().replace('\\', "/"))
        .collect()
}

fn path_candidate(absolute: String) -> Candidate {
    let forms = std::iter::once(absolute.clone())
        .chain(canonical_forms(&absolute))
        .collect();
    Candidate::Path {
        written: absolute,
        forms,
    }
}

fn expand(pattern: &str) -> Option<Vec<String>> {
    let mut found = vec![PathBuf::new()];
    let mut read = 0usize;
    for component in Path::new(pattern).components() {
        let text = component.as_os_str().to_string_lossy().to_string();
        if !has_glob(&text) {
            found = found.into_iter().map(|base| base.join(&text)).collect();
            continue;
        }
        let mut next = Vec::new();
        for base in found {
            let Ok(entries) = std::fs::read_dir(&base) else {
                if base.exists() {
                    return None;
                }
                continue;
            };
            for entry in entries {
                read += 1;
                if read > MAX_ENTRIES_READ {
                    return None;
                }
                let name = entry.ok()?.file_name().to_string_lossy().to_string();
                if loose_match(&name, &text) {
                    next.push(base.join(name));
                }
            }
            if next.len() > MAX_EXPANSIONS {
                return None;
            }
        }
        found = next;
    }
    Some(
        found
            .into_iter()
            .map(|path| path.to_string_lossy().replace('\\', "/"))
            .collect(),
    )
}

fn path_candidates(text: &str, cwd: &str) -> Vec<Candidate> {
    if !is_resolvable_target(text) {
        return vec![Candidate::Unknown];
    }
    let Some(expanded) = without_tilde(text) else {
        return vec![Candidate::Unknown];
    };
    let Some(absolute) = absolute_path(cwd, &expanded) else {
        return vec![Candidate::Unknown];
    };
    if !has_glob(&absolute) {
        return vec![path_candidate(absolute)];
    }
    match expand(&absolute) {
        Some(paths) => std::iter::once(Candidate::Glob(absolute))
            .chain(paths.into_iter().map(path_candidate))
            .collect(),
        None => vec![Candidate::Unknown],
    }
}

fn other_scheme(url: &str) -> Option<String> {
    url.strip_prefix("http://")
        .map(|rest| format!("https://{rest}"))
        .or_else(|| {
            url.strip_prefix("https://")
                .map(|rest| format!("http://{rest}"))
        })
}

fn url_candidate(analysis: &Analysis, url: &str) -> Candidate {
    let Some(primary) = canonical_url(url) else {
        return Candidate::Unknown;
    };
    let alternative = analysis
        .reached_without_scheme(url)
        .then(|| other_scheme(&primary))
        .flatten();
    let forms = std::iter::once(primary.clone())
        .chain(alternative)
        .collect();
    Candidate::Url { primary, forms }
}

fn candidates(analysis: &Analysis, capability: Capability, cwd: &str) -> Vec<Candidate> {
    let unresolved = analysis.indeterminate || analysis.has_unresolved_target(capability);
    let from_intents = analysis
        .intents
        .iter()
        .flat_map(|intent| match (intent, capability) {
            (Intent::Write { path }, Capability::FileWrite)
            | (Intent::Delete { path, .. }, Capability::FileDelete) => path_candidates(path, cwd),
            (Intent::Network { url: Some(url), .. }, Capability::NetworkOutbound) => {
                vec![url_candidate(analysis, url)]
            }
            _ => Vec::new(),
        });
    unresolved
        .then_some(Candidate::Unknown)
        .into_iter()
        .chain(from_intents)
        .collect()
}

pub(crate) fn refused(
    analysis: &Analysis,
    ruleset: &[Value],
    cwd: &str,
    covering_literal: Option<u64>,
) -> Option<Capability> {
    TARGETED_CAPABILITIES.into_iter().find(|capability| {
        let rules = rules_for(ruleset, *capability);
        if !rules.iter().any(targeted_deny) {
            return false;
        }
        let possible = analysis.indeterminate || analysis.capabilities.contains(capability);
        possible
            && candidates(analysis, *capability, cwd)
                .iter()
                .any(|candidate| refused_by(&rules, covering_literal, candidate))
    })
}

#[cfg(test)]
#[path = "target_screen_tests.rs"]
mod tests;
