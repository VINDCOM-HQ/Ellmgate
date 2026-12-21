use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde_json::{Value, json};

use crate::providers::OfferedProvider;

pub(crate) const MODEL_NOT_AVAILABLE_CODE: &str = "model_not_available";
pub(crate) const CONFIG_PENDING_CODE: &str = "config_pending";
pub(crate) const MODEL_NOT_AVAILABLE_ERROR_NAME: &str = "ModelNotAvailableError";
pub(crate) const CONFIG_PENDING_ERROR_NAME: &str = "ConfigPendingError";
pub(crate) const CONFIG_OFFLINE_EXPIRED_CODE: &str = "config_offline_expired";
pub(crate) const CONFIG_OFFLINE_EXPIRED_ERROR_NAME: &str = "ConfigOfflineExpiredError";
pub(crate) const CONFIG_OFFLINE_EXPIRED_MESSAGE: &str = "This device has not reached your organisation's admin console for longer than its configuration may be used offline, so new turns are paused. Reconnect to your organisation's network or VPN, then try again.";
pub(crate) const DEVICE_KEY_UNAVAILABLE_CODE: &str = "device_key_unavailable";
pub(crate) const DEVICE_KEY_UNAVAILABLE_ERROR_NAME: &str = "DeviceKeyUnavailableError";
pub(crate) const MODEL_NOT_AVAILABLE_MESSAGE: &str =
    "The selected model is not available on this deployment. Choose another model.";
pub(crate) const AGENT_MODEL_NOT_AVAILABLE_MESSAGE: &str = "The model set for this agent is not allowed by your organisation's model policy. Change the agent's model setting or choose another agent.";
pub(crate) const CONFIG_PENDING_MESSAGE: &str =
    "This device's configuration has not been applied yet. Try again shortly.";
pub(crate) const DEVICE_KEY_SIGNATURE_MESSAGE: &str = "This device's keychain helper isn't signed by your organisation's release identity, so your organisation's configuration cannot be verified. Release builds refuse an unsigned helper until release signing is configured; contact your administrator.";
pub(crate) const DEVICE_KEY_MISSING_MESSAGE: &str = "This device's keychain helper is missing from the Ellmgate installation, so your organisation's configuration cannot be verified. Install the Ellmgate package from your administrator.";
pub(crate) const DEVICE_KEY_UNTRUSTED_MESSAGE: &str = "This device's keychain helper failed its file safety checks (ownership or permissions), so your organisation's configuration cannot be verified. Reinstall Ellmgate or contact your administrator.";
pub(crate) const AGENT_NOT_AVAILABLE_CODE: &str = "agent_not_available";
pub(crate) const AGENT_NOT_AVAILABLE_ERROR_NAME: &str = "AgentNotAvailableError";
pub(crate) const AGENT_NOT_AVAILABLE_MESSAGE: &str = "This agent is not available. Your organisation has switched it off or removed it; choose another agent.";
pub(crate) const EFFORT_NOT_PERMITTED_CODE: &str = "effort_not_permitted";
pub(crate) const EFFORT_NOT_PERMITTED_ERROR_NAME: &str = "EffortNotPermittedError";
pub(crate) const EFFORT_NOT_PERMITTED_MESSAGE: &str = "This reasoning effort is above what your organisation's effort policy allows. Choose a lower effort.";
pub(crate) const SIGN_IN_REQUIRED_CODE: &str = "not_signed_in";
pub(crate) const SIGN_IN_REQUIRED_ERROR_NAME: &str = "NotSignedInError";
pub(crate) const SIGN_IN_REQUIRED_MESSAGE: &str = "Sign in to continue";
pub(crate) const TURN_CANCELLED_ERROR_NAME: &str = "TurnCancelled";
pub(crate) const OUTPUT_LIMIT_ERROR_NAME: &str = "OutputLimitReached";
pub(crate) const MAX_SUGGESTIONS: usize = 10;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeviceKeyReason {
    SignatureRejected,
    NotFound,
    Untrusted,
}

impl DeviceKeyReason {
    pub(crate) fn from_unavailable(reason: &str) -> Option<Self> {
        match reason {
            "keychain_helper_signature_rejected" => Some(Self::SignatureRejected),
            "keychain_helper_not_found" => Some(Self::NotFound),
            "keychain_helper_unreadable"
            | "keychain_helper_not_regular_file"
            | "keychain_helper_not_executable"
            | "keychain_helper_writable"
            | "keychain_helper_foreign_owner" => Some(Self::Untrusted),
            _ => None,
        }
    }

    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::SignatureRejected => "helper_signature_rejected",
            Self::NotFound => "helper_not_found",
            Self::Untrusted => "helper_untrusted",
        }
    }

    fn message(self) -> &'static str {
        match self {
            Self::SignatureRejected => DEVICE_KEY_SIGNATURE_MESSAGE,
            Self::NotFound => DEVICE_KEY_MISSING_MESSAGE,
            Self::Untrusted => DEVICE_KEY_UNTRUSTED_MESSAGE,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModelRef {
    pub provider_id: String,
    pub model_id: String,
}

impl ModelRef {
    pub fn named(provider_id: &str, model_id: &str) -> Option<Self> {
        (!model_id.is_empty()).then(|| Self {
            provider_id: provider_id.to_string(),
            model_id: model_id.to_string(),
        })
    }

    pub(crate) fn from_prompt(input: &Value) -> Option<Self> {
        let model = input.get("model").filter(|value| value.is_object())?;
        Self::named(
            model
                .get("providerId")
                .and_then(Value::as_str)
                .unwrap_or(""),
            model.get("modelId").and_then(Value::as_str).unwrap_or(""),
        )
    }

    fn from_reference(reference: &str) -> Option<Self> {
        let (provider_id, model_id) = reference.split_once('/')?;
        Self::named(provider_id, model_id).filter(|_| !provider_id.is_empty())
    }

    pub(crate) fn to_json(&self) -> Value {
        json!({ "providerId": self.provider_id, "modelId": self.model_id })
    }

    pub(crate) fn to_wire(&self) -> Value {
        json!({ "providerId": self.provider_id, "modelId": self.model_id })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Readiness {
    Ready,
    Pending,
    OfflineExpired,
    DeviceKeyUnavailable(DeviceKeyReason),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refusal {
    ModelNotAvailable(Vec<ModelRef>),
    AgentModelNotAvailable(Vec<ModelRef>),
    ConfigPending,
    ConfigOfflineExpired,
    DeviceKeyUnavailable(DeviceKeyReason),
    AgentNotAvailable,
    EffortNotPermitted,
    SignInRequired,
}

impl Refusal {
    pub(crate) fn code(&self) -> &'static str {
        match self {
            Self::ModelNotAvailable(_) | Self::AgentModelNotAvailable(_) => {
                MODEL_NOT_AVAILABLE_CODE
            }
            Self::ConfigPending => CONFIG_PENDING_CODE,
            Self::ConfigOfflineExpired => CONFIG_OFFLINE_EXPIRED_CODE,
            Self::DeviceKeyUnavailable(_) => DEVICE_KEY_UNAVAILABLE_CODE,
            Self::AgentNotAvailable => AGENT_NOT_AVAILABLE_CODE,
            Self::EffortNotPermitted => EFFORT_NOT_PERMITTED_CODE,
            Self::SignInRequired => SIGN_IN_REQUIRED_CODE,
        }
    }

    pub(crate) fn message(&self) -> &'static str {
        match self {
            Self::ModelNotAvailable(_) => MODEL_NOT_AVAILABLE_MESSAGE,
            Self::AgentModelNotAvailable(_) => AGENT_MODEL_NOT_AVAILABLE_MESSAGE,
            Self::ConfigPending => CONFIG_PENDING_MESSAGE,
            Self::ConfigOfflineExpired => CONFIG_OFFLINE_EXPIRED_MESSAGE,
            Self::DeviceKeyUnavailable(reason) => reason.message(),
            Self::AgentNotAvailable => AGENT_NOT_AVAILABLE_MESSAGE,
            Self::EffortNotPermitted => EFFORT_NOT_PERMITTED_MESSAGE,
            Self::SignInRequired => SIGN_IN_REQUIRED_MESSAGE,
        }
    }

    fn status(&self) -> StatusCode {
        match self {
            Self::ModelNotAvailable(_)
            | Self::AgentModelNotAvailable(_)
            | Self::AgentNotAvailable
            | Self::EffortNotPermitted => StatusCode::CONFLICT,
            Self::ConfigPending | Self::ConfigOfflineExpired | Self::DeviceKeyUnavailable(_) => {
                StatusCode::SERVICE_UNAVAILABLE
            }
            Self::SignInRequired => StatusCode::UNAUTHORIZED,
        }
    }

    fn details(&self) -> Option<serde_json::Map<String, Value>> {
        match self {
            Self::ModelNotAvailable(suggestions) | Self::AgentModelNotAvailable(suggestions) => {
                Some(serde_json::Map::from_iter([(
                    String::from("suggestions"),
                    Value::Array(suggestions.iter().map(ModelRef::to_wire).collect()),
                )]))
            }
            Self::ConfigPending
            | Self::ConfigOfflineExpired
            | Self::AgentNotAvailable
            | Self::EffortNotPermitted
            | Self::SignInRequired => None,
            Self::DeviceKeyUnavailable(reason) => Some(serde_json::Map::from_iter([(
                String::from("reason"),
                Value::String(reason.as_str().to_string()),
            )])),
        }
    }

    pub(crate) fn session_error(&self) -> Value {
        let name = match self {
            Self::ModelNotAvailable(_) | Self::AgentModelNotAvailable(_) => {
                MODEL_NOT_AVAILABLE_ERROR_NAME
            }
            Self::ConfigPending => CONFIG_PENDING_ERROR_NAME,
            Self::ConfigOfflineExpired => CONFIG_OFFLINE_EXPIRED_ERROR_NAME,
            Self::AgentNotAvailable => AGENT_NOT_AVAILABLE_ERROR_NAME,
            Self::EffortNotPermitted => EFFORT_NOT_PERMITTED_ERROR_NAME,
            Self::SignInRequired => SIGN_IN_REQUIRED_ERROR_NAME,
            Self::DeviceKeyUnavailable(reason) => {
                return json!({
                    "name": DEVICE_KEY_UNAVAILABLE_ERROR_NAME,
                    "data": { "message": self.message(), "code": self.code(), "reason": reason.as_str() }
                });
            }
        };
        json!({ "name": name, "data": { "message": self.message(), "code": self.code() } })
    }
}

impl IntoResponse for Refusal {
    fn into_response(self) -> Response {
        let error = crate::api_errors::ApiError::coded(self.code(), self.status(), self.message());
        match self.details() {
            Some(details) => error.with_details(details),
            None => error,
        }
        .into_response()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct TurnRefused(pub(crate) Refusal);

impl std::fmt::Display for TurnRefused {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "{}: {}", self.0.code(), self.0.message())
    }
}

impl std::error::Error for TurnRefused {}

pub(crate) fn refusal_of(error: &anyhow::Error) -> Option<&Refusal> {
    error
        .downcast_ref::<TurnRefused>()
        .map(|refused| &refused.0)
}

pub(crate) struct Catalogue {
    offered: Vec<OfferedProvider>,
    configured: Option<ModelRef>,
}

impl Catalogue {
    pub(crate) fn from_config(config: &Value) -> Self {
        Self {
            offered: crate::providers::offered(config),
            configured: config
                .get("model")
                .and_then(Value::as_str)
                .and_then(ModelRef::from_reference),
        }
    }

    fn offers(&self, model: &ModelRef) -> bool {
        self.offered.iter().any(|provider| {
            provider.id == model.provider_id && provider.models.contains(&model.model_id)
        })
    }

    fn qualify_bare(&self, model_id: &str) -> Option<ModelRef> {
        let mut offering = self
            .offered
            .iter()
            .filter(|provider| provider.models.iter().any(|offered| offered == model_id));
        match (offering.next(), offering.next()) {
            (Some(provider), None) => ModelRef::named(&provider.id, model_id),
            _ => None,
        }
    }

    fn names_provider(&self, provider_id: &str) -> bool {
        self.offered
            .iter()
            .any(|provider| provider.id == provider_id)
    }

    fn qualify(&self, model: &ModelRef) -> ModelRef {
        if model.provider_id.is_empty() {
            return self
                .qualify_bare(&model.model_id)
                .unwrap_or_else(|| model.clone());
        }
        if self.names_provider(&model.provider_id) {
            return model.clone();
        }
        self.qualify_bare(&format!("{}/{}", model.provider_id, model.model_id))
            .unwrap_or_else(|| model.clone())
    }

    fn candidates(&self) -> impl Iterator<Item = ModelRef> + '_ {
        let configured = self.configured.iter().cloned();
        let defaults = self.offered.iter().flat_map(|provider| {
            [
                Some(provider.default_model.as_str()),
                provider.models.first().map(String::as_str),
            ]
            .into_iter()
            .flatten()
            .filter_map(|model_id| ModelRef::named(&provider.id, model_id))
        });
        let remaining = self.offered.iter().flat_map(|provider| {
            provider
                .models
                .iter()
                .filter_map(|model_id| ModelRef::named(&provider.id, model_id))
        });
        configured.chain(defaults).chain(remaining)
    }

    fn suggestions(&self) -> Vec<ModelRef> {
        let mut unique: Vec<ModelRef> = Vec::with_capacity(MAX_SUGGESTIONS);
        for candidate in self.candidates().filter(|candidate| self.offers(candidate)) {
            if unique.len() == MAX_SUGGESTIONS {
                break;
            }
            if !unique.contains(&candidate) {
                unique.push(candidate);
            }
        }
        unique
    }
}

pub(crate) fn decide(
    readiness: Readiness,
    catalogue: &Catalogue,
    requested: &[ModelRef],
) -> Option<Refusal> {
    match readiness {
        Readiness::Pending => return Some(Refusal::ConfigPending),
        Readiness::OfflineExpired => return Some(Refusal::ConfigOfflineExpired),
        Readiness::DeviceKeyUnavailable(reason) => {
            return Some(Refusal::DeviceKeyUnavailable(reason));
        }
        Readiness::Ready => {}
    }
    requested
        .iter()
        .any(|model| !catalogue.offers(model))
        .then(|| Refusal::ModelNotAvailable(catalogue.suggestions()))
}

fn developer_override(config: &serde_json::Value) -> bool {
    cfg!(debug_assertions) && config.as_object().is_some_and(|config| !config.is_empty())
}

pub(crate) fn readiness_of(state: &crate::managed_overlay::ManagedState) -> Readiness {
    match state {
        crate::managed_overlay::ManagedState::Unmanaged(config) if developer_override(config) => {
            Readiness::Ready
        }
        crate::managed_overlay::ManagedState::Unmanaged(_) => Readiness::Pending,
        crate::managed_overlay::ManagedState::Managed(provisioned)
            if provisioned.applied && provisioned.offline_expired =>
        {
            Readiness::OfflineExpired
        }
        crate::managed_overlay::ManagedState::Managed(provisioned) if provisioned.applied => {
            Readiness::Ready
        }
        crate::managed_overlay::ManagedState::Managed(provisioned) => provisioned
            .refused
            .and_then(DeviceKeyReason::from_unavailable)
            .map_or(Readiness::Pending, Readiness::DeviceKeyUnavailable),
        crate::managed_overlay::ManagedState::Invalid => Readiness::Pending,
    }
}

pub(crate) fn check_turn(directory: &str, requested: &[ModelRef]) -> Option<Refusal> {
    let hooks = crate::bot_seam::hooks();
    if hooks.active() {
        return hooks.model_refusal(requested);
    }
    let state = crate::managed_overlay::managed_state();
    let refusal = match readiness_of(&state) {
        Readiness::Pending => Some(Refusal::ConfigPending),
        Readiness::OfflineExpired => Some(Refusal::ConfigOfflineExpired),
        Readiness::DeviceKeyUnavailable(reason) => Some(Refusal::DeviceKeyUnavailable(reason)),
        Readiness::Ready => decide(
            Readiness::Ready,
            &Catalogue::from_config(&crate::config_get::config_get_with(
                directory,
                state.config(),
            )),
            requested,
        ),
    };
    if let Some(refused) = &refusal {
        tracing::info!(
            event = "turn_refused",
            code = refused.code(),
            "a turn was refused before it reached the gateway"
        );
    }
    refusal
}

pub(crate) fn organisation_default_model(directory: &str) -> Option<ModelRef> {
    let state = crate::managed_overlay::managed_state();
    Catalogue::from_config(&crate::config_get::config_get_with(
        directory,
        state.config(),
    ))
    .suggestions()
    .into_iter()
    .next()
}

fn qualify_agent_model(directory: &str, pinned: &ModelRef) -> ModelRef {
    let state = crate::managed_overlay::managed_state();
    Catalogue::from_config(&crate::config_get::config_get_with(
        directory,
        state.config(),
    ))
    .qualify(pinned)
}

pub(crate) fn check_agent_turn(directory: &str, pinned: &ModelRef) -> Result<ModelRef, Refusal> {
    let qualified = qualify_agent_model(directory, pinned);
    match check_turn(directory, std::slice::from_ref(&qualified)) {
        None => Ok(qualified),
        Some(Refusal::ModelNotAvailable(suggestions)) => {
            Err(Refusal::AgentModelNotAvailable(suggestions))
        }
        Some(other) => Err(other),
    }
}

pub(crate) fn gate_agent_turn(
    directory: &str,
    session_id: &str,
    pinned: &ModelRef,
) -> anyhow::Result<ModelRef> {
    check_agent_turn(directory, pinned).map_err(|refusal| {
        crate::event_hub::publish(
            directory,
            crate::event_kind::EventKind::TurnFailed,
            json!({ "sessionId": session_id, "error": refusal.session_error() }),
        );
        anyhow::Error::new(TurnRefused(refusal))
    })
}

pub(crate) fn gate_session_turn(
    directory: &str,
    session_id: &str,
    user_message: &Value,
) -> anyhow::Result<()> {
    let requested: Vec<ModelRef> = ModelRef::from_prompt(user_message).into_iter().collect();
    let Some(refusal) = check_turn(directory, &requested) else {
        return Ok(());
    };
    crate::event_hub::publish(
        directory,
        crate::event_kind::EventKind::TurnFailed,
        json!({ "sessionId": session_id, "error": refusal.session_error() }),
    );
    Err(anyhow::Error::new(TurnRefused(refusal)))
}

pub(crate) fn check_prompt(directory: &str, input: &Value) -> Option<Refusal> {
    if input.get("noReply").and_then(Value::as_bool) == Some(true) {
        return None;
    }
    let agent_name = crate::agent_controls::requested_or_default(
        directory,
        input.get("agent").and_then(Value::as_str),
        None,
    );
    let agent = crate::agent::agent_get(directory, &agent_name);
    let routed = agent
        .as_ref()
        .filter(|agent| crate::persona_routing::is_routed(agent));
    let model_refusal = match (
        routed,
        agent.as_ref().and_then(crate::agent_request::agent_model),
    ) {
        (Some(routed), _) => routed_prompt_refusal(directory, routed, input),
        (None, Some(pinned)) => check_agent_turn(directory, &pinned).err(),
        (None, None) => {
            let requested: Vec<ModelRef> = ModelRef::from_prompt(input).into_iter().collect();
            check_turn(directory, &requested)
        }
    };
    model_refusal.or_else(|| managed_control_refusal(agent.as_ref(), input))
}

fn routed_prompt_refusal(directory: &str, agent: &Value, input: &Value) -> Option<Refusal> {
    let parts = input
        .get("parts")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default();
    let request = crate::persona_routing::RoutingRequest::from_parts(
        parts,
        crate::persona_routing::RunMode::Primary,
    );
    crate::routed_model::check_routed_turn(directory, agent, &request.input()).err()
}

fn is_subagent_only(agent: &Value) -> bool {
    agent.get("mode").and_then(Value::as_str) == Some("subagent")
}

fn managed_control_refusal(agent: Option<&Value>, input: &Value) -> Option<Refusal> {
    if agent.is_none_or(is_subagent_only) {
        return Some(Refusal::AgentNotAvailable);
    }
    let policy = crate::agent_controls::managed_effort_policy();
    let variant = crate::agent_controls::requested_variant(input);
    (!crate::agent_controls::variant_permitted(policy.as_ref(), variant))
        .then_some(Refusal::EffortNotPermitted)
}

pub(crate) fn gate_agent_available(
    directory: &str,
    session_id: &str,
    agent_name: &str,
) -> anyhow::Result<Value> {
    if let Some(agent) = crate::agent::agent_get(directory, agent_name) {
        return Ok(agent);
    }
    if crate::agent::withheld_from_this_app(directory, agent_name) {
        crate::delegation::audit_refusal(
            directory,
            session_id,
            crate::harness::availability::REFUSAL_PERMISSION,
            &crate::harness::availability::refusal_message(agent_name),
        );
    }
    let refusal = Refusal::AgentNotAvailable;
    crate::event_hub::publish(
        directory,
        crate::event_kind::EventKind::TurnFailed,
        json!({ "sessionId": session_id, "error": refusal.session_error() }),
    );
    Err(anyhow::Error::new(TurnRefused(refusal)))
}

pub(crate) fn gateway_refusal(code: Option<&str>) -> Option<Value> {
    (code.map(str::trim) == Some(MODEL_NOT_AVAILABLE_CODE))
        .then(|| Refusal::ModelNotAvailable(Vec::new()).session_error())
}

#[cfg(test)]
#[path = "turn_gate_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "turn_gate_device_key_tests.rs"]
mod device_key_tests;

#[cfg(test)]
#[path = "turn_gate_agent_mode_tests.rs"]
mod agent_mode_tests;
