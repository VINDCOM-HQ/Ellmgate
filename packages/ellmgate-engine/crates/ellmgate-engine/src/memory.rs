use std::cmp::Ordering;

use serde_json::{Map, Value, json};
use sha1::{Digest, Sha1};

use crate::storage::Storage;

mod prompt;
mod write;

pub(crate) use prompt::{Fenced, fenced_block, single_line, system_prompt_block};
pub(crate) use write::{
    MAX_DIGEST_TOKENS, MAX_HALL_CHARS, MemoryPolicy, NewFact, WriteRejection, normalize_hall,
    remember,
};

const SUGGESTED_HALLS: [&str; 8] = [
    "preferences",
    "team",
    "decisions",
    "blockers",
    "tech_stack",
    "conventions",
    "glossary",
    "tasks",
];

fn suggested_halls() -> Value {
    Value::Array(
        SUGGESTED_HALLS
            .iter()
            .map(|hall| Value::String((*hall).to_string()))
            .collect(),
    )
}

pub(crate) fn is_enabled(config: &Value) -> bool {
    if let Some(enabled) = config
        .get("memoryPolicy")
        .and_then(|policy| policy.get("enabled"))
        .and_then(Value::as_bool)
    {
        return enabled;
    }
    config
        .get("experimental")
        .and_then(|experimental| experimental.get("memory"))
        .and_then(Value::as_bool)
        .unwrap_or(false)
}

pub(crate) fn workspace_key(directory: &str) -> String {
    key_for_worktree(&crate::project::worktree(directory))
}

pub(crate) async fn workspace_key_off_runtime(directory: &str) -> String {
    key_for_worktree(&crate::project::worktree_off_runtime(directory).await)
}

fn key_for_worktree(worktree: &str) -> String {
    let normalised = match std::path::absolute(worktree) {
        Ok(path) => path.to_string_lossy().replace('\\', "/"),
        Err(_) => worktree.replace('\\', "/"),
    };
    let mut hasher = Sha1::new();
    hasher.update(normalised.as_bytes());
    hex::encode(hasher.finalize())[..16].to_string()
}

fn string_field(fact: &Value, key: &str) -> Value {
    Value::String(
        fact.get(key)
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
    )
}

fn number_field(fact: &Value, key: &str) -> Value {
    json!(fact.get(key).and_then(Value::as_u64).unwrap_or(0))
}

fn optional_field(fact: &Value, key: &str) -> Option<Value> {
    fact.get(key).filter(|value| !value.is_null()).cloned()
}

pub(crate) fn strip_fact(fact: &Value) -> Value {
    let mut map = Map::new();
    map.insert(String::from("id"), string_field(fact, "id"));
    map.insert(String::from("workspace"), string_field(fact, "workspace"));
    map.insert(String::from("hall"), string_field(fact, "hall"));
    map.insert(String::from("text"), string_field(fact, "text"));
    if let Some(value) = optional_field(fact, "sourceSessionId") {
        map.insert(String::from("sourceSessionId"), value);
    }
    if let Some(value) = optional_field(fact, "sourceMessageId") {
        map.insert(String::from("sourceMessageId"), value);
    }
    map.insert(String::from("createdAt"), number_field(fact, "createdAt"));
    map.insert(String::from("updatedAt"), number_field(fact, "updatedAt"));
    if let Some(value) = optional_field(fact, "ttlAt") {
        map.insert(String::from("ttlAt"), value);
    }
    Value::Object(map)
}

fn stored_facts(storage: &Storage, workspace: &str) -> Vec<Value> {
    crate::session::repository(storage, "read_memory_fact")
        .and_then(|repository| repository.memory_facts(workspace).ok())
        .unwrap_or_default()
}

fn prune_expired(storage: &Storage, workspace: &str) {
    let now = crate::clock::now_ms();
    let Some(repository) = crate::session::repository(storage, "delete_memory_fact") else {
        return;
    };
    for fact in repository.memory_facts(workspace).unwrap_or_default() {
        if let Some(ttl) = fact.get("ttlAt").and_then(Value::as_u64)
            && ttl < now
            && let Some(id) = fact.get("id").and_then(Value::as_str)
        {
            let _ = repository.remove_memory_fact(workspace, id);
        }
    }
}

fn list_facts(storage: &Storage, workspace: &str, hall: Option<&str>) -> Vec<Value> {
    prune_expired(storage, workspace);
    let target = hall.map(str::to_lowercase);
    let mut facts: Vec<Value> = Vec::new();
    for fact in stored_facts(storage, workspace) {
        if let Some(target) = &target
            && fact.get("hall").and_then(Value::as_str) != Some(target.as_str())
        {
            continue;
        }
        facts.push(fact);
    }
    facts.sort_by(|left, right| {
        let left_updated = left.get("updatedAt").and_then(Value::as_u64).unwrap_or(0);
        let right_updated = right.get("updatedAt").and_then(Value::as_u64).unwrap_or(0);
        right_updated.cmp(&left_updated)
    });
    facts
}

pub(crate) fn tokenize(text: &str) -> Vec<String> {
    text.to_lowercase()
        .split(|character: char| !character.is_alphanumeric())
        .filter(|token| !token.is_empty())
        .map(str::to_string)
        .collect()
}

pub(crate) fn query_terms(query: &str) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    tokenize(query)
        .into_iter()
        .take(20)
        .filter(|term| seen.insert(term.clone()))
        .collect()
}

pub(crate) fn bm25_scores(query: &[String], docs: &[Vec<String>]) -> Vec<f64> {
    const K1: f64 = 1.2;
    const B: f64 = 0.75;
    let count = docs.len();
    if count == 0 {
        return Vec::new();
    }
    let total_len: usize = docs.iter().map(Vec::len).sum();
    let avgdl = (total_len as f64 / count as f64).max(1.0);
    let mut scores = vec![0.0f64; count];
    for term in query {
        let term = term.as_str();
        let document_frequency = docs
            .iter()
            .filter(|doc| doc.iter().any(|token| token.as_str() == term))
            .count();
        if document_frequency == 0 {
            continue;
        }
        let idf = (((count as f64 - document_frequency as f64 + 0.5)
            / (document_frequency as f64 + 0.5))
            + 1.0)
            .ln();
        for (index, doc) in docs.iter().enumerate() {
            let term_frequency = doc.iter().filter(|token| token.as_str() == term).count() as f64;
            if term_frequency == 0.0 {
                continue;
            }
            let doc_len = doc.len() as f64;
            let denominator = term_frequency + K1 * (1.0 - B + B * (doc_len / avgdl));
            scores[index] += idf * (term_frequency * (K1 + 1.0)) / denominator;
        }
    }
    scores
}

fn hall_of(fact: &Value) -> String {
    normalize_hall(fact.get("hall").and_then(Value::as_str).unwrap_or(""))
}

fn is_excluded(fact: &Value, excluded: &[String]) -> bool {
    !excluded.is_empty() && excluded.contains(&hall_of(fact))
}

pub(crate) fn excluded_halls(config: &Value) -> Option<Vec<String>> {
    MemoryPolicy::from_config(config)
        .ok()
        .map(|policy| policy.disallowed_halls().to_vec())
}

pub(crate) fn recall(
    storage: &Storage,
    workspace: &str,
    query: &str,
    halls: Option<&[String]>,
    k: Option<i64>,
    excluded: &[String],
) -> Vec<(Value, f64)> {
    let limit = k.unwrap_or(10).clamp(1, 50) as usize;
    prune_expired(storage, workspace);

    let hall_filter: Option<Vec<String>> =
        halls.map(|entries| entries.iter().map(|hall| hall.to_lowercase()).collect());

    let mut facts: Vec<Value> = Vec::new();
    for fact in stored_facts(storage, workspace) {
        if is_excluded(&fact, excluded) {
            continue;
        }
        if let Some(filter) = &hall_filter
            && !filter.is_empty()
        {
            let hall = fact.get("hall").and_then(Value::as_str).unwrap_or("");
            if !filter.iter().any(|candidate| candidate.as_str() == hall) {
                continue;
            }
        }
        facts.push(fact);
    }

    let terms = query_terms(query);
    if terms.is_empty() {
        return Vec::new();
    }

    let docs: Vec<Vec<String>> = facts
        .iter()
        .map(|fact| tokenize(fact.get("text").and_then(Value::as_str).unwrap_or("")))
        .collect();
    let scores = bm25_scores(&terms, &docs);

    let mut ranked: Vec<(Value, f64)> = facts
        .into_iter()
        .zip(scores)
        .filter(|(_, score)| *score > 0.0)
        .map(|(fact, score)| (fact, -score))
        .collect();

    ranked.sort_by(|left, right| {
        left.1
            .partial_cmp(&right.1)
            .unwrap_or(Ordering::Equal)
            .then_with(|| {
                let left_updated = left.0.get("updatedAt").and_then(Value::as_u64).unwrap_or(0);
                let right_updated = right
                    .0
                    .get("updatedAt")
                    .and_then(Value::as_u64)
                    .unwrap_or(0);
                right_updated.cmp(&left_updated)
            })
    });
    ranked.truncate(limit);
    ranked
}

pub(crate) fn digest(
    storage: &Storage,
    workspace: &str,
    max_tokens: i64,
    excluded: &[String],
) -> Vec<Value> {
    let facts: Vec<Value> = list_facts(storage, workspace, None)
        .into_iter()
        .filter(|fact| !is_excluded(fact, excluded))
        .collect();
    if facts.is_empty() {
        return Vec::new();
    }
    let mut by_hall: std::collections::HashMap<String, Vec<Value>> =
        std::collections::HashMap::new();
    for fact in facts {
        let hall = fact
            .get("hall")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let entry = by_hall.entry(hall).or_default();
        if entry.len() < 4 {
            entry.push(fact);
        }
    }
    let mut halls: Vec<&String> = by_hall.keys().collect();
    halls.sort();

    let mut interleaved: Vec<&Value> = Vec::new();
    for index in 0..4 {
        for hall in &halls {
            if let Some(entries) = by_hall.get(*hall)
                && let Some(fact) = entries.get(index)
            {
                interleaved.push(fact);
            }
        }
    }

    let mut result: Vec<Value> = Vec::new();
    let mut budget = max_tokens;
    for fact in interleaved {
        let text = fact.get("text").and_then(Value::as_str).unwrap_or("");
        let hall = fact.get("hall").and_then(Value::as_str).unwrap_or("");
        let cost = (text.chars().count() + hall.chars().count() + 4).div_ceil(4) as i64;
        if cost > budget {
            continue;
        }
        budget -= cost;
        result.push(json!({ "hall": hall, "text": text }));
        if budget <= 0 {
            break;
        }
    }
    result
}

pub(crate) use crate::ids::is_fact_id;

pub(crate) fn loggable_hall(hall: &str) -> &str {
    if SUGGESTED_HALLS.contains(&hall) {
        hall
    } else {
        "custom"
    }
}

fn visible_facts(
    storage: &Storage,
    workspace: &str,
    hall: Option<&str>,
    excluded: &[String],
) -> Vec<Value> {
    list_facts(storage, workspace, hall)
        .into_iter()
        .filter(|fact| !is_excluded(fact, excluded))
        .collect()
}

pub(crate) fn forget(storage: &Storage, workspace: &str, id: &str) -> bool {
    if !is_fact_id(id) {
        return false;
    }
    crate::session::repository(storage, "delete_memory_fact")
        .and_then(|repository| repository.remove_memory_fact(workspace, id).ok())
        .unwrap_or(false)
}

#[path = "memory/routes.rs"]
mod routes;

pub(crate) use routes::{
    forget_memory, get_memory_digest, get_memory_status, list_memories, recall_memories,
};

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_storage(name: &str) -> Storage {
        let mut root = std::env::temp_dir();
        root.push(format!("ellmgate-engine-memory-test-{name}"));
        let _ = std::fs::remove_dir_all(&root);
        Storage::at(root)
    }

    fn save(
        storage: &Storage,
        config: &Value,
        hall: &str,
        text: &str,
        source_session: Option<&str>,
    ) -> Result<Value, WriteRejection> {
        remember(
            storage,
            config,
            "ws1",
            &NewFact {
                hall,
                text,
                source_session,
                source_message: None,
            },
        )
    }

    #[test]
    fn is_enabled_prefers_policy_then_experimental() {
        assert!(is_enabled(&json!({ "memoryPolicy": { "enabled": true } })));
        assert!(!is_enabled(&json!({
            "memoryPolicy": { "enabled": false },
            "experimental": { "memory": true }
        })));
        assert!(is_enabled(&json!({ "experimental": { "memory": true } })));
        assert!(!is_enabled(&json!({})));
    }

    #[test]
    fn workspace_key_is_stable_sixteen_hex() {
        let key = workspace_key("");
        assert_eq!(key.len(), 16);
        assert!(key.chars().all(|character| character.is_ascii_hexdigit()));
        assert_eq!(workspace_key(""), key);
    }

    #[test]
    fn remember_list_forget_roundtrip() {
        let storage = temp_storage("roundtrip");
        let config = json!({ "experimental": { "memory": true } });
        let fact = save(
            &storage,
            &config,
            "Preferences",
            "user prefers tabs over spaces",
            Some("ses_1"),
        )
        .unwrap();
        let id = fact.get("id").and_then(Value::as_str).unwrap().to_string();
        assert_eq!(
            fact.get("hall").and_then(Value::as_str),
            Some("preferences")
        );

        let facts = list_facts(&storage, "ws1", None);
        assert_eq!(facts.len(), 1);
        let stripped = strip_fact(&facts[0]);
        assert_eq!(
            stripped.get("sourceSessionId").and_then(Value::as_str),
            Some("ses_1")
        );
        assert!(stripped.get("sourceMessageId").is_none());
        assert!(stripped.get("ttlAt").is_none());

        assert!(forget(&storage, "ws1", &id));
        assert!(!forget(&storage, "ws1", &id));
        assert!(list_facts(&storage, "ws1", None).is_empty());
    }

    #[test]
    fn recall_ranks_matches_and_excludes_others() {
        let storage = temp_storage("recall");
        let config = json!({ "experimental": { "memory": true } });
        save(
            &storage,
            &config,
            "decisions",
            "we chose drizzle orm for edge runtime support",
            None,
        )
        .unwrap();
        save(
            &storage,
            &config,
            "team",
            "sarah owns the billing service",
            None,
        )
        .unwrap();
        let results = recall(
            &storage,
            "ws1",
            "which orm did we choose",
            None,
            Some(10),
            &[],
        );
        assert_eq!(results.len(), 1);
        assert!(
            results[0]
                .0
                .get("text")
                .and_then(Value::as_str)
                .unwrap()
                .contains("drizzle")
        );
    }

    #[test]
    fn digest_respects_token_budget() {
        let storage = temp_storage("digest");
        let config = json!({ "experimental": { "memory": true } });
        for index in 0..6 {
            save(
                &storage,
                &config,
                "notes",
                &format!("fact number {index} with several extra words here"),
                None,
            )
            .unwrap();
        }
        let small = digest(&storage, "ws1", 10, &[]);
        let large = digest(&storage, "ws1", 1000, &[]);
        assert!(!large.is_empty());
        assert!(small.len() <= large.len());
    }

    #[test]
    fn disallowed_hall_and_hall_filter() {
        let storage = temp_storage("policy");
        let config = json!({
            "memoryPolicy": { "enabled": true, "disallowedHalls": ["secret"] }
        });
        assert!(save(&storage, &config, "secret", "blocked fact", None).is_err());
        save(&storage, &config, "team", "allowed fact", None).unwrap();
        assert_eq!(list_facts(&storage, "ws1", Some("team")).len(), 1);
        assert_eq!(list_facts(&storage, "ws1", Some("other")).len(), 0);
    }
}

#[cfg(test)]
#[path = "memory/read_tests.rs"]
mod read_tests;
