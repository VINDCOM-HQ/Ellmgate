use std::collections::HashSet;

use ellmgate_engine_config::{DelegationMode, HarnessDefinition};
use serde_json::{Value, json};

use super::builtin::{self, BuiltinMode};

const VENDOR_NAMES: [&str; 12] = [
    "claude",
    "anthropic",
    "openai",
    "gpt",
    "gemini",
    "google",
    "llama",
    "mistral",
    "copilot",
    "codex",
    "cursor",
    "deepseek",
];
const WRITE_TOOLS: [&str; 4] = ["edit", "write", "apply_patch", "office_write"];
const WEB_TOOLS: [&str; 2] = ["webfetch", "websearch"];
const MODE_SWITCHES: [&str; 6] = [
    "plan_enter",
    "plan_exit",
    "spec_enter",
    "spec_exit",
    "harness_enter",
    "harness_exit",
];
const PREVIOUS_CONSOLE_PERSONAS: [&str; 5] = [
    "orchestrator",
    "security-review",
    "code-review",
    "test-writer",
    "documentation",
];

fn definition(name: &str) -> &'static HarnessDefinition {
    &builtin::agent(name)
        .unwrap_or_else(|| panic!("{name} is built in"))
        .harness
        .definition
}

fn tool_set(name: &str) -> Vec<String> {
    definition(name).tool_set.clone().unwrap_or_default()
}

fn model_facing_text(name: &str) -> Vec<String> {
    let agent = builtin::agent(name).unwrap_or_else(|| panic!("{name}"));
    let harness = &agent.harness.definition;
    [agent.instructions.clone(), agent.description.clone()]
        .into_iter()
        .chain(harness.working_rules.clone())
        .chain(
            harness
                .tool_guidance
                .iter()
                .flatten()
                .map(|(_, text)| text.clone()),
        )
        .collect()
}

fn known_tools() -> HashSet<String> {
    let scratch = ellmgate_safe_remove::ScratchDir::new("harness-builtin-known-tools")
        .unwrap_or_else(|error| panic!("{error}"));
    let directory = scratch.path().to_string_lossy().into_owned();
    let inventory =
        crate::mcp_client::Inventory::empty(std::sync::Arc::new(crate::clock::SystemClock));
    crate::turn_tools::assembled_tools(
        &directory,
        &inventory,
        Some(ellmgate_engine_config::ClientApp::Desktop),
    )
    .tool_defs
    .iter()
    .map(|tool| super::tool_name(tool).to_string())
    .chain(["skill", crate::repository_index::NAME, "remember", "recall"].map(str::to_string))
    .collect()
}

fn as_persona(name: &str, source: &str) -> Value {
    let file: Value = serde_json::from_str(source).unwrap_or_else(|error| panic!("{error}"));
    let role = if file["mode"] == "primary" {
        "primary"
    } else {
        "subagent"
    };
    json!({
        "name": name,
        "role": role,
        "prompt": file["instructions"],
        "modelStrategy": "inherit",
        "routingRules": [],
        "permissions": [],
        "harness": file["harness"]
    })
}

#[test]
fn all_eleven_built_ins_load_strictly_and_carry_their_own_name() {
    let names: Vec<&str> = builtin::names().collect();
    assert_eq!(names.len(), 11);
    for (name, source) in builtin::sources() {
        let file = builtin::parse(source).unwrap_or_else(|error| panic!("{name}: {error}"));
        assert_eq!(file.name, *name);
        assert!(!file.instructions.trim().is_empty(), "{name}");
        assert!(!file.description.trim().is_empty(), "{name}");
        let agent = builtin::agent(name).unwrap_or_else(|| panic!("{name}"));
        assert_eq!(agent.instructions, file.instructions);
        assert_eq!(agent.harness.source, super::Source::BuiltIn);
    }
}

#[test]
fn every_built_in_harness_passes_the_managed_config_contract() {
    let personas: Vec<Value> = builtin::sources()
        .iter()
        .map(|(name, source)| as_persona(name, source))
        .collect();
    let config = json!({
        "formatVersion": ellmgate_engine_config::FORMAT_VERSION,
        "requiredEngineContract": ellmgate_engine_config::ENGINE_CONTRACT,
        "version": "2026-12-18T00:00:00.000Z",
        "toolPermissions": [],
        "approvedModels": [],
        "providerDefaults": [],
        "enabledProviders": [],
        "personas": personas,
        "defaultAgents": {},
        "disabledNativeAgents": [],
        "mcpServers": [],
        "declarativePlugins": [],
        "managedSkills": [],
        "commands": [],
        "usageLimits": [],
        "modelPricing": {},
        "extensions": {}
    });
    let validated = ellmgate_engine_config::validate::validate_managed_config(&config);
    assert!(validated.is_ok(), "{validated:?}");
}

#[test]
fn an_unknown_key_in_a_built_in_file_is_refused() {
    let (_, source) = builtin::sources()[0];
    let mut file: Value = serde_json::from_str(source).unwrap_or_else(|error| panic!("{error}"));
    file["harness"]["extra"] = json!(true);
    assert!(builtin::parse(&file.to_string()).is_err());
    let mut file: Value = serde_json::from_str(source).unwrap_or_else(|error| panic!("{error}"));
    file["extra"] = json!(true);
    assert!(builtin::parse(&file.to_string()).is_err());
}

#[test]
fn the_five_former_console_personas_are_engine_built_ins() {
    for name in PREVIOUS_CONSOLE_PERSONAS {
        assert!(super::is_builtin(name), "{name}");
    }
    assert_eq!(
        builtin::agent("orchestrator").map(|agent| agent.mode),
        Some(BuiltinMode::Primary)
    );
    for name in &PREVIOUS_CONSOLE_PERSONAS[1..] {
        assert_eq!(
            builtin::agent(name).map(|agent| agent.mode),
            Some(BuiltinMode::Subagent),
            "{name}"
        );
    }
}

#[test]
fn model_facing_text_is_model_agnostic_and_has_no_template_braces() {
    for name in builtin::names() {
        for text in model_facing_text(name) {
            let lowered = text.to_lowercase();
            for vendor in VENDOR_NAMES {
                assert!(!lowered.contains(vendor), "{name} names {vendor}");
            }
            assert!(!text.contains('{') && !text.contains('}'), "{name}");
        }
    }
}

#[test]
fn every_narrowed_tool_set_is_known_unique_and_keeps_question_and_invalid() {
    let known = known_tools();
    for name in builtin::names() {
        let Some(set) = definition(name).tool_set.clone() else {
            continue;
        };
        let unique: HashSet<&String> = set.iter().collect();
        assert_eq!(unique.len(), set.len(), "{name}");
        for tool in &set {
            assert!(known.contains(tool), "{name}: {tool} is not an engine tool");
        }
        for required in ["question", "invalid"] {
            assert!(set.iter().any(|tool| tool == required), "{name}");
        }
        let writes: Vec<bool> = ["edit", "write", "apply_patch"]
            .iter()
            .map(|tool| set.iter().any(|entry| entry == tool))
            .collect();
        assert!(
            writes.iter().all(|w| *w) || writes.iter().all(|w| !w),
            "{name}"
        );
    }
}

#[test]
fn guidance_is_written_only_for_offered_tools() {
    let known = known_tools();
    for name in builtin::names() {
        let harness = definition(name);
        for tool in harness.tool_guidance.iter().flatten().map(|(tool, _)| tool) {
            let offered = harness
                .tool_set
                .as_ref()
                .map_or(known.contains(tool), |set| set.contains(tool));
            assert!(offered, "{name}: guidance for {tool}");
        }
    }
}

#[test]
fn only_build_reaches_the_delivered_custom_personas() {
    for name in builtin::names() {
        let targets = definition(name)
            .delegation
            .as_ref()
            .and_then(|delegation| delegation.targets.clone())
            .unwrap_or_default();
        let reaches = targets
            .iter()
            .any(|target| target == crate::harness::targets::CUSTOM_PERSONAS_TARGET);
        assert_eq!(reaches, name == "build", "{name}");
    }
}

#[test]
fn delegation_targets_are_sub_agent_built_ins() {
    for name in builtin::names() {
        let Some(delegation) = definition(name).delegation.as_ref() else {
            continue;
        };
        let targets = delegation.targets.clone().unwrap_or_default();
        for target in targets
            .iter()
            .filter(|target| target.as_str() != crate::harness::targets::CUSTOM_PERSONAS_TARGET)
        {
            assert_eq!(
                builtin::agent(target).map(|agent| agent.mode),
                Some(BuiltinMode::Subagent),
                "{name} -> {target}"
            );
        }
        let set = definition(name).tool_set.clone();
        let offers_task = set
            .as_ref()
            .is_none_or(|set| set.iter().any(|t| t == "task"));
        if !targets.is_empty() {
            assert!(offers_task, "{name}");
        }
        if delegation.max_depth == Some(0) {
            assert!(
                !set.unwrap_or_default().iter().any(|t| t == "task"),
                "{name}"
            );
        }
    }
}

#[test]
fn check_scripts_and_triggers_stay_empty_until_phase_three() {
    for name in builtin::names() {
        let harness = definition(name);
        assert!(
            harness.check_scripts.clone().unwrap_or_default().is_empty(),
            "{name}"
        );
        assert!(
            harness.triggers.clone().unwrap_or_default().is_empty(),
            "{name}"
        );
    }
}

#[test]
fn read_only_agents_offer_no_write_tool_and_delegate_read_only() {
    for name in ["plan", "spec"] {
        let set = tool_set(name);
        assert!(
            !set.iter().any(|t| t == "remember" || t == "office_write"),
            "{name}"
        );
    }
    for name in ["plan", "spec", "explore", "security-review", "code-review"] {
        let mode = definition(name).delegation.as_ref().map(|d| d.mode);
        assert_eq!(mode, Some(DelegationMode::ReadOnly), "{name}");
    }
    for name in ["explore", "security-review", "code-review"] {
        let set = tool_set(name);
        assert!(
            !set.iter().any(|t| WRITE_TOOLS.contains(&t.as_str())),
            "{name}"
        );
    }
    let security = tool_set("security-review");
    assert!(!security.iter().any(|t| WEB_TOOLS.contains(&t.as_str())));
}

#[test]
fn no_sub_agent_offers_a_mode_switch() {
    for agent in builtin::agents() {
        if agent.mode != BuiltinMode::Subagent {
            continue;
        }
        let set = tool_set(agent.name);
        assert!(
            !set.iter().any(|t| MODE_SWITCHES.contains(&t.as_str())),
            "{}",
            agent.name
        );
    }
}

#[test]
fn the_security_reviewer_keeps_every_report_heading() {
    let instructions = &builtin::agent("security-review")
        .unwrap_or_else(|| panic!("security-review"))
        .instructions;
    for heading in [
        "## Security review:",
        "### Findings",
        "### Checked and clean",
        "### Limits of this review",
    ] {
        assert!(instructions.contains(heading), "{heading}");
    }
}

#[test]
fn a_closed_harness_offers_only_the_question_and_invalid_tools() {
    let closed = super::Harness::closed();
    assert_eq!(
        closed.definition.tool_set,
        Some(vec![String::from("invalid"), String::from("question")])
    );
}
