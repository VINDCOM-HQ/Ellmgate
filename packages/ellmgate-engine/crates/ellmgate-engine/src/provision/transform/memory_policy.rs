use ellmgate_engine_config::MemoryPolicySettings;
use serde_json::{Value, json};

use crate::memory::{MAX_DIGEST_TOKENS, MAX_HALL_CHARS};

const MAX_HALLS: usize = 64;

fn valid_hall(hall: &str) -> bool {
    !hall.trim().is_empty() && hall.chars().count() <= MAX_HALL_CHARS
}

fn sanitised(policy: &MemoryPolicySettings) -> Option<Value> {
    let halls_valid = policy.disallowed_halls.len() <= MAX_HALLS
        && policy.disallowed_halls.iter().all(|hall| valid_hall(hall));
    let digest_valid = u64::from(policy.digest_tokens) <= MAX_DIGEST_TOKENS;
    (halls_valid && digest_valid).then(|| {
        json!({
            "enabled": policy.enabled,
            "retentionDays": policy.retention_days,
            "maxFactsPerWorkspace": policy.max_facts_per_workspace,
            "disallowedHalls": policy.disallowed_halls,
            "digestTokens": policy.digest_tokens,
        })
    })
}

pub(in crate::provision) fn transform_memory_policy(
    policy: Option<&MemoryPolicySettings>,
) -> Option<Value> {
    let policy = policy?;
    Some(sanitised(policy).unwrap_or_else(|| json!({ "enabled": false })))
}

#[cfg(test)]
#[path = "memory_policy_tests.rs"]
mod tests;
