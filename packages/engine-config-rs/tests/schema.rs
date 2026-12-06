mod support;

use std::collections::BTreeSet;

use ellmgate_engine_config::schema::{REQUIRED_TOP_LEVEL, top_level_keys};
use ellmgate_engine_config::{
    RETIRED_KEYS, SCHEMA_FILE_NAME, managed_config_schema, managed_config_schema_text,
    validate_managed_config,
};
use serde_json::Value;

use support::{crate_dir, invalid_cases, json_schema, valid_config};

const WRITE_ENV: &str = "ELLMGATE_WRITE_CONFIG_SCHEMA";

#[test]
fn checked_in_schema_equals_generated() {
    let path = crate_dir().join(SCHEMA_FILE_NAME);
    let generated = managed_config_schema_text().expect("schema serialises");
    if std::env::var_os(WRITE_ENV).is_some() {
        std::fs::write(&path, &generated).expect("schema written");
    }
    let checked_in = std::fs::read_to_string(&path)
        .expect("schema file present")
        .replace("\r\n", "\n");
    assert_eq!(
        checked_in, generated,
        "run with {WRITE_ENV}=1 to regenerate {SCHEMA_FILE_NAME}"
    );
}

#[test]
fn schema_carries_no_identifier_or_dialect_line() {
    let schema = managed_config_schema();
    assert!(schema.get("$id").is_none());
    assert!(schema.get("$schema").is_none());
}

#[test]
fn shared_fixture_satisfies_schema() {
    let schema = managed_config_schema();
    let found = json_schema::errors(&schema, &valid_config());
    assert!(found.is_empty(), "{found:?}");
}

#[test]
fn structural_invalid_cases_fail_schema() {
    let schema = managed_config_schema();
    let base = valid_config();
    for case in invalid_cases().iter().filter(|case| case.is_structural()) {
        let found = json_schema::errors(&schema, &case.body(&base));
        assert!(!found.is_empty(), "{} passed the schema", case.name);
    }
}

#[test]
fn schema_top_level_matches_the_typed_struct() {
    let keys: BTreeSet<&str> = top_level_keys().into_iter().collect();
    let fixture = valid_config();
    let fixture_keys: BTreeSet<String> = fixture
        .as_object()
        .map(|object| object.keys().cloned().collect())
        .unwrap_or_default();
    assert!(fixture_keys.iter().all(|key| keys.contains(key.as_str())));
    assert!(RETIRED_KEYS.iter().all(|key| !keys.contains(key)));
    for key in REQUIRED_TOP_LEVEL {
        assert!(keys.contains(key));
        let without: Value = Value::Object(
            fixture
                .as_object()
                .cloned()
                .unwrap_or_default()
                .into_iter()
                .filter(|(name, _)| name != key)
                .collect(),
        );
        assert!(
            validate_managed_config(&without).is_err(),
            "{key} is required in the schema but optional in the struct"
        );
    }
}

#[test]
fn optional_top_level_keys_are_accepted_by_the_struct() {
    let required: BTreeSet<&str> = REQUIRED_TOP_LEVEL.into_iter().collect();
    let base = valid_config();
    for key in top_level_keys()
        .into_iter()
        .filter(|key| !required.contains(key))
    {
        let without: Value = Value::Object(
            base.as_object()
                .cloned()
                .unwrap_or_default()
                .into_iter()
                .filter(|(name, _)| name != key)
                .collect(),
        );
        assert!(
            validate_managed_config(&without).is_ok(),
            "{key} is optional in the schema but required in the struct"
        );
    }
}

fn with_hive_mind_participation(mode: &str) -> Value {
    let mut config = valid_config();
    if let Some(section) = config
        .pointer_mut("/extensions/hiveMind")
        .and_then(Value::as_object_mut)
    {
        section.insert(String::from("participationMode"), Value::from(mode));
    }
    config
}

#[test]
fn hive_mind_participation_accepts_enabled_and_mandatory() {
    let schema = managed_config_schema();
    for mode in ["enabled", "mandatory"] {
        let config = with_hive_mind_participation(mode);
        assert!(
            json_schema::errors(&schema, &config).is_empty(),
            "{mode} fails the schema"
        );
        let parsed = validate_managed_config(&config);
        assert!(parsed.is_ok(), "{mode} fails the typed config");
    }
}

#[test]
fn hive_mind_participation_rejects_other_modes() {
    let schema = managed_config_schema();
    for mode in ["disabled", "shadow", "MANDATORY", ""] {
        let config = with_hive_mind_participation(mode);
        assert!(
            !json_schema::errors(&schema, &config).is_empty(),
            "{mode} passed the schema"
        );
        assert!(
            validate_managed_config(&config).is_err(),
            "{mode} passed the typed config"
        );
    }
}
