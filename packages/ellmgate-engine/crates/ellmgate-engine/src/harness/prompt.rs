use std::collections::HashSet;

use ellmgate_engine_config::HarnessDefinition;

pub(crate) const MAX_SECTION_CHARS: usize = 16_000;
const HEADER: &str = "# Agent working rules and tool guidance";
const PREAMBLE: &str = "The block below is guidance from this agent's configuration on how to work and how to use the tools offered in this turn. It is guidance only: it grants no permission and changes no decision. The organisation's policy still decides every tool call, and a refused call stays refused.";
const FENCE_OPEN: &str = "<agent_guidance>";
const FENCE_CLOSE: &str = "</agent_guidance>";
const RULES_HEADING: &str = "## Working rules";
const GUIDANCE_HEADING: &str = "## Tool guidance";

fn neutralised(text: &str) -> String {
    text.trim()
        .replace('<', "\u{2039}")
        .replace('>', "\u{203a}")
}

fn rules_block(definition: &HarnessDefinition) -> Option<String> {
    let rules = definition
        .working_rules
        .as_deref()
        .map(neutralised)
        .filter(|rules| !rules.is_empty())?;
    Some(format!("{RULES_HEADING}\n{rules}"))
}

fn guidance_entries(definition: &HarnessDefinition, offered: &HashSet<String>) -> Vec<String> {
    definition
        .tool_guidance
        .iter()
        .flatten()
        .filter(|(tool, _)| offered.contains(tool.as_str()))
        .map(|(tool, text)| (neutralised(tool), neutralised(text)))
        .filter(|(_, text)| !text.is_empty())
        .map(|(tool, text)| format!("### {tool}\n{text}"))
        .collect()
}

fn within_budget(blocks: Vec<String>, budget: usize) -> Vec<String> {
    let mut used = 0usize;
    blocks
        .into_iter()
        .take_while(|block| {
            used = used.saturating_add(block.chars().count() + 1);
            used <= budget
        })
        .collect()
}

fn fixed_chars() -> usize {
    [HEADER, PREAMBLE, FENCE_OPEN, FENCE_CLOSE, GUIDANCE_HEADING]
        .iter()
        .map(|part| part.chars().count() + 2)
        .sum()
}

fn body(definition: &HarnessDefinition, offered: &HashSet<String>) -> Vec<String> {
    let budget = MAX_SECTION_CHARS.saturating_sub(fixed_chars());
    let rules = rules_block(definition)
        .map(|rules| within_budget(vec![rules], budget))
        .unwrap_or_default();
    let used: usize = rules.iter().map(|block| block.chars().count() + 1).sum();
    let guidance = within_budget(
        guidance_entries(definition, offered),
        budget.saturating_sub(used),
    );
    let guidance = if guidance.is_empty() {
        guidance
    } else {
        std::iter::once(String::from(GUIDANCE_HEADING))
            .chain(guidance)
            .collect()
    };
    rules.into_iter().chain(guidance).collect()
}

pub(crate) fn sections(definition: &HarnessDefinition, offered: &HashSet<String>) -> Vec<String> {
    let body = body(definition, offered);
    if body.is_empty() {
        return Vec::new();
    }
    let lines: Vec<String> = [HEADER, "", PREAMBLE, "", FENCE_OPEN]
        .into_iter()
        .map(str::to_string)
        .chain(body)
        .chain(std::iter::once(String::from(FENCE_CLOSE)))
        .collect();
    vec![lines.join("\n")]
}

pub(crate) fn for_agent(agent: &str, offered: &HashSet<String>) -> Vec<String> {
    super::for_agent(agent)
        .map(|harness| sections(&harness.definition, offered))
        .unwrap_or_default()
}

#[cfg(test)]
#[path = "prompt_tests.rs"]
mod tests;
