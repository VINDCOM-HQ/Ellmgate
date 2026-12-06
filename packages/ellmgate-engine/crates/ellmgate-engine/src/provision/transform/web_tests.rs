use super::*;
use crate::provision::test_support::{transform_value, typed};

const SHA: &str = "8C2DF78F9BE137D2E9477B519AC0F54C604CECE033E21BB984942C13DDC96C4D";

fn web_search(overrides: Value) -> Value {
    crate::config::merge_deep(
        json!({
            "mode": "blocklist",
            "blockedDomains": [],
            "allowedDomains": [],
            "blockedCategories": [],
            "categoryPack": null,
            "threatFeedPack": null,
            "enabled": true,
            "enforcement": "enforce",
            "recordSearchTerms": false,
            "allowLocalServices": true
        }),
        overrides,
    )
}

fn with_web_search(overrides: Value) -> Value {
    json!({ "config": { "webSearch": web_search(overrides) } })
}

#[test]
fn the_web_access_policy_reaches_the_engine_config() {
    let config = transform_value(&with_web_search(json!({
        "mode": "allowlist",
        "allowedDomains": ["docs.rs"],
        "blockedDomains": ["facebook.com"],
        "enforcement": "observe",
        "recordSearchTerms": true,
        "allowLocalServices": false
    })));
    let web = &config["webSearch"];
    assert_eq!(web["mode"], json!("allowlist"));
    assert_eq!(web["allowedDomains"], json!(["docs.rs"]));
    assert_eq!(web["blockedDomains"], json!(["facebook.com"]));
    assert_eq!(web["enforcement"], json!("observe"));
    assert_eq!(web["recordSearchTerms"], json!(true));
    assert_eq!(web["allowLocalServices"], json!(false));
}

#[test]
fn category_policy_fields_are_carried_and_normalised() {
    let data = with_web_search(json!({
        "blockedDomains": ["custom.example"],
        "blockedCategories": ["Piracy", "Adult", "extremism", "torrents", "news"],
        "categoryPack": { "version": "2026.09.28-1", "sha256": SHA },
        "threatFeedPack": { "sha256": SHA, "entryCount": 1200, "updatedAt": "2026-09-28T01:00:00Z" }
    }));
    let config = transform_value(&data);
    let web = &config["webSearch"];
    assert_eq!(
        web["blockedCategories"],
        json!(["adult", "piracy", "extremism"])
    );
    assert_eq!(
        web["categoryPack"],
        json!({ "version": "2026.09.28-1", "sha256": SHA.to_ascii_lowercase() })
    );
    assert_eq!(
        web["threatFeedPack"],
        json!({ "sha256": SHA.to_ascii_lowercase(), "entryCount": 1200, "updatedAt": "2026-09-28T01:00:00Z" })
    );
    let settings = typed(&data["config"]).web_search;
    assert_eq!(
        web_pack_policy(settings.as_ref()).map(|policy| policy["blockedCategories"].clone()),
        Some(json!(["adult", "piracy", "extremism"]))
    );
}

#[test]
fn a_pack_with_a_malformed_digest_is_not_carried() {
    let config = transform_value(&with_web_search(json!({
        "categoryPack": { "version": "1", "sha256": "../../outside" },
        "threatFeedPack": { "sha256": "12", "entryCount": 1, "updatedAt": "2026-09-28T01:00:00Z" }
    })));
    assert_eq!(config["webSearch"]["categoryPack"], Value::Null);
    assert_eq!(config["webSearch"]["threatFeedPack"], Value::Null);
}

#[test]
fn no_web_access_policy_writes_nothing() {
    let config = transform_value(&json!({ "config": {} }));
    assert!(config.get("webSearch").is_none());
    assert_eq!(web_pack_policy(None), None);
}
