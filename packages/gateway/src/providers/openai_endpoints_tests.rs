use super::*;
use crate::providers::common::EgressPolicy;

fn host_of(root: &str) -> String {
    url::Url::parse(root)
        .expect("root parses")
        .host_str()
        .expect("root has a host")
        .to_string()
}

fn hosted() -> impl Iterator<Item = (&'static str, OpenAiEndpoint, &'static str)> {
    OPENAI_FAMILY_ENDPOINTS
        .into_iter()
        .filter_map(|(id, endpoint)| endpoint.default_api_root.map(|root| (id, endpoint, root)))
}

#[test]
fn every_vendor_default_root_is_reachable_under_its_own_suffixes() {
    for (id, endpoint, root) in hosted() {
        let policy = EgressPolicy::new(endpoint.vendor_suffixes, &[], false);
        assert!(
            policy.host_allowed_for_test(&host_of(root)),
            "{id}: {root} must be permitted by its own egress suffixes"
        );
        assert!(root.starts_with("https://"), "{id}: {root}");
    }
}

#[test]
fn no_vendor_can_reach_another_vendors_default_host() {
    for (id, endpoint, _) in hosted() {
        let policy = EgressPolicy::new(endpoint.vendor_suffixes, &[], false);
        for (other_id, _, other_root) in hosted() {
            if other_id == id {
                continue;
            }
            assert!(
                !policy.host_allowed_for_test(&host_of(other_root)),
                "{id} credentials must never reach {other_id} at {other_root}"
            );
        }
    }
}

#[test]
fn operator_hosted_ids_have_no_default_and_no_vendor_suffixes() {
    for id in ["openai-compatible", "ollama"] {
        let (_, endpoint) = OPENAI_FAMILY_ENDPOINTS
            .into_iter()
            .find(|(candidate, _)| *candidate == id)
            .expect("registered");
        assert_eq!(endpoint.default_api_root, None, "{id}");
        assert!(endpoint.vendor_suffixes.is_empty(), "{id}");
        assert_eq!(api_root(None, &endpoint), None, "{id} must fail closed");
        assert_eq!(
            api_root(Some("  "), &endpoint),
            None,
            "{id} must fail closed"
        );
    }
}

#[test]
fn vendor_ids_are_unique() {
    let mut ids: Vec<&str> = OPENAI_FAMILY_ENDPOINTS.iter().map(|(id, _)| *id).collect();
    ids.sort_unstable();
    let before = ids.len();
    ids.dedup();
    assert_eq!(before, ids.len());
}

#[test]
fn vendor_roots_follow_the_documented_openai_sdk_base_urls() {
    for (id, expected) in [
        ("openai", "https://api.openai.com/v1"),
        ("groq", "https://api.groq.com/openai/v1"),
        ("deepinfra", "https://api.deepinfra.com/v1/openai"),
        ("perplexity", "https://api.perplexity.ai"),
        ("openrouter", "https://openrouter.ai/api/v1"),
        ("fireworks-ai", "https://api.fireworks.ai/inference/v1"),
    ] {
        let (_, endpoint) = OPENAI_FAMILY_ENDPOINTS
            .into_iter()
            .find(|(candidate, _)| *candidate == id)
            .expect("registered");
        assert_eq!(api_root(None, &endpoint).as_deref(), Some(expected), "{id}");
    }
}

#[test]
fn an_operator_base_url_overrides_the_vendor_default() {
    assert_eq!(
        api_root(Some("https://llm.example.com/v1/"), &OPENAI).as_deref(),
        Some("https://llm.example.com/v1")
    );
}

#[test]
fn a_host_only_operator_base_url_gains_the_v1_root() {
    for (raw, expected) in [
        (
            "http://ollama.internal:11434",
            "http://ollama.internal:11434/v1",
        ),
        (
            "http://ollama.internal:11434/",
            "http://ollama.internal:11434/v1",
        ),
        (
            "http://ollama.internal:11434/v1",
            "http://ollama.internal:11434/v1",
        ),
        (
            "https://api.deepinfra.com/v1/openai",
            "https://api.deepinfra.com/v1/openai",
        ),
        ("https://example.com/v1beta", "https://example.com/v1beta"),
    ] {
        let endpoint = OpenAiEndpoint::operator_hosted();
        assert_eq!(
            api_root(Some(raw), &endpoint).as_deref(),
            Some(expected),
            "{raw}"
        );
    }
}
