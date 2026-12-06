use serde_json::json;

use super::anchor::ConsoleAnchor;
use super::signature::parse_anchor;
use super::source::{HttpTrustedIssuerSource, TrustVerification, TrustedIssuerSource};
use super::test_support::{Fixture, TrustSigner, serve, test_key};

const TRUST_PATH: &str = "/internal/v1/gateway/trusted-issuers";

fn unix_now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_secs())
}

fn body(revision: &str) -> String {
    json!({
        "revision": revision,
        "issuers": [{
            "kind": "local",
            "issuer": "https://console.example.com",
            "audiences": ["ellmgate-gateway"],
            "jwks": { "keys": [test_key("local-1").jwk] },
            "tenantDirectoryId": null,
            "tenantClaim": "tid",
            "userIdClaim": null,
            "allowedClientIds": null,
        }]
    })
    .to_string()
}

async fn source(
    signer: &TrustSigner,
    anchor: &ConsoleAnchor,
) -> (HttpTrustedIssuerSource, Fixture) {
    let fixture = Fixture::default();
    let base = serve(fixture.clone()).await;
    let pinned = parse_anchor(&signer.pin()).unwrap_or_else(|| panic!("the pin parses"));
    let source = HttpTrustedIssuerSource::new(
        &base,
        secrecy::SecretString::from("service-token-value"),
        TrustVerification::Pinned(pinned),
    )
    .unwrap_or_else(|error| panic!("source: {error}"))
    .publishing_to(anchor.clone());
    (source, fixture)
}

#[tokio::test]
async fn a_verified_trust_document_publishes_the_console_anchor_with_its_deployment() {
    let signer = TrustSigner::new(7);
    let anchor = ConsoleAnchor::new();
    let (source, fixture) = source(&signer, &anchor).await;
    assert!(anchor.snapshot().is_none());
    let revision = "c".repeat(64);
    let raw = body(&revision);
    fixture
        .set_signed(TRUST_PATH, &raw, &signer.sign(&raw, &revision, unix_now()))
        .await;
    assert!(source.fetch().await.is_ok());
    let snapshot = anchor
        .snapshot()
        .unwrap_or_else(|| panic!("anchor published"));
    assert_eq!(
        snapshot.anchor.tenant_id.as_deref(),
        Some("deployment-tenant")
    );
    assert!(snapshot.anchor.keys.iter().any(|key| key.kid == signer.kid));
}

#[tokio::test]
async fn a_refused_trust_document_publishes_nothing() {
    let signer = TrustSigner::new(7);
    let stranger = TrustSigner::new(9);
    let anchor = ConsoleAnchor::new();
    let (source, fixture) = source(&signer, &anchor).await;
    let revision = "d".repeat(64);
    let raw = body(&revision);
    fixture
        .set_signed(
            TRUST_PATH,
            &raw,
            &stranger.sign(&raw, &revision, unix_now()),
        )
        .await;
    assert!(source.fetch().await.is_err());
    assert!(anchor.snapshot().is_none());
}
