use std::collections::BTreeSet;
use std::path::PathBuf;

use serde_json::Value;

pub const GATEWAY_ENDPOINTS: &str = "mcp-gateway-endpoints.contract.json";
pub const AUTHORIZATION_CODES: &str = "mcp-authorization-codes.contract.json";
pub const REVOCATION_CODES: &str = "mcp-revocation-codes.contract.json";
pub const USER_CREDENTIALS: &str = "mcp-user-credentials.contract.json";

#[must_use]
pub fn contract_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../sdk/contract")
}

#[must_use]
pub fn read(file: &str) -> Value {
    let path = contract_dir().join(file);
    let raw = std::fs::read(&path).unwrap_or_else(|error| {
        panic!("the shared MCP contract must be readable at {path:?}: {error}")
    });
    serde_json::from_slice(&raw).unwrap_or_else(|error| panic!("{file} is not valid json: {error}"))
}

#[must_use]
pub fn declared(list: &Value) -> BTreeSet<String> {
    list.as_array()
        .expect("a contract field list is an array")
        .iter()
        .map(|field| {
            field
                .as_str()
                .expect("a contract field name is a string")
                .to_string()
        })
        .collect()
}

#[must_use]
pub fn keys_of(value: &Value) -> BTreeSet<String> {
    value
        .as_object()
        .expect("a served payload is an object")
        .keys()
        .cloned()
        .collect()
}

#[must_use]
pub fn published_codes(contract: &Value) -> BTreeSet<String> {
    contract["codes"]
        .as_array()
        .expect("a refusal contract lists codes")
        .iter()
        .filter_map(|entry| entry["code"].as_str())
        .map(str::to_string)
        .collect()
}

#[must_use]
pub fn published_failures(failures: &Value) -> BTreeSet<(u16, Option<String>)> {
    failures
        .as_array()
        .expect("a contract failures list is an array")
        .iter()
        .map(|failure| {
            let status = failure["status"]
                .as_u64()
                .expect("a contract failure names a status") as u16;
            let code = failure["ellmgateErrorCode"].as_str().map(str::to_string);
            (status, code)
        })
        .collect()
}
