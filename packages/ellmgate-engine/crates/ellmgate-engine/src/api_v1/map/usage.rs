use ellmgate_engine_api::TokenUsage;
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
