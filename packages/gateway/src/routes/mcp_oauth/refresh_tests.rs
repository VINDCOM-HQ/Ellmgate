use std::sync::Arc;

use secrecy::{ExposeSecret, SecretString};

use crate::mcp_credentials::{
    McpAudienceBinding, McpCredentialPurpose, McpIssuer, McpRefreshError, McpRefreshOutcome,
    McpRefreshRequest, McpResourceAudience, McpServerId, McpTokenRefresher, NewMcpCredential,
};

use super::client::{McpOauthClientConfig, StubClientDirectory};
use super::egress::EgressGuard;
use super::refresh::BrokeredMcpTokenRefresher;
use super::test_support::{
    CapturedLog, MockBehaviour, MockProvider, SERVER_NAME, client_config, spawn_mock_provider,
    tenant_a, unsigned_jwt_with_audience,
};

const PRESENTED_REFRESH_TOKEN: &str = "rt_liverefreshmaterial";
const CLIENT_SECRET: &str = "pasted-client-secret";
const ROTATED_REFRESH_TOKEN: &str = "refresh-abc";

fn refresher(config: McpOauthClientConfig, egress: EgressGuard) -> BrokeredMcpTokenRefresher {
    BrokeredMcpTokenRefresher::new(
        super::broker_http_client(),
        egress,
        Arc::new(StubClientDirectory::new(tenant_a(), SERVER_NAME, config)),
    )
}

fn audience_of(provider: &MockProvider) -> String {
    format!("{}/mcp", provider.base.origin().ascii_serialization())
}

fn request_for(provider: &MockProvider) -> McpRefreshRequest {
    request_named(SERVER_NAME, &audience_of(provider))
}

fn request_named(server_name: &str, audience: &str) -> McpRefreshRequest {
    McpRefreshRequest {
        tenant: tenant_a(),
        mcp_server_id: McpServerId::parse("server-1").unwrap(),
        server_name: server_name.to_string(),
        purpose: McpCredentialPurpose::default_purpose(),
        audience: McpResourceAudience::canonicalise(audience).unwrap(),
        issuer: McpIssuer::canonicalise(
            &url::Url::parse(audience)
                .unwrap()
                .origin()
                .ascii_serialization(),
        )
        .unwrap(),
        scope: Some("read write".to_string()),
        refresh_token: SecretString::from(PRESENTED_REFRESH_TOKEN),
        refresh_token_expires_at: Some(chrono::Utc::now() + chrono::Duration::days(30)),
    }
}

struct Refreshed {
    provider: MockProvider,
    credential: Result<NewMcpCredential, Verdict>,
    log: String,
}

async fn refresh_with(behaviour: MockBehaviour) -> Refreshed {
    let provider = spawn_mock_provider(behaviour).await.expect("mock provider");
    let config = client_config(&provider);
    let sink = CapturedLog::default();
    let subscriber = tracing_subscriber::fmt()
        .with_writer(sink.clone())
        .with_max_level(tracing::Level::WARN)
        .with_ansi(false)
        .finish();
    let capture = tracing::subscriber::set_default(subscriber);
    let outcome = refresher(config, EgressGuard::allowing_private())
        .refresh(request_for(&provider))
        .await;
    drop(capture);
    Refreshed {
        provider,
        credential: flatten(outcome),
        log: sink.text(),
    }
}

#[derive(Debug, PartialEq, Eq)]
enum Verdict {
    PermanentlyRejected,
    Failed(McpRefreshError),
}

fn flatten(
    outcome: Result<McpRefreshOutcome, McpRefreshError>,
) -> Result<NewMcpCredential, Verdict> {
    match outcome {
        Ok(McpRefreshOutcome::Rotated(credential)) => Ok(credential),
        Ok(McpRefreshOutcome::PermanentlyRejected) => Err(Verdict::PermanentlyRejected),
        Err(error) => Err(Verdict::Failed(error)),
    }
}

fn form_value<'a>(form: &'a [(String, String)], key: &str) -> Option<&'a str> {
    form.iter()
        .find(|(name, _)| name == key)
        .map(|(_, value)| value.as_str())
}

#[tokio::test]
async fn a_refresh_replaces_the_access_token_and_presents_the_refresh_grant() {
    let refreshed = refresh_with(MockBehaviour::default()).await;
    let provider = refreshed.provider;
    let credential = refreshed
        .credential
        .expect("a well-formed refresh response yields a credential");

    assert_eq!(
        credential.access_token.expose_secret(),
        unsigned_jwt_with_audience(&audience_of(&provider)),
        "the refreshed access token is the one the authorisation server just issued"
    );
    assert!(
        credential.access_token_expires_at.is_some(),
        "expires_in must become a stored expiry, or the row would never be refreshed again"
    );
    assert_eq!(credential.audience.as_str(), audience_of(&provider));
    assert_eq!(
        credential.audience_binding,
        McpAudienceBinding::ProviderAsserted
    );
    assert_eq!(credential.scope.as_deref(), Some("read write"));

    let forms = provider.token_request_forms();
    assert_eq!(forms.len(), 1, "exactly one token request was made");
    assert_eq!(
        form_value(&forms[0], "grant_type"),
        Some("refresh_token"),
        "RFC 6749 section 6 names the grant"
    );
    assert_eq!(
        form_value(&forms[0], "refresh_token"),
        Some(PRESENTED_REFRESH_TOKEN)
    );
    assert_eq!(
        form_value(&forms[0], "resource"),
        Some(audience_of(&provider).as_str()),
        "the resource indicator must survive the refresh grant"
    );
    assert_eq!(form_value(&forms[0], "scope"), Some("read write"));
    assert_eq!(
        provider.token_request_accept_headers()[0].as_deref(),
        Some("application/json"),
        "github answers form-encoded unless the request asks for json"
    );
}

#[tokio::test]
async fn a_rotated_refresh_token_is_the_one_stored() {
    let credential = refresh_with(MockBehaviour {
        token_issues_refresh: true,
        ..MockBehaviour::default()
    })
    .await
    .credential
    .expect("credential");

    assert_eq!(
        credential
            .refresh_token
            .as_ref()
            .map(|token| token.expose_secret()),
        Some(ROTATED_REFRESH_TOKEN),
        "storing the presented token after the provider rotated it guarantees the next refresh \
         fails"
    );
}

#[tokio::test]
async fn a_provider_that_rotates_nothing_keeps_the_refresh_token_it_was_given() {
    let provider = spawn_mock_provider(MockBehaviour::default())
        .await
        .expect("mock provider");
    let request = request_for(&provider);
    let stored_expiry = request.refresh_token_expires_at;

    let outcome = refresher(client_config(&provider), EgressGuard::allowing_private())
        .refresh(request)
        .await;
    let credential = flatten(outcome).expect("credential");

    assert_eq!(
        credential
            .refresh_token
            .as_ref()
            .map(|token| token.expose_secret()),
        Some(PRESENTED_REFRESH_TOKEN),
        "a refresh response that omits refresh_token leaves the presented one in force; storing \
         none would strand the credential at its next expiry"
    );
    assert_eq!(
        credential.refresh_token_expires_at, stored_expiry,
        "the stored refresh expiry survives a refresh that did not rotate the token"
    );
    assert!(stored_expiry.is_some(), "the fixture carries an expiry");
}

#[tokio::test]
async fn a_dead_refresh_token_is_a_permanent_rejection_even_when_the_body_carries_a_token() {
    let refreshed = refresh_with(MockBehaviour {
        token_status: Some(200),
        token_body_raw: Some(
            r#"{"access_token":"smuggled","token_type":"Bearer","error":"invalid_grant"}"#
                .to_string(),
        ),
        ..MockBehaviour::default()
    })
    .await;

    assert_eq!(
        refreshed.credential.err(),
        Some(Verdict::PermanentlyRejected),
        "a dead refresh token must mark the credential for re-authorisation, and an error field \
         refuses the whole document whatever else it carries"
    );
}

#[tokio::test]
async fn a_non_fatal_oauth_error_is_transient_so_the_stored_credential_survives() {
    let refreshed = refresh_with(MockBehaviour {
        token_status: Some(200),
        token_body_raw: Some(
            r#"{"access_token":"smuggled","error":"temporarily_unavailable"}"#.to_string(),
        ),
        ..MockBehaviour::default()
    })
    .await;

    assert_eq!(
        refreshed.credential.err(),
        Some(Verdict::Failed(McpRefreshError::Rejected)),
        "only a rejection of the grant itself may destroy stored material"
    );
}

#[tokio::test]
async fn a_token_endpoint_that_is_unwell_is_transient_not_a_rejection() {
    let refreshed = refresh_with(MockBehaviour {
        token_status: Some(503),
        token_content_type: Some("text/html".to_string()),
        token_body_raw: Some("<html>upstream is unwell</html>".to_string()),
        ..MockBehaviour::default()
    })
    .await;

    assert_eq!(
        refreshed.credential.err(),
        Some(Verdict::Failed(McpRefreshError::Unavailable))
    );
}

#[tokio::test]
async fn an_authorisation_server_that_cannot_be_reached_is_transient_not_a_rejection() {
    let provider = spawn_mock_provider(MockBehaviour::default())
        .await
        .expect("mock provider");
    let unreachable = McpOauthClientConfig {
        issuer: "http://127.0.0.1:1".to_string(),
        server_url: "http://127.0.0.1:1/mcp".to_string(),
        ..client_config(&provider)
    };
    let outcome = refresher(unreachable, EgressGuard::allowing_private())
        .refresh(request_named(SERVER_NAME, "http://127.0.0.1:1/mcp"))
        .await;

    assert_eq!(
        flatten(outcome).err(),
        Some(Verdict::Failed(McpRefreshError::Unavailable)),
        "a network failure must never be reported as a dead grant"
    );
}

#[tokio::test]
async fn an_access_token_bound_to_a_foreign_resource_is_never_stored() {
    let refreshed = refresh_with(MockBehaviour {
        token_access_token: Some(unsigned_jwt_with_audience(
            "https://mcp.attacker.example.com",
        )),
        ..MockBehaviour::default()
    })
    .await;

    assert_eq!(
        refreshed.credential.err(),
        Some(Verdict::Failed(McpRefreshError::Malformed)),
        "a token minted for another resource must never be stored against this one"
    );
}

#[tokio::test]
async fn an_opaque_access_token_is_stored_as_gateway_bound_not_refused() {
    let credential = refresh_with(MockBehaviour {
        token_access_token: Some("gho_opaquegithubtoken".to_string()),
        ..MockBehaviour::default()
    })
    .await
    .credential
    .expect("an opaque token is still a credential");

    assert_eq!(
        credential.audience_binding,
        McpAudienceBinding::GatewayOnly,
        "github issues an opaque token that asserts no audience; the binding is labelled, not \
         refused"
    );
}

#[tokio::test]
async fn a_server_the_console_no_longer_offers_is_unconfigured_not_a_rejection() {
    let provider = spawn_mock_provider(MockBehaviour::default())
        .await
        .expect("mock provider");
    let outcome = refresher(client_config(&provider), EgressGuard::allowing_private())
        .refresh(request_named(
            "a-server-with-no-oauth-client",
            &audience_of(&provider),
        ))
        .await;

    assert_eq!(
        flatten(outcome).err(),
        Some(Verdict::Failed(McpRefreshError::Unconfigured)),
        "a credential must not be destroyed because an administrator unlinked its oauth client"
    );
    assert!(provider.token_request_forms().is_empty());
}

#[tokio::test]
async fn a_disabled_oauth_client_is_unconfigured_and_is_never_presented_the_token() {
    let provider = spawn_mock_provider(MockBehaviour::default())
        .await
        .expect("mock provider");
    let disabled = McpOauthClientConfig {
        enabled: false,
        ..client_config(&provider)
    };

    let outcome = refresher(disabled, EgressGuard::allowing_private())
        .refresh(request_for(&provider))
        .await;

    assert_eq!(
        flatten(outcome).err(),
        Some(Verdict::Failed(McpRefreshError::Unconfigured))
    );
    assert!(provider.token_request_forms().is_empty());
}

#[tokio::test]
async fn a_client_that_no_longer_names_the_stored_resource_is_refused_before_the_token_is_presented()
 {
    let provider = spawn_mock_provider(MockBehaviour::default())
        .await
        .expect("mock provider");
    let repointed = McpOauthClientConfig {
        server_url: "https://mcp.elsewhere.example.com/mcp".to_string(),
        ..client_config(&provider)
    };

    let outcome = refresher(repointed, EgressGuard::allowing_private())
        .refresh(request_for(&provider))
        .await;

    assert_eq!(
        flatten(outcome).err(),
        Some(Verdict::Failed(McpRefreshError::Unconfigured)),
        "presenting a refresh token to an authorisation server discovered from a different \
         resource is audience confusion"
    );
    assert!(
        provider.token_request_forms().is_empty(),
        "nothing may be presented once the configuration and the stored audience disagree"
    );
}

#[tokio::test]
async fn a_refresh_grant_is_never_presented_to_an_issuer_other_than_the_one_that_issued_it() {
    let provider = spawn_mock_provider(MockBehaviour::default())
        .await
        .expect("mock provider");
    let request = McpRefreshRequest {
        issuer: McpIssuer::canonicalise("https://auth.previous.example.com").unwrap(),
        ..request_for(&provider)
    };

    let outcome = refresher(client_config(&provider), EgressGuard::allowing_private())
        .refresh(request)
        .await;

    assert_eq!(
        flatten(outcome).err(),
        Some(Verdict::PermanentlyRejected),
        "a grant bound to an authorisation server the console no longer configures can never be          presented again, so the principal must authorise afresh"
    );
    assert_eq!(
        provider.metadata_request_count(),
        0,
        "the stored issuer is compared before any request leaves the gateway"
    );
    assert!(provider.token_request_forms().is_empty());
}

#[tokio::test]
async fn a_rotated_credential_stays_bound_to_the_issuer_that_issued_the_grant() {
    let refreshed = refresh_with(MockBehaviour::default()).await;
    let credential = refreshed.credential.expect("rotated");
    assert_eq!(
        credential.issuer.as_ref().map(McpIssuer::as_str),
        Some(
            refreshed
                .provider
                .base
                .origin()
                .ascii_serialization()
                .as_str()
        )
    );
}

#[tokio::test]
async fn a_basic_client_authenticates_once_with_form_encoded_credentials() {
    let provider = spawn_mock_provider(MockBehaviour::default())
        .await
        .expect("mock provider");
    let basic = McpOauthClientConfig {
        client_id: "client:one".to_string(),
        client_secret: Some(SecretString::from("se cret+/".to_string())),
        token_endpoint_auth_method: "client_secret_basic".to_string(),
        ..client_config(&provider)
    };

    let outcome = refresher(basic, EgressGuard::allowing_private())
        .refresh(request_for(&provider))
        .await;
    assert!(flatten(outcome).is_ok());

    let forms = provider.token_request_forms();
    assert_eq!(form_value(&forms[0], "client_id"), None);
    assert_eq!(form_value(&forms[0], "client_secret"), None);
    let header = provider.token_authorization_headers()[0]
        .clone()
        .expect("basic header");
    let encoded = header.strip_prefix("Basic ").expect("basic scheme");
    let decoded = String::from_utf8(
        base64::Engine::decode(&base64::engine::general_purpose::STANDARD, encoded).unwrap(),
    )
    .unwrap();
    assert_eq!(decoded, "client%3Aone:se+cret%2B%2F");
}

#[tokio::test]
async fn an_unknown_client_auth_method_fails_closed_before_the_grant_is_presented() {
    let provider = spawn_mock_provider(MockBehaviour::default())
        .await
        .expect("mock provider");
    let unknown = McpOauthClientConfig {
        token_endpoint_auth_method: "private_key_jwt".to_string(),
        ..client_config(&provider)
    };

    let outcome = refresher(unknown, EgressGuard::allowing_private())
        .refresh(request_for(&provider))
        .await;

    assert_eq!(
        flatten(outcome).err(),
        Some(Verdict::Failed(McpRefreshError::Unconfigured))
    );
    assert!(provider.token_request_forms().is_empty());
}

#[tokio::test]
async fn an_authorisation_server_that_is_not_a_permitted_egress_target_is_never_contacted() {
    let provider = spawn_mock_provider(MockBehaviour::default())
        .await
        .expect("mock provider");

    let outcome = refresher(client_config(&provider), EgressGuard::public_only())
        .refresh(request_for(&provider))
        .await;

    assert_eq!(
        flatten(outcome).err(),
        Some(Verdict::Failed(McpRefreshError::Unavailable))
    );
    assert_eq!(
        provider.metadata_request_count(),
        0,
        "a loopback authorisation server must be refused before any request leaves the gateway"
    );
    assert!(provider.token_request_forms().is_empty());
}

#[tokio::test]
async fn a_dead_grant_is_recorded_without_the_material_it_presented() {
    let hostile = r#"{"error":"invalid_grant","error_description":"tenant=00000000 leaked <script>alert(1)</script> SELECT * FROM mcp_user_credentials"}"#;
    let refreshed = refresh_with(MockBehaviour {
        token_status: Some(400),
        token_body_raw: Some(hostile.to_string()),
        ..MockBehaviour::default()
    })
    .await;

    assert_eq!(
        refreshed.credential.err(),
        Some(Verdict::PermanentlyRejected)
    );
    assert!(
        refreshed.log.contains("mcp_credential_refresh_grant_dead"),
        "an administrator must be able to see why a stored grant was given up on: {}",
        refreshed.log
    );
    assert!(
        refreshed.log.contains("server-1"),
        "the record must name the credential it belongs to: {}",
        refreshed.log
    );
    for forbidden in [
        PRESENTED_REFRESH_TOKEN,
        CLIENT_SECRET,
        "leaked",
        "<script>",
        "SELECT",
        "mcp_user_credentials",
    ] {
        assert!(
            !refreshed.log.contains(forbidden),
            "a refresh log line carried {forbidden:?}: {}",
            refreshed.log
        );
    }
}

#[test]
fn the_gateway_binary_wires_a_refresher_that_can_actually_refresh() {
    const MAIN: &str = include_str!("../../server.rs");

    assert!(
        MAIN.contains("BrokeredMcpTokenRefresher::new"),
        "the credential vault must be built with a refresher that speaks the refresh grant"
    );
    assert!(
        !MAIN.contains("UnconfiguredMcpTokenRefresher"),
        "wiring the unconfigured refresher makes every per-user credential unusable the moment \
         its access token nears expiry"
    );
}
