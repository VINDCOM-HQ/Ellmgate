use crate::manifest::{
    API_VERSION, Auth, HttpRequest, InputParam, Manifest, ResponseMapping, Step, Tool, ToolKind,
    Transform,
};
use crate::retry::valid_idempotency_header;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

const MAX_TOOLS: usize = 64;
const MAX_STEPS: usize = 8;
const MAX_ALLOWED_HOSTS: usize = 64;
const MAX_IDENTIFIER: usize = 64;
const MAX_DESCRIPTION: usize = 2048;
const MAX_PARAM_DESCRIPTION: usize = 1024;
const MAX_VERSION: usize = 64;
const MAX_TEMPLATE: usize = 8192;
const MAX_TIMEOUT_MS: u64 = 120_000;
const MAX_ATTEMPTS: u32 = 5;
const MAX_BACKOFF_MS: u64 = 10_000;

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ManifestToolDocument {
    name: String,
    description: String,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    input: BTreeMap<String, InputParam>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    auth: Option<Auth>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    response: Option<ResponseMapping>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    request: Option<HttpRequest>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    steps: Option<Vec<Step>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    transform: Option<Transform>,
}

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ManifestDocument {
    api_version: String,
    name: String,
    description: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    version: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    config: BTreeMap<String, Value>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    allowed_hosts: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    auth: Option<Auth>,
    tools: Vec<ManifestToolDocument>,
}

pub fn parse_manifest(value: &Value) -> Result<Manifest, Vec<String>> {
    let raw: ManifestDocument = serde_json::from_value(value.clone())
        .map_err(|error| vec![format!("manifest: {error}")])?;
    validate_manifest(raw)
}

pub fn validate_manifest(raw: ManifestDocument) -> Result<Manifest, Vec<String>> {
    let mut errors = Vec::new();
    check_manifest(&raw, &mut errors);
    let tools: Vec<Tool> = raw
        .tools
        .into_iter()
        .enumerate()
        .filter_map(|(index, tool)| into_tool(index, tool, &mut errors))
        .collect();
    if !errors.is_empty() {
        return Err(errors);
    }
    Ok(Manifest {
        name: raw.name,
        description: raw.description,
        version: raw.version,
        config: raw.config,
        allowed_hosts: raw.allowed_hosts,
        auth: raw.auth,
        tools,
    })
}

fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

fn is_identifier(value: &str, separator: u8) -> bool {
    let bytes = value.as_bytes();
    let Some(first) = bytes.first() else {
        return false;
    };
    value.len() <= MAX_IDENTIFIER
        && (first.is_ascii_lowercase() || first.is_ascii_digit())
        && bytes[1..]
            .iter()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || *byte == separator)
}

fn valid_description(text: &str) -> bool {
    !text.is_empty() && utf16_len(text) <= MAX_DESCRIPTION
}

fn valid_template(text: &str) -> bool {
    utf16_len(text) <= MAX_TEMPLATE
}

fn valid_scalar(value: &Value) -> bool {
    value.is_string() || value.is_number() || value.is_boolean()
}

fn valid_auth(auth: &Auth) -> bool {
    match auth {
        Auth::Bearer { token } => !token.is_empty(),
        Auth::Basic { username, password } => !username.is_empty() && !password.is_empty(),
        Auth::ApiKey { name, value, .. } => !name.is_empty() && !value.is_empty(),
    }
}

fn check_manifest(raw: &ManifestDocument, errors: &mut Vec<String>) {
    if raw.api_version != API_VERSION {
        errors.push(format!("apiVersion: must be \"{API_VERSION}\""));
    }
    if !is_identifier(&raw.name, b'-') {
        errors.push(String::from(
            "name: must be lowercase letters, digits, and hyphens",
        ));
    }
    if !valid_description(&raw.description) {
        errors.push(String::from("description: required"));
    }
    if raw
        .version
        .as_deref()
        .is_some_and(|version| utf16_len(version) > MAX_VERSION)
    {
        errors.push(String::from("version: must not exceed 64 bytes"));
    }
    if raw.auth.as_ref().is_some_and(|auth| !valid_auth(auth)) {
        errors.push(String::from("auth: invalid authentication block"));
    }
    if raw.allowed_hosts.len() > MAX_ALLOWED_HOSTS
        || raw.allowed_hosts.iter().any(|host| host.trim().is_empty())
    {
        errors.push(String::from("allowedHosts: invalid host allowlist"));
    }
    if !raw.config.values().all(valid_scalar) {
        errors.push(String::from(
            "config: values must be strings, numbers, or booleans",
        ));
    }
    if raw.tools.is_empty() || raw.tools.len() > MAX_TOOLS {
        errors.push(String::from("tools: must contain between 1 and 64 tools"));
    }
    let mut seen = BTreeSet::new();
    for tool in &raw.tools {
        if !seen.insert(tool.name.as_str()) {
            errors.push(format!("duplicate tool name \"{}\"", tool.name));
        }
    }
}

fn into_tool(index: usize, raw: ManifestToolDocument, errors: &mut Vec<String>) -> Option<Tool> {
    let path = format!("tools.{index}");
    if !is_identifier(&raw.name, b'_') {
        errors.push(format!(
            "{path}.name: must be lowercase letters, digits, and underscores"
        ));
    }
    if !valid_description(&raw.description) {
        errors.push(format!("{path}.description: required"));
    }
    if raw.auth.as_ref().is_some_and(|auth| !valid_auth(auth)) {
        errors.push(format!("{path}.auth: invalid authentication block"));
    }
    check_input(&raw.input, &format!("{path}.input"), errors);
    if raw.response.as_ref().is_some_and(|response| {
        [&response.when_ok, &response.when_error]
            .into_iter()
            .flatten()
            .any(|text| !valid_template(text))
    }) {
        errors.push(format!("{path}.response: invalid response mapping"));
    }
    let kind = match (raw.request, raw.steps, raw.transform) {
        (Some(request), None, None) => {
            check_request(&request, &format!("{path}.request"), errors);
            ToolKind::Request(Box::new(request))
        }
        (None, Some(steps), None) => {
            check_steps(&steps, &path, errors);
            ToolKind::Steps(steps)
        }
        (None, None, Some(transform)) => {
            if !valid_template(&transform.output) {
                errors.push(format!("{path}.transform.output: too long"));
            }
            ToolKind::Transform(transform)
        }
        _ => {
            errors.push(format!(
                "{path}: must declare exactly one of `request`, `steps`, or `transform`"
            ));
            return None;
        }
    };
    Some(Tool {
        name: raw.name,
        description: raw.description,
        input: raw.input,
        auth: raw.auth,
        response: raw.response,
        kind,
    })
}

fn check_input(input: &BTreeMap<String, InputParam>, path: &str, errors: &mut Vec<String>) {
    for (name, param) in input {
        if param
            .description
            .as_deref()
            .is_some_and(|description| utf16_len(description) > MAX_PARAM_DESCRIPTION)
        {
            errors.push(format!("{path}.{name}.description: too long"));
        }
        if param
            .default
            .as_ref()
            .is_some_and(|value| !valid_scalar(value))
            || param.allowed.as_ref().is_some_and(Vec::is_empty)
        {
            errors.push(format!("{path}.{name}: invalid input parameter"));
        }
    }
}

fn check_steps(steps: &[Step], path: &str, errors: &mut Vec<String>) {
    if steps.is_empty() || steps.len() > MAX_STEPS {
        errors.push(format!("{path}.steps: must contain between 1 and 8 steps"));
    }
    let mut ids = BTreeSet::new();
    for (index, step) in steps.iter().enumerate() {
        if !is_identifier(&step.id, b'_') || !ids.insert(step.id.as_str()) {
            errors.push(format!("{path}.steps.{index}.id: invalid or duplicate"));
        }
        check_request(
            &step.request,
            &format!("{path}.steps.{index}.request"),
            errors,
        );
    }
}

fn check_request(request: &HttpRequest, path: &str, errors: &mut Vec<String>) {
    if !valid_template(&request.url) {
        errors.push(format!("{path}.url: must not exceed 8192 bytes"));
    }
    if !request
        .headers
        .values()
        .chain(request.query.values())
        .all(|text| valid_template(text))
    {
        errors.push(format!("{path}: invalid headers or query templates"));
    }
    if request.auth.as_ref().is_some_and(|auth| !valid_auth(auth)) {
        errors.push(format!("{path}.auth: invalid authentication block"));
    }
    if request
        .timeout_ms
        .is_some_and(|timeout| !(1..=MAX_TIMEOUT_MS).contains(&timeout))
    {
        errors.push(format!("{path}.timeoutMs: must be between 1 and 120000"));
    }
    if let Some(retry) = &request.retry {
        if !(1..=MAX_ATTEMPTS).contains(&retry.attempts)
            || retry.backoff_ms.unwrap_or(0) > MAX_BACKOFF_MS
        {
            errors.push(format!("{path}.retry: invalid retry policy"));
        }
        if retry
            .idempotency_header
            .as_deref()
            .is_some_and(|header| !valid_idempotency_header(header))
        {
            errors.push(format!(
                "{path}.retry.idempotencyHeader: must be an HTTP header name other than a credential or framing header"
            ));
        }
    }
}

#[cfg(test)]
#[path = "validate_tests.rs"]
mod tests;
