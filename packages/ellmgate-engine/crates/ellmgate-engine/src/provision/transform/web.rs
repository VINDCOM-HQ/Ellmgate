use ellmgate_engine_config::{CategoryPackRef, ThreatFeedPackRef, WebSearchSettings};
use serde_json::{Map, Value, json};

fn web_categories(web_search: &WebSearchSettings) -> Value {
    json!(ellmgate_web_category_pack::normalise_category_ids(
        &web_search.blocked_categories
    ))
}

fn web_pack_sha(sha: &str) -> Option<String> {
    Some(sha.trim().to_ascii_lowercase())
        .filter(|sha| crate::web_category_packs::is_sha256_hex(sha))
}

fn bounded(text: &str) -> String {
    text.chars().take(64).collect()
}

fn web_category_pack(pack: Option<&CategoryPackRef>) -> Value {
    let Some((pack, sha256)) = pack.and_then(|pack| Some((pack, web_pack_sha(&pack.sha256)?)))
    else {
        return Value::Null;
    };
    json!({ "version": bounded(&pack.version), "sha256": sha256 })
}

fn web_threat_feed_pack(pack: Option<&ThreatFeedPackRef>) -> Value {
    let Some((pack, sha256)) = pack.and_then(|pack| Some((pack, web_pack_sha(&pack.sha256)?)))
    else {
        return Value::Null;
    };
    json!({
        "sha256": sha256,
        "entryCount": pack.entry_count,
        "updatedAt": bounded(&pack.updated_at),
    })
}

pub(in crate::provision) fn transform_web_search(
    web_search: Option<&WebSearchSettings>,
    out: &mut Map<String, Value>,
) {
    let Some(web_search) = web_search else {
        return;
    };
    out.insert(
        "webSearch".into(),
        json!({
            "mode": web_search.mode.as_str(),
            "blockedDomains": web_search.blocked_domains,
            "allowedDomains": web_search.allowed_domains,
            "enabled": web_search.enabled,
            "enforcement": web_search.enforcement.as_str(),
            "recordSearchTerms": web_search.record_search_terms,
            "allowLocalServices": web_search.allow_local_services,
            "blockedCategories": web_categories(web_search),
            "categoryPack": web_category_pack(web_search.category_pack.as_ref()),
            "threatFeedPack": web_threat_feed_pack(web_search.threat_feed_pack.as_ref()),
        }),
    );
}

pub(in crate::provision) fn web_pack_policy(
    web_search: Option<&WebSearchSettings>,
) -> Option<Value> {
    let web_search = web_search?;
    Some(json!({
        "enabled": web_search.enabled,
        "blockedCategories": web_categories(web_search),
        "categoryPack": web_category_pack(web_search.category_pack.as_ref()),
        "threatFeedPack": web_threat_feed_pack(web_search.threat_feed_pack.as_ref()),
    }))
}

#[cfg(test)]
#[path = "web_tests.rs"]
mod tests;
