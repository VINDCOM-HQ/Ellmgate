use ellmgate_engine_config::security_section::{ShadowAiDiscovery, ShadowAiSources};
use serde_json::json;

#[test]
fn a_setting_from_an_older_console_keeps_the_default_sources() {
    let parsed: Result<ShadowAiDiscovery, _> =
        serde_json::from_value(json!({ "enabled": true, "scanIntervalMinutes": 30 }));
    let Ok(parsed) = parsed else {
        panic!("the older shape must still parse");
    };
    assert_eq!(parsed.sources, ShadowAiSources::default());
    assert!(parsed.sdk_package_paths.is_empty());
}

#[test]
fn the_privacy_heavier_sources_default_off() {
    let sources = ShadowAiSources::default();
    assert!(!sources.browser_extensions);
    assert!(!sources.sdk_packages);
    assert!(sources.installed_apps && sources.cli_tools && sources.model_files);
}

#[test]
fn an_unknown_source_is_refused() {
    let parsed: Result<ShadowAiDiscovery, _> = serde_json::from_value(json!({
        "enabled": true,
        "scanIntervalMinutes": 30,
        "sources": {
            "installedApps": true, "cliTools": true, "localModelServers": true,
            "ideExtensions": true, "browserExtensions": false, "modelFiles": true,
            "sdkPackages": false, "processMemory": true
        }
    }));
    assert!(parsed.is_err());
}

#[test]
fn the_agent_and_mcp_sources_stay_off_when_a_console_leaves_them_out() {
    let parsed: Result<ShadowAiDiscovery, _> = serde_json::from_value(json!({
        "enabled": true,
        "scanIntervalMinutes": 30,
        "sources": {
            "installedApps": true, "cliTools": true, "localModelServers": true,
            "ideExtensions": true, "browserExtensions": false, "modelFiles": true,
            "sdkPackages": false
        }
    }));
    let Ok(parsed) = parsed else {
        panic!("a console that leaves the newer sources out must still be read");
    };
    assert!(!parsed.sources.ai_agents);
    assert!(!parsed.sources.mcp_servers);
    assert!(!parsed.sources.agent_plugins);
    assert!(!parsed.sources.api_keys);
}

#[test]
fn a_console_switches_the_agent_and_mcp_sources_on_explicitly() {
    let parsed: Result<ShadowAiDiscovery, _> = serde_json::from_value(json!({
        "enabled": true,
        "scanIntervalMinutes": 30,
        "sources": {
            "installedApps": true, "cliTools": true, "localModelServers": true,
            "ideExtensions": true, "browserExtensions": false, "modelFiles": true,
            "sdkPackages": false, "aiAgents": true, "mcpServers": false,
            "agentPlugins": true, "apiKeys": false
        }
    }));
    let Ok(parsed) = parsed else {
        panic!("the newer sources must parse");
    };
    assert!(parsed.sources.ai_agents);
    assert!(!parsed.sources.mcp_servers);
    assert!(parsed.sources.agent_plugins);
    assert!(!parsed.sources.api_keys);
}

#[test]
fn the_schema_lists_the_newer_sources_as_optional() {
    let schema = ellmgate_engine_config::managed_config_schema();
    let sources =
        &schema["$defs"]["Security"]["properties"]["shadowAiDiscovery"]["properties"]["sources"];
    assert_eq!(sources["properties"]["aiAgents"]["type"], "boolean");
    assert_eq!(sources["properties"]["mcpServers"]["type"], "boolean");
    assert_eq!(sources["properties"]["agentPlugins"]["type"], "boolean");
    assert_eq!(sources["properties"]["apiKeys"]["type"], "boolean");
    let required = sources["required"].as_array().cloned().unwrap_or_default();
    assert!(!required.iter().any(|key| {
        key == "aiAgents" || key == "mcpServers" || key == "agentPlugins" || key == "apiKeys"
    }));
    assert!(required.iter().any(|key| key == "sdkPackages"));
}

#[test]
fn posture_switches_and_work_domains_parse_and_default_off() {
    let parsed: Result<ShadowAiDiscovery, _> = serde_json::from_value(json!({
        "enabled": true,
        "scanIntervalMinutes": 30,
        "sources": {
            "installedApps": true, "cliTools": true, "localModelServers": true,
            "ideExtensions": true, "browserExtensions": false, "modelFiles": true,
            "sdkPackages": false, "agentPosture": true, "accountType": false
        },
        "workEmailDomains": ["example.com"]
    }));
    let Ok(parsed) = parsed else {
        panic!("the posture switches and work domains must parse");
    };
    assert!(parsed.sources.agent_posture);
    assert!(!parsed.sources.account_type);
    assert_eq!(parsed.work_email_domains, vec![String::from("example.com")]);
    let defaults = ShadowAiSources::default();
    assert!(!defaults.agent_posture && !defaults.account_type);
}

#[test]
fn empty_work_domains_are_left_out_when_serialised() {
    let parsed: Result<ShadowAiDiscovery, _> =
        serde_json::from_value(json!({ "enabled": true, "scanIntervalMinutes": 30 }));
    let Ok(parsed) = parsed else {
        panic!("the older shape must still parse");
    };
    let wire = serde_json::to_value(&parsed).unwrap_or_default();
    assert_eq!(wire.get("workEmailDomains"), None);
    assert_eq!(wire["sources"].get("agentPosture"), None);
}

#[test]
fn the_schema_lists_the_posture_switches_and_work_domains_as_optional() {
    let schema = ellmgate_engine_config::managed_config_schema();
    let discovery = &schema["$defs"]["Security"]["properties"]["shadowAiDiscovery"];
    let sources = &discovery["properties"]["sources"];
    assert_eq!(sources["properties"]["agentPosture"]["type"], "boolean");
    assert_eq!(sources["properties"]["accountType"]["type"], "boolean");
    assert_eq!(discovery["properties"]["workEmailDomains"]["type"], "array");
    assert_eq!(discovery["properties"]["workEmailDomains"]["maxItems"], 32);
    assert_eq!(
        discovery["properties"]["workEmailDomains"]["items"]["maxLength"],
        253
    );
    let required = sources["required"].as_array().cloned().unwrap_or_default();
    assert!(
        !required
            .iter()
            .any(|key| key == "agentPosture" || key == "accountType")
    );
}
