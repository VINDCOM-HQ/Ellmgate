use ellmgate_engine_config::ModelRef as RuleModel;
use serde_json::{Value, json};

use crate::persona_routing::{self, RoutingInput, RoutingRequest};
use crate::turn_gate::{self, ModelRef, Refusal, TurnRefused};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Source {
    Rule,
    PersonaDefault,
    OrganisationDefault,
}

impl Source {
    fn as_str(self) -> &'static str {
        match self {
            Self::Rule => "rule",
            Self::PersonaDefault => "persona_default",
            Self::OrganisationDefault => "organisation_default",
        }
    }
}

fn rule_model(model: &RuleModel) -> Option<ModelRef> {
    ModelRef::named(model.provider_id.trim(), model.model_id.trim())
        .filter(|_| !model.provider_id.trim().is_empty())
}

fn selected(source: Source, model: ModelRef) -> Result<ModelRef, Refusal> {
    tracing::info!(
        event = "routed_model_selected",
        source = source.as_str(),
        "a routed persona's model was chosen for the turn"
    );
    Ok(model)
}

fn candidates(agent: &Value, input: &RoutingInput<'_>) -> Vec<(Source, ModelRef)> {
    let rules = persona_routing::rules_of(agent);
    let routed = persona_routing::route(&rules, input).and_then(rule_model);
    let persona_default = crate::agent_request::agent_model(agent);
    [
        (Source::Rule, routed),
        (Source::PersonaDefault, persona_default),
    ]
    .into_iter()
    .filter_map(|(source, model)| model.map(|model| (source, model)))
    .collect()
}

fn organisation_default(directory: &str) -> Result<ModelRef, Refusal> {
    let Some(model) = turn_gate::organisation_default_model(directory) else {
        return Err(turn_gate::check_turn(directory, &[])
            .unwrap_or(Refusal::AgentModelNotAvailable(Vec::new())));
    };
    match turn_gate::check_turn(directory, std::slice::from_ref(&model)) {
        None => selected(Source::OrganisationDefault, model),
        Some(Refusal::ModelNotAvailable(suggestions)) => {
            Err(Refusal::AgentModelNotAvailable(suggestions))
        }
        Some(other) => Err(other),
    }
}

pub(crate) fn check_routed_turn(
    directory: &str,
    agent: &Value,
    input: &RoutingInput<'_>,
) -> Result<ModelRef, Refusal> {
    for (source, candidate) in candidates(agent, input) {
        match turn_gate::check_agent_turn(directory, &candidate) {
            Ok(model) => return selected(source, model),
            Err(Refusal::AgentModelNotAvailable(_)) => tracing::info!(
                event = "routed_model_unavailable",
                source = source.as_str(),
                "a routed persona's model is not available, so the next fallback was tried"
            ),
            Err(other) => return Err(other),
        }
    }
    organisation_default(directory)
}

pub(crate) fn gate_routed_turn(
    directory: &str,
    session_id: &str,
    agent: &Value,
    request: &RoutingRequest,
) -> anyhow::Result<ModelRef> {
    check_routed_turn(directory, agent, &request.input()).map_err(|refusal| {
        crate::event_hub::publish(
            directory,
            crate::event_kind::EventKind::TurnFailed,
            json!({ "sessionId": session_id, "error": refusal.session_error() }),
        );
        anyhow::Error::new(TurnRefused(refusal))
    })
}

#[cfg(test)]
#[path = "routed_model_tests.rs"]
mod tests;
