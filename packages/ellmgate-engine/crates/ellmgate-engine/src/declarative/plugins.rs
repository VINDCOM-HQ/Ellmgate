use ellmgate_declarative::{Catalog, CatalogTool, ResolvedDeclarativePlugin, parse_manifest};
use ellmgate_gateway_api::catalogue::{DeclarativeToolCallRequest, DeclarativeToolCallResult};
use ellmgate_gateway_api::common::Data;
use futures_util::StreamExt;
use serde_json::{Map, Value, json};

use super::transport::EngineTransport;
use crate::config_get::config_get_internal;
use crate::tools::ToolResult;

fn string_array(value: Option<&Value>) -> Vec<String> {
    value
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default()
}

fn resolve_entry(entry: &Value) -> Option<ResolvedDeclarativePlugin> {
    let manifest = parse_manifest(entry.get("manifest")?).ok()?;
    Some(ResolvedDeclarativePlugin {
        manifest,
        secrets: entry
            .get("secrets")
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default(),
        allowed_hosts: string_array(entry.get("allowedHosts")),
    })
}

pub fn catalog_from_entries(entries: &[Value]) -> Catalog {
    Catalog::new(entries.iter().filter_map(resolve_entry).collect())
}

fn entries(directory: &str) -> Vec<Value> {
    config_get_internal(directory)
        .get("declarativePlugins")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
}

pub fn catalog(directory: &str) -> Catalog {
    catalog_from_entries(&entries(directory))
}

pub fn keys(directory: &str) -> Vec<String> {
    catalog(directory)
        .tools()
        .iter()
        .map(|tool| tool.wire_name.clone())
        .collect()
}

pub fn list(directory: &str) -> Vec<Value> {
    catalog(directory)
        .tools()
        .iter()
        .map(|tool| {
            json!({
                "key": tool.wire_name,
                "description": tool.description,
                "pluginName": tool.plugin_name,
            })
        })
        .collect()
}

fn definition(tool: &CatalogTool) -> Value {
    json!({
        "type": "function",
        "function": {
            "name": tool.wire_name,
            "description": tool.description,
            "parameters": tool.parameters,
        }
    })
}

pub fn definitions(directory: &str) -> Vec<Value> {
    catalog(directory).tools().iter().map(definition).collect()
}

fn gateway_is_configured() -> bool {
    crate::config_get::gateway_url().is_some()
        || crate::config::development_env("ELLMGATE_GATEWAY_URL")
            .is_some_and(|value| !value.trim().is_empty())
}

async fn execute_via_gateway(
    base_url: &str,
    token: &str,
    plugin_name: &str,
    tool_key: &str,
    args: &Value,
) -> Result<String, String> {
    let client = crate::network_proxy::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|error| format!("Gateway declarative execution failed: {error}"))?;
    let request = gateway_request(&client, base_url, token, plugin_name, tool_key, args)?;
    let response = client
        .execute(request)
        .await
        .map_err(|error| format!("Gateway declarative execution failed: {error}"))?;
    if !response.status().is_success() {
        let status = response.status().as_u16();
        if let Some(refusal) = crate::gateway_device::observe(status, response.headers()) {
            return Err(refusal.message().to_string());
        }
        return Err(format!("Gateway declarative execution failed ({status})"));
    }
    let text = limited_response(response, 8 * 1024 * 1024).await?;
    parse_gateway_result(&text)
}

fn gateway_request(
    client: &reqwest::Client,
    base_url: &str,
    token: &str,
    plugin_name: &str,
    tool_key: &str,
    args: &Value,
) -> Result<reqwest::Request, String> {
    let url = format!(
        "{base_url}/api/v1/declarative-plugins/{}/calls",
        crate::mcp_revocation::encode_path_segment(plugin_name)
    );
    let body = DeclarativeToolCallRequest {
        tool: tool_key.to_string(),
        arguments: serde_json::to_string(args).unwrap_or_else(|_| String::from("{}")),
    };
    let idempotency_key = crate::house_headers::request_id().ok_or_else(|| {
        String::from("Gateway declarative execution could not mint a request key")
    })?;
    crate::house_headers::house(client.post(&url))
        .header("content-type", "application/json")
        .header("idempotency-key", idempotency_key)
        .headers(crate::gateway_device::headers("POST", &url, token))
        .body(serde_json::to_vec(&body).unwrap_or_default())
        .build()
        .map_err(|error| format!("Gateway declarative execution request is invalid: {error}"))
}

fn parse_gateway_result(text: &str) -> Result<String, String> {
    serde_json::from_str::<Data<DeclarativeToolCallResult>>(text)
        .map(|envelope| envelope.data.result)
        .map_err(|_| String::from("Gateway declarative execution response omitted its result"))
}

async fn limited_response(response: reqwest::Response, limit: usize) -> Result<String, String> {
    let mut bytes = Vec::new();
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk =
            chunk.map_err(|error| format!("Gateway declarative execution failed: {error}"))?;
        if bytes.len().saturating_add(chunk.len()) > limit {
            return Err(String::from(
                "Gateway declarative execution response exceeded the size limit",
            ));
        }
        bytes.extend_from_slice(&chunk);
    }
    String::from_utf8(bytes)
        .map_err(|_| String::from("Gateway declarative execution returned invalid UTF-8"))
}

pub async fn dispatch(directory: &str, tool_key: &str, args: &Value) -> ToolResult {
    let catalog = catalog(directory);
    let gateway = gateway_is_configured()
        .then(|| crate::gateway::resolve_endpoint().map_err(|error| error.to_string()));
    dispatch_loaded(&catalog, tool_key, args, gateway).await
}

async fn execute_locally(catalog: &Catalog, tool_key: &str, args: &Value) -> String {
    let arguments = args.as_object().cloned().unwrap_or_else(Map::new);
    match catalog.call(tool_key, &arguments, &EngineTransport).await {
        Ok(result) => result.output,
        Err(error) => error,
    }
}

async fn dispatch_loaded(
    catalog: &Catalog,
    tool_key: &str,
    args: &Value,
    gateway: Option<Result<crate::gateway::Endpoint, String>>,
) -> ToolResult {
    let Some(tool) = catalog.find(tool_key) else {
        return ToolResult {
            title: tool_key.to_string(),
            output: format!("Unknown declarative tool: {tool_key}"),
            metadata: None,
        };
    };
    let output = match gateway {
        Some(Ok(endpoint)) => execute_via_gateway(
            &endpoint.base_url,
            &endpoint.token,
            &tool.plugin_name,
            tool_key,
            args,
        )
        .await
        .unwrap_or_else(|error| error),
        Some(Err(error)) => format!("Gateway declarative execution unavailable: {error}"),
        None => execute_locally(catalog, tool_key, args).await,
    };
    ToolResult {
        title: if tool.description.is_empty() {
            tool.wire_name.clone()
        } else {
            tool.description.clone()
        },
        output,
        metadata: None,
    }
}

#[cfg(test)]
#[path = "plugins_tests.rs"]
mod tests;
