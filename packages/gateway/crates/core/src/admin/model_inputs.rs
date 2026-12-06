use ellmgate_gateway_api::ModelInputModality;
use serde::{Deserialize, Serialize};

use super::ModelInfo;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UserModel {
    pub provider_id: String,
    pub model_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub input_modalities: Option<Vec<ModelInputModality>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_options: Option<super::ModelOptions>,
}

impl UserModel {
    #[must_use]
    pub fn into_model_info(self) -> ModelInfo {
        ModelInfo {
            provider_id: self.provider_id,
            model_id: self.model_id,
        }
    }

    #[must_use]
    pub fn names(&self, model: &ModelInfo) -> bool {
        self.provider_id == model.provider_id && self.model_id == model.model_id
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub enum ModelInputSupport {
    #[default]
    Unknown,
    Declared(Vec<ModelInputModality>),
}

impl ModelInputSupport {
    #[must_use]
    pub fn for_selected(models: &[UserModel], selected: &ModelInfo) -> Self {
        models
            .iter()
            .find(|model| model.names(selected))
            .and_then(|model| model.input_modalities.clone())
            .map_or(Self::Unknown, Self::Declared)
    }

    #[must_use]
    pub fn refuses(&self, modality: ModelInputModality) -> bool {
        match self {
            Self::Unknown => false,
            Self::Declared(accepted) => !accepted.contains(&modality),
        }
    }
}

pub struct ModelReasoning;

impl ModelReasoning {
    #[must_use]
    pub fn for_selected(models: &[UserModel], selected: &ModelInfo) -> Option<bool> {
        models
            .iter()
            .find(|model| model.names(selected))
            .and_then(|model| model.reasoning)
    }
}

#[cfg(test)]
#[path = "model_inputs_tests.rs"]
mod tests;
