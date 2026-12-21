use std::path::Path;

use ellmgate_safe_remove::ScratchDir;
use serde_json::{Value, json};

use super::{CONFIG_FILE, ConfigBinding, write_all};

fn binding() -> ConfigBinding {
    ConfigBinding {
        deployment_id: String::from("tenant-1"),
        enrollment_id: None,
    }
}

fn write_sample(dir: &Path) -> Result<(), String> {
    let data = crate::provision::test_support::sample_bootstrap();
    let typed = crate::provision::test_support::typed(&data["config"]);
    write_all(dir, &data, &typed, &binding(), None)
}

fn written_config(dir: &Path) -> Value {
    serde_json::from_str(&std::fs::read_to_string(dir.join(CONFIG_FILE)).expect("config"))
        .expect("json")
}

#[test]
fn the_contract_refuses_a_managed_plugins_block() {
    let mut data = crate::provision::test_support::sample_bootstrap();
    data["config"]["managedPlugins"] =
        json!([{ "type": "file", "name": "audit-logger", "content": "x" }]);
    let issues = ellmgate_engine_config::validate_bootstrap_body(&data).expect_err("refused");
    assert!(
        issues
            .iter()
            .any(|issue| issue.code == ellmgate_engine_config::IssueCode::InvalidShape),
        "{issues:?}"
    );
}

#[test]
fn a_config_writes_no_plugins() {
    let managed = ScratchDir::new("provision-no-plugins").expect("managed");
    write_sample(managed.path()).expect("written");
    assert!(!managed.path().join("plugins").exists());
    assert!(written_config(managed.path()).get("plugin").is_none());
}
