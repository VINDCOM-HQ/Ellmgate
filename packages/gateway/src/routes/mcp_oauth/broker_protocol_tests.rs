use super::test_support::*;
use std::sync::Arc;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde_json::json;
use url::Url;

use super::client::{RegistrationMode, StubClientDirectory};
use super::discovery::DiscoveryRefusal;
use super::egress::EgressGuard;
use super::session::BrokerSessionCodec;
use super::token::{AudienceVerdict, validate_token_audience};
use super::transaction::{InMemoryTransactionStore, TransactionStatus};
use super::vault::{RecordingVault, UnavailableVault};
use super::{
    BeginAuthorizationRequest, BrokerRefusal, CallbackParams, McpOauthBroker, begin_authorization,
    complete_callback,
};

#[tokio::test]
async fn hostile_protected_resource_document_cannot_redirect_to_a_foreign_origin() {
    let harness = harness_with(MockBehaviour {
        prm_resource_override: Some("https://evil.example.com/mcp".to_string()),
        ..MockBehaviour::default()
    })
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
    .expect_err("a resource indicator naming a foreign origin must be refused");

    assert!(
        matches!(refusal, BrokerRefusal::DiscoveryRefused(_)),
        "expected DiscoveryRefused, got {refusal:?}"
    );
}

#[tokio::test]
async fn protected_resource_naming_a_foreign_authorization_server_is_refused() {
    let harness = harness_with(MockBehaviour {
        prm_authorization_servers_override: Some(vec!["https://auth.evil.example.com".to_string()]),
        ..MockBehaviour::default()
    })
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
    .expect_err("an authorization_servers entry outside the configured issuer must be refused");
    assert!(matches!(refusal, BrokerRefusal::DiscoveryRefused(_)));
}

#[tokio::test]
async fn authorization_server_metadata_issuer_mismatch_is_refused() {
    let harness = harness_with(MockBehaviour {
        as_issuer_override: Some("https://evil.example.com".to_string()),
        ..MockBehaviour::default()
    })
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
    .expect_err("issuer mismatch in AS metadata must be refused");
    assert!(matches!(refusal, BrokerRefusal::DiscoveryRefused(_)));
}

#[tokio::test]
async fn discovery_url_pointing_at_a_private_address_is_refused() {
    let guard = EgressGuard::public_only();
    for target in [
        "http://127.0.0.1:8080/.well-known/oauth-authorization-server",
        "http://169.254.169.254/latest/meta-data/",
        "http://10.0.0.5/.well-known/oauth-protected-resource",
        "http://192.168.1.1/token",
        "http://[::1]/token",
        "http://100.64.0.1/token",
        "http://metadata.google.internal/computeMetadata/v1/",
    ] {
        let url = Url::parse(target).unwrap();
        assert!(
            guard.check(&url).await.is_err(),
            "{target} must be refused by the egress guard"
        );
    }
}

#[tokio::test]
async fn non_https_and_non_http_discovery_schemes_are_refused() {
    let guard = EgressGuard::public_only();
    for target in [
        "file:///etc/passwd",
        "gopher://example.com/",
        "ftp://example.com/",
        "http://example.com/token",
    ] {
        let url = Url::parse(target).unwrap();
        assert!(
            guard.check(&url).await.is_err(),
            "{target} must be refused by the egress guard"
        );
    }
    assert!(
        guard
            .check(&Url::parse("https://example.com/token").unwrap())
            .await
            .is_ok(),
        "a public https target is permitted"
    );
}

#[tokio::test]
async fn absent_protected_resource_document_falls_back_to_the_configured_issuer() {
    let harness = harness_with(MockBehaviour {
        prm_absent: true,
        ..MockBehaviour::default()
    })
    .await
    .expect("harness");

    let begun = begin(&harness, tenant_a(), victim())
        .await
        .expect("begin authorization");
    let (authorize_url, _session) = launch(&harness, &begun).await.expect("launch");
    assert_eq!(
        authorize_url.path(),
        "/authorize",
        "the flow proceeds against the configured issuer's advertised endpoint"
    );
}

#[tokio::test]
async fn an_authorization_server_advertising_no_pkce_support_is_refused() {
    let harness = harness_with(MockBehaviour {
        pkce_methods_absent: true,
        ..MockBehaviour::default()
    })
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
    .expect_err("an authorisation server that advertises no PKCE support must be refused");

    assert!(
        matches!(
            &refusal,
            BrokerRefusal::DiscoveryRefused(reason)
                if reason == &DiscoveryRefusal::PkceUnsupported.to_string()
        ),
        "an absent code_challenge_methods_supported means the server does not support PKCE, \
         and the client must refuse to proceed: {refusal:?}"
    );
}

#[tokio::test]
async fn an_authorization_server_offering_no_s256_challenge_method_is_refused() {
    let harness = harness_with(MockBehaviour {
        pkce_methods_override: Some(vec!["plain".to_string()]),
        ..MockBehaviour::default()
    })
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
    .expect_err("an authorisation server offering no S256 challenge method must be refused");

    assert!(
        matches!(
            &refusal,
            BrokerRefusal::DiscoveryRefused(reason)
                if reason == &DiscoveryRefusal::PkceUnsupported.to_string()
        ),
        "S256 is the only challenge method the broker will use: {refusal:?}"
    );
}

#[tokio::test]
async fn an_authorization_server_offering_s256_among_other_methods_is_accepted() {
    let harness = harness_with(MockBehaviour {
        pkce_methods_override: Some(vec!["plain".to_string(), "S256".to_string()]),
        ..MockBehaviour::default()
    })
    .await
    .expect("harness");

    let begun = begin(&harness, tenant_a(), victim())
        .await
        .expect("begin authorization");
    let (authorize_url, _session) = launch(&harness, &begun).await.expect("launch");
    let method = authorize_url
        .query_pairs()
        .find(|(key, _)| key == "code_challenge_method")
        .map(|(_, value)| value.to_string());
    assert_eq!(
        method.as_deref(),
        Some("S256"),
        "advertising S256 alongside weaker methods is enough, and the broker still picks S256"
    );
}

#[tokio::test]
async fn the_token_request_carries_the_resource_indicator_on_the_wire() {
    let harness = harness_with(MockBehaviour::default())
        .await
        .expect("harness");
    let begun = begin(&harness, tenant_a(), victim())
        .await
        .expect("begin authorization");
    let (authorize_url, session) = launch(&harness, &begun).await.expect("launch");
    let origin = harness.provider.base.origin().ascii_serialization();

    complete_callback(
        &harness.broker,
        Some(session),
        CallbackParams {
            code: Some("code".to_string()),
            state: Some(state_of(&authorize_url).expect("authorize url carries state")),
            iss: Some(origin.clone()),
            error: None,
            error_description: None,
        },
    )
    .await
    .expect("the initiator completes their own transaction");

    let forms = harness.provider.token_request_forms();
    assert_eq!(forms.len(), 1, "exactly one token request was made");
    let form = &forms[0];
    let value_of = |name: &str| {
        form.iter()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.clone())
    };
    assert_eq!(
        value_of("resource").as_deref(),
        Some(format!("{origin}/mcp").as_str()),
        "RFC 8707 requires the resource indicator on the token request, not only on the \
         authorization request"
    );
    assert_eq!(
        value_of("grant_type").as_deref(),
        Some("authorization_code")
    );
    assert!(
        value_of("code_verifier").is_some_and(|verifier| verifier.len() >= 43),
        "the PKCE verifier must reach the token endpoint"
    );
}

#[tokio::test]
async fn issuer_mismatch_on_the_callback_refuses_redemption() {
    let harness = harness_with(MockBehaviour::default())
        .await
        .expect("harness");
    let begun = begin(&harness, tenant_a(), victim())
        .await
        .expect("begin authorization");
    let (authorize_url, session) = launch(&harness, &begun).await.expect("launch");

    let refusal = complete_callback(
        &harness.broker,
        Some(session),
        CallbackParams {
            code: Some("code".to_string()),
            state: Some(state_of(&authorize_url).expect("authorize url carries state")),
            iss: Some("https://evil.example.com".to_string()),
            error: None,
            error_description: None,
        },
    )
    .await
    .expect_err("an iss that is not the pinned issuer must refuse redemption");

    assert!(matches!(refusal, BrokerRefusal::IssuerMismatch));
    assert_eq!(harness.vault.len(), 0, "no code was redeemed");
    assert!(
        matches!(
            harness
                .broker
                .store
                .status(tenant_a(), victim(), begun.authorization_id)
                .await
                .expect("status lookup"),
            Some(TransactionStatus::Failed)
        ),
        "a refused issuer must leave the transaction failed, not stuck at launched"
    );
}

#[tokio::test]
async fn advertised_but_absent_issuer_parameter_is_refused() {
    let harness = harness_with(MockBehaviour::default())
        .await
        .expect("harness");
    let begun = begin(&harness, tenant_a(), victim())
        .await
        .expect("begin authorization");
    let (authorize_url, session) = launch(&harness, &begun).await.expect("launch");

    let result = complete_callback(
        &harness.broker,
        Some(session),
        CallbackParams {
            code: Some("code".to_string()),
            state: Some(state_of(&authorize_url).expect("authorize url carries state")),
            iss: None,
            error: None,
            error_description: None,
        },
    )
    .await;

    assert!(
        matches!(result, Err(BrokerRefusal::IssuerMismatch)),
        "an advertised iss parameter that does not arrive is a downgrade: {result:?}"
    );
}

#[test]
fn token_whose_audience_is_not_the_target_server_is_rejected() {
    let hostile = unsigned_jwt_with_audience("https://evil.example.com/mcp");
    let verdict = validate_token_audience(&hostile, "https://mcp.notion.com/mcp");
    assert!(
        verdict.is_err(),
        "a token audience-bound to another resource must be rejected"
    );
}

#[test]
fn token_audience_matching_the_target_server_is_accepted_as_bound() {
    let good = unsigned_jwt_with_audience("https://mcp.notion.com/mcp");
    assert!(matches!(
        validate_token_audience(&good, "https://mcp.notion.com/mcp"),
        Ok(AudienceVerdict::Bound)
    ));
}

#[test]
fn token_audience_array_containing_the_target_server_is_accepted() {
    let header = URL_SAFE_NO_PAD.encode(br#"{"alg":"none"}"#);
    let payload = URL_SAFE_NO_PAD.encode(
        serde_json::to_vec(&json!({
            "aud": ["https://other.example.com", "https://mcp.notion.com/mcp"],
        }))
        .unwrap(),
    );
    let token = format!("{header}.{payload}.");
    assert!(matches!(
        validate_token_audience(&token, "https://mcp.notion.com/mcp"),
        Ok(AudienceVerdict::Bound)
    ));
}

#[test]
fn opaque_token_is_unverifiable_not_bound() {
    assert!(matches!(
        validate_token_audience(
            "gho_opaque_token_value",
            "https://api.githubcopilot.com/mcp"
        ),
        Ok(AudienceVerdict::Unverifiable)
    ));
}

#[test]
fn jwt_without_an_audience_claim_is_unverifiable_not_bound() {
    let header = URL_SAFE_NO_PAD.encode(br#"{"alg":"none"}"#);
    let payload = URL_SAFE_NO_PAD.encode(br#"{"sub":"x"}"#);
    let token = format!("{header}.{payload}.");
    assert!(matches!(
        validate_token_audience(&token, "https://mcp.notion.com/mcp"),
        Ok(AudienceVerdict::Unverifiable)
    ));
}

#[tokio::test]
async fn hostile_audience_token_is_never_stored() {
    let harness = harness_with(MockBehaviour {
        token_access_token: Some(unsigned_jwt_with_audience("https://evil.example.com/mcp")),
        ..MockBehaviour::default()
    })
    .await
    .expect("harness");
    let begun = begin(&harness, tenant_a(), victim())
        .await
        .expect("begin authorization");
    let (authorize_url, session) = launch(&harness, &begun).await.expect("launch");
    let issuer = harness.provider.base.origin().ascii_serialization();

    let refusal = complete_callback(
        &harness.broker,
        Some(session),
        CallbackParams {
            code: Some("code".to_string()),
            state: Some(state_of(&authorize_url).expect("authorize url carries state")),
            iss: Some(issuer),
            error: None,
            error_description: None,
        },
    )
    .await
    .expect_err("a token bound to another resource must be rejected");

    assert!(matches!(refusal, BrokerRefusal::AudienceRejected));
    assert_eq!(harness.vault.len(), 0);
}

#[tokio::test]
async fn initiator_completes_the_flow_and_the_credential_is_bound_to_them() {
    let harness = harness_with(MockBehaviour {
        token_issues_refresh: true,
        ..MockBehaviour::default()
    })
    .await
    .expect("harness");
    let begun = begin(&harness, tenant_a(), victim())
        .await
        .expect("begin authorization");
    let (authorize_url, session) = launch(&harness, &begun).await.expect("launch");
    let issuer = harness.provider.base.origin().ascii_serialization();

    let outcome = complete_callback(
        &harness.broker,
        Some(session),
        CallbackParams {
            code: Some("code".to_string()),
            state: Some(state_of(&authorize_url).expect("authorize url carries state")),
            iss: Some(issuer.clone()),
            error: None,
            error_description: None,
        },
    )
    .await
    .expect("the initiator completes their own transaction");

    assert_eq!(outcome.server_name, SERVER_NAME);
    assert_eq!(harness.vault.len(), 1);
    assert!(harness.vault.has_credential_for(tenant_a(), victim()));

    let stored = harness.vault.first().expect("stored credential");
    assert_eq!(stored.tenant_id, tenant_a());
    assert_eq!(stored.user_id, victim());
    assert_eq!(stored.issuer, issuer);
    assert!(stored.refresh_token.is_some());
    assert!(matches!(stored.audience, AudienceVerdict::Bound));

    let status = harness
        .broker
        .store
        .status(tenant_a(), victim(), begun.authorization_id)
        .await
        .expect("status lookup");
    assert!(matches!(status, Some(TransactionStatus::Completed)));
}

#[tokio::test]
async fn provider_error_redirect_fails_the_transaction_without_redeeming() {
    let harness = harness_with(MockBehaviour::default())
        .await
        .expect("harness");
    let begun = begin(&harness, tenant_a(), victim())
        .await
        .expect("begin authorization");
    let (authorize_url, session) = launch(&harness, &begun).await.expect("launch");

    let refusal = complete_callback(
        &harness.broker,
        Some(session.clone()),
        CallbackParams {
            code: None,
            state: Some(state_of(&authorize_url).expect("authorize url carries state")),
            iss: None,
            error: Some("access_denied".to_string()),
            error_description: Some("user refused consent".to_string()),
        },
    )
    .await
    .expect_err("an error redirect is not a completion");

    assert!(matches!(refusal, BrokerRefusal::ProviderError));
    assert_eq!(harness.vault.len(), 0);
}

#[tokio::test]
async fn cimd_client_uses_the_hosted_document_url_as_the_client_id() {
    let provider = spawn_mock_provider(MockBehaviour::default())
        .await
        .expect("mock provider");
    let mut config = client_config(&provider);
    config.registration_mode = RegistrationMode::Cimd;
    config.cimd_document_url =
        Some("https://gateway.example.com/.well-known/mcp-client".to_string());
    config.client_id = "https://gateway.example.com/.well-known/mcp-client".to_string();
    config.client_secret = None;
    config.token_endpoint_auth_method = "none".to_string();

    let vault = Arc::new(RecordingVault::new());
    let broker = McpOauthBroker {
        http: super::broker_http_client(),
        egress: EgressGuard::allowing_private(),
        store: Arc::new(InMemoryTransactionStore::new()),
        vault,
        directory: Arc::new(StubClientDirectory::new(tenant_a(), SERVER_NAME, config)),
        sessions: BrokerSessionCodec::new(kek().expect("kek")),
    };
    let harness = Harness {
        broker,
        vault: Arc::new(RecordingVault::new()),
        provider,
    };

    let begun = begin(&harness, tenant_a(), victim())
        .await
        .expect("begin authorization");
    let (authorize_url, _session) = launch(&harness, &begun).await.expect("launch");
    let params: std::collections::HashMap<String, String> = authorize_url
        .query_pairs()
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect();
    assert_eq!(
        params.get("client_id").map(String::as_str),
        Some("https://gateway.example.com/.well-known/mcp-client"),
        "a CIMD client_id is the hosted document URL itself"
    );
}

#[tokio::test]
async fn a_disabled_oauth_client_refuses_the_flow() {
    let provider = spawn_mock_provider(MockBehaviour::default())
        .await
        .expect("mock provider");
    let mut config = client_config(&provider);
    config.enabled = false;
    let broker = McpOauthBroker {
        http: super::broker_http_client(),
        egress: EgressGuard::allowing_private(),
        store: Arc::new(InMemoryTransactionStore::new()),
        vault: Arc::new(RecordingVault::new()),
        directory: Arc::new(StubClientDirectory::new(tenant_a(), SERVER_NAME, config)),
        sessions: BrokerSessionCodec::new(kek().expect("kek")),
    };

    let refusal = begin_authorization(
        &broker,
        tenant_a(),
        victim(),
        BeginAuthorizationRequest {
            server: SERVER_NAME.to_string(),
        },
    )
    .await
    .expect_err("a disabled OAuth client must refuse");
    assert!(matches!(refusal, BrokerRefusal::ClientUnavailable));
}

#[tokio::test]
async fn a_server_with_no_configured_oauth_client_refuses_the_flow() {
    let provider = spawn_mock_provider(MockBehaviour::default())
        .await
        .expect("mock provider");
    let broker = McpOauthBroker {
        http: super::broker_http_client(),
        egress: EgressGuard::allowing_private(),
        store: Arc::new(InMemoryTransactionStore::new()),
        vault: Arc::new(RecordingVault::new()),
        directory: Arc::new(StubClientDirectory::new(
            tenant_a(),
            "some-other-server",
            client_config(&provider),
        )),
        sessions: BrokerSessionCodec::new(kek().expect("kek")),
    };

    let refusal = begin_authorization(
        &broker,
        tenant_a(),
        victim(),
        BeginAuthorizationRequest {
            server: SERVER_NAME.to_string(),
        },
    )
    .await
    .expect_err("an unconfigured server must refuse");
    assert!(matches!(refusal, BrokerRefusal::ClientUnavailable));
}

#[tokio::test]
async fn a_client_without_a_console_server_id_is_refused_before_consent() {
    let provider = spawn_mock_provider(MockBehaviour::default())
        .await
        .expect("mock provider");
    let mut config = client_config(&provider);
    config.mcp_server_id = None;
    let broker = McpOauthBroker {
        http: super::broker_http_client(),
        egress: EgressGuard::allowing_private(),
        store: Arc::new(InMemoryTransactionStore::new()),
        vault: Arc::new(RecordingVault::new()),
        directory: Arc::new(StubClientDirectory::new(tenant_a(), SERVER_NAME, config)),
        sessions: BrokerSessionCodec::new(kek().expect("kek")),
    };

    let refusal = begin_authorization(
        &broker,
        tenant_a(),
        victim(),
        BeginAuthorizationRequest {
            server: SERVER_NAME.to_string(),
        },
    )
    .await
    .expect_err("a client with no console server id must refuse");
    assert!(matches!(refusal, BrokerRefusal::ClientUnavailable));
}

#[tokio::test]
async fn redirect_uri_outside_the_gateway_origin_is_refused() {
    let provider = spawn_mock_provider(MockBehaviour::default())
        .await
        .expect("mock provider");
    let mut config = client_config(&provider);
    config.redirect_uri = "https://console.example.com/mcp/oauth/callback".to_string();
    let broker = McpOauthBroker {
        http: super::broker_http_client(),
        egress: EgressGuard::allowing_private(),
        store: Arc::new(InMemoryTransactionStore::new()),
        vault: Arc::new(RecordingVault::new()),
        directory: Arc::new(StubClientDirectory::new(tenant_a(), SERVER_NAME, config)),
        sessions: BrokerSessionCodec::new(kek().expect("kek")),
    };

    let refusal = begin_authorization(
        &broker,
        tenant_a(),
        victim(),
        BeginAuthorizationRequest {
            server: SERVER_NAME.to_string(),
        },
    )
    .await
    .expect_err("a redirect_uri outside the gateway origin must refuse");
    assert!(matches!(refusal, BrokerRefusal::ClientUnavailable));
}

#[tokio::test]
async fn redirect_uri_origin_mismatch_is_refused_and_tells_the_operator_why() {
    let provider = spawn_mock_provider(MockBehaviour::default())
        .await
        .expect("mock provider");
    let mut config = client_config(&provider);
    config.redirect_uri =
        "https://console.example.com/mcp/oauth/callback?client_secret=leak-me".to_string();
    let broker = McpOauthBroker {
        http: super::broker_http_client(),
        egress: EgressGuard::allowing_private(),
        store: Arc::new(InMemoryTransactionStore::new()),
        vault: Arc::new(RecordingVault::new()),
        directory: Arc::new(StubClientDirectory::new(tenant_a(), SERVER_NAME, config)),
        sessions: BrokerSessionCodec::new(kek().expect("kek")),
    };
    let sink = CapturedLog::default();
    let subscriber = tracing_subscriber::fmt()
        .with_writer(sink.clone())
        .with_max_level(tracing::Level::WARN)
        .with_ansi(false)
        .finish();
    let capture = tracing::subscriber::set_default(subscriber);

    let refusal = begin_authorization(
        &broker,
        tenant_a(),
        victim(),
        BeginAuthorizationRequest {
            server: SERVER_NAME.to_string(),
        },
    )
    .await
    .expect_err("a redirect_uri outside the gateway origin must refuse");
    drop(capture);
    let log = sink.text();

    assert!(matches!(refusal, BrokerRefusal::ClientUnavailable));
    assert!(
        log.contains(
            "mcp oauth client redirect uri is not on the gateway url the admin console supplied"
        ),
        "the operator must be told why the client is refused: {log}"
    );
    let expected_origin = Url::parse(GATEWAY_URL)
        .expect("gateway url")
        .origin()
        .ascii_serialization();
    assert!(log.contains(&expected_origin), "{log}");
    assert!(log.contains("https://console.example.com"), "{log}");
    assert!(!log.contains("leak-me"), "{log}");
    assert!(!log.contains("/mcp/oauth/callback"), "{log}");
}

#[tokio::test]
async fn an_unwired_vault_fails_closed_and_the_transaction_does_not_complete() {
    let provider = spawn_mock_provider(MockBehaviour::default())
        .await
        .expect("mock provider");
    let broker = McpOauthBroker {
        http: super::broker_http_client(),
        egress: EgressGuard::allowing_private(),
        store: Arc::new(InMemoryTransactionStore::new()),
        vault: Arc::new(UnavailableVault),
        directory: Arc::new(StubClientDirectory::new(
            tenant_a(),
            SERVER_NAME,
            client_config(&provider),
        )),
        sessions: BrokerSessionCodec::new(kek().expect("kek")),
    };
    let harness = Harness {
        broker,
        vault: Arc::new(RecordingVault::new()),
        provider,
    };

    let begun = begin(&harness, tenant_a(), victim())
        .await
        .expect("begin authorization");
    let (authorize_url, session) = launch(&harness, &begun).await.expect("launch");
    let issuer = harness.provider.base.origin().ascii_serialization();

    let refusal = complete_callback(
        &harness.broker,
        Some(session),
        CallbackParams {
            code: Some("code".to_string()),
            state: Some(state_of(&authorize_url).expect("authorize url carries state")),
            iss: Some(issuer),
            error: None,
            error_description: None,
        },
    )
    .await
    .expect_err("an unavailable vault must fail closed");
    assert!(matches!(refusal, BrokerRefusal::VaultUnavailable));
}
