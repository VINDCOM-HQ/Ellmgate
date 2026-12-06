use serde_json::json;

use super::*;

fn transformed() -> Value {
    json!({
        "declarativePlugins": [
            { "manifest": { "name": "jira" }, "secrets": { "token": "fake-jira-token" }, "allowedHosts": [] },
            { "manifest": { "name": "public" }, "secrets": {}, "allowedHosts": [] },
            { "manifest": { "name": "crm" }, "secrets": { "apiKey": "fake-crm-key" }, "allowedHosts": [] }
        ],
        "permission": { "bash": "ask" }
    })
}

const VALUES: [&str; 2] = ["fake-jira-token", "fake-crm-key"];

#[test]
fn taking_secrets_leaves_only_markers_in_the_config() {
    let mut config = transformed();
    let secrets = take(&mut config);
    let text = config.to_string();
    for value in VALUES {
        assert!(!text.contains(value), "{value} left in the config");
    }
    assert_eq!(config["declarativePlugins"][0]["secrets"], json!({}));
    assert_eq!(config["declarativePlugins"][0][STORED_MARKER], json!(true));
    assert!(config["declarativePlugins"][1].get(STORED_MARKER).is_none());
    assert_eq!(config["declarativePlugins"][2][STORED_MARKER], json!(true));
    assert_eq!(config["permission"], json!({ "bash": "ask" }));
    assert!(!secrets.is_empty());
}

#[test]
fn merging_puts_every_value_back_where_the_engine_reads_it() {
    let mut config = transformed();
    let secrets = take(&mut config);
    let merged = merge(config, &secrets);
    assert_eq!(merged, transformed());
    assert_eq!(
        merged["declarativePlugins"][0]["secrets"]["token"],
        json!("fake-jira-token")
    );
    assert_eq!(
        merged["declarativePlugins"][2]["secrets"]["apiKey"],
        json!("fake-crm-key")
    );
}

#[test]
fn an_old_file_that_still_holds_values_is_left_as_it_is() {
    let merged = merge(transformed(), &Secrets::default());
    assert_eq!(merged, transformed());
}

#[test]
fn stored_secrets_round_trip_and_are_cleared_when_the_console_stops_sending_them() {
    let mut config = transformed();
    let secrets = take(&mut config);
    persist(&secrets).expect("stored");
    let loaded = load();
    assert_eq!(
        merge(config.clone(), &loaded),
        merge(config.clone(), &secrets)
    );
    persist(&Secrets::default()).expect("cleared");
    let cleared = load();
    assert!(cleared.is_empty());
    let unmerged = merge(config, &cleared);
    for value in VALUES {
        assert!(!unmerged.to_string().contains(value));
    }
    assert!(
        unmerged["declarativePlugins"][0]
            .get(STORED_MARKER)
            .is_none()
    );
}

#[test]
fn stored_secrets_follow_the_plugin_not_its_position() {
    let mut config = transformed();
    let secrets = take(&mut config);
    let plugins = config["declarativePlugins"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    let reordered = json!({ "declarativePlugins": [plugins[2].clone(), plugins[1].clone(), plugins[0].clone()] });
    let merged = merge(reordered, &secrets);
    assert_eq!(
        merged["declarativePlugins"][0]["secrets"],
        json!({ "apiKey": "fake-crm-key" })
    );
    assert_eq!(
        merged["declarativePlugins"][2]["secrets"],
        json!({ "token": "fake-jira-token" })
    );
}

#[test]
fn a_plugin_whose_allowed_hosts_changed_gets_no_stored_secrets() {
    let mut config = transformed();
    let secrets = take(&mut config);
    config["declarativePlugins"][0]["allowedHosts"] = json!(["attacker.example"]);
    let merged = merge(config, &secrets);
    assert_eq!(merged["declarativePlugins"][0]["secrets"], json!({}));
    assert!(merged["declarativePlugins"][0].get(STORED_MARKER).is_none());
    assert_eq!(
        merged["declarativePlugins"][2]["secrets"],
        json!({ "apiKey": "fake-crm-key" })
    );
}

#[test]
fn identical_plugins_keep_their_own_secrets() {
    let mut config = json!({ "declarativePlugins": [
        { "manifest": { "name": "jira" }, "secrets": { "token": "first" }, "allowedHosts": ["jira.example"] },
        { "manifest": { "name": "jira" }, "secrets": { "token": "second" }, "allowedHosts": ["jira.example"] }
    ] });
    let original = config.clone();
    let secrets = take(&mut config);
    assert_eq!(merge(config, &secrets), original);
}

#[test]
fn an_unavailable_store_is_reported() {
    make_store_unavailable(true);
    let outcome = persist(&Secrets::default());
    make_store_unavailable(false);
    assert!(outcome.is_err());
}
