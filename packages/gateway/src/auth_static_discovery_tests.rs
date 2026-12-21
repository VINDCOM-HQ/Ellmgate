use axum::response::IntoResponse;

use super::*;

enum DiscoveryAnswer {
    Honest,
    ForeignIssuer,
    Redirect,
}

struct IssuerServer {
    issuer: String,
    discovery_url: String,
    jwks_hits: Arc<AtomicUsize>,
}

async fn issuer_server(key: &TestKey, answer: DiscoveryAnswer) -> IssuerServer {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind");
    let addr = listener.local_addr().expect("addr");
    let issuer = format!("http://{addr}");
    let jwks_uri = format!("{issuer}/jwks");
    let advertised = match answer {
        DiscoveryAnswer::ForeignIssuer => "https://idp.attacker.example.com".to_string(),
        DiscoveryAnswer::Honest | DiscoveryAnswer::Redirect => issuer.clone(),
    };
    let document = json!({ "issuer": advertised, "jwks_uri": jwks_uri });
    let keys = json!({ "keys": [key.jwk.clone()] });
    let jwks_hits = Arc::new(AtomicUsize::new(0));
    let counter = jwks_hits.clone();
    let redirect = matches!(answer, DiscoveryAnswer::Redirect);
    let moved = document.clone();
    let app = Router::new()
        .route(
            "/moved",
            axum::routing::get(move || {
                let moved = moved.clone();
                async move { axum::Json(moved) }
            }),
        )
        .route(
            "/.well-known/openid-configuration",
            axum::routing::get(move || {
                let document = document.clone();
                async move {
                    if redirect {
                        axum::response::Redirect::temporary("/moved").into_response()
                    } else {
                        axum::Json(document).into_response()
                    }
                }
            }),
        )
        .route(
            "/jwks",
            axum::routing::get(move || {
                let counter = counter.clone();
                let keys = keys.clone();
                async move {
                    counter.fetch_add(1, Ordering::SeqCst);
                    axum::Json(keys)
                }
            }),
        );
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    IssuerServer {
        discovery_url: format!("{issuer}/.well-known/openid-configuration"),
        issuer,
        jwks_hits,
    }
}

fn static_verifier(server: &IssuerServer, issuer: Option<&str>) -> JwtVerifier {
    JwtVerifier::new(OidcConfig {
        discovery_url: Some(server.discovery_url.clone()),
        issuer: issuer.map(str::to_string),
        audience: Some("agent-client".to_string()),
        additional_audiences: vec!["webui-client".to_string()],
        identity: issuer.map_or_else(IdentityClaimConfig::default, identity),
        access_token_profile: Default::default(),
    })
    .expect("verifier")
}

#[tokio::test]
async fn the_static_constructor_accepts_only_its_configured_issuer() {
    let key = test_key("static-1");
    let server = issuer_server(&key, DiscoveryAnswer::Honest).await;
    let verifier = static_verifier(&server, Some(&server.issuer));
    assert!(
        verifier
            .verify(&mint(&key, &claims(&server.issuer, "webui-client")))
            .await
            .is_ok()
    );
    assert_unauthenticated(
        verifier
            .verify(&mint(&key, &claims(LOCAL_ISSUER, "agent-client")))
            .await,
    );
}

#[tokio::test]
async fn api_verifier_requires_an_access_token_profile() {
    let key = test_key("profile-1");
    let server = issuer_server(&key, DiscoveryAnswer::Honest).await;
    let verifier = static_verifier(&server, Some(&server.issuer));
    let claims = claims(&server.issuer, "agent-client");
    assert!(verifier.verify(&mint(&key, &claims)).await.is_ok());
    assert_unauthenticated(
        verifier
            .verify(&mint_typed(&key, &claims, Some("JWT")))
            .await,
    );
    let mut missing_issued_at = claims;
    let fields = missing_issued_at.as_object_mut().expect("JWT claims");
    let issued_at = fields.remove("iat").expect("issued-at claim");
    fields.insert("nbf".to_string(), issued_at);
    assert_unauthenticated(verifier.verify(&mint(&key, &missing_issued_at)).await);
}

#[tokio::test]
async fn the_static_constructor_without_an_issuer_accepts_any_issuer_from_its_keys() {
    let key = test_key("static-1");
    let server = issuer_server(&key, DiscoveryAnswer::Honest).await;
    let verifier = static_verifier(&server, None);
    assert!(
        verifier
            .verify(&mint(
                &key,
                &claims("https://anything.example.com", "agent-client")
            ))
            .await
            .is_ok()
    );
}

#[tokio::test]
async fn a_discovery_document_naming_another_issuer_is_refused_before_its_keys_are_read() {
    let key = test_key("static-1");
    let server = issuer_server(&key, DiscoveryAnswer::ForeignIssuer).await;
    let verifier = static_verifier(&server, None);
    let result = verifier
        .verify(&mint(&key, &claims(&server.issuer, "agent-client")))
        .await;
    assert!(matches!(
        result,
        Err(GatewayError::IdentityResolutionUnavailable)
    ));
    assert_eq!(server.jwks_hits.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn a_discovery_document_for_an_issuer_other_than_the_configured_one_is_refused() {
    let key = test_key("static-1");
    let server = issuer_server(&key, DiscoveryAnswer::Honest).await;
    let verifier = static_verifier(&server, Some(IDP_ISSUER));
    let result = verifier
        .verify(&mint(&key, &claims(IDP_ISSUER, "agent-client")))
        .await;
    assert!(matches!(
        result,
        Err(GatewayError::IdentityResolutionUnavailable)
    ));
    assert_eq!(server.jwks_hits.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn a_redirected_discovery_document_is_never_followed() {
    let key = test_key("static-1");
    let server = issuer_server(&key, DiscoveryAnswer::Redirect).await;
    let verifier = static_verifier(&server, Some(&server.issuer));
    let result = verifier
        .verify(&mint(&key, &claims(&server.issuer, "agent-client")))
        .await;
    assert!(matches!(
        result,
        Err(GatewayError::IdentityResolutionUnavailable)
    ));
    assert_eq!(server.jwks_hits.load(Ordering::SeqCst), 0);
}
