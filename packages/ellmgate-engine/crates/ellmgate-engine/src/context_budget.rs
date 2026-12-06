use serde_json::Value;

pub(crate) const OUTPUT_RESERVE_CAP: i64 = 32_000;
pub(crate) const ASSUMED_CONTEXT: i64 = ellmgate_engine_config::UNKNOWN_MODEL_CONTEXT_TOKENS as i64;

fn declared(limit: &Value, key: &str) -> i64 {
    limit
        .get(key)
        .and_then(Value::as_i64)
        .filter(|tokens| *tokens > 0)
        .unwrap_or(0)
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct ContextBudget {
    context: i64,
    input_cap: i64,
    output_cap: i64,
}

impl ContextBudget {
    pub(crate) fn new(context: i64, input_cap: i64, output_cap: i64) -> Self {
        Self {
            context,
            input_cap,
            output_cap,
        }
    }

    pub(crate) fn declared(limit: &Value) -> Option<Self> {
        let context = declared(limit, "context");
        (context > 0).then(|| Self::with_context(limit, context))
    }

    pub(crate) fn declared_or_assumed(limit: &Value) -> Self {
        Self::declared(limit).unwrap_or_else(|| Self::with_context(limit, ASSUMED_CONTEXT))
    }

    fn with_context(limit: &Value, context: i64) -> Self {
        Self::new(context, declared(limit, "input"), declared(limit, "output"))
    }

    fn output_reserve(self) -> i64 {
        if self.output_cap > 0 {
            self.output_cap.min(OUTPUT_RESERVE_CAP)
        } else {
            OUTPUT_RESERVE_CAP
        }
    }

    pub(crate) fn prompt_budget(self) -> i64 {
        if self.input_cap > 0 {
            self.input_cap
        } else {
            self.context - self.output_reserve()
        }
    }
}

fn count(tokens: &Value, path: &[&str]) -> i64 {
    path.iter()
        .try_fold(tokens, |node, key| node.get(key))
        .and_then(Value::as_i64)
        .filter(|value| *value > 0)
        .unwrap_or(0)
}

pub(crate) fn next_prompt_tokens(tokens: &Value) -> i64 {
    count(tokens, &["input"]) + count(tokens, &["cache", "write"]) + count(tokens, &["output"])
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_model_without_a_declared_context_gets_the_shared_unknown_model_default() {
        let assumed = ContextBudget::declared_or_assumed(&json!({}));
        assert_eq!(assumed.context, 128_000);
        assert_eq!(
            assumed.context,
            i64::from(ellmgate_engine_config::UNKNOWN_MODEL_CONTEXT_TOKENS)
        );
        assert_eq!(assumed.prompt_budget(), 128_000 - OUTPUT_RESERVE_CAP);
    }

    #[test]
    fn an_explicit_input_cap_is_the_whole_prompt_budget() {
        let window = ContextBudget::declared(
            &json!({ "context": 1_050_000, "input": 922_000, "output": 128_000 }),
        );
        assert_eq!(window.map(ContextBudget::prompt_budget), Some(922_000));
    }

    #[test]
    fn the_output_reserve_is_the_declared_output_up_to_the_cap() {
        let budget =
            |limit: Value| ContextBudget::declared(&limit).map(ContextBudget::prompt_budget);
        assert_eq!(
            budget(json!({ "context": 100_000, "output": 8_000 })),
            Some(92_000)
        );
        assert_eq!(
            budget(json!({ "context": 400_000, "output": 128_000 })),
            Some(368_000)
        );
        assert_eq!(budget(json!({ "context": 100_000 })), Some(68_000));
        assert_eq!(budget(json!({ "context": 0, "output": 8_000 })), None);
        assert_eq!(budget(json!({})), None);
    }

    #[test]
    fn an_unknown_context_assumes_the_conservative_default() {
        assert_eq!(
            ContextBudget::declared_or_assumed(&json!({})).prompt_budget(),
            96_000
        );
        assert_eq!(
            ContextBudget::declared_or_assumed(&json!({ "output": 8_000 })).prompt_budget(),
            120_000
        );
    }

    #[test]
    fn the_next_prompt_counts_cache_writes_but_not_cache_reads_twice() {
        let tokens = json!({ "input": 50_000, "cache": { "read": 40_000, "write": 3_000 }, "output": 2_000 });
        assert_eq!(next_prompt_tokens(&tokens), 55_000);
        assert_eq!(next_prompt_tokens(&json!({ "input": 10 })), 10);
        assert_eq!(next_prompt_tokens(&json!({ "input": -5, "output": 3 })), 3);
        assert_eq!(next_prompt_tokens(&json!({})), 0);
    }
}
