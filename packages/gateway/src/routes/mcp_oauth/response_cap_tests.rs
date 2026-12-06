use crate::http_body_limit::probe::spawn_oversized_body_probe;

use super::client::{RegistrationError, register_dynamic_client};
use super::discovery::{DiscoveryRefusal, resolve};
use super::egress::EgressGuard;
use super::test_support::GATEWAY_URL;
use super::token::{TokenExchange, TokenRefusal, exchange};

const PROBE_TOTAL_BYTES: usize = 128 * 1024 * 1024;
const MAX_TOLERATED_SERVED_BYTES_PER_FETCH: usize = 8 * 1024 * 1024;

#[tokio::test]
async fn an_oversized_registration_document_is_abandoned_mid_stream() {
    let probe = spawn_oversized_body_probe(&["/register"], PROBE_TOTAL_BYTES).await;

    let error = register_dynamic_client(
        &super::broker_http_client(),
        &EgressGuard::allowing_private(),
        &probe.url("/register"),
        &format!("{GATEWAY_URL}/mcp/oauth/callback"),
        &[],
        "Jira",
    )
    .await
    .expect_err("a registration document past the cap must be refused");
    assert_eq!(error, RegistrationError::Unreadable);

    let served = probe.bytes_served_after_settling().await;
    assert!(
        served < MAX_TOLERATED_SERVED_BYTES_PER_FETCH,
        "the registration response must be abandoned near its cap, but the endpoint served \
         {served} of {PROBE_TOTAL_BYTES} bytes"
    );
}

#[tokio::test]
async fn an_oversized_token_response_is_abandoned_mid_stream() {
    let probe = spawn_oversized_body_probe(&["/token"], PROBE_TOTAL_BYTES).await;
    let resource = format!("{}/mcp", probe.origin());

    let refusal = exchange(
        &super::broker_http_client(),
        &EgressGuard::allowing_private(),
        TokenExchange {
            token_endpoint: &probe.url("/token"),
            form: vec![("grant_type".to_string(), "authorization_code".to_string())],
            client_id: "client-1",
            client_secret: None,
            token_endpoint_auth_method: "none",
            resource: &resource,
        },
    )
    .await
    .expect_err("a token response past the cap must be refused");
    assert_eq!(refusal, TokenRefusal::Unreadable);

    let served = probe.bytes_served_after_settling().await;
    assert!(
        served < MAX_TOLERATED_SERVED_BYTES_PER_FETCH,
        "the token response must be abandoned near its cap, but the endpoint served {served} \
         of {PROBE_TOTAL_BYTES} bytes"
    );
}

#[tokio::test]
async fn oversized_authorisation_server_metadata_is_abandoned_mid_stream() {
    let probe = spawn_oversized_body_probe(
        &["/.well-known/oauth-authorization-server"],
        PROBE_TOTAL_BYTES,
    )
    .await;
    let origin = probe.origin();

    let refusal = resolve(
        &super::broker_http_client(),
        &EgressGuard::allowing_private(),
        &format!("{origin}/mcp"),
        &origin,
    )
    .await
    .expect_err("metadata past the cap leaves the issuer undiscoverable");
    assert_eq!(refusal, DiscoveryRefusal::MetadataUnavailable);

    let served = probe.bytes_served_after_settling().await;
    let tolerated = MAX_TOLERATED_SERVED_BYTES_PER_FETCH * 2;
    assert!(
        served < tolerated,
        "authorisation-server metadata must be abandoned near its cap, but the endpoint served \
         {served} bytes"
    );
}
