use crate::providers::{ToolDefinition, ToolFunction};
use ellmgate_declarative::{Catalog, HttpExecutor, ResolvedDeclarativePlugin, parse_arguments};

pub struct DeclarativeRegistry {
    catalog: Catalog,
}

impl DeclarativeRegistry {
    pub fn from_resolved(plugins: Vec<ResolvedDeclarativePlugin>) -> Self {
        Self {
            catalog: Catalog::new(plugins),
        }
    }

    pub fn is_empty(&self) -> bool {
        self.catalog.is_empty()
    }

    pub fn tool_definitions(&self) -> Vec<ToolDefinition> {
        self.catalog
            .tools()
            .iter()
            .map(|tool| ToolDefinition {
                r#type: String::from("function"),
                function: ToolFunction {
                    name: tool.wire_name.clone(),
                    description: Some(tool.description.clone()),
                    parameters: tool.parameters.clone(),
                },
            })
            .collect()
    }

    pub fn find_tool(&self, wire_name: &str) -> bool {
        self.catalog.find(wire_name).is_some()
    }

    pub fn plugin_name(&self, wire_name: &str) -> Option<&str> {
        self.catalog
            .find(wire_name)
            .map(|tool| tool.plugin_name.as_str())
    }

    pub async fn call_tool(
        &self,
        wire_name: &str,
        arguments: &str,
        executor: &dyn HttpExecutor,
    ) -> anyhow::Result<String> {
        if !self.find_tool(wire_name) {
            anyhow::bail!("unknown declarative tool {wire_name}");
        }
        let arguments = parse_arguments(arguments).map_err(anyhow::Error::msg)?;
        let result = self
            .catalog
            .call(wire_name, &arguments, executor)
            .await
            .map_err(anyhow::Error::msg)?;
        Ok(result.output)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use async_trait::async_trait;
    use ellmgate_declarative::{RawResponse, RenderedRequest, parse_manifest};
    use serde_json::{Map, json};
    use std::sync::Mutex;
    use std::time::Duration;

    #[derive(Default)]
    struct Capture(Mutex<Vec<RenderedRequest>>);

    #[async_trait]
    impl HttpExecutor for Capture {
        async fn send(
            &self,
            request: &RenderedRequest,
            _: &[String],
            _: Duration,
        ) -> Result<RawResponse, String> {
            self.0.lock().unwrap().push(request.clone());
            Ok(RawResponse {
                status: 200,
                field_lines: vec![
                    (
                        String::from("content-type"),
                        String::from("application/json"),
                    ),
                    (String::from("x-page"), String::from("1")),
                    (String::from("x-page"), String::from("2")),
                ],
                body: br#"{"value":"done"}"#.to_vec(),
            })
        }
    }

    fn plugin() -> ResolvedDeclarativePlugin {
        let manifest = parse_manifest(&json!({
            "apiVersion":"ellmgate.plugin/v1", "name":"review-plugin", "description":"Fixture",
            "auth":{"scheme":"bearer","token":"{{secrets.token}}"},
            "allowedHosts":["api.example.com"],
            "tools":[
                {"name":"inherited","description":"Inherit","request":{"method":"GET","url":"https://api.example.com"}},
                {"name":"paged","description":"Paged","request":{"method":"GET","url":"https://api.example.com"},"response":{"whenOk":"{{response.headers | json}}"}}
            ]
        }))
        .unwrap();
        ResolvedDeclarativePlugin {
            manifest,
            secrets: Map::from_iter([(String::from("token"), json!("fixture-secret"))]),
            allowed_hosts: vec![],
        }
    }

    #[tokio::test]
    async fn a_call_runs_through_the_shared_executor_with_inherited_auth() {
        let registry = DeclarativeRegistry::from_resolved(vec![plugin()]);
        let capture = Capture::default();
        let output = registry
            .call_tool("review-plugin_inherited", "{}", &capture)
            .await
            .unwrap();
        assert_eq!(output, r#"{"value":"done"}"#);
        let seen = capture.0.lock().unwrap();
        assert_eq!(
            seen[0].header("authorization"),
            Some("Bearer fixture-secret")
        );
    }

    #[tokio::test]
    async fn repeated_upstream_headers_reach_the_mapping_combined() {
        let registry = DeclarativeRegistry::from_resolved(vec![plugin()]);
        let output = registry
            .call_tool("review-plugin_paged", "", &Capture::default())
            .await
            .unwrap();
        let headers: serde_json::Value = serde_json::from_str(&output).unwrap();
        assert_eq!(headers["x-page"], json!("1, 2"));
    }

    #[tokio::test]
    async fn malformed_arguments_and_unknown_tools_never_make_an_http_request() {
        let registry = DeclarativeRegistry::from_resolved(vec![plugin()]);
        let capture = Capture::default();
        for arguments in ["{", "[]", "null", "42"] {
            assert!(
                registry
                    .call_tool("review-plugin_inherited", arguments, &capture)
                    .await
                    .is_err()
            );
        }
        assert!(registry.call_tool("missing", "{}", &capture).await.is_err());
        assert!(capture.0.lock().unwrap().is_empty());
    }

    #[test]
    fn duplicate_wire_names_are_not_exposed_or_executable() {
        let ambiguous = DeclarativeRegistry::from_resolved(vec![plugin(), plugin()]);
        assert!(ambiguous.tool_definitions().is_empty());
        assert!(!ambiguous.find_tool("review-plugin_inherited"));
        let single = DeclarativeRegistry::from_resolved(vec![plugin()]);
        assert_eq!(single.tool_definitions().len(), 2);
    }
}
