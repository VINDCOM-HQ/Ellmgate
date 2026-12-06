use serde_json::{Map, Value, json};

use crate::persona_routing::RoutingRequest;
use crate::turn_gate::{ModelRef, Refusal};

const TEMPERATURE_RANGE: (f64, f64) = (0.0, 2.0);
const TOP_P_RANGE: (f64, f64) = (0.0, 1.0);

#[derive(Debug, Clone, Default, PartialEq)]
pub(crate) struct AgentRequestSettings {
    pub(crate) model: Option<ModelRef>,
    pub(crate) temperature: Option<f64>,
    pub(crate) top_p: Option<f64>,
}

impl AgentRequestSettings {
    pub(crate) fn from_agent(agent: Option<&Value>) -> Self {
        let Some(agent) = agent else {
            return Self::default();
        };
        Self {
            model: agent_model(agent),
            temperature: bounded(agent, "temperature", TEMPERATURE_RANGE),
            top_p: bounded(agent, "topP", TOP_P_RANGE),
        }
    }

    pub(crate) fn pinned_to(self, model: Option<ModelRef>) -> Self {
        Self { model, ..self }
    }

    pub(crate) fn for_model(self, directory: &str, provider_id: &str, model_id: &str) -> Self {
        let has_sampling = self.temperature.is_some() || self.top_p.is_some();
        if !has_sampling
            || crate::providers::temperature_supported(directory, provider_id, model_id)
        {
            return self;
        }
        tracing::info!(
            event = "agent_setting_ignored",
            setting = "sampling",
            "agent sampling settings were not sent because the model does not support temperature"
        );
        Self {
            temperature: None,
            top_p: None,
            ..self
        }
    }

    pub(crate) fn effective_model(&self, message_model: Value) -> Value {
        self.model
            .as_ref()
            .map(ModelRef::to_json)
            .unwrap_or(message_model)
    }

    pub(crate) fn with_sampling(&self, request: Map<String, Value>) -> Map<String, Value> {
        let sampling = [("temperature", self.temperature), ("topP", self.top_p)];
        request
            .into_iter()
            .chain(
                sampling.into_iter().filter_map(|(key, value)| {
                    value.map(|number| (key.to_string(), json!(number)))
                }),
            )
            .collect()
    }
}

pub(crate) async fn gated_settings(
    directory: &str,
    session_id: &str,
    agent: Option<&Value>,
    user_message: &Value,
    routing: &RoutingRequest,
) -> anyhow::Result<AgentRequestSettings> {
    let settings = AgentRequestSettings::from_agent(agent);
    if let Some(routed) = agent.filter(|agent| crate::persona_routing::is_routed(agent)) {
        let model =
            crate::prompt_gate::gate_routed_turn(directory, session_id, routed, routing).await?;
        return Ok(settings.pinned_to(Some(model)));
    }
    let pinned = match &settings.model {
        Some(pinned) => {
            Some(crate::prompt_gate::gate_agent_turn(directory, session_id, pinned).await?)
        }
        None => {
            crate::prompt_gate::gate_session_turn(directory, session_id, user_message).await?;
            None
        }
    };
    Ok(settings.pinned_to(pinned))
}

fn is_unset(value: &Value) -> bool {
    value.is_null() || value.as_str().is_some_and(|spec| spec.trim().is_empty())
}

pub(crate) fn agent_model(agent: &Value) -> Option<ModelRef> {
    let value = agent.get("model").filter(|value| !is_unset(value))?;
    let parsed = model_ref(value);
    if parsed.is_none() {
        tracing::warn!(
            event = "agent_setting_ignored",
            setting = "model",
            "an agent model setting that names no usable provider and model was ignored"
        );
    }
    parsed
}

fn trimmed_field<'a>(model: &'a Map<String, Value>, key: &str) -> &'a str {
    model.get(key).and_then(Value::as_str).unwrap_or("").trim()
}

pub(crate) fn model_ref(value: &Value) -> Option<ModelRef> {
    match value {
        Value::String(spec) => match spec.split_once('/') {
            Some((provider_id, model_id)) => ModelRef::named(provider_id.trim(), model_id.trim()),
            None => ModelRef::named("", spec.trim()),
        },
        Value::Object(model) => ModelRef::named(
            trimmed_field(model, "providerId"),
            trimmed_field(model, "modelId"),
        ),
        _ => None,
    }
}

pub(crate) fn subagent_model(
    directory: &str,
    agent: &Value,
    fallback: &ModelRef,
    routing_text: &str,
) -> Result<ModelRef, Refusal> {
    if crate::persona_routing::is_routed(agent) {
        let input = crate::persona_routing::RoutingInput {
            text: routing_text,
            mode: crate::persona_routing::RunMode::Subagent,
        };
        return crate::routed_model::check_routed_turn(directory, agent, &input);
    }
    if let Some(pinned) = agent_model(agent) {
        return crate::turn_gate::check_agent_turn(directory, &pinned);
    }
    let requested: Vec<ModelRef> = ModelRef::named(&fallback.provider_id, &fallback.model_id)
        .into_iter()
        .collect();
    crate::turn_gate::check_turn(directory, &requested).map_or_else(|| Ok(fallback.clone()), Err)
}

fn bounded(agent: &Value, key: &str, (min, max): (f64, f64)) -> Option<f64> {
    let value = agent.get(key).filter(|value| !value.is_null())?;
    let accepted = value
        .as_f64()
        .filter(|number| number.is_finite() && *number >= min && *number <= max);
    if accepted.is_none() {
        tracing::warn!(
            event = "agent_setting_ignored",
            setting = key,
            "an agent sampling setting outside its allowed range was ignored"
        );
    }
    accepted
}

#[cfg(test)]
#[path = "agent_request_tests.rs"]
mod tests;
