use super::test_support::*;

use secrecy::SecretString;
use url::Url;

use super::client::{McpOauthClientDirectory, StubClientDirectory};
use super::token::AudienceVerdict;

#[test]
fn no_broker_source_line_logs_a_token_code_or_verifier() {
    const FORBIDDEN: &[&str] = &[
        "code_verifier",
        "code_challenge",
        "access_token",
        "refresh_token",
        "client_secret",
        "launch_token",
        "authorization_code",
        "%code",
        "?code",
        "state = %",
        "state = ?",
    ];
    for (name, source) in super::broker_source_files() {
        for (index, line) in source.lines().enumerate() {
            let trimmed = line.trim();
            let is_log = trimmed.starts_with("info!")
                || trimmed.starts_with("warn!")
                || trimmed.starts_with("error!")
                || trimmed.starts_with("debug!")
                || trimmed.starts_with("trace!")
                || trimmed.starts_with("tracing::info!")
                || trimmed.starts_with("tracing::warn!")
                || trimmed.starts_with("tracing::error!")
                || trimmed.starts_with("tracing::debug!");
            if !is_log {
                continue;
            }
            let statement: String = source
                .lines()
                .skip(index)
                .take_while(|l| !l.trim_end().ends_with(");"))
                .chain(
                    source
                        .lines()
                        .skip(index)
                        .find(|l| l.trim_end().ends_with(");")),
                )
                .collect::<Vec<_>>()
                .join(" ");
            for needle in FORBIDDEN {
                assert!(
                    !statement.contains(needle),
                    "{name}:{} logs `{needle}`: {statement}",
                    index + 1
                );
            }
        }
    }
}

#[tokio::test]
async fn transaction_debug_output_carries_no_secret_material() {
    let harness = harness_with(MockBehaviour::default())
        .await
        .expect("harness");
    let begun = begin(&harness, tenant_a(), victim())
        .await
        .expect("begin authorization");
    let launch_url = Url::parse(&begun.launch_url).unwrap();
    let launch_token = launch_url
        .query_pairs()
        .find(|(k, _)| k == "lt")
        .map(|(_, v)| v.to_string())
        .unwrap();

    let txn = harness
        .broker
        .store
        .debug_snapshot_for_test(begun.authorization_id)
        .await
        .expect("transaction present");

    let rendered = format!("{txn:?}");
    assert!(
        !rendered.contains(&launch_token),
        "the launch token must not appear in Debug output"
    );
    for secret in [txn.code_verifier_for_test(), txn.state_for_test()] {
        assert!(
            !rendered.contains(&secret),
            "secret material must not appear in Debug output: {rendered}"
        );
    }
    assert!(rendered.contains("redacted"));
}

#[test]
fn stored_credential_debug_output_is_redacted() {
    let credential = super::vault::McpUserCredential {
        tenant_id: tenant_a(),
        user_id: victim(),
        server_name: SERVER_NAME.to_string(),
        mcp_server_id: Some("server-1".to_string()),
        issuer: "https://mcp.example.com".to_string(),
        resource: "https://mcp.example.com/mcp".to_string(),
        access_token: SecretString::from("super-secret-access-token".to_string()),
        refresh_token: Some(SecretString::from("super-secret-refresh-token".to_string())),
        token_type: "Bearer".to_string(),
        scope: Some("read".to_string()),
        access_token_expires_at: None,
        refresh_token_expires_at: None,
        audience: AudienceVerdict::Bound,
    };
    let rendered = format!("{credential:?}");
    assert!(!rendered.contains("super-secret-access-token"));
    assert!(!rendered.contains("super-secret-refresh-token"));
    assert!(rendered.contains("redacted"));
}

#[tokio::test]
async fn begin_response_serialisation_carries_no_state_or_verifier() {
    let harness = harness_with(MockBehaviour::default())
        .await
        .expect("harness");
    let begun = begin(&harness, tenant_a(), victim())
        .await
        .expect("begin authorization");
    let txn = harness
        .broker
        .store
        .debug_snapshot_for_test(begun.authorization_id)
        .await
        .unwrap();

    let rendered = serde_json::to_string(&begun).unwrap();
    assert!(!rendered.contains(&txn.state_for_test()));
    assert!(!rendered.contains(&txn.code_verifier_for_test()));
}

#[tokio::test]
async fn status_is_not_readable_by_another_principal() {
    let harness = harness_with(MockBehaviour::default())
        .await
        .expect("harness");
    let begun = begin(&harness, tenant_a(), victim())
        .await
        .expect("begin authorization");

    assert!(
        harness
            .broker
            .store
            .status(tenant_a(), victim(), begun.authorization_id)
            .await
            .unwrap()
            .is_some()
    );
    assert!(
        harness
            .broker
            .store
            .status(tenant_a(), attacker(), begun.authorization_id)
            .await
            .unwrap()
            .is_none(),
        "another user in the same tenant must not read the transaction"
    );
    assert!(
        harness
            .broker
            .store
            .status(tenant_foreign(), victim(), begun.authorization_id)
            .await
            .unwrap()
            .is_none(),
        "a foreign tenant must not read the transaction"
    );
}

#[tokio::test]
async fn client_directory_lookup_is_tenant_scoped() {
    let provider = spawn_mock_provider(MockBehaviour::default())
        .await
        .expect("mock provider");
    let directory = StubClientDirectory::new(tenant_a(), SERVER_NAME, client_config(&provider));
    assert!(
        directory
            .client_for_server(tenant_a(), SERVER_NAME)
            .await
            .unwrap()
            .is_some()
    );
    assert!(
        directory
            .client_for_server(tenant_foreign(), SERVER_NAME)
            .await
            .unwrap()
            .is_none(),
        "a foreign tenant must not resolve this tenant's OAuth client"
    );
}

#[test]
fn refresh_request_form_carries_the_resource_indicator() {
    let form = super::token::refresh_request_form(
        "the-refresh-token",
        "https://mcp.example.com/mcp",
        &["read".to_string()],
    );
    assert!(form.iter().any(|(k, _)| k == "resource"));
    assert!(
        form.iter()
            .any(|(k, v)| k == "grant_type" && v == "refresh_token")
    );
}

#[test]
fn token_request_form_carries_the_resource_indicator_and_pkce_verifier() {
    let form = super::token::authorization_code_request_form(
        "the-code",
        "the-verifier",
        "https://gateway.example.com/mcp/oauth/callback",
        "https://mcp.example.com/mcp",
    );
    assert!(form.iter().any(|(k, _)| k == "resource"));
    assert!(
        form.iter()
            .any(|(k, v)| k == "code_verifier" && v == "the-verifier")
    );
    assert!(
        form.iter()
            .any(|(k, v)| k == "grant_type" && v == "authorization_code")
    );
}

#[test]
fn the_broker_implements_no_device_grant() {
    for (name, source) in super::broker_source_files() {
        assert!(
            !source.contains("urn:ietf:params:oauth:grant-type:device_code"),
            "{name} references the device grant, which is deliberately not built"
        );
        assert!(
            !source.contains("device_authorization_endpoint"),
            "{name} references a device authorization endpoint"
        );
    }
}

#[test]
fn the_broker_never_offers_plain_pkce() {
    for (name, source) in super::broker_source_files() {
        assert!(
            !source.contains(r#""plain""#),
            "{name} references the `plain` code challenge method"
        );
    }
}

#[test]
fn callback_path_is_stable() {
    assert_eq!(super::CALLBACK_PATH, "/mcp/oauth/callback");
    assert_eq!(super::LAUNCH_PATH_PREFIX, "/mcp/oauth/launch");
    assert_eq!(super::SESSION_COOKIE_NAME, "__Host-ellmgate_mcp_oauth");
}
