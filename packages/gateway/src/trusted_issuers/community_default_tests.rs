use axum::http::StatusCode;
use serde_json::json;

use super::registry::TrustedIssuer;
use super::test_support::{Fixture, serve, test_key};
use crate::config::resolve_oidc_config;

const CONSOLE_DISCOVERY_PATH: &str = "/.well-known/openid-configuration";
const CONSOLE_JWKS_PATH: &str = "/api/oidc/jwks";

#[tokio::test]
async fn the_default_community_issuer_resolves_keys_through_the_console_discovery_route() {
    let fixture = Fixture::default();
    let base = serve(fixture.clone()).await;
    let key = test_key("console-key");
    fixture
        .set(
            CONSOLE_DISCOVERY_PATH,
            StatusCode::OK,
            json!({ "issuer": base, "jwks_uri": format!("{base}{CONSOLE_JWKS_PATH}") }),
        )
        .await;
    fixture
        .set(
            CONSOLE_JWKS_PATH,
            StatusCode::OK,
            json!({ "keys": [key.jwk.clone()] }),
        )
        .await;

    let oidc = resolve_oidc_config(&base, None, None, None, vec![]);
    assert_eq!(
        oidc.discovery_url.as_deref(),
        Some(format!("{base}{CONSOLE_DISCOVERY_PATH}").as_str())
    );

    let issuer = TrustedIssuer::from_oidc_config(&oidc);
    let found = issuer
        .find_key(&reqwest::Client::new(), &key.kid)
        .await
        .expect("console keys resolve");
    assert!(found.is_some());
    assert_eq!(fixture.hits(CONSOLE_DISCOVERY_PATH), 1);
    assert_eq!(fixture.hits(CONSOLE_JWKS_PATH), 1);
}

#[test]
fn the_console_serves_the_default_discovery_and_jwks_routes() {
    let routes =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../admin-console/src/routes");
    assert!(
        routes
            .join(".well-known/openid-configuration/+server.ts")
            .is_file()
    );
    assert!(routes.join("api/oidc/jwks/+server.ts").is_file());
}
