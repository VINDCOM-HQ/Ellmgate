use super::*;
use crate::request::RenderedRequest;
use crate::response::RawResponse;
use crate::validate::parse_manifest;
use async_trait::async_trait;
use serde_json::json;
use std::sync::Mutex;
use std::time::Duration;

#[derive(Default)]
struct Capture(Mutex<Vec<(RenderedRequest, Vec<String>)>>);

#[async_trait]
impl HttpExecutor for Capture {
    async fn send(
        &self,
        request: &RenderedRequest,
        allowed_hosts: &[String],
        _timeout: Duration,
    ) -> Result<RawResponse, String> {
        self.0
            .lock()
            .map_err(|_| String::from("poisoned"))?
            .push((request.clone(), allowed_hosts.to_vec()));
        Ok(RawResponse {
            status: 200,
            field_lines: vec![(
                String::from("content-type"),
                String::from("application/json"),
            )],
            body: br#"{"value":"done"}"#.to_vec(),
        })
    }
}

impl Capture {
    fn seen(&self) -> Vec<(RenderedRequest, Vec<String>)> {
        self.0.lock().expect("seen").clone()
    }
}

fn plugin() -> ResolvedDeclarativePlugin {
    let manifest = parse_manifest(&json!({
        "apiVersion": "ellmgate.plugin/v1", "name": "review-plugin", "description": "Fixture",
        "auth": { "scheme": "bearer", "token": "{{secrets.token}}" },
        "allowedHosts": ["api.example.com"],
        "tools": [
            { "name": "inherited", "description": "Inherit", "request": { "method": "GET", "url": "https://api.example.com" } },
            { "name": "override", "description": "Override", "auth": { "scheme": "bearer", "token": "tool-token" }, "request": { "method": "GET", "url": "https://api.example.com" } },
            { "name": "request_override", "description": "Request override", "auth": { "scheme": "bearer", "token": "tool-token" }, "request": { "method": "GET", "url": "https://api.example.com", "auth": { "scheme": "bearer", "token": "request-token" } } },
            { "name": "partner", "description": "Partner", "input": { "q": { "type": "string", "required": true } }, "request": { "method": "GET", "url": "https://partner.example.com" } }
        ]
    }))
    .expect("manifest");
    ResolvedDeclarativePlugin {
        manifest,
        secrets: Map::from_iter([(String::from("token"), json!("fixture-secret"))]),
        allowed_hosts: vec![String::from("partner.example.com")],
    }
}

#[tokio::test]
async fn manifest_auth_is_inherited_and_more_specific_auth_wins() {
    let catalog = Catalog::new(vec![plugin()]);
    let capture = Capture::default();
    for name in ["inherited", "override", "request_override"] {
        let result = catalog
            .call(&format!("review-plugin_{name}"), &Map::new(), &capture)
            .await
            .expect("known tool");
        assert_eq!(result.output, r#"{"value":"done"}"#);
    }
    let tokens: Vec<Option<String>> = capture
        .seen()
        .iter()
        .map(|(request, _)| request.header("Authorization").map(str::to_string))
        .collect();
    assert_eq!(
        tokens,
        ["fixture-secret", "tool-token", "request-token"]
            .map(|token| Some(format!("Bearer {token}")))
            .to_vec()
    );
}

#[tokio::test]
async fn the_entry_and_manifest_allowlists_are_both_honoured() {
    let catalog = Catalog::new(vec![plugin()]);
    let capture = Capture::default();
    let arguments = parse_arguments(r#"{"q":"x"}"#).expect("arguments");
    let result = catalog
        .call("review-plugin_partner", &arguments, &capture)
        .await
        .expect("known tool");
    assert!(result.ok, "{}", result.output);
    assert_eq!(
        capture.seen()[0].1,
        vec![
            String::from("partner.example.com"),
            String::from("api.example.com")
        ]
    );
}

#[test]
fn definitions_carry_the_wire_name_and_compiled_schema() {
    let catalog = Catalog::new(vec![plugin()]);
    let partner = catalog.find("review-plugin_partner").expect("tool");
    assert_eq!(partner.plugin_name, "review-plugin");
    assert_eq!(partner.description, "Partner");
    assert_eq!(partner.parameters["required"], json!(["q"]));
    assert_eq!(catalog.tools().len(), 4);
}

#[test]
fn malformed_arguments_are_refused() {
    for raw in ["{", "[]", "null", "42"] {
        assert!(parse_arguments(raw).is_err(), "{raw}");
    }
    assert_eq!(parse_arguments("  "), Ok(Map::new()));
}

#[tokio::test]
async fn duplicate_wire_names_are_neither_listed_nor_callable() {
    let catalog = Catalog::new(vec![plugin(), plugin()]);
    assert!(catalog.is_empty());
    assert!(
        catalog
            .call("review-plugin_inherited", &Map::new(), &Capture::default())
            .await
            .is_err()
    );
}

#[test]
fn wire_names_replace_characters_outside_the_tool_name_alphabet() {
    assert_eq!(
        tool_wire_name("acme tickets", "create.v2"),
        "acme_tickets_create_v2"
    );
    assert_eq!(
        tool_wire_name("acme-tickets", "create_v2"),
        "acme-tickets_create_v2"
    );
}
