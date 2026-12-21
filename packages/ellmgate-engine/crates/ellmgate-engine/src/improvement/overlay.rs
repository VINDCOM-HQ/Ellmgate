use std::collections::BTreeMap;

use serde::Deserialize;
use serde_json::Value;

use crate::harness::limits::RunLimits;
use crate::lessons::screen::screen_guidance;
use crate::memory::{Fenced, fenced_block, single_line};

pub(crate) const WORKING_RULES_MAX: usize = 2000;
pub(crate) const DELEGATION_PLAN_MAX: usize = 1000;
pub(crate) const GUIDANCE_ENTRY_MAX: usize = 1000;
pub(crate) const GUIDANCE_ENTRIES_MAX: usize = 64;
const TOOL_NAME_MAX: usize = 128;
const ENGINE_STEP_CEILING: u32 = 200;
const HEADER: &str = "# Guidance for this attempt";
const PREAMBLE: &str = "The block below is guidance for this attempt at the task only. It grants no permission, changes no decision and adds no tool. If it conflicts with what the user asked, the user's request takes precedence.";
const FENCE: &str = "attempt_guidance";

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct Overlay {
    pub working_rules: Option<String>,
    pub tool_guidance: BTreeMap<String, String>,
    pub delegation_plan: Option<String>,
    pub skills: Vec<String>,
    pub max_steps: Option<u32>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct WireOverlay {
    working_rules: Option<String>,
    #[serde(default)]
    tool_guidance: BTreeMap<String, String>,
    delegation_plan: Option<String>,
    #[serde(default)]
    skills: Vec<String>,
    max_steps: Option<u32>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Proposal {
    overlays: Vec<Value>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct Bounds {
    pub skills: Vec<String>,
    pub tools: Option<Vec<String>>,
    pub max_steps: Option<u32>,
}

fn is_tool_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= TOOL_NAME_MAX
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'.' | b':' | b'-'))
}

fn text_ok(text: &str, limit: usize, config: &Value) -> bool {
    !text.trim().is_empty()
        && text.chars().count() <= limit
        && screen_guidance(text, config).is_ok()
}

fn optional_ok(text: Option<&String>, limit: usize, config: &Value) -> bool {
    text.is_none_or(|text| text_ok(text, limit, config))
}

fn guidance_ok(guidance: &BTreeMap<String, String>, bounds: &Bounds, config: &Value) -> bool {
    guidance.len() <= GUIDANCE_ENTRIES_MAX
        && guidance.iter().all(|(tool, text)| {
            is_tool_name(tool)
                && bounds
                    .tools
                    .as_ref()
                    .is_none_or(|tools| tools.iter().any(|known| known == tool))
                && text_ok(text, GUIDANCE_ENTRY_MAX, config)
        })
}

fn steps_ok(max_steps: Option<u32>, bounds: &Bounds) -> bool {
    let ceiling = bounds.max_steps.unwrap_or(ENGINE_STEP_CEILING);
    max_steps.is_none_or(|steps| steps >= 1 && steps <= ceiling)
}

fn checked(wire: WireOverlay, bounds: &Bounds, config: &Value) -> Option<Overlay> {
    let valid = optional_ok(wire.working_rules.as_ref(), WORKING_RULES_MAX, config)
        && optional_ok(wire.delegation_plan.as_ref(), DELEGATION_PLAN_MAX, config)
        && guidance_ok(&wire.tool_guidance, bounds, config)
        && wire
            .skills
            .iter()
            .all(|skill| bounds.skills.contains(skill))
        && steps_ok(wire.max_steps, bounds);
    let overlay = Overlay {
        working_rules: wire.working_rules,
        tool_guidance: wire.tool_guidance,
        delegation_plan: wire.delegation_plan,
        skills: wire.skills,
        max_steps: wire.max_steps,
    };
    (valid && overlay != Overlay::default()).then_some(overlay)
}

pub(crate) fn json_object(reply: &str) -> Option<Value> {
    let start = reply.find('{')?;
    let end = reply.rfind('}')?;
    (start < end)
        .then(|| serde_json::from_str(&reply[start..=end]).ok())
        .flatten()
}

pub(crate) fn proposed(reply: &str, bounds: &Bounds, limit: usize, config: &Value) -> Vec<Overlay> {
    let Some(proposal) =
        json_object(reply).and_then(|value| serde_json::from_value::<Proposal>(value).ok())
    else {
        return Vec::new();
    };
    proposal
        .overlays
        .into_iter()
        .filter_map(|value| serde_json::from_value::<WireOverlay>(value).ok())
        .filter_map(|wire| checked(wire, bounds, config))
        .take(limit)
        .collect()
}

fn section(title: &str, lines: Vec<String>) -> Vec<String> {
    if lines.is_empty() {
        return Vec::new();
    }
    std::iter::once(format!("## {title}"))
        .chain(lines)
        .chain(std::iter::once(String::new()))
        .collect()
}

pub(crate) fn guidance(overlay: &Overlay) -> String {
    let mut body = section(
        "Working rules",
        overlay
            .working_rules
            .iter()
            .map(|text| single_line(text))
            .collect(),
    );
    body.extend(section(
        "Tool guidance",
        overlay
            .tool_guidance
            .iter()
            .map(|(tool, text)| format!("- {}: {}", single_line(tool), single_line(text)))
            .collect(),
    ));
    body.extend(section(
        "Delegation plan",
        overlay
            .delegation_plan
            .iter()
            .map(|text| single_line(text))
            .collect(),
    ));
    body.extend(section(
        "Skills to prefer",
        overlay
            .skills
            .iter()
            .map(|skill| format!("- {}", single_line(skill)))
            .collect(),
    ));
    fenced_block(
        &Fenced {
            header: HEADER,
            preamble: PREAMBLE,
            fence: FENCE,
        },
        &body,
    )
}

pub(crate) fn limits(overlay: Option<&Overlay>) -> RunLimits {
    RunLimits {
        max_steps: overlay.and_then(|overlay| overlay.max_steps),
        ..RunLimits::default()
    }
}

#[cfg(test)]
#[path = "overlay_tests.rs"]
mod tests;
