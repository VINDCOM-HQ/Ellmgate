use serde::Serialize;
use serde_json::Value;

use crate::managed_config::{
    BootstrapBodyV2, ENGINE_CONTRACT, FORMAT_VERSION, ManagedConfigV2, RETIRED_KEYS,
};
use crate::validate_rules::semantic_issues;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum IssueCode {
    EngineUpdateRequired,
    ConfigFormatUnsupported,
    NotAnObject,
    RetiredKey,
    InvalidShape,
    EmptyValue,
    DuplicateName,
    UnknownBuiltInAgent,
    UnknownDefaultAgent,
    UnknownAgent,
    MissingModel,
    MissingRoutingRules,
    EffortOutOfRange,
    InvalidLimit,
    DigestMismatch,
}

impl IssueCode {
    pub fn as_str(self) -> &'static str {
        match self {
            IssueCode::EngineUpdateRequired => "engine_update_required",
            IssueCode::ConfigFormatUnsupported => "config_format_unsupported",
            IssueCode::NotAnObject => "not_an_object",
            IssueCode::RetiredKey => "retired_key",
            IssueCode::InvalidShape => "invalid_shape",
            IssueCode::EmptyValue => "empty_value",
            IssueCode::DuplicateName => "duplicate_name",
            IssueCode::UnknownBuiltInAgent => "unknown_built_in_agent",
            IssueCode::UnknownDefaultAgent => "unknown_default_agent",
            IssueCode::UnknownAgent => "unknown_agent",
            IssueCode::MissingModel => "missing_model",
            IssueCode::MissingRoutingRules => "missing_routing_rules",
            IssueCode::EffortOutOfRange => "effort_out_of_range",
            IssueCode::InvalidLimit => "invalid_limit",
            IssueCode::DigestMismatch => "digest_mismatch",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Issue {
    pub path: String,
    pub code: IssueCode,
    pub message: String,
}

impl Issue {
    pub fn new(path: impl Into<String>, code: IssueCode, message: impl Into<String>) -> Self {
        Issue {
            path: path.into(),
            code,
            message: message.into(),
        }
    }
}

pub type Validation<T> = Result<T, Vec<Issue>>;

pub fn parse_managed_config(text: &str) -> Validation<ManagedConfigV2> {
    let value = parse_json(text)?;
    validate_managed_config(&value)
}

pub fn parse_bootstrap_body(text: &str) -> Validation<BootstrapBodyV2> {
    let value = parse_json(text)?;
    validate_bootstrap_body(&value)
}

pub fn validate_managed_config(value: &Value) -> Validation<ManagedConfigV2> {
    check_envelope(value, "")?;
    let config = decode::<ManagedConfigV2>(value, "")?;
    finish(semantic_issues(&config, ""), config)
}

pub fn validate_bootstrap_body(value: &Value) -> Validation<BootstrapBodyV2> {
    let Some(object) = value.as_object() else {
        return Err(vec![not_an_object("")]);
    };
    let config = object.get("config").unwrap_or(&Value::Null);
    check_envelope(config, "/config")?;
    let body = decode::<BootstrapBodyV2>(value, "")?;
    finish(semantic_issues(&body.config, "/config"), body)
}

pub fn format_version_of(value: &Value) -> Option<u64> {
    value.get("formatVersion").and_then(Value::as_u64)
}

fn parse_json(text: &str) -> Validation<Value> {
    serde_json::from_str::<Value>(text)
        .map_err(|error| vec![Issue::new("", IssueCode::InvalidShape, error.to_string())])
}

pub fn required_engine_contract_of(value: &Value) -> Option<&Value> {
    value.get("requiredEngineContract")
}

fn engine_can_read(value: &Value) -> bool {
    match required_engine_contract_of(value) {
        None => true,
        Some(required) => required
            .as_u64()
            .is_some_and(|required| required >= 1 && required <= u64::from(ENGINE_CONTRACT)),
    }
}

fn check_envelope(value: &Value, prefix: &str) -> Validation<()> {
    let Some(object) = value.as_object() else {
        return Err(vec![not_an_object(prefix)]);
    };
    if !engine_can_read(value) {
        return Err(vec![Issue::new(
            format!("{prefix}/requiredEngineContract"),
            IssueCode::EngineUpdateRequired,
            format!("managed config needs engine config contract above {ENGINE_CONTRACT}"),
        )]);
    }
    if format_version_of(value) != Some(u64::from(FORMAT_VERSION)) {
        return Err(vec![Issue::new(
            format!("{prefix}/formatVersion"),
            IssueCode::ConfigFormatUnsupported,
            format!("managed config formatVersion must be {FORMAT_VERSION}"),
        )]);
    }
    let retired: Vec<Issue> = RETIRED_KEYS
        .iter()
        .filter(|key| object.contains_key(**key))
        .map(|key| {
            Issue::new(
                format!("{prefix}/{}", escape_pointer(key)),
                IssueCode::RetiredKey,
                format!("{key} is not part of managed config v2"),
            )
        })
        .collect();
    if retired.is_empty() {
        Ok(())
    } else {
        Err(retired)
    }
}

fn decode<T: serde::de::DeserializeOwned>(value: &Value, prefix: &str) -> Validation<T> {
    serde_json::from_value::<T>(value.clone()).map_err(|error| {
        vec![Issue::new(
            prefix,
            IssueCode::InvalidShape,
            error.to_string(),
        )]
    })
}

fn finish<T>(issues: Vec<Issue>, value: T) -> Validation<T> {
    if issues.is_empty() {
        Ok(value)
    } else {
        Err(issues)
    }
}

fn not_an_object(path: &str) -> Issue {
    Issue::new(
        path,
        IssueCode::NotAnObject,
        "managed config must be a JSON object",
    )
}

pub(crate) fn escape_pointer(segment: &str) -> String {
    segment.replace('~', "~0").replace('/', "~1")
}
