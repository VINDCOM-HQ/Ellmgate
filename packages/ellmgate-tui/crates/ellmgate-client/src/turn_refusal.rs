use ellmgate_engine_api::JsonObject;
use ellmgate_engine_api::catalog::ProviderInfo;
use ellmgate_engine_api::message::TurnError;
use serde_json::Value;

use crate::client::EngineError;

pub const MODEL_NOT_AVAILABLE_CODE: &str = "model_not_available";
pub const CONFIG_PENDING_CODE: &str = "config_pending";
pub const CONFIG_OFFLINE_EXPIRED_CODE: &str = "config_offline_expired";
pub const DEVICE_KEY_UNAVAILABLE_CODE: &str = "device_key_unavailable";
pub const MAX_REFUSAL_SUGGESTIONS: usize = 10;
const MAX_ID_CHARS: usize = 256;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModelSuggestion {
    pub provider_id: String,
    pub model_id: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeviceKeyReason {
    SignatureRejected,
    NotFound,
    Untrusted,
    Unknown,
}

impl DeviceKeyReason {
    fn from_value(value: Option<&Value>) -> Self {
        match value.and_then(Value::as_str).map(str::trim) {
            Some("helper_signature_rejected") => Self::SignatureRejected,
            Some("helper_not_found") => Self::NotFound,
            Some("helper_untrusted") => Self::Untrusted,
            _ => Self::Unknown,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TurnRefusal {
    ModelNotAvailable { suggestions: Vec<ModelSuggestion> },
    ConfigPending,
    ConfigOfflineExpired,
    DeviceKeyUnavailable { reason: DeviceKeyReason },
}

impl TurnRefusal {
    pub fn code(&self) -> &'static str {
        match self {
            Self::ModelNotAvailable { .. } => MODEL_NOT_AVAILABLE_CODE,
            Self::ConfigPending => CONFIG_PENDING_CODE,
            Self::ConfigOfflineExpired => CONFIG_OFFLINE_EXPIRED_CODE,
            Self::DeviceKeyUnavailable { .. } => DEVICE_KEY_UNAVAILABLE_CODE,
        }
    }

    fn status(&self) -> u16 {
        match self {
            Self::ModelNotAvailable { .. } => 409,
            Self::ConfigPending
            | Self::ConfigOfflineExpired
            | Self::DeviceKeyUnavailable { .. } => 503,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TurnRefused(pub TurnRefusal);

impl std::fmt::Display for TurnRefused {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "the engine refused the turn ({})", self.0.code())
    }
}

impl std::error::Error for TurnRefused {}

fn displayable_character(character: char) -> bool {
    !character.is_control()
        && !matches!(character, '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
}

fn bounded_id(value: Option<&Value>) -> Option<String> {
    let trimmed = value?.as_str()?.trim();
    let length = trimmed.chars().count();
    (length > 0 && length <= MAX_ID_CHARS && trimmed.chars().all(displayable_character))
        .then(|| trimmed.to_string())
}

fn suggestion(value: &Value) -> Option<ModelSuggestion> {
    Some(ModelSuggestion {
        provider_id: bounded_id(value.get("providerId"))?,
        model_id: bounded_id(value.get("modelId"))?,
    })
}

fn suggestions(details: Option<&JsonObject>) -> Vec<ModelSuggestion> {
    details
        .and_then(|details| details.get("suggestions"))
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .take(MAX_REFUSAL_SUGGESTIONS)
                .filter_map(suggestion)
                .collect()
        })
        .unwrap_or_default()
}

fn refusal_for(code: &str, details: Option<&JsonObject>) -> Option<TurnRefusal> {
    match code {
        MODEL_NOT_AVAILABLE_CODE => Some(TurnRefusal::ModelNotAvailable {
            suggestions: suggestions(details),
        }),
        CONFIG_PENDING_CODE => Some(TurnRefusal::ConfigPending),
        CONFIG_OFFLINE_EXPIRED_CODE => Some(TurnRefusal::ConfigOfflineExpired),
        DEVICE_KEY_UNAVAILABLE_CODE => Some(TurnRefusal::DeviceKeyUnavailable {
            reason: DeviceKeyReason::from_value(details.and_then(|details| details.get("reason"))),
        }),
        _ => None,
    }
}

pub fn classify_turn_error(error: &TurnError) -> Option<TurnRefusal> {
    let details = error
        .details
        .as_ref()
        .and_then(|details| serde_json::to_value(details).ok())
        .and_then(|value| value.as_object().cloned());
    refusal_for(error.code.as_str(), details.as_ref())
}

pub(crate) fn refusal_from_error(error: &EngineError) -> Option<TurnRefusal> {
    refusal_for(&error.code, error.details.as_ref())
        .filter(|refusal| refusal.status() == error.status)
}

pub type ModelKey = (String, String);

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SelectionCheck {
    Kept,
    Replaced {
        removed: ModelKey,
        replacement: Option<ModelKey>,
    },
}

fn parse_reference(reference: &str) -> Option<ModelKey> {
    let (provider, model) = reference.split_once('/')?;
    (!provider.is_empty() && !model.is_empty()).then(|| (provider.to_string(), model.to_string()))
}

pub trait CatalogSelection {
    fn offers(&self, provider_id: &str, model_id: &str) -> bool;
    fn deployment_default(&self, configured: Option<&str>) -> Option<ModelKey>;
    fn revalidate_selection(
        &self,
        selected: Option<(&str, &str)>,
        configured: Option<&str>,
    ) -> SelectionCheck;
}

impl CatalogSelection for [ProviderInfo] {
    fn offers(&self, provider_id: &str, model_id: &str) -> bool {
        self.iter().any(|provider| {
            provider.id == provider_id && provider.models.iter().any(|model| model.id == model_id)
        })
    }

    fn deployment_default(&self, configured: Option<&str>) -> Option<ModelKey> {
        let configured = configured
            .and_then(parse_reference)
            .filter(|(provider, model)| self.offers(provider, model));
        configured.or_else(|| {
            self.iter().find_map(|provider| {
                let preferred = provider
                    .default_model_id
                    .as_ref()
                    .filter(|wanted| provider.models.iter().any(|model| &model.id == *wanted))
                    .cloned();
                preferred
                    .or_else(|| provider.models.iter().map(|model| model.id.clone()).min())
                    .map(|model| (provider.id.clone(), model))
            })
        })
    }

    fn revalidate_selection(
        &self,
        selected: Option<(&str, &str)>,
        configured: Option<&str>,
    ) -> SelectionCheck {
        let Some((provider, model)) = selected else {
            return SelectionCheck::Kept;
        };
        if self.is_empty() || self.offers(provider, model) {
            return SelectionCheck::Kept;
        }
        SelectionCheck::Replaced {
            removed: (provider.to_string(), model.to_string()),
            replacement: self.deployment_default(configured),
        }
    }
}

#[cfg(test)]
#[path = "turn_refusal_tests.rs"]
mod tests;
