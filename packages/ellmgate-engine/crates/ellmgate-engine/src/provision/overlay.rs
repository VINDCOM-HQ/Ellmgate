use std::path::Path;

use ellmgate_engine_config::{AgentRole, MemoryPolicySettings, ModelStrategy, Persona};
use serde_json::{Map, Value, json};

use super::transform::{managed_skills, persona_agents, runtime_mode, transform_memory_policy};
use super::write::{skills_config, write_skill_files};

const DEFAULT_AGENTS_KEY: &str = "default_agents";
const BOTS_APP: &str = "bots";

pub struct OverlayInput<'a> {
    pub personas: &'a [Value],
    pub default_persona: Option<&'a str>,
    pub skills: &'a [Value],
    pub memory_policy: &'a Value,
}

fn role_of(mode: Option<&str>) -> Option<AgentRole> {
    match mode {
        Some("primary") => Some(AgentRole::Primary),
        Some("subagent") => Some(AgentRole::Subagent),
        Some("all") | Some("any") => Some(AgentRole::Any),
        _ => None,
    }
}

fn bot_persona(raw: &Value) -> Option<Persona> {
    let text = |key: &str| raw.get(key).and_then(Value::as_str).map(str::to_string);
    Some(Persona {
        name: text("name").filter(|name| !name.is_empty())?,
        description: text("description"),
        specialty: None,
        role: role_of(raw.get("mode").and_then(Value::as_str))?,
        prompt: text("prompt").unwrap_or_default(),
        color: None,
        hidden: None,
        model_strategy: ModelStrategy::Inherit,
        model: None,
        routing_rules: Vec::new(),
        permissions: Vec::new(),
        harness: None,
        apps: None,
    })
}

fn default_persona(personas: &[Persona], requested: Option<&str>) -> Option<String> {
    let known = requested.filter(|name| personas.iter().any(|persona| persona.name == *name));
    let primary = || {
        personas
            .iter()
            .find(|persona| runtime_mode(persona.role) == "primary")
            .or_else(|| personas.first())
            .map(|persona| persona.name.as_str())
    };
    known.or_else(primary).map(str::to_string)
}

pub fn overlay_from_parts(input: &OverlayInput<'_>, root: &Path) -> Result<Value, String> {
    let personas: Vec<Persona> = input.personas.iter().filter_map(bot_persona).collect();
    let mut out = Map::new();
    if !personas.is_empty() {
        out.insert(
            String::from("agent"),
            Value::Object(persona_agents(&personas, &Map::new())),
        );
    }
    if let Some(default) = default_persona(&personas, input.default_persona) {
        out.insert(
            String::from(DEFAULT_AGENTS_KEY),
            json!({ BOTS_APP: default }),
        );
    }
    let memory_policy =
        serde_json::from_value::<MemoryPolicySettings>(input.memory_policy.clone()).ok();
    out.insert(
        String::from("memoryPolicy"),
        transform_memory_policy(memory_policy.as_ref())
            .unwrap_or_else(|| json!({ "enabled": false })),
    );
    let skills = managed_skills(&json!({ "managedSkills": input.skills }))?;
    let skills_dir = write_skill_files(&skills, root)?;
    if !skills.is_empty() {
        out.insert(String::from("skills"), skills_config(&skills, &skills_dir)?);
    }
    Ok(Value::Object(out))
}

#[cfg(test)]
#[path = "overlay_tests.rs"]
mod tests;
