use ellmgate_engine_api::TokenUsage;
use ellmgate_engine_api::sub_agent::{PersonaUsage, SessionUsage, UsageTotals};
use serde_json::Value;

use super::fields::number;

pub(crate) fn token_usage(tokens: Option<&Value>) -> TokenUsage {
    let Some(tokens) = tokens else {
        return TokenUsage::default();
    };
    let cache = tokens.get("cache").unwrap_or(&Value::Null);
    TokenUsage {
        input_tokens: number(tokens, "input"),
        output_tokens: number(tokens, "output"),
        reasoning_tokens: number(tokens, "reasoning"),
        cache_read_tokens: number(cache, "read"),
        cache_write_tokens: number(cache, "write"),
    }
}

fn cost(value: f64) -> f64 {
    if value.is_finite() && value > 0.0 {
        value
    } else {
        0.0
    }
}

fn stored_tokens(tokens: &crate::run_usage::Tokens) -> TokenUsage {
    TokenUsage {
        input_tokens: tokens.input,
        output_tokens: tokens.output,
        reasoning_tokens: tokens.reasoning,
        cache_read_tokens: tokens.cache.read,
        cache_write_tokens: tokens.cache.write,
    }
}

fn totals(stored: &crate::run_usage::UsageTotals) -> UsageTotals {
    UsageTotals {
        cost_usd: cost(stored.cost),
        tokens: stored_tokens(&stored.tokens),
    }
}

pub(crate) fn session_usage(record: &Value) -> Option<SessionUsage> {
    let stored: crate::run_usage::Usage =
        serde_json::from_value(record.get("usage")?.clone()).ok()?;
    Some(SessionUsage {
        own: totals(&stored.own),
        subtree: totals(&stored.subtree),
        by_persona: stored
            .by_persona
            .iter()
            .filter(|(persona, _)| !persona.is_empty())
            .map(|(persona, spent)| PersonaUsage {
                persona: persona.clone(),
                cost_usd: cost(spent.cost),
                tokens: stored_tokens(&spent.tokens),
            })
            .collect(),
    })
}
