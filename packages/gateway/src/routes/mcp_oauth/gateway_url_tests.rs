use super::test_support::*;

use url::Url;

use super::client::{WireClientEnvelope, console_gateway_url};
use super::{BrokerRefusal, LAUNCH_PATH_PREFIX};

const CONSOLE_GATEWAY_URL: &str = "http://gateway.corp.internal:8787";

fn console_document(gateway_url: Option<&str>) -> serde_json::Value {
    let mut document = serde_json::json!({
        "data": [{
            "id": "c1",
            "label": "Jira",
            "issuer": "https://mcp.atlassian.example/v1",
            "registrationMode": "pre_registered",
            "clientId": "pasted-client-id",
            "tokenEndpointAuthMethod": "none",
            "cimdDocumentUrl": null,
            "redirectUri": "https://gw.example.com/mcp/oauth/callback",
            "defaultScopes": [],
            "supportsRefreshToken": true,
            "enabled": true,
            "serverUrl": "https://jira.example.invalid/mcp",
            "mcpServerId": "11110000-0000-4000-8000-0000000000b1"
        }]
    });
    if let (Some(url), Some(client)) = (
        gateway_url,
        document
            .pointer_mut("/data/0")
            .and_then(serde_json::Value::as_object_mut),
    ) {
        client.insert("gatewayUrl".to_string(), serde_json::json!(url));
    }
    document
}

fn config_from(document: serde_json::Value) -> Option<Url> {
    let envelope: WireClientEnvelope =
        serde_json::from_value(document).expect("the console document must deserialise");
    envelope
        .into_config()
        .expect("readable")
        .expect("one client")
        .gateway_url
}

#[test]
fn the_console_gateway_url_is_read_from_the_client_document() {
    assert_eq!(
        config_from(console_document(Some("https://gw.example.com"))),
        Url::parse("https://gw.example.com").ok()
    );
    assert_eq!(
        config_from(console_document(Some(CONSOLE_GATEWAY_URL))),
        Url::parse(CONSOLE_GATEWAY_URL).ok()
    );
}

#[test]
fn a_document_without_a_console_gateway_url_carries_none() {
    assert_eq!(config_from(console_document(None)), None);
}

#[test]
fn a_console_gateway_url_that_is_not_an_http_origin_is_discarded() {
    for raw in [
        "",
        "gw.example.com",
        "/relative",
        "ftp://gw.example.com",
        "javascript:alert(1)",
        "https://user:secret@gw.example.com",
        "https://gw.example.com/prefix",
        "https://gw.example.com/?x=1",
        "https://gw.example.com/?",
        "https://gw.example.com/#fragment",
    ] {
        assert_eq!(console_gateway_url(raw), None, "{raw}");
        assert_eq!(config_from(console_document(Some(raw))), None, "{raw}");
    }
}

#[test]
fn a_trailing_slash_on_the_console_gateway_url_is_the_same_origin() {
    assert_eq!(
        console_gateway_url("https://gw.example.com/"),
        Url::parse("https://gw.example.com").ok()
    );
}

#[tokio::test]
async fn the_launch_link_is_built_on_the_gateway_url_the_console_supplied() {
    let provider = spawn_mock_provider(MockBehaviour::default())
        .await
        .expect("mock provider");
    let mut config = client_config(&provider);
    config.gateway_url = Url::parse(CONSOLE_GATEWAY_URL).ok();
    config.redirect_uri = format!("{CONSOLE_GATEWAY_URL}/mcp/oauth/callback");
    let harness = harness_with_config(provider, tenant_a(), config)
        .await
        .expect("harness");

    let begun = begin(&harness, tenant_a(), victim())
        .await
        .expect("begin authorization");

    assert!(
        begun
            .launch_url
            .starts_with(&format!("{CONSOLE_GATEWAY_URL}{LAUNCH_PATH_PREFIX}/")),
        "{}",
        begun.launch_url
    );
}

#[tokio::test]
async fn a_redirect_uri_on_another_origin_than_the_console_gateway_url_is_refused() {
    let provider = spawn_mock_provider(MockBehaviour::default())
        .await
        .expect("mock provider");
    let mut config = client_config(&provider);
    config.gateway_url = Url::parse("https://other-gateway.example.com").ok();
    let harness = harness_with_config(provider, tenant_a(), config)
        .await
        .expect("harness");

    let refusal = begin(&harness, tenant_a(), victim())
        .await
        .expect_err("a redirect uri off the console gateway url must refuse");
    assert!(matches!(refusal, BrokerRefusal::ClientUnavailable));
}

#[tokio::test]
async fn a_client_without_a_console_gateway_url_fails_closed() {
    let provider = spawn_mock_provider(MockBehaviour::default())
        .await
        .expect("mock provider");
    let mut config = client_config(&provider);
    config.gateway_url = None;
    let harness = harness_with_config(provider, tenant_a(), config)
        .await
        .expect("harness");
    let sink = CapturedLog::default();
    let subscriber = tracing_subscriber::fmt()
        .with_writer(sink.clone())
        .with_max_level(tracing::Level::WARN)
        .with_ansi(false)
        .finish();
    let capture = tracing::subscriber::set_default(subscriber);

    let refusal = begin(&harness, tenant_a(), victim())
        .await
        .expect_err("no console gateway url must refuse");
    drop(capture);

    assert!(matches!(refusal, BrokerRefusal::ClientUnavailable));
    assert!(
        sink.text()
            .contains("the admin console supplied no gateway url"),
        "{}",
        sink.text()
    );
}
