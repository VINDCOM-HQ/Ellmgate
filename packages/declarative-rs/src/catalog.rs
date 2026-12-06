use crate::execute::{ExecuteResult, HttpExecutor, Invocation, execute_tool};
use crate::input::compile_input_schema;
use crate::manifest::Manifest;
use serde_json::{Map, Value};
use std::collections::BTreeMap;

#[derive(Debug, Clone, PartialEq)]
pub struct ResolvedDeclarativePlugin {
    pub manifest: Manifest,
    pub secrets: Map<String, Value>,
    pub allowed_hosts: Vec<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct CatalogTool {
    pub wire_name: String,
    pub plugin_name: String,
    pub description: String,
    pub parameters: Value,
    plugin_index: usize,
    tool_index: usize,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct Catalog {
    plugins: Vec<ResolvedDeclarativePlugin>,
    tools: Vec<CatalogTool>,
}

pub fn sanitize_tool_identifier(value: &str) -> String {
    value
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || character == '_' || character == '-' {
                character
            } else {
                '_'
            }
        })
        .collect()
}

pub fn tool_wire_name(plugin_name: &str, tool_name: &str) -> String {
    format!(
        "{}_{}",
        sanitize_tool_identifier(plugin_name),
        sanitize_tool_identifier(tool_name)
    )
}

pub fn parse_arguments(raw: &str) -> Result<Map<String, Value>, String> {
    if raw.trim().is_empty() {
        return Ok(Map::new());
    }
    match serde_json::from_str::<Value>(raw) {
        Ok(Value::Object(arguments)) => Ok(arguments),
        Ok(_) => Err(String::from("declarative tool arguments must be an object")),
        Err(_) => Err(String::from(
            "declarative tool arguments are not valid JSON",
        )),
    }
}

impl Catalog {
    pub fn new(plugins: Vec<ResolvedDeclarativePlugin>) -> Self {
        let candidates: Vec<CatalogTool> = plugins
            .iter()
            .enumerate()
            .flat_map(|(plugin_index, plugin)| {
                plugin
                    .manifest
                    .tools
                    .iter()
                    .enumerate()
                    .map(move |(tool_index, tool)| CatalogTool {
                        wire_name: tool_wire_name(&plugin.manifest.name, &tool.name),
                        plugin_name: plugin.manifest.name.clone(),
                        description: tool.description.clone(),
                        parameters: compile_input_schema(&tool.input),
                        plugin_index,
                        tool_index,
                    })
            })
            .collect();
        let counts = candidates
            .iter()
            .fold(BTreeMap::<&str, usize>::new(), |mut counts, tool| {
                *counts.entry(tool.wire_name.as_str()).or_default() += 1;
                counts
            });
        let tools = candidates
            .iter()
            .filter(|tool| counts.get(tool.wire_name.as_str()) == Some(&1))
            .cloned()
            .collect();
        Self { plugins, tools }
    }

    pub fn tools(&self) -> &[CatalogTool] {
        &self.tools
    }

    pub fn is_empty(&self) -> bool {
        self.tools.is_empty()
    }

    pub fn find(&self, wire_name: &str) -> Option<&CatalogTool> {
        self.tools.iter().find(|tool| tool.wire_name == wire_name)
    }

    pub async fn call(
        &self,
        wire_name: &str,
        arguments: &Map<String, Value>,
        executor: &dyn HttpExecutor,
    ) -> Result<ExecuteResult, String> {
        let entry = self
            .find(wire_name)
            .ok_or_else(|| format!("unknown declarative tool {wire_name}"))?;
        let plugin = self
            .plugins
            .get(entry.plugin_index)
            .ok_or_else(|| format!("unknown declarative tool {wire_name}"))?;
        let tool = plugin
            .manifest
            .tools
            .get(entry.tool_index)
            .ok_or_else(|| format!("unknown declarative tool {wire_name}"))?;
        let allowed_hosts: Vec<String> = plugin
            .allowed_hosts
            .iter()
            .chain(plugin.manifest.allowed_hosts.iter())
            .cloned()
            .collect();
        let invocation = Invocation {
            config: &plugin.manifest.config,
            secrets: &plugin.secrets,
            allowed_hosts: &allowed_hosts,
            auth: plugin.manifest.auth.as_ref(),
        };
        Ok(execute_tool(tool, arguments, &invocation, executor).await)
    }
}

#[cfg(test)]
#[path = "catalog_tests.rs"]
mod tests;
