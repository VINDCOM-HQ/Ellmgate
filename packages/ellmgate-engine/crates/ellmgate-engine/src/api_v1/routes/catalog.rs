use axum::extract::State;
use axum::http::HeaderMap;
use ellmgate_engine_api::ModelRef;
use ellmgate_engine_api::catalog::{
    AgentMode, AgentProfile, ModelStrategy, RoutingRule, Skill, SlashCommand, SlashCommandSource,
    ToolDescriptor,
};
use serde::Deserialize;
use serde_json::Value;

use crate::AppState;
use crate::api_v1::body::{Body, data_body};
use crate::api_v1::extract::{V1Query, Workspace};
use crate::api_v1::map::fields::{object, opt_bool, opt_number, opt_text, strings, text};
use crate::api_v1::map::session::tool_rules;
use crate::improvement::eligibility::offered;
use crate::improvement::view::{self, View};

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ToolQuery {
    #[serde(default)]
    provider_id: Option<String>,
    #[serde(default)]
    model_id: Option<String>,
}

pub(crate) async fn list_tools(
    workspace: Workspace,
    V1Query(query): V1Query<ToolQuery>,
) -> Body<Vec<ToolDescriptor>> {
    let config = crate::config_get::config_get_internal(workspace.as_str());
    let _provider = query.provider_id;
    let _model = query.model_id;
    let tools = crate::tool_catalog::tool_catalog(&config, workspace.as_str());
    data_body(
        tools
            .iter()
            .map(|tool| ToolDescriptor {
                id: text(tool, "id"),
                description: text(tool, "description"),
                parameters: object(tool, "parameters"),
            })
            .collect(),
    )
}

fn source(value: &Value) -> Option<SlashCommandSource> {
    match value.get("source").and_then(Value::as_str)? {
        "command" => Some(SlashCommandSource::Command),
        "mcp" => Some(SlashCommandSource::Mcp),
        "skill" => Some(SlashCommandSource::Skill),
        "plugin" => Some(SlashCommandSource::Plugin),
        _ => None,
    }
}

fn slash_command(value: &Value) -> SlashCommand {
    SlashCommand {
        name: text(value, "name"),
        description: opt_text(value, "description"),
        agent: opt_text(value, "agent"),
        model: opt_text(value, "model"),
        source: source(value),
        template: text(value, "template"),
        runs_as_delegation: opt_bool(value, "subtask"),
        hints: strings(value, "hints"),
    }
}

pub(crate) async fn list_slash_commands(workspace: Workspace) -> Body<Vec<SlashCommand>> {
    let commands =
        crate::blocking::spawn_blocking(move || crate::command::commands(workspace.as_str()))
            .await
            .unwrap_or_default();
    data_body(commands.iter().map(slash_command).collect())
}

fn mode(value: &Value) -> AgentMode {
    match value.get("mode").and_then(Value::as_str) {
        Some("subagent") => AgentMode::Subagent,
        Some("primary") => AgentMode::Primary,
        _ => AgentMode::All,
    }
}

fn model(value: &Value) -> Option<ModelRef> {
    match value.get("model")? {
        Value::String(reference) => {
            let (provider_id, model_id) = reference.split_once('/')?;
            Some(ModelRef {
                provider_id: provider_id.to_string(),
                model_id: model_id.to_string(),
            })
        }
        Value::Object(_) => {
            let model = value.get("model")?;
            Some(ModelRef {
                provider_id: text(model, "providerId"),
                model_id: text(model, "modelId"),
            })
        }
        _ => None,
    }
}

fn strategy(value: &Value) -> Option<ModelStrategy> {
    match value.get("modelStrategy").and_then(Value::as_str)? {
        "inherit" => Some(ModelStrategy::Inherit),
        "user_choice" => Some(ModelStrategy::UserChoice),
        "fixed" => Some(ModelStrategy::Fixed),
        "routed" => Some(ModelStrategy::Routed),
        _ => None,
    }
}

fn routing_rules(value: &Value) -> Option<Vec<RoutingRule>> {
    let rules = value.get("routingRules")?.as_array()?;
    Some(
        rules
            .iter()
            .filter_map(|rule| serde_json::from_value(rule.clone()).ok())
            .collect(),
    )
}

fn agent_profile(value: &Value, improvement: &View) -> AgentProfile {
    AgentProfile {
        name: text(value, "name"),
        description: opt_text(value, "description"),
        specialty: opt_text(value, "specialty"),
        mode: mode(value),
        native: opt_bool(value, "native"),
        hidden: opt_bool(value, "hidden"),
        read_only_delegation: opt_bool(value, "readOnlyDelegation"),
        managed: opt_bool(value, "managed"),
        top_p: value.get("topP").and_then(Value::as_f64),
        temperature: value.get("temperature").and_then(Value::as_f64),
        color: opt_text(value, "color"),
        tool_rules: tool_rules(value.get("permission")).unwrap_or_default(),
        model: model(value),
        variant: opt_text(value, "variant"),
        model_strategy: strategy(value),
        routing_rules: routing_rules(value),
        prompt: opt_text(value, "prompt"),
        max_steps: opt_number(value, "steps"),
        is_default: opt_bool(value, "default"),
        improvement_offered: Some(offered(improvement)),
    }
}

pub(crate) async fn list_agent_profiles(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Body<Vec<AgentProfile>> {
    let axum::Json(agents) = crate::agent::agent_list(State(state), headers).await;
    let profiles = agents
        .as_array()
        .map(|items| {
            items
                .iter()
                .map(|item| agent_profile(item, &view::for_agent(&text(item, "name"))))
                .collect()
        })
        .unwrap_or_default();
    data_body(profiles)
}

pub(crate) async fn list_skills(workspace: Workspace) -> Body<Vec<Skill>> {
    let skills =
        crate::blocking::spawn_blocking(move || crate::skills::scan_skills(workspace.as_str()))
            .await
            .unwrap_or_default();
    data_body(
        skills
            .into_iter()
            .map(|(name, description, location, content)| Skill {
                name,
                description,
                location,
                content,
            })
            .collect(),
    )
}

#[cfg(test)]
#[path = "catalog_tests.rs"]
mod tests;
