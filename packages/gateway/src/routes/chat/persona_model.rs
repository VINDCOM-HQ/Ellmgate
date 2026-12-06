use ellmgate_engine_config::agents::RoutingRule;
use ellmgate_engine_config::models::ModelRef;
pub(crate) use ellmgate_engine_config::routing::{RoutingInput, RunMode};

use super::ClientMessage;
use super::model_availability::{RefusalContext, RequestedModel};
use crate::admin::{ModelInfo, PersonaApp, PersonaInfo, PersonaModelRef, PersonaModelStrategy};
use crate::auth_context::AuthContext;
use crate::error::Result;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ModelSource {
    PersonaFixed,
    Rule,
    PersonaDefault,
    OrganisationDefault,
}

impl ModelSource {
    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            Self::PersonaFixed => "persona_fixed",
            Self::Rule => "rule",
            Self::PersonaDefault => "persona_default",
            Self::OrganisationDefault => "organisation_default",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ChosenModel {
    pub(crate) model: ModelInfo,
    pub(crate) source: ModelSource,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct RoutedPlan {
    rules: Vec<RoutingRule>,
    persona_default: Option<ModelInfo>,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum PersonaModelPlan {
    ClientChoice,
    Fixed(ModelInfo),
    Routed(RoutedPlan),
}

fn filled(provider_id: &str, model_id: &str) -> Option<ModelInfo> {
    let provider_id = provider_id.trim();
    let model_id = model_id.trim();
    (!provider_id.is_empty() && !model_id.is_empty()).then(|| ModelInfo {
        provider_id: provider_id.to_string(),
        model_id: model_id.to_string(),
    })
}

fn persona_model(model: Option<&PersonaModelRef>) -> Option<ModelInfo> {
    model.and_then(|model| filled(&model.provider_id, &model.model_id))
}

fn rule_model(model: &ModelRef) -> Option<ModelInfo> {
    filled(&model.provider_id, &model.model_id)
}

fn readable_rules(persona: &PersonaInfo) -> Vec<RoutingRule> {
    let rules = ellmgate_engine_config::routing::readable_rules(&persona.routing_rules);
    if rules.len() != persona.routing_rules.len() {
        tracing::warn!(
            event = "routing_rule_ignored",
            ignored = persona.routing_rules.len() - rules.len(),
            "routing rules that could not be read were skipped and never match"
        );
    }
    rules
}

impl PersonaModelPlan {
    pub(crate) fn of(persona: &PersonaInfo) -> Self {
        match persona.model_strategy {
            PersonaModelStrategy::Inherit | PersonaModelStrategy::UserChoice => Self::ClientChoice,
            PersonaModelStrategy::Fixed => {
                persona_model(persona.model.as_ref()).map_or(Self::ClientChoice, Self::Fixed)
            }
            PersonaModelStrategy::Routed => Self::Routed(RoutedPlan {
                rules: readable_rules(persona),
                persona_default: persona_model(persona.model.as_ref()),
            }),
        }
    }

    pub(crate) const fn routes(&self) -> bool {
        matches!(self, Self::Routed(_))
    }

    const fn strategy(&self) -> &'static str {
        match self {
            Self::ClientChoice => "user_choice",
            Self::Fixed(_) => "fixed",
            Self::Routed(_) => "routed",
        }
    }
}

fn allowed_entry(allowed: &[ModelInfo], model: &ModelInfo) -> Option<ModelInfo> {
    allowed.iter().find(|entry| *entry == model).cloned()
}

fn chosen(model: ModelInfo, source: ModelSource) -> ChosenModel {
    ChosenModel { model, source }
}

impl RoutedPlan {
    fn rule_choice(&self, input: &RoutingInput<'_>) -> Option<ModelInfo> {
        ellmgate_engine_config::routing::route(&self.rules, input).and_then(rule_model)
    }

    pub(crate) fn preferred(
        &self,
        input: &RoutingInput<'_>,
        allowed: &[ModelInfo],
    ) -> Option<ChosenModel> {
        [
            (ModelSource::Rule, self.rule_choice(input)),
            (ModelSource::PersonaDefault, self.persona_default.clone()),
        ]
        .into_iter()
        .filter_map(|(source, model)| model.map(|model| (source, model)))
        .find_map(|(source, model)| match allowed_entry(allowed, &model) {
            Some(entry) => Some(chosen(entry, source)),
            None => {
                tracing::info!(
                    event = "routed_model_unavailable",
                    source = source.as_str(),
                    "a routed persona's model is not available, so the next fallback was tried"
                );
                None
            }
        })
    }

    fn first_candidate(&self, input: &RoutingInput<'_>) -> Option<ModelInfo> {
        self.rule_choice(input)
            .or_else(|| self.persona_default.clone())
    }
}

pub(crate) fn choose_fixed(model: &ModelInfo, allowed: &[ModelInfo]) -> Option<ChosenModel> {
    allowed_entry(allowed, model).map(|entry| chosen(entry, ModelSource::PersonaFixed))
}

pub(crate) fn organisation_default(
    allowed: &[ModelInfo],
    provider_defaults: &[ModelInfo],
) -> Option<ChosenModel> {
    provider_defaults
        .iter()
        .find_map(|default| allowed_entry(allowed, default))
        .or_else(|| {
            allowed
                .iter()
                .min_by(|a, b| {
                    (a.provider_id.as_str(), a.model_id.as_str())
                        .cmp(&(b.provider_id.as_str(), b.model_id.as_str()))
                })
                .cloned()
        })
        .map(|model| chosen(model, ModelSource::OrganisationDefault))
}

pub(crate) fn last_user_text(messages: &[ClientMessage]) -> String {
    messages
        .iter()
        .rev()
        .find(|message| message.role == "user")
        .and_then(|message| message.content.clone())
        .unwrap_or_default()
}

pub(crate) fn gateway_chooses_persona_model(authed: &AuthContext) -> bool {
    authed.is_integration()
        || !PersonaApp::for_caller(authed.client_type(), authed.delegation().is_some())
            .client_renders_persona()
}

pub(crate) fn plan_for_turn(
    authed: &AuthContext,
    persona: Option<&PersonaInfo>,
) -> PersonaModelPlan {
    persona
        .filter(|_| gateway_chooses_persona_model(authed))
        .filter(|persona| persona.enabled && !persona.hidden)
        .map_or(PersonaModelPlan::ClientChoice, PersonaModelPlan::of)
}

fn provider_defaults(providers: Vec<crate::admin::ConsoleChatProvider>) -> Vec<ModelInfo> {
    providers
        .into_iter()
        .filter_map(|provider| filled(&provider.id, &provider.default_model_id))
        .collect()
}

async fn routed_choice(
    context: &RefusalContext<'_>,
    routed: &RoutedPlan,
    input: &RoutingInput<'_>,
    allowed: &[ModelInfo],
) -> Option<ChosenModel> {
    if let Some(preferred) = routed.preferred(input, allowed) {
        return Some(preferred);
    }
    if allowed.is_empty() {
        return None;
    }
    let defaults = match context.admin.chat_providers(context.authed).await {
        Ok(providers) => provider_defaults(providers),
        Err(error) => {
            tracing::warn!(
                event = "organisation_default_unavailable",
                error = %error,
                "provider defaults could not be read, so the first allowed model is the organisation default"
            );
            Vec::new()
        }
    };
    organisation_default(allowed, &defaults)
}

fn refused_label<'a>(
    plan: &'a PersonaModelPlan,
    first_candidate: Option<&'a ModelInfo>,
    requested: &RequestedModel<'a>,
) -> RequestedModel<'a> {
    let named = match plan {
        PersonaModelPlan::Fixed(model) => Some(model),
        PersonaModelPlan::Routed(_) => first_candidate,
        PersonaModelPlan::ClientChoice => None,
    };
    named.map_or(
        RequestedModel {
            model: requested.model,
            provider_id: requested.provider_id,
        },
        |model| RequestedModel {
            model: &model.model_id,
            provider_id: Some(&model.provider_id),
        },
    )
}

pub(crate) async fn entitled_turn_model(
    context: &RefusalContext<'_>,
    requested: &RequestedModel<'_>,
    plan: &PersonaModelPlan,
    routing_text: &str,
) -> Result<ModelInfo> {
    entitled_turn_model_with(
        context,
        requested,
        plan,
        routing_text,
        super::request_log::request_log_enabled(),
    )
    .await
}

pub(crate) async fn entitled_turn_model_with(
    context: &RefusalContext<'_>,
    requested: &RequestedModel<'_>,
    plan: &PersonaModelPlan,
    routing_text: &str,
    request_log_enabled: bool,
) -> Result<ModelInfo> {
    let input = RoutingInput {
        text: routing_text,
        mode: RunMode::Primary,
    };
    let (choice, first_candidate) = match plan {
        PersonaModelPlan::ClientChoice => {
            return super::model_availability::entitled_model_or_refuse_with(
                context,
                requested,
                request_log_enabled,
            )
            .await;
        }
        PersonaModelPlan::Fixed(model) => {
            let allowed = context.admin.allowed_models(context.authed).await?;
            (choose_fixed(model, &allowed), None)
        }
        PersonaModelPlan::Routed(routed) => {
            let allowed = context.admin.allowed_models(context.authed).await?;
            (
                routed_choice(context, routed, &input, &allowed).await,
                routed.first_candidate(&input),
            )
        }
    };
    match choice {
        Some(choice) => {
            tracing::info!(
                event = "persona_model_selected",
                strategy = plan.strategy(),
                source = choice.source.as_str(),
                "the persona chose the turn's model"
            );
            Ok(choice.model)
        }
        None => Err(super::model_availability::refuse_unavailable_with(
            context,
            &refused_label(plan, first_candidate.as_ref(), requested),
            request_log_enabled,
        )
        .await),
    }
}

#[cfg(test)]
#[path = "persona_model_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "persona_model_gate_tests.rs"]
mod gate_tests;
