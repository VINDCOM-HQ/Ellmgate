use serde_json::Value;

use super::{compute_cost, zero_tokens};

pub(super) struct StepUsage {
    cost: f64,
    tokens: Value,
}

impl Default for StepUsage {
    fn default() -> Self {
        Self {
            cost: 0.0,
            tokens: zero_tokens(),
        }
    }
}

impl StepUsage {
    pub(super) fn record(&mut self, cost_table: &Value, step: &Value) -> f64 {
        let cost = compute_cost(cost_table, step);
        self.cost += cost;
        self.tokens = step.clone();
        cost
    }

    pub(super) fn totals(&self) -> (f64, &Value) {
        (self.cost, &self.tokens)
    }
}
