mod agents;
mod managed_name;
mod memory_policy;
mod permission;
mod provider;
mod sections;
mod web;

use ellmgate_engine_config::{ManagedCommand, ManagedConfigV2, ManagedMcpServer, McpTransport};
use serde_json::{Map, Value, json};

#[cfg(target_os = "linux")]
pub(super) use agents::{persona_agents, runtime_mode};
pub(super) use managed_name::{managed_skill_name, managed_skills};
pub(super) use memory_policy::transform_memory_policy;
use permission::{transform_permission, transform_permission_intents, transform_permission_rules};
use provider::transform_provider;
use sections::{
    transform_advisor, transform_dlp, transform_experimental, transform_memory, transform_network,
    transform_security, transform_session_exports,
};
use web::transform_web_search;
pub(super) use web::web_pack_policy;

pub(super) fn as_slice<'a>(value: &'a Value, key: &str) -> &'a [Value] {
    match value.get(key).and_then(Value::as_array) {
        Some(array) => array.as_slice(),
        None => &[],
    }
}

pub(super) fn normalize_provider_id(id: &str) -> String {
    let lowered = id.to_lowercase();
    let trimmed = lowered.trim();
    match trimmed {
        "aws bedrock" | "aws-bedrock" | "bedrock" => "amazon-bedrock",
        "aws sagemaker" | "amazon sagemaker" | "amazon-sagemaker" | "sagemaker" => "aws-sagemaker",
        "azure foundry" | "azure-foundry" | "azure ai foundry" | "azure-ai-foundry"
        | "azure openai" | "azure-openai" => "azure",
        "google ai" => "google",
        "google vertex" | "vertex" | "vertex ai" | "vertex-ai" => "google-vertex",
        "together ai" | "together" => "togetherai",
        "deep infra" => "deepinfra",
        "fireworks" | "fireworks ai" | "fireworks.ai" => "fireworks-ai",
        "x ai" | "x.ai" => "xai",
        "cloudflare" => "cloudflare-workers-ai",
        "sap" => "sap-ai-core",
        other => return other.to_string(),
    }
    .to_string()
}

fn transform_mcp(servers: &[ManagedMcpServer]) -> Value {
    let mcp: Map<String, Value> = servers
        .iter()
        .filter(|server| !server.name.is_empty())
        .filter(|server| matches!(server.transport, McpTransport::Http))
        .filter_map(|server| {
            let url = server.url.as_deref().filter(|url| !url.is_empty())?;
            Some((
                server.name.clone(),
                json!({ "type": "remote", "url": url, "mcpServerId": server.id }),
            ))
        })
        .collect();
    Value::Object(mcp)
}

fn transform_command(commands: &[ManagedCommand]) -> Value {
    let out: Map<String, Value> = commands
        .iter()
        .map(|command| {
            let mut entry = Map::new();
            entry.insert("template".into(), Value::String(command.prompt.clone()));
            for (key, value) in [
                ("description", &command.description),
                ("agent", &command.agent),
                ("model", &command.model),
            ] {
                if let Some(value) = value.as_ref().filter(|value| !value.is_empty()) {
                    entry.insert(key.into(), Value::String(value.clone()));
                }
            }
            if let Some(subtask) = command.run_as_subagent {
                entry.insert("subtask".into(), Value::Bool(subtask));
            }
            (command.name.clone(), Value::Object(entry))
        })
        .collect();
    Value::Object(out)
}

fn enabled_providers(config: &ManagedConfigV2) -> Value {
    Value::Array(
        config
            .enabled_providers
            .iter()
            .map(|id| Value::String(normalize_provider_id(id)))
            .collect(),
    )
}

fn gateway(config: &ManagedConfigV2) -> Option<Value> {
    let gateway = config.gateway.as_ref()?;
    let url = gateway.url.as_deref().filter(|url| !url.is_empty())?;
    Some(json!({ "url": url, "enabled": gateway.enabled.unwrap_or(true) }))
}

fn declarative_plugins(config: &ManagedConfigV2) -> Option<Value> {
    (!config.declarative_plugins.is_empty())
        .then(|| serde_json::to_value(&config.declarative_plugins).ok())
        .flatten()
}

pub(super) fn transform_to_ellmgate_config(config: &ManagedConfigV2, app_name: &str) -> Value {
    let mut out: Map<String, Value> = Map::new();

    let permission = transform_permission(&config.tool_permissions);
    out.insert("permission".into(), Value::Object(permission.clone()));
    out.insert(
        "permission_rules".into(),
        Value::Array(transform_permission_rules(&config.tool_permissions)),
    );
    out.insert(
        "permission_intents".into(),
        Value::Array(transform_permission_intents(&config.tool_permissions)),
    );
    if let Ok(controls) = serde_json::to_value(&config.controls) {
        out.insert(crate::capability::controls::MANAGED_KEY.into(), controls);
    }
    out.insert(
        "provider".into(),
        Value::Object(transform_provider(
            &config.approved_models,
            &config.provider_defaults,
            &config.model_pricing,
        )),
    );
    out.insert("enabled_providers".into(), enabled_providers(config));
    if let Some(gateway) = gateway(config) {
        out.insert("gateway".into(), gateway);
    }
    out.insert(
        "enterprise".into(),
        json!({ "lockdown": true, "appName": app_name }),
    );
    out.insert("mcp".into(), transform_mcp(&config.mcp_servers));
    if let Some(plugins) = declarative_plugins(config) {
        out.insert("declarativePlugins".into(), plugins);
    }
    out.insert("command".into(), transform_command(&config.commands));
    let security = config.security.as_ref();
    out.insert("experimental".into(), transform_experimental(security));
    transform_advisor(config.advisor.as_ref(), &mut out);
    transform_memory(config.memory.as_ref(), &mut out);
    if let Some(policy) = transform_memory_policy(config.memory_policy.as_ref()) {
        out.insert("memoryPolicy".into(), policy);
    }
    out.insert("dlp".into(), transform_dlp(security));
    transform_security(security, &mut out);
    transform_network(config, &mut out);
    transform_web_search(config.web_search.as_ref(), &mut out);
    out.insert(
        "sessionExports".into(),
        transform_session_exports(config.session_exports.as_ref()),
    );
    out.insert("server".into(), json!({ "hostname": "127.0.0.1" }));
    agents::transform_agents(config, &permission, &mut out);
    if let Some(logging) = config
        .logging
        .as_ref()
        .and_then(|logging| serde_json::to_value(logging).ok())
    {
        out.insert(crate::managed_log_level::LOGGING_KEY.into(), logging);
    }
    if let Some(documents) = config
        .documents
        .as_ref()
        .and_then(|documents| serde_json::to_value(documents).ok())
    {
        out.insert(crate::office_preview::DOCUMENTS_KEY.into(), documents);
    }
    if let Some(recording) = config
        .audit_recording
        .as_ref()
        .and_then(|recording| serde_json::to_value(recording).ok())
    {
        out.insert(crate::audit::RECORDING_KEY.into(), recording);
    }
    if let Some(block) = config
        .policy_block
        .as_ref()
        .and_then(|block| serde_json::to_value(block).ok())
    {
        out.insert(crate::policy_block::POLICY_BLOCK_KEY.into(), block);
    }
    if let Some(elevated) = config
        .elevated_execution
        .as_ref()
        .and_then(|elevated| serde_json::to_value(elevated).ok())
    {
        out.insert(crate::elevated_execution::MANAGED_KEY.into(), elevated);
    }
    if let Ok(extensions) = serde_json::to_value(&config.extensions) {
        out.insert(crate::section_seam::EXTENSIONS_KEY.into(), extensions);
    }

    Value::Object(out)
}

#[cfg(test)]
#[path = "transform_tests.rs"]
mod tests;
