use ellmgate_engine_api::sub_agent::SessionUsage;

use super::cost::{CostSummary, usd};

fn usage() -> SessionUsage {
    serde_json::from_value(serde_json::json!({
        "own": { "costUsd": 0.01, "tokens": { "inputTokens": 100, "outputTokens": 50,
            "reasoningTokens": 0, "cacheReadTokens": 0, "cacheWriteTokens": 0 } },
        "subtree": { "costUsd": 0.035, "tokens": { "inputTokens": 300, "outputTokens": 150,
            "reasoningTokens": 10, "cacheReadTokens": 0, "cacheWriteTokens": 0 } },
        "byPersona": [
            { "persona": "build", "costUsd": 0.01, "tokens": { "inputTokens": 100,
                "outputTokens": 50, "reasoningTokens": 0, "cacheReadTokens": 0, "cacheWriteTokens": 0 } },
            { "persona": "explore", "costUsd": 0.025, "tokens": { "inputTokens": 200,
                "outputTokens": 100, "reasoningTokens": 10, "cacheReadTokens": 0, "cacheWriteTokens": 0 } }
        ]
    }))
    .expect("usage")
}

#[test]
fn amounts_under_a_dollar_keep_four_places() {
    assert_eq!(usd(0.0123), "$0.0123");
    assert_eq!(usd(1.5), "$1.50");
    assert_eq!(usd(f64::NAN), "$0.0000");
    assert_eq!(usd(-3.0), "$0.0000");
}

#[test]
fn the_summary_splits_own_and_sub_agent_cost_and_sorts_personas() {
    let summary = CostSummary::of(&usage());
    assert_eq!(usd(summary.own), "$0.0100");
    assert_eq!(usd(summary.sub_agents), "$0.0250");
    assert_eq!(usd(summary.total), "$0.0350");
    assert_eq!(summary.tokens, 460);
    assert_eq!(summary.by_persona[0].0, "explore");
    assert!(summary.has_sub_agents());
    let lines = summary.detail_lines();
    assert!(
        lines.contains(&String::from("Total             $0.0350")),
        "{lines:?}"
    );
    assert!(
        lines
            .iter()
            .any(|line| line.contains("explore") && line.contains("$0.0250"))
    );
}
