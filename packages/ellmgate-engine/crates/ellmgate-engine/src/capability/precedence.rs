use std::collections::{BTreeMap, BTreeSet};

use serde_json::Value;

use super::{Capability, CapabilitySet};
use crate::permission::{TargetKind, evaluate_rule_for, wildcard_match};
use crate::shell_parser::Intent;

pub(crate) const POSITION: &str = "position";

pub(crate) type CapabilityTargets = BTreeMap<Capability, Vec<String>>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Winner {
    Literal,
    Capability,
    Intent,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Ranked {
    position: u64,
    kind: Winner,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct Precedence {
    pub suppressed: BTreeSet<u64>,
    pub capabilities: BTreeMap<Capability, Winner>,
    pub intents: Vec<Option<Winner>>,
}

pub(crate) struct Action<'a> {
    pub kind: TargetKind,
    pub permission: &'a str,
    pub patterns: &'a [String],
    pub capability_targets: &'a CapabilityTargets,
    pub capabilities: &'a CapabilitySet,
    pub intents: &'a [Intent],
}

pub(crate) fn position_of(rule: &Value) -> Option<u64> {
    rule.get(POSITION).and_then(Value::as_u64)
}

fn organisation_rules(ruleset: &[Value]) -> Vec<(u64, &Value)> {
    let mut seen = BTreeSet::new();
    ruleset
        .iter()
        .filter_map(|rule| position_of(rule).map(|position| (position, rule)))
        .filter(|(position, _)| seen.insert(*position))
        .collect()
}

fn is_intent_rule(rule: &Value) -> bool {
    rule.get("intent").is_some_and(|intent| !intent.is_null())
}

fn literal_matches(action: &Action<'_>, rule: &Value, pattern: &str) -> bool {
    evaluate_rule_for(
        action.kind,
        action.permission,
        pattern,
        &[std::slice::from_ref(rule)],
    )
    .is_some()
}

fn rule_permission(rule: &Value) -> String {
    super::canonical_permission(rule.get("permission").and_then(Value::as_str).unwrap_or(""))
        .into_owned()
}

fn targets_of<'a>(action: &Action<'a>, capability: Capability) -> &'a [String] {
    action
        .capability_targets
        .get(&capability)
        .map_or(&[], Vec::as_slice)
}

fn names_capability(rule: &Value, capability: Capability) -> bool {
    super::is_capability_permission(&rule_permission(rule))
        && wildcard_match(&capability.permission(), &rule_permission(rule))
}

fn rule_pattern(rule: &Value) -> &str {
    rule.get("pattern").and_then(Value::as_str).unwrap_or("*")
}

fn target_hits(rule: &Value, capability: Capability, targets: &[String]) -> Vec<bool> {
    let slots = targets.len().max(1);
    if !names_capability(rule, capability) {
        return vec![false; slots];
    }
    let pattern = rule_pattern(rule);
    if pattern == "*" {
        return vec![true; slots];
    }
    if targets.is_empty() {
        return vec![false];
    }
    let action = ellmgate_engine_config::rule_resolution::RuleAction::parse(
        rule.get("action")
            .and_then(Value::as_str)
            .unwrap_or_default(),
    );
    targets
        .iter()
        .map(|target| {
            if capability == Capability::NetworkOutbound && target.contains("://") {
                ellmgate_engine_config::url_rule::url_rule_matches(target, pattern, action)
            } else {
                wildcard_match(target, pattern)
            }
        })
        .collect()
}

fn capability_matches(rule: &Value, capability: Capability, targets: &[String]) -> bool {
    target_hits(rule, capability, targets)
        .iter()
        .all(|hit| *hit)
}

fn better(current: Option<Ranked>, candidate: Ranked) -> Option<Ranked> {
    match current {
        Some(found) if found.position >= candidate.position => Some(found),
        _ => Some(candidate),
    }
}

struct Board {
    literal: Vec<Option<Ranked>>,
    capabilities: BTreeMap<Capability, Vec<Option<Ranked>>>,
    intents: Vec<Option<Ranked>>,
}

fn raise_all(slots: &mut [Option<Ranked>], candidate: Ranked) {
    slots
        .iter_mut()
        .for_each(|slot| *slot = better(*slot, candidate));
}

fn settled_kind(slots: &[Option<Ranked>]) -> Option<Winner> {
    let kinds: Vec<Option<Winner>> = slots
        .iter()
        .map(|slot| slot.map(|ranked| ranked.kind))
        .collect();
    if kinds.contains(&Some(Winner::Capability)) {
        return Some(Winner::Capability);
    }
    kinds
        .iter()
        .all(Option::is_some)
        .then(|| kinds.first().copied().flatten())
        .flatten()
}

fn capability_of(intent: &Intent) -> Option<Capability> {
    match intent {
        Intent::Delete { .. } => Some(Capability::FileDelete),
        Intent::Write { .. } => Some(Capability::FileWrite),
        Intent::Network { .. } => Some(Capability::NetworkOutbound),
        _ => None,
    }
}

fn place_intent_rule(board: &mut Board, action: &Action<'_>, position: u64, rule: &Value) {
    let candidate = Ranked {
        position,
        kind: Winner::Intent,
    };
    let applies: Vec<bool> = action
        .intents
        .iter()
        .map(|intent| {
            wildcard_match(action.permission, &rule_permission(rule))
                && crate::permission::intent_rule_applies(rule, intent)
        })
        .collect();
    for (index, hit) in applies.iter().enumerate() {
        if *hit {
            board.intents[index] = better(board.intents[index], candidate);
        }
    }
    for (capability, slots) in board.capabilities.iter_mut() {
        let mapped: Vec<bool> = action
            .intents
            .iter()
            .zip(&applies)
            .filter(|(intent, _)| capability_of(intent) == Some(*capability))
            .map(|(_, hit)| *hit)
            .collect();
        if !mapped.is_empty() && mapped.iter().all(|hit| *hit) {
            raise_all(slots, candidate);
        }
    }
}

fn place(board: &mut Board, action: &Action<'_>, position: u64, rule: &Value) {
    if is_intent_rule(rule) {
        place_intent_rule(board, action, position, rule);
        return;
    }
    let matched: Vec<bool> = action
        .patterns
        .iter()
        .map(|pattern| literal_matches(action, rule, pattern))
        .collect();
    let literal = Ranked {
        position,
        kind: Winner::Literal,
    };
    for (index, hit) in matched.iter().enumerate() {
        if *hit {
            board.literal[index] = better(board.literal[index], literal);
        }
    }
    let covers_call = !matched.is_empty() && matched.iter().all(|hit| *hit);
    let by_capability = Ranked {
        position,
        kind: Winner::Capability,
    };
    for (capability, slots) in board.capabilities.iter_mut() {
        if covers_call {
            raise_all(slots, literal);
            continue;
        }
        let hits = target_hits(rule, *capability, targets_of(action, *capability));
        for (slot, hit) in slots.iter_mut().zip(hits) {
            if hit {
                *slot = better(*slot, by_capability);
            }
        }
    }
    for (index, intent) in action.intents.iter().enumerate() {
        if covers_call {
            board.intents[index] = better(board.intents[index], literal);
        } else if capability_of(intent).is_some_and(|capability| {
            capability_matches(rule, capability, targets_of(action, capability))
        }) {
            board.intents[index] = better(
                board.intents[index],
                Ranked {
                    position,
                    kind: Winner::Capability,
                },
            );
        }
    }
}

pub(crate) fn covering_literal(action: &Action<'_>, ruleset: &[Value]) -> Option<u64> {
    organisation_rules(ruleset)
        .into_iter()
        .filter(|(_, rule)| !is_intent_rule(rule))
        .filter(|(_, rule)| {
            !action.patterns.is_empty()
                && action
                    .patterns
                    .iter()
                    .all(|pattern| literal_matches(action, rule, pattern))
        })
        .map(|(position, _)| position)
        .max()
}

pub(crate) fn decide(action: &Action<'_>, ruleset: &[Value]) -> Precedence {
    let rules = organisation_rules(ruleset);
    if rules.is_empty() {
        return Precedence::default();
    }
    let mut board = Board {
        literal: vec![None; action.patterns.len()],
        capabilities: action
            .capabilities
            .iter()
            .map(|capability| {
                let slots = targets_of(action, *capability).len().max(1);
                (*capability, vec![None; slots])
            })
            .collect(),
        intents: vec![None; action.intents.len()],
    };
    for (position, rule) in &rules {
        place(&mut board, action, *position, rule);
    }
    let winners: BTreeSet<u64> = board
        .literal
        .iter()
        .chain(board.capabilities.values().flatten())
        .chain(board.intents.iter())
        .flatten()
        .map(|ranked| ranked.position)
        .collect();
    Precedence {
        suppressed: rules
            .iter()
            .map(|(position, _)| *position)
            .filter(|position| !winners.contains(position))
            .collect(),
        capabilities: board
            .capabilities
            .iter()
            .filter_map(|(capability, slots)| settled_kind(slots).map(|kind| (*capability, kind)))
            .collect(),
        intents: board
            .intents
            .iter()
            .map(|slot| slot.map(|ranked| ranked.kind))
            .collect(),
    }
}

impl Precedence {
    pub fn keeps(&self, rule: &Value) -> bool {
        position_of(rule).is_none_or(|position| !self.suppressed.contains(&position))
    }

    pub fn filtered(&self, ruleset: &[Value]) -> Vec<Value> {
        ruleset
            .iter()
            .filter(|rule| self.keeps(rule))
            .cloned()
            .collect()
    }

    pub fn capability_decided_elsewhere(&self, capability: Capability) -> bool {
        matches!(
            self.capabilities.get(&capability),
            Some(Winner::Literal | Winner::Intent)
        )
    }

    pub fn intent_decided_elsewhere(&self, index: usize) -> bool {
        matches!(
            self.intents.get(index).copied().flatten(),
            Some(Winner::Literal | Winner::Capability)
        )
    }
}

#[cfg(test)]
#[path = "precedence_tests.rs"]
mod tests;
