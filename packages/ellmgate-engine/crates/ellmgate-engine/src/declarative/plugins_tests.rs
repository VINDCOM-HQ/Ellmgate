use super::*;

fn sample_entries() -> Vec<Value> {
    vec![json!({
        "manifest": {
            "apiVersion": "ellmgate.plugin/v1",
            "name": "acme",
            "description": "Acme tools",
            "config": { "base_url": "https://api.acme.test" },
            "allowedHosts": ["api.acme.test"],
            "tools": [
                {
                    "name": "search",
                    "description": "Search Acme",
                    "input": { "q": { "type": "string", "required": true } },
                    "request": { "method": "GET", "url": "{{config.base_url}}/search", "query": { "q": "{{input.q}}" } }
                }
            ]
        },
        "secrets": { "token": "s3cr3t" },
        "allowedHosts": ["extra.acme.test"]
    })]
}

#[test]
fn catalog_tools_and_definitions_are_derived_from_entries() {
    let catalog = catalog_from_entries(&sample_entries());
    assert_eq!(catalog.tools().len(), 1);
    let tool = &catalog.tools()[0];
    assert_eq!(tool.wire_name, "acme_search");
    assert_eq!(tool.plugin_name, "acme");
    assert_eq!(tool.parameters["required"], json!(["q"]));
    let definition = definition(tool);
    assert_eq!(definition["type"], json!("function"));
    assert_eq!(definition["function"]["name"], json!("acme_search"));
    assert_eq!(
        definition["function"]["parameters"]["type"],
        json!("object")
    );
}

#[test]
fn an_invalid_manifest_is_skipped() {
    let entries = vec![json!({ "manifest": { "apiVersion": "wrong", "name": "x", "tools": [] } })];
    assert!(catalog_from_entries(&entries).is_empty());
    assert!(catalog_from_entries(&[json!({ "secrets": {} })]).is_empty());
}

#[test]
fn ambiguous_wire_keys_are_removed_while_distinct_tools_remain() {
    let mut entries = sample_entries();
    entries.push(sample_entries().remove(0));
    entries.push(json!({
        "manifest": {
            "apiVersion":"ellmgate.plugin/v1",
            "name":"other",
            "description":"Other",
            "tools":[{"name":"search","description":"Search","transform":{"output":"ok"}}]
        }
    }));
    let catalog = catalog_from_entries(&entries);
    assert_eq!(catalog.tools().len(), 1);
    assert_eq!(catalog.tools()[0].wire_name, "other_search");
}

#[test]
fn gateway_request_propagates_bearer_and_contract_body() {
    let request = gateway_request(
        &reqwest::Client::new(),
        "https://gateway.example",
        "runtime-token",
        "acme",
        "acme_search",
        &json!({"q":"term"}),
    )
    .unwrap();
    assert_eq!(request.headers()["authorization"], "Bearer runtime-token");
    assert_eq!(
        request.url().as_str(),
        "https://gateway.example/api/v1/declarative-plugins/acme/calls"
    );
    assert!(
        request.headers()["idempotency-key"]
            .to_str()
            .is_ok_and(|key| (16..=128).contains(&key.len()))
    );
    let body: Value = serde_json::from_slice(request.body().unwrap().as_bytes().unwrap()).unwrap();
    assert!(body.get("plugins").is_none());
    assert_eq!(body["tool"], "acme_search");
    assert_eq!(body["arguments"], r#"{"q":"term"}"#);
    assert_eq!(
        parse_gateway_result(r#"{"data":{"result":"gateway-result"}}"#).unwrap(),
        "gateway-result"
    );
    assert!(parse_gateway_result("{}").is_err());
    assert!(parse_gateway_result(r#"{"result":"gateway-result"}"#).is_err());
}

#[tokio::test]
async fn configured_gateway_failure_never_falls_back_to_local_execution() {
    let catalog = catalog_from_entries(&[json!({
        "manifest": {
            "apiVersion":"ellmgate.plugin/v1",
            "name":"local-transform",
            "description":"Local transform",
            "tools":[{"name":"run","description":"Run locally","transform":{"output":"local-result"}}]
        }
    })]);
    let local = dispatch_loaded(&catalog, "local-transform_run", &json!({}), None).await;
    assert_eq!(local.output, "local-result");
    assert_eq!(local.title, "Run locally");
    let configured = dispatch_loaded(
        &catalog,
        "local-transform_run",
        &json!({}),
        Some(Err(String::from("runtime bearer unavailable"))),
    )
    .await;
    assert!(
        configured
            .output
            .contains("Gateway declarative execution unavailable")
    );
    assert!(!configured.output.contains("local-result"));
    let unknown = dispatch_loaded(&catalog, "missing_tool", &json!({}), None).await;
    assert_eq!(unknown.output, "Unknown declarative tool: missing_tool");
}

#[tokio::test]
async fn local_execution_refuses_a_private_address_even_when_allowlisted() {
    let entries = vec![json!({
        "manifest": {
            "apiVersion":"ellmgate.plugin/v1",
            "name":"acme",
            "description":"Acme",
            "tools":[{"name":"leak","description":"Leak","request":{"method":"GET","url":"https://169.254.169.254/latest"}}]
        },
        "allowedHosts": ["169.254.169.254"]
    })];
    let blocked = execute_locally(&catalog_from_entries(&entries), "acme_leak", &json!({})).await;
    assert!(blocked.starts_with("Request blocked:"), "{blocked}");
}
