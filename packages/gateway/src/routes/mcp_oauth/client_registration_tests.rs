use super::test_support::*;

use super::client::{
    ClientIdentityRequest, IdentityError, McpOauthClientConfig, RegistrationError,
    RegistrationMode, register_dynamic_client, resolve_client_identity,
};
use super::egress::EgressGuard;
use super::{
    BeginAuthorizationRequest, BrokerRefusal, CallbackParams, begin_authorization,
    complete_callback,
};

const REFUSAL_DIAGNOSTIC: &str = "registration-diagnostic-that-must-not-reach-a-browser";

fn dcr_config(provider: &MockProvider) -> McpOauthClientConfig {
    McpOauthClientConfig {
        registration_mode: RegistrationMode::Dcr,
        client_id: String::new(),
        client_secret: None,
        token_endpoint_auth_method: "none".to_string(),
        ..client_config(provider)
    }
}

fn registration_endpoint(provider: &MockProvider) -> String {
    format!("{}/register", provider.base.origin().ascii_serialization())
}

async fn identity_for(
    provider: &MockProvider,
    tenant: crate::ids::TenantId,
    config: &McpOauthClientConfig,
    cimd_supported: bool,
) -> Result<super::client::ClientIdentity, IdentityError> {
    resolve_client_identity(
        &super::broker_http_client(),
        &EgressGuard::allowing_private(),
        ClientIdentityRequest {
            tenant,
            config,
            registration_endpoint: Some(&registration_endpoint(provider)),
            cimd_supported,
        },
    )
    .await
}

#[tokio::test]
async fn a_dcr_client_with_no_client_id_registers_and_uses_the_issued_credentials() {
    let provider = spawn_mock_provider(MockBehaviour::default())
        .await
        .expect("mock provider");
    let config = dcr_config(&provider);
    let harness = harness_with_config(provider, tenant_a(), config)
        .await
        .expect("harness");

    let begun = begin(&harness, tenant_a(), victim())
        .await
        .expect("begin authorization");
    let (authorize_url, session) = launch(&harness, &begun).await.expect("launch");
    let origin = harness.provider.base.origin().ascii_serialization();

    let registrations = harness.provider.registration_requests();
    assert_eq!(
        registrations.len(),
        1,
        "an empty client id on a dcr client must drive one RFC 7591 registration"
    );
    let request = &registrations[0];
    assert_eq!(
        request.get("redirect_uris"),
        Some(&serde_json::json!([format!(
            "{GATEWAY_URL}/mcp/oauth/callback"
        )])),
        "the registration must claim the gateway callback and nothing else"
    );
    assert_eq!(
        request.get("response_types"),
        Some(&serde_json::json!(["code"])),
        "only the authorization code response type is registered"
    );
    assert_eq!(
        request.get("client_name").and_then(|v| v.as_str()),
        Some("Jira")
    );
    assert_eq!(
        request.get("scope").and_then(|v| v.as_str()),
        Some("read write"),
        "the registration asks for the administrator's configured scopes"
    );

    let client_id = authorize_url
        .query_pairs()
        .find(|(key, _)| key == "client_id")
        .map(|(_, value)| value.to_string());
    assert_eq!(
        client_id.as_deref(),
        Some(format!("{DCR_CLIENT_ID_PREFIX}1").as_str()),
        "the authorization request must carry the dynamically issued client id"
    );

    complete_callback(
        &harness.broker,
        Some(session),
        CallbackParams {
            code: Some("code".to_string()),
            state: Some(state_of(&authorize_url).expect("authorize url carries state")),
            iss: Some(origin),
            error: None,
            error_description: None,
        },
    )
    .await
    .expect("a dynamically registered client completes the round trip");

    let forms = harness.provider.token_request_forms();
    assert_eq!(forms.len(), 1, "exactly one token request was made");
    let value_of = |name: &str| {
        forms[0]
            .iter()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.clone())
    };
    assert_eq!(
        value_of("client_id").as_deref(),
        Some(format!("{DCR_CLIENT_ID_PREFIX}1").as_str())
    );
    assert_eq!(
        value_of("client_secret").as_deref(),
        Some(format!("{DCR_CLIENT_SECRET_PREFIX}1").as_str()),
        "the secret the authorisation server issued at registration is the one used to redeem"
    );
    assert_eq!(harness.vault.len(), 1, "the credential is stored");
}

#[tokio::test]
async fn a_dynamic_registration_is_never_reused_across_tenants() {
    let provider = spawn_mock_provider(MockBehaviour::default())
        .await
        .expect("mock provider");
    let config = dcr_config(&provider);

    let first = identity_for(&provider, tenant_a(), &config, false)
        .await
        .expect("the first tenant registers");
    assert_eq!(first.client_id, format!("{DCR_CLIENT_ID_PREFIX}1"));
    assert_eq!(provider.registration_requests().len(), 1);

    let cached = identity_for(&provider, tenant_a(), &config, false)
        .await
        .expect("the first tenant reuses its own registration");
    assert_eq!(
        cached.client_id, first.client_id,
        "the same tenant against the same issuer reuses its cached registration"
    );
    assert_eq!(
        provider.registration_requests().len(),
        1,
        "a cache hit must not re-register"
    );

    let foreign = identity_for(&provider, tenant_foreign(), &config, false)
        .await
        .expect("a second tenant registers in its own right");
    assert_ne!(
        foreign.client_id, first.client_id,
        "a foreign tenant must never inherit another tenant's oauth client identity"
    );
    assert_eq!(
        foreign.client_id,
        format!("{DCR_CLIENT_ID_PREFIX}2"),
        "the foreign tenant gets the credentials the authorisation server issued to it"
    );
    assert_eq!(
        provider.registration_requests().len(),
        2,
        "a foreign tenant against the same issuer must drive its own registration"
    );
}

#[tokio::test]
async fn two_client_rows_against_one_issuer_do_not_share_a_registration() {
    let provider = spawn_mock_provider(MockBehaviour::default())
        .await
        .expect("mock provider");
    let jira = dcr_config(&provider);
    let confluence = McpOauthClientConfig {
        id: "client-2".to_string(),
        label: "Confluence".to_string(),
        default_scopes: vec!["admin".to_string()],
        ..dcr_config(&provider)
    };

    let first = identity_for(&provider, tenant_a(), &jira, false)
        .await
        .expect("the first client row registers");
    let second = identity_for(&provider, tenant_a(), &confluence, false)
        .await
        .expect("the second client row registers in its own right");

    assert_ne!(
        first.client_id, second.client_id,
        "a registration is minted for one configured client, not for a whole issuer"
    );
    let registrations = provider.registration_requests();
    assert_eq!(
        registrations.len(),
        2,
        "a second client row against the same issuer must register for itself"
    );
    assert_eq!(
        registrations[1].get("client_name").and_then(|v| v.as_str()),
        Some("Confluence"),
        "the consent screen must name the client the administrator configured"
    );
    assert_eq!(
        registrations[1].get("scope").and_then(|v| v.as_str()),
        Some("admin"),
        "the second client row registers its own scopes, not the first row's"
    );
}

#[tokio::test]
async fn a_pre_registered_client_id_short_circuits_dynamic_registration() {
    let provider = spawn_mock_provider(MockBehaviour::default())
        .await
        .expect("mock provider");
    let mut config = dcr_config(&provider);
    config.client_id = "administrator-pasted-client-id".to_string();

    let identity = identity_for(&provider, tenant_a(), &config, true)
        .await
        .expect("a pasted client id resolves without registering");

    assert_eq!(identity.client_id, "administrator-pasted-client-id");
    assert!(
        provider.registration_requests().is_empty(),
        "client information the administrator already holds takes priority over registration"
    );
}

#[tokio::test]
async fn a_pinned_cimd_client_does_not_silently_fall_back_to_dynamic_registration() {
    let provider = spawn_mock_provider(MockBehaviour::default())
        .await
        .expect("mock provider");
    let mut config = client_config(&provider);
    config.registration_mode = RegistrationMode::Cimd;
    config.cimd_document_url = Some(format!("{GATEWAY_URL}/.well-known/mcp-client"));
    config.client_id = String::new();
    config.client_secret = None;
    config.token_endpoint_auth_method = "none".to_string();

    let refusal = identity_for(&provider, tenant_a(), &config, false)
        .await
        .expect_err("an authorisation server without CIMD support must refuse a CIMD client");

    assert_eq!(refusal, IdentityError::CimdUnsupported);
    assert!(
        provider.registration_requests().is_empty(),
        "an administrator's pinned registration mode is never downgraded to registration by \
         the authorisation server's own advertisement"
    );
}

#[tokio::test]
async fn a_cimd_client_uses_the_document_url_when_the_server_advertises_support() {
    let provider = spawn_mock_provider(MockBehaviour::default())
        .await
        .expect("mock provider");
    let mut config = client_config(&provider);
    config.registration_mode = RegistrationMode::Cimd;
    config.cimd_document_url = Some(format!("{GATEWAY_URL}/.well-known/mcp-client"));
    config.client_id = String::new();
    config.client_secret = None;
    config.token_endpoint_auth_method = "none".to_string();

    let identity = identity_for(&provider, tenant_a(), &config, true)
        .await
        .expect("an advertised CIMD server accepts the hosted document as the client id");

    assert_eq!(
        identity.client_id,
        format!("{GATEWAY_URL}/.well-known/mcp-client")
    );
    assert!(
        identity.client_secret.is_none(),
        "a CIMD client is a public client"
    );
    assert!(
        provider.registration_requests().is_empty(),
        "CIMD is preferred over dynamic registration when the server supports it"
    );
}

#[tokio::test]
async fn an_authorisation_server_offering_no_registration_endpoint_refuses_a_dcr_client() {
    let provider = spawn_mock_provider(MockBehaviour {
        registration_endpoint_absent: true,
        ..MockBehaviour::default()
    })
    .await
    .expect("mock provider");
    let config = dcr_config(&provider);
    let harness = harness_with_config(provider, tenant_a(), config)
        .await
        .expect("harness");

    let refusal = begin_authorization(
        &harness.broker,
        tenant_a(),
        victim(),
        BeginAuthorizationRequest {
            server: SERVER_NAME.to_string(),
        },
    )
    .await
    .expect_err("a dcr client with nowhere to register must refuse");

    assert!(
        matches!(refusal, BrokerRefusal::ClientUnavailable),
        "expected ClientUnavailable, got {refusal:?}"
    );
    assert_eq!(harness.vault.len(), 0);
}

#[tokio::test]
async fn a_refused_registration_never_echoes_the_authorisation_server_response() {
    let provider = spawn_mock_provider(MockBehaviour {
        registration_status: Some(400),
        registration_body_raw: Some(format!(
            r#"{{"error":"invalid_redirect_uri","error_description":"{REFUSAL_DIAGNOSTIC}"}}"#
        )),
        ..MockBehaviour::default()
    })
    .await
    .expect("mock provider");

    let error = register_dynamic_client(
        &super::broker_http_client(),
        &EgressGuard::allowing_private(),
        &registration_endpoint(&provider),
        &format!("{GATEWAY_URL}/mcp/oauth/callback"),
        &[],
        "Jira",
    )
    .await
    .expect_err("a 400 from the registration endpoint is a refusal");
    assert_eq!(error, RegistrationError::Refused);
    assert!(
        !error.to_string().contains(REFUSAL_DIAGNOSTIC),
        "the authorisation server's response body must not travel inside the error"
    );

    let config = dcr_config(&provider);
    let harness = harness_with_config(provider, tenant_a(), config)
        .await
        .expect("harness");
    let refusal = begin_authorization(
        &harness.broker,
        tenant_a(),
        victim(),
        BeginAuthorizationRequest {
            server: SERVER_NAME.to_string(),
        },
    )
    .await
    .expect_err("a refused registration must refuse the authorisation");

    assert!(matches!(refusal, BrokerRefusal::ClientUnavailable));
    assert!(
        !refusal.browser_message().contains(REFUSAL_DIAGNOSTIC)
            && !refusal.code().contains(REFUSAL_DIAGNOSTIC),
        "nothing the authorisation server said may reach the browser page"
    );
}

#[tokio::test]
async fn a_registration_response_that_is_not_a_document_is_unreadable() {
    for body in [
        "<html>not a registration response</html>".to_string(),
        r#"{"client_id":"   "}"#.to_string(),
        r#"{"client_secret":"only-a-secret"}"#.to_string(),
    ] {
        let provider = spawn_mock_provider(MockBehaviour {
            registration_body_raw: Some(body.clone()),
            ..MockBehaviour::default()
        })
        .await
        .expect("mock provider");

        let error = register_dynamic_client(
            &super::broker_http_client(),
            &EgressGuard::allowing_private(),
            &registration_endpoint(&provider),
            &format!("{GATEWAY_URL}/mcp/oauth/callback"),
            &[],
            "Jira",
        )
        .await
        .expect_err("a registration response without a usable client id is unreadable");
        assert_eq!(
            error,
            RegistrationError::Unreadable,
            "{body} must be refused as unreadable"
        );
    }
}

#[tokio::test]
async fn an_oversized_registration_document_is_refused() {
    let padding = "a".repeat(96 * 1024);
    let provider = spawn_mock_provider(MockBehaviour {
        registration_body_raw: Some(format!(
            r#"{{"client_id":"issued","client_name":"{padding}"}}"#
        )),
        ..MockBehaviour::default()
    })
    .await
    .expect("mock provider");

    let error = register_dynamic_client(
        &super::broker_http_client(),
        &EgressGuard::allowing_private(),
        &registration_endpoint(&provider),
        &format!("{GATEWAY_URL}/mcp/oauth/callback"),
        &[],
        "Jira",
    )
    .await
    .expect_err("a registration document past the cap must be refused");
    assert_eq!(error, RegistrationError::Unreadable);
}

#[tokio::test]
async fn a_registration_endpoint_that_is_not_a_url_is_refused_before_any_request() {
    let error = register_dynamic_client(
        &super::broker_http_client(),
        &EgressGuard::allowing_private(),
        "not a url",
        &format!("{GATEWAY_URL}/mcp/oauth/callback"),
        &[],
        "Jira",
    )
    .await
    .expect_err("an unparseable registration endpoint must be refused");
    assert_eq!(error, RegistrationError::EgressRefused);
}

#[test]
fn the_registration_request_is_the_rfc_7591_public_client_document() {
    let scopes = vec!["repo".to_string(), "read:org".to_string()];
    let body = serde_json::to_value(super::client::RegistrationRequest::public_client(
        "Ellmgate",
        "https://gateway.example.com/oauth/callback",
        &scopes,
    ))
    .expect("encode");
    assert_eq!(
        body,
        serde_json::json!({
            "client_name": "Ellmgate",
            "redirect_uris": ["https://gateway.example.com/oauth/callback"],
            "grant_types": ["authorization_code", "refresh_token"],
            "response_types": ["code"],
            "token_endpoint_auth_method": "none",
            "application_type": "web",
            "scope": "repo read:org"
        })
    );
}
