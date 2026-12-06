use super::test_support::*;

use super::egress::EgressGuard;
use super::token::{
    PresentedGrant, RefusedExchange, TokenExchange, TokenRefusal, TokenResponse,
    authorization_code_request_form, exchange, exchange_reporting_grant, refresh_request_form,
};
use super::{BrokerRefusal, CallbackParams, complete_callback};

const TOKEN_DIAGNOSTIC: &str = "token-diagnostic-that-must-not-reach-a-browser";

fn token_endpoint(provider: &MockProvider) -> String {
    format!("{}/token", provider.base.origin().ascii_serialization())
}

fn resource_of(provider: &MockProvider) -> String {
    format!("{}/mcp", provider.base.origin().ascii_serialization())
}

async fn exchange_authorization_code(
    provider: &MockProvider,
) -> Result<TokenResponse, TokenRefusal> {
    let endpoint = token_endpoint(provider);
    let resource = resource_of(provider);
    let redirect_uri = format!("{GATEWAY_URL}/mcp/oauth/callback");
    exchange(
        &super::broker_http_client(),
        &EgressGuard::allowing_private(),
        TokenExchange {
            token_endpoint: &endpoint,
            form: authorization_code_request_form(
                "provider-code",
                "a-verifier-of-sufficient-length-for-pkce-0001",
                &redirect_uri,
                &resource,
            ),
            client_id: "client-1",
            client_secret: None,
            token_endpoint_auth_method: "none",
            resource: &resource,
        },
    )
    .await
}

async fn exchange_refresh_grant_at(
    http: &reqwest::Client,
    endpoint: &str,
) -> Result<TokenResponse, RefusedExchange> {
    let resource = "https://mcp.example.com/mcp";
    exchange_reporting_grant(
        http,
        &EgressGuard::allowing_private(),
        TokenExchange {
            token_endpoint: endpoint,
            form: refresh_request_form("a-refresh-token", resource, &[]),
            client_id: "client-1",
            client_secret: None,
            token_endpoint_auth_method: "none",
            resource,
        },
    )
    .await
}

async fn exchange_refresh_grant(provider: &MockProvider) -> Result<TokenResponse, RefusedExchange> {
    exchange_refresh_grant_at(&super::broker_http_client(), &token_endpoint(provider)).await
}

async fn exchange_refresh_token(provider: &MockProvider) -> Result<TokenResponse, TokenRefusal> {
    let endpoint = token_endpoint(provider);
    let resource = resource_of(provider);
    exchange(
        &super::broker_http_client(),
        &EgressGuard::allowing_private(),
        TokenExchange {
            token_endpoint: &endpoint,
            form: refresh_request_form("a-refresh-token", &resource, &["read".to_string()]),
            client_id: "client-1",
            client_secret: None,
            token_endpoint_auth_method: "none",
            resource: &resource,
        },
    )
    .await
}

#[tokio::test]
async fn a_form_encoded_oauth_error_returned_with_two_hundred_is_named_not_unreadable() {
    let provider = spawn_mock_provider(MockBehaviour {
        token_status: Some(200),
        token_content_type: Some("application/x-www-form-urlencoded; charset=utf-8".to_string()),
        token_body_raw: Some(format!(
            "error=incorrect_client_credentials&error_description={TOKEN_DIAGNOSTIC}"
        )),
        ..MockBehaviour::default()
    })
    .await
    .expect("mock provider");

    let refusal = exchange_authorization_code(&provider)
        .await
        .expect_err("an oauth error body is never a successful exchange");

    assert_eq!(
        refusal,
        TokenRefusal::ProviderRejected,
        "a form-encoded RFC 6749 section 5.2 error body must name the provider's rejection, not \
         be reported as an unreadable document"
    );
    assert!(
        !refusal.to_string().contains(TOKEN_DIAGNOSTIC),
        "the provider's error_description must not travel inside the refusal"
    );
}

#[tokio::test]
async fn a_json_oauth_error_returned_with_two_hundred_is_not_a_success() {
    let provider = spawn_mock_provider(MockBehaviour {
        token_status: Some(200),
        token_body_raw: Some(format!(
            r#"{{"error":"invalid_grant","error_description":"{TOKEN_DIAGNOSTIC}"}}"#
        )),
        ..MockBehaviour::default()
    })
    .await
    .expect("mock provider");

    let refusal = exchange_authorization_code(&provider)
        .await
        .expect_err("an oauth error body is never a successful exchange");

    assert_eq!(refusal, TokenRefusal::ProviderRejected);
    assert!(!refusal.to_string().contains(TOKEN_DIAGNOSTIC));
}

#[tokio::test]
async fn an_oauth_error_wins_over_an_access_token_in_the_same_document() {
    let provider = spawn_mock_provider(MockBehaviour {
        token_status: Some(200),
        token_body_raw: Some(
            r#"{"access_token":"smuggled","token_type":"Bearer","error":"invalid_grant"}"#
                .to_string(),
        ),
        ..MockBehaviour::default()
    })
    .await
    .expect("mock provider");

    let refusal = exchange_authorization_code(&provider)
        .await
        .expect_err("a document naming an oauth error yields no credential");

    assert_eq!(
        refusal,
        TokenRefusal::ProviderRejected,
        "an error field must refuse the whole document, whatever else it carries"
    );
}

#[tokio::test]
async fn a_form_encoded_success_body_never_becomes_a_credential() {
    let provider = spawn_mock_provider(MockBehaviour {
        token_status: Some(200),
        token_content_type: Some("application/x-www-form-urlencoded; charset=utf-8".to_string()),
        token_body_raw: Some("access_token=gho_form_encoded&token_type=bearer".to_string()),
        ..MockBehaviour::default()
    })
    .await
    .expect("mock provider");

    let refusal = exchange_authorization_code(&provider)
        .await
        .expect_err("only the JSON reader may mint a credential");

    assert_eq!(
        refusal,
        TokenRefusal::Unreadable,
        "form-encoded bodies are read for a refusal reason only, never for token material"
    );
}

#[tokio::test]
async fn a_valid_json_token_response_is_still_accepted() {
    let provider = spawn_mock_provider(MockBehaviour::default())
        .await
        .expect("mock provider");

    let issued = exchange_authorization_code(&provider)
        .await
        .expect("a well-formed token response completes the exchange");

    assert_eq!(issued.token_type, "Bearer");
    assert_eq!(issued.scope.as_deref(), Some("read write"));
    assert!(issued.expires_at.is_some());
}

#[tokio::test]
async fn a_rejecting_status_carrying_an_oauth_error_names_the_error() {
    let provider = spawn_mock_provider(MockBehaviour {
        token_status: Some(400),
        token_body_raw: Some(
            r#"{"error":"invalid_client","error_description":"bad credentials"}"#.to_string(),
        ),
        ..MockBehaviour::default()
    })
    .await
    .expect("mock provider");

    let refusal = exchange_authorization_code(&provider)
        .await
        .expect_err("a 400 from the token endpoint is a refusal");

    assert_eq!(refusal, TokenRefusal::ProviderRejected);
}

#[tokio::test]
async fn a_rejecting_status_without_an_oauth_error_is_refused() {
    let provider = spawn_mock_provider(MockBehaviour {
        token_status: Some(500),
        token_content_type: Some("text/html".to_string()),
        token_body_raw: Some("<html>upstream is unwell</html>".to_string()),
        ..MockBehaviour::default()
    })
    .await
    .expect("mock provider");

    let refusal = exchange_authorization_code(&provider)
        .await
        .expect_err("a 500 from the token endpoint is a refusal");

    assert_eq!(refusal, TokenRefusal::Refused);
}

#[tokio::test]
async fn the_authorization_code_exchange_asks_for_json() {
    let provider = spawn_mock_provider(MockBehaviour::default())
        .await
        .expect("mock provider");

    exchange_authorization_code(&provider)
        .await
        .expect("the exchange completes");

    let accepted = provider.token_request_accept_headers();
    assert_eq!(accepted.len(), 1, "exactly one token request was made");
    assert_eq!(
        accepted[0].as_deref(),
        Some("application/json"),
        "RFC 6749 section 5.1 specifies a JSON token response, and GitHub answers form-encoded \
         unless the request asks for JSON"
    );
}

#[tokio::test]
async fn the_refresh_exchange_asks_for_json_as_well() {
    let provider = spawn_mock_provider(MockBehaviour::default())
        .await
        .expect("mock provider");

    exchange_refresh_token(&provider)
        .await
        .expect("the refresh completes");

    let accepted = provider.token_request_accept_headers();
    assert_eq!(accepted.len(), 1, "exactly one token request was made");
    assert_eq!(
        accepted[0].as_deref(),
        Some("application/json"),
        "the refresh grant reaches the same token endpoint and needs the same header"
    );
}

#[tokio::test]
async fn a_rejected_exchange_never_echoes_the_authorisation_server_response() {
    let provider = spawn_mock_provider(MockBehaviour {
        token_status: Some(200),
        token_content_type: Some("application/x-www-form-urlencoded; charset=utf-8".to_string()),
        token_body_raw: Some(format!(
            "error=incorrect_client_credentials&error_description={TOKEN_DIAGNOSTIC}"
        )),
        ..MockBehaviour::default()
    })
    .await
    .expect("mock provider");
    let harness = harness_for(provider, tenant_a()).await.expect("harness");

    let begun = begin(&harness, tenant_a(), victim())
        .await
        .expect("begin authorization");
    let (authorize_url, session) = launch(&harness, &begun).await.expect("launch");
    let issuer = harness.provider.base.origin().ascii_serialization();

    let refusal = complete_callback(
        &harness.broker,
        Some(session),
        CallbackParams {
            code: Some("provider-code".to_string()),
            state: Some(state_of(&authorize_url).expect("authorize url carries state")),
            iss: Some(issuer),
            error: None,
            error_description: None,
        },
    )
    .await
    .expect_err("a rejected token exchange is not a completion");

    assert!(
        matches!(refusal, BrokerRefusal::TokenExchangeFailed),
        "expected TokenExchangeFailed, got {refusal:?}"
    );
    assert!(
        !refusal.browser_message().contains(TOKEN_DIAGNOSTIC)
            && !refusal.code().contains(TOKEN_DIAGNOSTIC),
        "nothing the authorisation server said may reach the browser page"
    );
    assert_eq!(
        harness.vault.len(),
        0,
        "a rejected exchange stores no credential"
    );
}

#[tokio::test]
async fn an_invalid_grant_rejection_names_the_presented_grant_as_dead() {
    let provider = spawn_mock_provider(MockBehaviour {
        token_status: Some(400),
        token_body_raw: Some(
            r#"{"error":"invalid_grant","error_description":"expired refresh token"}"#.to_string(),
        ),
        ..MockBehaviour::default()
    })
    .await
    .expect("mock provider");

    let refused = exchange_refresh_grant(&provider)
        .await
        .expect_err("an invalid_grant is a refusal");

    assert_eq!(refused.refusal, TokenRefusal::ProviderRejected);
    assert_eq!(
        refused.presented_grant,
        PresentedGrant::Dead,
        "RFC 6749 section 5.2 invalid_grant names the presented refresh token itself as dead, \
         which is the only signal that re-authorisation is the remedy"
    );
}

#[tokio::test]
async fn a_github_bad_refresh_token_rejection_names_the_presented_grant_as_dead() {
    let provider = spawn_mock_provider(MockBehaviour {
        token_status: Some(200),
        token_body_raw: Some(
            r#"{"error":"bad_refresh_token","error_description":"expired"}"#.to_string(),
        ),
        ..MockBehaviour::default()
    })
    .await
    .expect("mock provider");

    let refused = exchange_refresh_grant(&provider)
        .await
        .expect_err("a dead refresh token is a refusal");

    assert_eq!(
        refused.presented_grant,
        PresentedGrant::Dead,
        "github answers a dead refresh token with bad_refresh_token and a 200, not invalid_grant"
    );
}

#[tokio::test]
async fn a_client_authentication_rejection_leaves_the_presented_grant_unproven() {
    let provider = spawn_mock_provider(MockBehaviour {
        token_status: Some(401),
        token_body_raw: Some(r#"{"error":"invalid_client"}"#.to_string()),
        ..MockBehaviour::default()
    })
    .await
    .expect("mock provider");

    let refused = exchange_refresh_grant(&provider)
        .await
        .expect_err("a client rejection is a refusal");

    assert_eq!(
        refused.presented_grant,
        PresentedGrant::Unproven,
        "a misconfigured client says nothing about the refresh token, and destroying stored \
         material on it would lose a working grant"
    );
}

#[tokio::test]
async fn an_unreachable_token_endpoint_leaves_the_presented_grant_unproven() {
    let refused =
        exchange_refresh_grant_at(&super::broker_http_client(), "http://127.0.0.1:1/token")
            .await
            .expect_err("a closed port is a refusal");

    assert_eq!(refused.refusal, TokenRefusal::Refused);
    assert_eq!(refused.presented_grant, PresentedGrant::Unproven);
}

#[tokio::test]
async fn a_hostile_error_code_never_declares_the_presented_grant_dead() {
    let provider = spawn_mock_provider(MockBehaviour {
        token_status: Some(400),
        token_body_raw: Some("error=invalid_grant%0d%0aforged".to_string()),
        token_content_type: Some("application/x-www-form-urlencoded".to_string()),
        ..MockBehaviour::default()
    })
    .await
    .expect("mock provider");

    let refused = exchange_refresh_grant(&provider)
        .await
        .expect_err("a malformed error code is still a refusal");

    assert_eq!(
        refused.presented_grant,
        PresentedGrant::Unproven,
        "a code that fails sanitisation must never be the thing that destroys stored credential \
         material"
    );
}

#[tokio::test]
async fn an_authorization_code_exchange_with_an_unknown_client_auth_method_is_never_sent() {
    let provider = spawn_mock_provider(MockBehaviour::default())
        .await
        .expect("mock provider");
    let endpoint = token_endpoint(&provider);
    let resource = resource_of(&provider);
    let secret = secrecy::SecretString::from("a-client-secret".to_string());
    let refusal = exchange(
        &super::broker_http_client(),
        &EgressGuard::allowing_private(),
        TokenExchange {
            token_endpoint: &endpoint,
            form: authorization_code_request_form(
                "provider-code",
                "a-verifier-of-sufficient-length-for-pkce-0001",
                "https://gw.example.com/mcp/oauth/callback",
                &resource,
            ),
            client_id: "client-1",
            client_secret: Some(&secret),
            token_endpoint_auth_method: "client_secret_jwt",
            resource: &resource,
        },
    )
    .await
    .expect_err("an unsupported method must fail closed");

    assert_eq!(refusal, TokenRefusal::ClientAuthUnusable);
    assert!(provider.token_request_forms().is_empty());
}

#[tokio::test]
async fn a_public_client_exchange_names_itself_once_and_never_sends_a_secret() {
    let provider = spawn_mock_provider(MockBehaviour::default())
        .await
        .expect("mock provider");
    exchange_authorization_code(&provider)
        .await
        .expect("exchange");

    let forms = provider.token_request_forms();
    let client_ids = forms[0]
        .iter()
        .filter(|(key, _)| key == "client_id")
        .count();
    assert_eq!(client_ids, 1);
    assert!(!forms[0].iter().any(|(key, _)| key == "client_secret"));
    assert!(provider.token_authorization_headers()[0].is_none());
}
