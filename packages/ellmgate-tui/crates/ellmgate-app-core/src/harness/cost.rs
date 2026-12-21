use ellmgate_engine_api::sub_agent::SessionUsage;

use super::labels::safe_name;

const PERSONA_ROWS: usize = 6;

pub fn usd(amount: f64) -> String {
    let amount = if amount.is_finite() {
        amount.max(0.0)
    } else {
        0.0
    };
    if amount >= 1.0 {
        format!("${amount:.2}")
    } else {
        format!("${amount:.4}")
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct CostSummary {
    pub own: f64,
    pub sub_agents: f64,
    pub total: f64,
    pub tokens: u64,
    pub by_persona: Vec<(String, f64)>,
}

impl CostSummary {
    pub fn of(usage: &SessionUsage) -> Self {
        let own = usage.own.cost_usd.max(0.0);
        let total = usage.subtree.cost_usd.max(own);
        let tokens = usage.subtree.tokens.input_tokens
            + usage.subtree.tokens.output_tokens
            + usage.subtree.tokens.reasoning_tokens;
        let mut by_persona: Vec<(String, f64)> = usage
            .by_persona
            .iter()
            .filter_map(|entry| safe_name(&entry.persona).map(|name| (name, entry.cost_usd)))
            .collect();
        by_persona.sort_by(|left, right| right.1.total_cmp(&left.1));
        Self {
            own,
            sub_agents: total - own,
            total,
            tokens,
            by_persona,
        }
    }

    pub fn has_sub_agents(&self) -> bool {
        self.sub_agents > 0.0 || self.by_persona.len() > 1
    }

    pub fn persona_rows(&self) -> impl Iterator<Item = &(String, f64)> {
        self.by_persona.iter().take(PERSONA_ROWS)
    }

    pub fn detail_lines(&self) -> Vec<String> {
        let header = [
            format!("This session      {}", usd(self.own)),
            format!("Sub-agents        {}", usd(self.sub_agents)),
            format!("Total             {}", usd(self.total)),
            format!("Tokens            {}", self.tokens),
        ];
        let personas = self
            .by_persona
            .iter()
            .map(|(name, cost)| format!("  {name:<16}{}", usd(*cost)));
        let by_persona = if self.by_persona.is_empty() {
            Vec::new()
        } else {
            std::iter::once(String::new())
                .chain(std::iter::once(String::from("By persona")))
                .chain(personas)
                .collect()
        };
        header.into_iter().chain(by_persona).collect()
    }
}
