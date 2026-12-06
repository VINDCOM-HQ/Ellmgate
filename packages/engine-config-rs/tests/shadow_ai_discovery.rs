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
