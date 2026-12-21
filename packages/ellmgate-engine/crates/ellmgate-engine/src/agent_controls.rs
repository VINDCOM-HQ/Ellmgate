use axum::http::HeaderMap;
use ellmgate_engine_config::{ClientApp, DefaultAgents, EffortLevel, EffortPolicy};
use serde_json::Value;

pub(crate) const CLIENT_HEADER: &str = "x-ellmgate-client";
pub(crate) const DEFAULT_AGENTS_KEY: &str = "default_agents";
pub(crate) const DISABLED_NATIVE_AGENTS_KEY: &str = "disabledNativeAgents";
pub(crate) const EFFORT_POLICY_KEY: &str = "effortPolicy";

const AUTO_VARIANT: &str = "auto";

pub(crate) fn client_named(kind: &str) -> Option<ClientApp> {
    match kind.trim().to_ascii_lowercase().as_str() {
        "desktop" => Some(ClientApp::Desktop),
        "tui" => Some(ClientApp::Tui),
        "vscode" => Some(ClientApp::Vscode),
        "webui" => Some(ClientApp::Webui),
        "bots" | "bot" => Some(ClientApp::Bots),
        _ => None,
    }
}

pub(crate) fn client_from_headers(headers: &HeaderMap) -> Option<ClientApp> {
    headers
        .get(CLIENT_HEADER)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(['/', ';']).next())
        .and_then(client_named)
}

pub(crate) fn host_client() -> Option<ClientApp> {
    if crate::bot_seam::hooks().active() {
        return Some(ClientApp::Bots);
    }
    client_named(&crate::heartbeat::reported_agent_type())
}

pub(crate) fn request_client(headers: &HeaderMap) -> Option<ClientApp> {
    if crate::bot_seam::hooks().active() {
        return Some(ClientApp::Bots);
    }
    client_from_headers(headers).or_else(host_client)
}

pub(crate) fn default_agents_from(value: Option<&Value>) -> DefaultAgents {
    value
        .and_then(|value| serde_json::from_value(value.clone()).ok())
        .unwrap_or_default()
}

pub(crate) fn managed_default_agents() -> DefaultAgents {
    default_agents_from(crate::config_get::managed_agent_control(DEFAULT_AGENTS_KEY).as_ref())
}

pub(crate) fn disabled_native_agents_from(value: Option<&Value>) -> Vec<String> {
    value
        .and_then(Value::as_array)
        .map(|names| {
            names
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

pub(crate) fn managed_disabled_native_agents() -> Vec<String> {
    disabled_native_agents_from(
        crate::config_get::managed_agent_control(DISABLED_NATIVE_AGENTS_KEY).as_ref(),
    )
}

pub(crate) fn effort_policy_from(value: Option<&Value>) -> Option<EffortPolicy> {
    value.and_then(|value| serde_json::from_value(value.clone()).ok())
}

pub(crate) fn managed_effort_policy() -> Option<EffortPolicy> {
    effort_policy_from(crate::config_get::managed_agent_control(EFFORT_POLICY_KEY).as_ref())
}

fn agent_name(agent: &Value) -> Option<&str> {
    agent.get("name").and_then(Value::as_str)
}

fn is_hidden(agent: &Value) -> bool {
    agent.get("hidden").and_then(Value::as_bool) == Some(true)
}

fn is_native(agent: &Value) -> bool {
    agent.get("native").and_then(Value::as_bool) == Some(true)
}

pub(crate) fn is_selectable_primary(agent: &Value) -> bool {
    let mode = agent.get("mode").and_then(Value::as_str);
    matches!(mode, Some("primary") | Some("all")) && !is_hidden(agent)
}

pub(crate) fn without_disabled_natives(agents: Vec<Value>, disabled: &[String]) -> Vec<Value> {
    agents
        .into_iter()
        .filter(|agent| {
            let switched_off = is_native(agent)
                && !is_hidden(agent)
                && agent_name(agent).is_some_and(|name| disabled.iter().any(|d| d == name));
            !switched_off
        })
        .collect()
}

pub(crate) fn offered_in_this_app(agents: Vec<Value>) -> Vec<Value> {
    crate::harness::availability::Availability::managed().offered(agents, host_client())
}

pub(crate) fn offers_in_this_app(agent: &Value) -> bool {
    crate::harness::availability::Availability::managed().offers(agent, host_client())
}

pub(crate) fn resolve_default(
    agents: &[Value],
    defaults: &DefaultAgents,
    client: Option<ClientApp>,
) -> Option<String> {
    let selectable = |name: &str| {
        agents
            .iter()
            .any(|agent| agent_name(agent) == Some(name) && is_selectable_primary(agent))
    };
    let configured = client
        .and_then(|client| defaults.for_client(client))
        .or(defaults.fallback.as_deref());
    let chosen = [configured, defaults.fallback.as_deref()]
        .into_iter()
        .flatten()
        .find(|name| selectable(name));
    chosen.map(str::to_string).or_else(|| {
        agents
            .iter()
            .find(|agent| is_selectable_primary(agent))
            .and_then(agent_name)
            .map(str::to_string)
    })
}

pub(crate) fn default_for(directory: &str, client: Option<ClientApp>) -> String {
    let agents = crate::agent::agents_all(directory);
    resolve_default(
        &agents,
        &managed_default_agents(),
        client.or_else(host_client),
    )
    .unwrap_or_default()
}

pub(crate) fn requested_or_default(
    directory: &str,
    requested: Option<&str>,
    client: Option<ClientApp>,
) -> String {
    requested
        .filter(|name| !name.trim().is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| default_for(directory, client))
}

pub(crate) async fn requested_or_default_off_runtime(
    directory: &str,
    requested: Option<&str>,
    client: Option<ClientApp>,
) -> String {
    let owned = directory.to_string();
    let requested = requested.map(str::to_string);
    crate::blocking::spawn_blocking(move || {
        requested_or_default(&owned, requested.as_deref(), client)
    })
    .await
    .unwrap_or_default()
}

pub(crate) fn mark_default(agents: Vec<Value>, default: Option<&str>) -> Vec<Value> {
    agents
        .into_iter()
        .map(|agent| {
            let is_default = default.is_some() && agent_name(&agent) == default;
            match agent {
                Value::Object(map) if is_default => {
                    let marked: serde_json::Map<String, Value> = map
                        .into_iter()
                        .chain(std::iter::once((
                            String::from("default"),
                            Value::Bool(true),
                        )))
                        .collect();
                    Value::Object(marked)
                }
                other => other,
            }
        })
        .collect()
}

fn effort_level_of(variant: &str) -> Option<EffortLevel> {
    match variant.trim().to_ascii_lowercase().as_str() {
        "off" | "none" => Some(EffortLevel::Off),
        "low" | "minimal" => Some(EffortLevel::Low),
        "medium" => Some(EffortLevel::Medium),
        "high" | "thinking" => Some(EffortLevel::High),
        "max" | "xhigh" => Some(EffortLevel::Max),
        _ => None,
    }
}

pub(crate) fn variant_permitted(policy: Option<&EffortPolicy>, variant: Option<&str>) -> bool {
    let Some(policy) = policy else {
        return true;
    };
    let requested = variant.map(str::trim).filter(|value| !value.is_empty());
    match requested {
        None => true,
        Some(value) if value.eq_ignore_ascii_case(AUTO_VARIANT) => policy.allow_auto,
        Some(value) => effort_level_of(value).is_none_or(|level| level <= policy.max_effort),
    }
}

pub(crate) fn requested_variant(input: &Value) -> Option<&str> {
    input.get("variant").and_then(Value::as_str).or_else(|| {
        input
            .get("model")
            .and_then(|model| model.get("variant"))
            .and_then(Value::as_str)
    })
}

const GATEWAY_EFFORTS: [&str; 6] = ["none", "minimal", "low", "medium", "high", "xhigh"];

fn level_wire(level: EffortLevel) -> &'static str {
    match level {
        EffortLevel::Off => "none",
        EffortLevel::Low => "low",
        EffortLevel::Medium => "medium",
        EffortLevel::High => "high",
        EffortLevel::Max => "xhigh",
    }
}

fn requested_wire(variant: &str) -> Option<String> {
    let lowered = variant.trim().to_ascii_lowercase();
    if GATEWAY_EFFORTS.contains(&lowered.as_str()) {
        return Some(lowered);
    }
    effort_level_of(&lowered).map(|level| level_wire(level).to_string())
}

fn clamped(level: EffortLevel, policy: Option<&EffortPolicy>) -> EffortLevel {
    policy.map_or(level, |policy| level.min(policy.max_effort))
}

pub(crate) fn model_default_effort(model: &Value) -> Option<EffortLevel> {
    let options = model.get("options")?;
    [
        options.get("reasoningEffort"),
        options.get("reasoning_effort"),
        options
            .get("reasoning")
            .and_then(|reasoning| reasoning.get("effort")),
    ]
    .into_iter()
    .flatten()
    .filter_map(Value::as_str)
    .find_map(effort_level_of)
}

pub(crate) fn model_reasons(model: &Value) -> bool {
    model.get("reasoning").and_then(Value::as_bool) == Some(true)
}

pub(crate) fn turn_effort(
    policy: Option<&EffortPolicy>,
    requested: Option<&str>,
    model: &Value,
) -> Option<String> {
    if let Some(variant) = requested.map(str::trim).filter(|value| !value.is_empty()) {
        if variant.eq_ignore_ascii_case(AUTO_VARIANT) {
            return None;
        }
        return requested_wire(variant);
    }
    if !model_reasons(model) {
        return None;
    }
    let configured = policy.and_then(|policy| policy.default_effort.level());
    configured
        .or_else(|| model_default_effort(model))
        .map(|level| level_wire(clamped(level, policy)).to_string())
}

pub(crate) fn managed_model(directory: &str, provider_id: &str, model_id: &str) -> Value {
    crate::config_get::config_get_internal(directory)
        .get("provider")
        .and_then(|providers| providers.get(provider_id))
        .and_then(|provider| provider.get("models"))
        .and_then(|models| models.get(model_id))
        .cloned()
        .unwrap_or(Value::Null)
}

pub(crate) fn turn_effort_for(
    directory: &str,
    provider_id: &str,
    model_id: &str,
    user_message: &Value,
) -> Option<String> {
    turn_effort(
        managed_effort_policy().as_ref(),
        requested_variant(user_message),
        &managed_model(directory, provider_id, model_id),
    )
}

#[cfg(test)]
#[path = "agent_controls_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "agent_controls_effort_tests.rs"]
mod effort_tests;
