use std::sync::Arc;

use gateway_core::admin::{ModelInfo, ModelOptions};
use gateway_core::request_options::{ResponseFormat, StopSequences};

use crate::admin::AdminClient;
use crate::auth_context::AuthContext;
use crate::error::Result;
use crate::providers::ProviderRegistry;
use crate::routes::chat::ChatCompletionBody;

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Sampling {
    pub temperature: Option<f32>,
    pub max_tokens: Option<u32>,
    pub top_p: Option<f32>,
    pub stop: Option<StopSequences>,
    pub presence_penalty: Option<f32>,
    pub frequency_penalty: Option<f32>,
    pub seed: Option<i64>,
    pub response_format: Option<ResponseFormat>,
}

impl Sampling {
    pub(crate) fn from_body(body: &ChatCompletionBody) -> Self {
        Self {
            temperature: body.temperature,
            max_tokens: body.max_tokens,
            top_p: body.top_p,
            stop: body.stop.clone(),
            presence_penalty: body.presence_penalty,
            frequency_penalty: body.frequency_penalty,
            seed: body.seed,
            response_format: body.response_format.clone(),
        }
    }
}

pub trait ModelOptionsExtension: Sync {
    fn shape_turn(
        &self,
        options: &ModelOptions,
        provider_id: &str,
        sampling: Sampling,
    ) -> Result<Sampling>;

    fn tuned_providers(
        &self,
        registry: &Arc<ProviderRegistry>,
        selected: &ModelInfo,
        options: &ModelOptions,
    ) -> Arc<ProviderRegistry>;
}

pub struct TurnScope<'a> {
    pub admin: &'a Arc<dyn AdminClient>,
    pub authed: &'a AuthContext,
    pub providers: &'a Arc<ProviderRegistry>,
    pub selected: &'a ModelInfo,
    pub tuning: Option<&'a dyn ModelOptionsExtension>,
}

pub struct TurnOptions {
    pub sampling: Sampling,
    pub providers: Arc<ProviderRegistry>,
}

pub async fn for_turn(scope: TurnScope<'_>, sampling: Sampling) -> Result<TurnOptions> {
    let Some(tuning) = scope.tuning else {
        return Ok(TurnOptions {
            sampling,
            providers: Arc::clone(scope.providers),
        });
    };
    let options = scope
        .admin
        .model_options(scope.authed, scope.selected)
        .await?;
    let sampling = tuning.shape_turn(&options, &scope.selected.provider_id, sampling)?;
    Ok(TurnOptions {
        sampling,
        providers: tuning.tuned_providers(scope.providers, scope.selected, &options),
    })
}

#[cfg(test)]
#[path = "model_options_tests.rs"]
mod tests;
