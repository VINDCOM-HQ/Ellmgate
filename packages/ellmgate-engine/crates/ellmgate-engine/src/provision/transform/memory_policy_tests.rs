use ellmgate_engine_config::MemoryPolicySettings;
use serde_json::json;

use super::*;

fn policy(halls: Vec<String>, digest_tokens: u32) -> MemoryPolicySettings {
    MemoryPolicySettings {
        enabled: true,
        retention_days: 30,
        max_facts_per_workspace: 500,
        disallowed_halls: halls,
        digest_tokens,
    }
}

#[test]
fn an_absent_policy_emits_nothing() {
    assert_eq!(transform_memory_policy(None), None);
}

#[test]
fn a_full_policy_is_carried_through() {
    let full = policy(vec!["personal".into(), "secrets".into()], 300);
    assert_eq!(
        transform_memory_policy(Some(&full)),
        Some(json!({
            "enabled": true,
            "retentionDays": 30,
            "maxFactsPerWorkspace": 500,
            "disallowedHalls": ["personal", "secrets"],
            "digestTokens": 300
        }))
    );
}

#[test]
fn an_out_of_range_policy_turns_memory_off() {
    for invalid in [
        policy(Vec::new(), 2001),
        policy(vec![String::new()], 200),
        policy(vec!["h".repeat(65)], 200),
        policy(vec![String::from("h"); 65], 200),
    ] {
        assert_eq!(
            transform_memory_policy(Some(&invalid)),
            Some(json!({ "enabled": false }))
        );
    }
}
