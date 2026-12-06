use std::sync::Arc;

use gateway_core::providers::ReasoningEffort;
use tracing::warn;

use crate::admin::{AdminClient, ModelInfo};
use crate::auth_context::AuthContext;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct TurnReasoning {
    pub model: Option<bool>,
    pub effort: Option<ReasoningEffort>,
}

pub(crate) async fn turn_reasoning(
    admin: &Arc<dyn AdminClient>,
    authed: &AuthContext,
    selected: &ModelInfo,
    effort: Option<ReasoningEffort>,
) -> TurnReasoning {
    if effort.is_none() {
        return TurnReasoning {
            model: None,
            effort: None,
        };
    }
    let model = match admin.model_reasoning(authed, selected).await {
        Ok(flag) => flag,
        Err(error) => {
            warn!(
                error = %error,
                provider = %selected.provider_id,
                model = %selected.model_id,
                "chat: model reasoning flag unavailable, keeping the model id rule"
            );
            None
        }
    };
    TurnReasoning {
        model,
        effort: effort.filter(|_| model != Some(false)),
    }
}

#[cfg(test)]
#[path = "model_reasoning_tests.rs"]
mod tests;
