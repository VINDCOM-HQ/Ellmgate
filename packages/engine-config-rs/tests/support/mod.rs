#![allow(dead_code, clippy::expect_used)]

pub mod json_schema;

use std::path::PathBuf;

use serde::Deserialize;
use serde_json::{Map, Value};

pub fn crate_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

pub fn read_json(relative: &str) -> Value {
    let path = crate_dir().join(relative);
    let text = std::fs::read_to_string(&path).expect("fixture readable");
    serde_json::from_str(&text).expect("fixture is JSON")
}

pub fn valid_config() -> Value {
    read_json("fixtures/managed-config.v2.json")
}

#[derive(Debug, Deserialize)]
pub struct InvalidCase {
    pub name: String,
    #[serde(default)]
    pub set: Map<String, Value>,
    #[serde(default)]
    pub remove: Vec<String>,
    #[serde(default)]
    pub replace: Option<Value>,
    pub code: String,
    pub path: Option<String>,
}

impl InvalidCase {
    pub fn body(&self, base: &Value) -> Value {
        if let Some(replacement) = &self.replace {
            return replacement.clone();
        }
        let original = base.as_object().cloned().unwrap_or_default();
        let kept = original
            .into_iter()
            .filter(|(key, _)| !self.remove.contains(key) && !self.set.contains_key(key));
        Value::Object(kept.chain(self.set.clone()).collect())
    }

    pub fn is_structural(&self) -> bool {
        matches!(
            self.code.as_str(),
            "engine_update_required"
                | "config_format_unsupported"
                | "not_an_object"
                | "retired_key"
                | "invalid_shape"
        )
    }
}

pub fn invalid_cases() -> Vec<InvalidCase> {
    serde_json::from_value(read_json("fixtures/managed-config.v2.invalid.json"))
        .expect("invalid cases parse")
}
