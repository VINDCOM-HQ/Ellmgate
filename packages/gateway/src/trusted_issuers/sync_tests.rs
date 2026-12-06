use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use async_trait::async_trait;
use axum::http::StatusCode;
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

use super::discovery::resolve;
use super::error::TrustSyncError;
use super::model::{TrustedIssuersDocument, parse_document};
use super::signature::parse_anchor;
use super::source::{HttpTrustedIssuerSource, TrustVerification, TrustedIssuerSource};
use super::sync::{SyncOutcome, TrustSync};
use super::test_support::{Fixture, TrustSigner, claims, mint, serve, test_key};
use crate::auth::JwtVerifier;
use crate::error::GatewayError;

const LOCAL: &str = "https://console.example.com";
const TENANT: &str = "11111111-2222-4333-8444-555555555555";
const WELL_KNOWN: &str = "/.well-known/openid-configuration";

fn revision(seed: char) -> String {
    std::iter::repeat_n(seed, 64).collect()
}

fn local_issuer(key: &Value, allowed: Option<Vec<&str>>) -> Value {
    json!({
        "kind": "local",
        "issuer": LOCAL,
        "audiences": ["ellmgate-gateway"],
        "jwks": { "keys": [key] },
        "tenantDirectoryId": null,
        "tenantClaim": "tid",
        "userIdClaim": null,
        "allowedClientIds": allowed,
    })
}

fn enterprise_issuer(discovery_url: &str) -> Value {
    json!({
        "kind": "enterprise",
        "provider": "oidc",
        "discoveryUrl": discovery_url,
        "audiences": ["agent-client"],
        "tenantDirectoryId": TENANT,
        "tenantClaim": "tid",
        "userIdClaim": null,
        "requiredClaims": {},
    })
}

fn document(revision: String, issuers: Vec<Value>) -> Value {
    json!({ "revision": revision, "issuers": issuers })
}

struct ScriptedSource {
    responses: std::sync::Mutex<Vec<Result<Value, TrustSyncError>>>,
    calls: AtomicUsize,
}

impl ScriptedSource {
    fn new(responses: Vec<Result<Value, TrustSyncError>>) -> Arc<Self> {
        Arc::new(Self {
            responses: std::sync::Mutex::new(responses),
            calls: AtomicUsize::new(0),
        })
    }
}

#[async_trait]
impl TrustedIssuerSource for ScriptedSource {
    async fn fetch(&self) -> Result<TrustedIssuersDocument, TrustSyncError> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        let mut responses = self.responses.lock().unwrap();
        let next = if responses.len() > 1 {
            responses.remove(0)
        } else {
            responses
                .first()
                .cloned()
                .unwrap_or_else(|| Err(TrustSyncError::Unavailable("empty script".into())))
        };
        next.and_then(|value| parse_document(value.to_string().as_bytes()))
    }
}

struct Idp {
    base: String,
    discovery_url: String,
    issuer: String,
    fixture: Fixture,
}

async fn idp(keys: Vec<Value>) -> Idp {
    let fixture = Fixture::default();
    let base = serve(fixture.clone()).await;
    let issuer = format!("{base}/idp");
    let discovery_url = format!("{issuer}{WELL_KNOWN}");
    fixture
        .set(
            &format!("/idp{WELL_KNOWN}"),
            StatusCode::OK,
            json!({ "issuer": issuer, "jwks_uri": format!("{base}/idp/keys") }),
        )
        .await;
    fixture
        .set("/idp/keys", StatusCode::OK, json!({ "keys": keys }))
        .await;
    Idp {
        base,
        discovery_url,
        issuer,
        fixture,
    }
}

fn sync_with(source: Arc<dyn TrustedIssuerSource>) -> (TrustSync, JwtVerifier) {
    let verifier = JwtVerifier::managed().expect("verifier");
    let sync = TrustSync::new(verifier.clone(), source).expect("sync");
    (sync, verifier)
}

#[test]
fn parses_the_console_contract() {
    let key = test_key("local-1");
    let parsed = parse_document(
        document(
            revision('a'),
            vec![
                local_issuer(&key.jwk, Some(vec!["ellmgate-console"])),
                enterprise_issuer("https://idp.example.com/.well-known/openid-configuration"),
            ],
        )
        .to_string()
        .as_bytes(),
    )
    .expect("parsed");
    assert_eq!(parsed.revision, revision('a'));
    assert_eq!(parsed.issuers.len(), 2);
}

#[test]
fn rejects_documents_the_console_must_never_send() {
    let key = test_key("local-1");
    let mut private_key = key.jwk.clone();
    private_key["d"] = json!("private");
    let mut unknown_field = local_issuer(&key.jwk, None);
    unknown_field["extra"] = json!(true);
    let mut empty_audiences = local_issuer(&key.jwk, None);
    empty_audiences["audiences"] = json!([]);
    let mut no_keys = local_issuer(&key.jwk, None);
    no_keys["jwks"] = json!({ "keys": [] });
    let too_many: Vec<Value> = (0..17)
        .map(|i| {
            let mut entry = local_issuer(&key.jwk, None);
            entry["issuer"] = json!(format!("https://console-{i}.example.com"));
            entry
        })
        .collect();
    let cases = [
        document(revision('a'), vec![local_issuer(&private_key, None)]),
        document(revision('a'), vec![unknown_field]),
        document(revision('a'), vec![empty_audiences]),
        document(revision('a'), vec![no_keys]),
        document(revision('a'), too_many),
        document(
            revision('a'),
            vec![local_issuer(&key.jwk, None), local_issuer(&key.jwk, None)],
        ),
        document("not-hex".into(), vec![local_issuer(&key.jwk, None)]),
        document(revision('a'), vec![]),
        json!({ "revision": revision('a'), "issuers": [local_issuer(&key.jwk, None)], "extra": 1 }),
    ];
    for case in cases {
        assert!(
            parse_document(case.to_string().as_bytes()).is_err(),
            "accepted {case}"
        );
    }
}

#[tokio::test]
async fn discovery_resolves_the_declared_issuer_and_keys() {
    let idp = idp(vec![]).await;
    let http = reqwest::Client::new();
    let resolved = resolve(&http, &idp.discovery_url).await.expect("resolved");
    assert_eq!(resolved.issuer, idp.issuer);
    assert_eq!(resolved.jwks_uri, format!("{}/idp/keys", idp.base));
}

#[tokio::test]
async fn discovery_accepts_an_issuer_with_a_trailing_slash() {
    let idp = idp(vec![]).await;
    idp.fixture
        .set(
            &format!("/idp{WELL_KNOWN}"),
            StatusCode::OK,
            json!({ "issuer": format!("{}/", idp.issuer), "jwks_uri": format!("{}/idp/keys", idp.base) }),
        )
        .await;
    let resolved = resolve(&reqwest::Client::new(), &idp.discovery_url)
        .await
        .expect("resolved");
    assert_eq!(resolved.issuer, format!("{}/", idp.issuer));
}

#[tokio::test]
async fn discovery_rejects_documents_that_do_not_describe_themselves() {
    let idp = idp(vec![]).await;
    let http = reqwest::Client::new();
    for body in [
        json!({ "issuer": "https://attacker.example.com", "jwks_uri": format!("{}/idp/keys", idp.base) }),
        json!({ "issuer": "https://login.microsoftonline.com/{tenantid}/v2.0", "jwks_uri": "https://x/keys" }),
        json!({ "issuer": idp.issuer }),
        json!({ "issuer": idp.issuer, "jwks_uri": "not a url" }),
    ] {
        idp.fixture
            .set(&format!("/idp{WELL_KNOWN}"), StatusCode::OK, body.clone())
            .await;
        assert!(
            resolve(&http, &idp.discovery_url).await.is_err(),
            "accepted {body}"
        );
    }
}

#[tokio::test]
async fn the_first_sync_installs_the_console_and_the_identity_provider() {
    let local_key = test_key("local-1");
    let idp_key = test_key("idp-1");
    let idp = idp(vec![idp_key.jwk.clone()]).await;
    let source = ScriptedSource::new(vec![Ok(document(
        revision('a'),
        vec![
            local_issuer(&local_key.jwk, None),
            enterprise_issuer(&idp.discovery_url),
        ],
    ))]);
    let (sync, verifier) = sync_with(source);
    assert!(matches!(
        sync.sync_once().await.expect("sync"),
        SyncOutcome::Installed
    ));
    assert!(
        verifier
            .verify(&mint(
                &local_key,
                &claims(LOCAL, "ellmgate-gateway", "ellmgate-tui", TENANT)
            ))
            .await
            .is_ok()
    );
    assert!(
        verifier
            .verify(&mint(
                &idp_key,
                &claims(&idp.issuer, "agent-client", "agent-client", TENANT)
            ))
            .await
            .is_ok()
    );
}

#[tokio::test]
async fn an_unchanged_revision_does_nothing() {
    let local_key = test_key("local-1");
    let idp = idp(vec![]).await;
    let body = document(
        revision('a'),
        vec![
            local_issuer(&local_key.jwk, None),
            enterprise_issuer(&idp.discovery_url),
        ],
    );
    let source = ScriptedSource::new(vec![Ok(body.clone()), Ok(body)]);
    let (sync, verifier) = sync_with(source);
    sync.sync_once().await.expect("first");
    let installed = verifier.trust().expect("trust");
    assert!(matches!(
        sync.sync_once().await.expect("second"),
        SyncOutcome::Unchanged
    ));
    assert!(Arc::ptr_eq(&installed, &verifier.trust().expect("trust")));
    assert_eq!(idp.fixture.hits(&format!("/idp{WELL_KNOWN}")), 1);
}

#[tokio::test]
async fn a_changed_revision_replaces_the_trust() {
    let old = test_key("local-old");
    let new = test_key("local-new");
    let source = ScriptedSource::new(vec![
        Ok(document(revision('a'), vec![local_issuer(&old.jwk, None)])),
        Ok(document(revision('b'), vec![local_issuer(&new.jwk, None)])),
    ]);
    let (sync, verifier) = sync_with(source);
    sync.sync_once().await.expect("first");
    sync.sync_once().await.expect("second");
    assert_eq!(verifier.trust().expect("trust").revision(), revision('b'));
    let token = claims(LOCAL, "ellmgate-gateway", "ellmgate-tui", TENANT);
    assert!(verifier.verify(&mint(&new, &token)).await.is_ok());
    assert!(matches!(
        verifier.verify(&mint(&old, &token)).await,
        Err(GatewayError::TokenRejected(
            crate::error::TokenRejection::Untrusted
        ))
    ));
}

#[tokio::test]
async fn failures_keep_the_last_known_good_trust() {
    let key = test_key("local-1");
    let idp = idp(vec![]).await;
    idp.fixture
        .set(
            &format!("/idp{WELL_KNOWN}"),
            StatusCode::SERVICE_UNAVAILABLE,
            json!({}),
        )
        .await;
    let good = document(revision('a'), vec![local_issuer(&key.jwk, None)]);
    let mut leaky = key.jwk.clone();
    leaky["d"] = json!("private");
    let source = ScriptedSource::new(vec![
        Ok(good),
        Err(TrustSyncError::Unavailable("console down".into())),
        Ok(document(revision('b'), vec![local_issuer(&leaky, None)])),
        Ok(
            json!({ "revision": revision('c'), "issuers": [local_issuer(&key.jwk, None)], "kind": "x" }),
        ),
    ]);
    let (sync, verifier) = sync_with(source);
    sync.sync_once().await.expect("first");
    for _ in 0..3 {
        assert!(sync.sync_once().await.is_err());
        assert_eq!(verifier.trust().expect("trust").revision(), revision('a'));
    }
    let token = claims(LOCAL, "ellmgate-gateway", "ellmgate-tui", TENANT);
    assert!(verifier.verify(&mint(&key, &token)).await.is_ok());
}

#[tokio::test]
async fn nothing_is_trusted_until_the_first_successful_sync() {
    let key = test_key("local-1");
    let source = ScriptedSource::new(vec![Err(TrustSyncError::Unavailable("down".into()))]);
    let (sync, verifier) = sync_with(source);
    assert!(sync.sync_once().await.is_err());
    let token = claims(LOCAL, "ellmgate-gateway", "ellmgate-tui", TENANT);
    assert!(matches!(
        verifier.verify(&mint(&key, &token)).await,
        Err(GatewayError::IdentityResolutionUnavailable)
    ));
}

#[tokio::test]
async fn identity_provider_keys_stay_cached_across_revisions_with_the_same_keys() {
    let local_key = test_key("local-1");
    let idp_key = test_key("idp-1");
    let idp = idp(vec![idp_key.jwk.clone()]).await;
    let source = ScriptedSource::new(vec![
        Ok(document(
            revision('a'),
            vec![
                local_issuer(&local_key.jwk, None),
                enterprise_issuer(&idp.discovery_url),
            ],
        )),
        Ok(document(
            revision('b'),
            vec![
                local_issuer(&test_key("local-2").jwk, None),
                enterprise_issuer(&idp.discovery_url),
            ],
        )),
    ]);
    let (sync, verifier) = sync_with(source);
    let token = mint(
        &idp_key,
        &claims(&idp.issuer, "agent-client", "agent-client", TENANT),
    );
    sync.sync_once().await.expect("first");
    verifier.verify(&token).await.expect("first verify");
    sync.sync_once().await.expect("second");
    verifier.verify(&token).await.expect("second verify");
    assert_eq!(idp.fixture.hits("/idp/keys"), 1);
}

#[tokio::test]
async fn the_console_client_restriction_and_required_claims_are_enforced() {
    let local_key = test_key("local-1");
    let idp_key = test_key("idp-1");
    let idp = idp(vec![idp_key.jwk.clone()]).await;
    let mut enterprise = enterprise_issuer(&idp.discovery_url);
    enterprise["requiredClaims"] = json!({ "org": "example" });
    let source = ScriptedSource::new(vec![Ok(document(
        revision('a'),
        vec![
            local_issuer(
                &local_key.jwk,
                Some(vec!["ellmgate-console", "ellmgate-console-chat"]),
            ),
            enterprise,
        ],
    ))]);
    let (sync, verifier) = sync_with(source);
    sync.sync_once().await.expect("sync");

    let console = claims(LOCAL, "ellmgate-gateway", "ellmgate-console-chat", TENANT);
    let tui = claims(LOCAL, "ellmgate-gateway", "ellmgate-tui", TENANT);
    assert!(verifier.verify(&mint(&local_key, &console)).await.is_ok());
    assert!(verifier.verify(&mint(&local_key, &tui)).await.is_err());

    let mut member = claims(&idp.issuer, "agent-client", "agent-client", TENANT);
    member["org"] = json!("example");
    let outsider = claims(&idp.issuer, "agent-client", "agent-client", TENANT);
    assert!(verifier.verify(&mint(&idp_key, &member)).await.is_ok());
    assert!(verifier.verify(&mint(&idp_key, &outsider)).await.is_err());
}

#[tokio::test]
async fn a_mutable_user_id_claim_is_refused() {
    let key = test_key("local-1");
    let mut local = local_issuer(&key.jwk, None);
    local["userIdClaim"] = json!("email");
    let source = ScriptedSource::new(vec![Ok(document(revision('a'), vec![local]))]);
    let (sync, verifier) = sync_with(source);
    assert!(sync.sync_once().await.is_err());
    assert!(verifier.trust().is_none());
}

#[tokio::test]
async fn the_loop_retries_until_the_console_answers_and_stops_when_cancelled() {
    let key = test_key("local-1");
    let source = ScriptedSource::new(vec![
        Err(TrustSyncError::Unavailable("down".into())),
        Err(TrustSyncError::Unavailable("down".into())),
        Ok(document(revision('a'), vec![local_issuer(&key.jwk, None)])),
    ]);
    let (sync, verifier) = sync_with(source.clone());
    let cancel = CancellationToken::new();
    let handle = tokio::spawn(sync.run(Duration::from_millis(20), cancel.clone()));
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    while verifier.trust().is_none() && tokio::time::Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(verifier.trust().expect("trust").revision(), revision('a'));
    cancel.cancel();
    tokio::time::timeout(Duration::from_secs(5), handle)
        .await
        .expect("stopped")
        .expect("joined");
    assert!(source.calls.load(Ordering::SeqCst) >= 3);
}

#[tokio::test]
async fn the_http_source_authenticates_and_refuses_oversized_or_failed_responses() {
    let key = test_key("local-1");
    let fixture = Fixture::default();
    let base = serve(fixture.clone()).await;
    let path = "/internal/v1/gateway/trusted-issuers";
    let source = HttpTrustedIssuerSource::new(
        &format!("{base}/"),
        secrecy::SecretString::from("service-token-value"),
        TrustVerification::Unsigned,
    )
    .expect("source");

    fixture
        .set(
            path,
            StatusCode::OK,
            document(revision('a'), vec![local_issuer(&key.jwk, None)]),
        )
        .await;
    assert_eq!(
        source.fetch().await.expect("fetched").revision,
        revision('a')
    );
    assert_eq!(
        fixture.authorizations.lock().unwrap().as_slice(),
        ["Bearer service-token-value"]
    );

    fixture
        .set(
            path,
            StatusCode::UNAUTHORIZED,
            json!({ "error": "unauthorized" }),
        )
        .await;
    assert!(matches!(
        source.fetch().await,
        Err(TrustSyncError::Unavailable(_))
    ));

    let valid = document(revision('b'), vec![local_issuer(&key.jwk, None)]).to_string();
    let within_cap = format!("{valid}{}", " ".repeat(1024)).into_bytes();
    fixture.stream(path, within_cap).await;
    assert_eq!(
        source.fetch().await.expect("streamed").revision,
        revision('b')
    );

    let over_cap = format!("{valid}{}", " ".repeat(400 * 1024)).into_bytes();
    fixture.stream(path, over_cap).await;
    assert!(matches!(
        source.fetch().await,
        Err(TrustSyncError::Unavailable(_))
    ));
}

#[tokio::test]
async fn an_unreachable_identity_provider_never_blocks_the_console_issuer() {
    let local_key = test_key("local-1");
    let idp_key = test_key("idp-1");
    let idp = idp(vec![idp_key.jwk.clone()]).await;
    let well_known = format!("/idp{WELL_KNOWN}");
    let discovery_body =
        json!({ "issuer": idp.issuer, "jwks_uri": format!("{}/idp/keys", idp.base) });
    idp.fixture
        .set(&well_known, StatusCode::SERVICE_UNAVAILABLE, json!({}))
        .await;
    let body = document(
        revision('a'),
        vec![
            local_issuer(&local_key.jwk, None),
            enterprise_issuer(&idp.discovery_url),
        ],
    );
    let source = ScriptedSource::new(vec![Ok(body.clone()), Ok(body)]);
    let (sync, verifier) = sync_with(source);

    assert_eq!(sync.sync_once().await.expect("sync"), SyncOutcome::Degraded);
    let console = claims(LOCAL, "ellmgate-gateway", "ellmgate-tui", TENANT);
    assert!(verifier.verify(&mint(&local_key, &console)).await.is_ok());
    let idp_token = mint(
        &idp_key,
        &claims(&idp.issuer, "agent-client", "agent-client", TENANT),
    );
    assert!(verifier.verify(&idp_token).await.is_err());

    idp.fixture
        .set(&well_known, StatusCode::OK, discovery_body)
        .await;
    assert_eq!(
        sync.sync_once().await.expect("retry"),
        SyncOutcome::Installed
    );
    assert!(verifier.verify(&idp_token).await.is_ok());
}

#[tokio::test]
async fn removing_an_issuer_is_installed_even_when_another_provider_is_unreachable() {
    let local_key = test_key("local-1");
    let first = idp(vec![test_key("idp-a").jwk.clone()]).await;
    let second = idp(vec![]).await;
    second
        .fixture
        .set(
            &format!("/idp{WELL_KNOWN}"),
            StatusCode::SERVICE_UNAVAILABLE,
            json!({}),
        )
        .await;
    let source = ScriptedSource::new(vec![
        Ok(document(
            revision('a'),
            vec![
                local_issuer(&local_key.jwk, None),
                enterprise_issuer(&first.discovery_url),
            ],
        )),
        Ok(document(
            revision('b'),
            vec![
                local_issuer(&local_key.jwk, None),
                enterprise_issuer(&second.discovery_url),
            ],
        )),
    ]);
    let (sync, verifier) = sync_with(source);
    sync.sync_once().await.expect("first");
    sync.sync_once().await.expect("second");
    let trust = verifier.trust().expect("trust");
    assert_eq!(trust.revision(), revision('b'));
    assert!(
        trust
            .entries()
            .iter()
            .all(|entry| entry.issuer() != Some(first.issuer.as_str()))
    );
}

#[tokio::test]
async fn an_unreachable_provider_keeps_its_previous_resolution_with_the_new_settings() {
    let local_key = test_key("local-1");
    let idp_key = test_key("idp-1");
    let idp = idp(vec![idp_key.jwk.clone()]).await;
    let mut widened = enterprise_issuer(&idp.discovery_url);
    widened["audiences"] = json!(["agent-client", "webui-client"]);
    let source = ScriptedSource::new(vec![
        Ok(document(
            revision('a'),
            vec![
                local_issuer(&local_key.jwk, None),
                enterprise_issuer(&idp.discovery_url),
            ],
        )),
        Ok(document(
            revision('b'),
            vec![local_issuer(&local_key.jwk, None), widened],
        )),
    ]);
    let (sync, verifier) = sync_with(source);
    sync.sync_once().await.expect("first");
    idp.fixture
        .set(
            &format!("/idp{WELL_KNOWN}"),
            StatusCode::SERVICE_UNAVAILABLE,
            json!({}),
        )
        .await;
    assert_eq!(
        sync.sync_once().await.expect("second"),
        SyncOutcome::Installed
    );
    let webui = mint(
        &idp_key,
        &claims(&idp.issuer, "webui-client", "webui-client", TENANT),
    );
    assert!(verifier.verify(&webui).await.is_ok());
}

#[tokio::test]
async fn an_identity_provider_cannot_claim_the_console_issuer() {
    let local_key = test_key("local-1");
    let fixture = Fixture::default();
    let base = serve(fixture.clone()).await;
    let discovery_url = format!("{base}{WELL_KNOWN}");
    fixture
        .set(
            WELL_KNOWN,
            StatusCode::OK,
            json!({ "issuer": base, "jwks_uri": format!("{base}/keys") }),
        )
        .await;
    let mut console = local_issuer(&local_key.jwk, None);
    console["issuer"] = json!(base);
    let source = ScriptedSource::new(vec![Ok(document(
        revision('a'),
        vec![console, enterprise_issuer(&discovery_url)],
    ))]);
    let (sync, verifier) = sync_with(source);
    assert_eq!(sync.sync_once().await.expect("sync"), SyncOutcome::Degraded);
    let trust = verifier.trust().expect("trust");
    assert_eq!(trust.entries().len(), 1);
    assert!(trust.entries()[0].remote_cache().is_none());
}

#[tokio::test]
async fn cold_key_loads_are_single_flight_and_back_off_after_failure() {
    let idp = idp(vec![]).await;
    idp.fixture
        .set("/idp/keys", StatusCode::SERVICE_UNAVAILABLE, json!({}))
        .await;
    let source = ScriptedSource::new(vec![Ok(document(
        revision('a'),
        vec![
            local_issuer(&test_key("local-1").jwk, None),
            enterprise_issuer(&idp.discovery_url),
        ],
    ))]);
    let (sync, verifier) = sync_with(source);
    sync.sync_once().await.expect("sync");
    let token = mint(
        &test_key("idp-1"),
        &claims(&idp.issuer, "agent-client", "agent-client", TENANT),
    );
    let attempts = (0..20).map(|_| {
        let verifier = verifier.clone();
        let token = token.clone();
        async move { verifier.verify(&token).await }
    });
    for result in futures::future::join_all(attempts).await {
        assert!(matches!(
            result,
            Err(GatewayError::IdentityResolutionUnavailable)
        ));
    }
    assert_eq!(idp.fixture.hits("/idp/keys"), 1);
}

#[tokio::test]
async fn a_failed_key_refresh_reports_unavailable_instead_of_forcing_a_new_login() {
    let known = test_key("idp-1");
    let idp = idp(vec![known.jwk.clone()]).await;
    let source = ScriptedSource::new(vec![Ok(document(
        revision('a'),
        vec![
            local_issuer(&test_key("local-1").jwk, None),
            enterprise_issuer(&idp.discovery_url),
        ],
    ))]);
    let (sync, verifier) = sync_with(source);
    sync.sync_once().await.expect("sync");
    let token_claims = claims(&idp.issuer, "agent-client", "agent-client", TENANT);
    verifier
        .verify(&mint(&known, &token_claims))
        .await
        .expect("prime");
    idp.fixture
        .set("/idp/keys", StatusCode::SERVICE_UNAVAILABLE, json!({}))
        .await;
    let rotated = test_key("idp-2");
    for _ in 0..3 {
        assert!(matches!(
            verifier.verify(&mint(&rotated, &token_claims)).await,
            Err(GatewayError::IdentityResolutionUnavailable)
        ));
    }
    assert!(verifier.verify(&mint(&known, &token_claims)).await.is_ok());
}

#[test]
fn rejects_settings_that_could_never_admit_a_token() {
    let key = test_key("local-1");
    let discovery = "https://idp.example.com/.well-known/openid-configuration";
    let mut blank_issuer = local_issuer(&key.jwk, None);
    blank_issuer["issuer"] = json!(" ");
    let mut not_a_url = local_issuer(&key.jwk, None);
    not_a_url["issuer"] = json!("console");
    let empty_clients = local_issuer(&key.jwk, Some(vec![]));
    let blank_client = local_issuer(&key.jwk, Some(vec![" "]));
    let mut blank_claim = enterprise_issuer(discovery);
    blank_claim["requiredClaims"] = json!({ "org": " " });
    let mut google = enterprise_issuer(discovery);
    google["provider"] = json!("google");
    let mut snake_case = enterprise_issuer(discovery);
    snake_case["tenant_claim"] = json!("tid");
    let file_discovery = enterprise_issuer("file:///etc/passwd");
    let mut unknown_kind = local_issuer(&key.jwk, None);
    unknown_kind["kind"] = json!("federated");
    let mut extra_field = enterprise_issuer(discovery);
    extra_field["allowAnyAudience"] = json!(true);
    for entry in [
        blank_issuer,
        not_a_url,
        empty_clients,
        blank_client,
        blank_claim,
        file_discovery,
        unknown_kind,
        extra_field,
        google,
        snake_case,
    ] {
        let body = document(revision('a'), vec![entry.clone()]);
        assert!(
            parse_document(body.to_string().as_bytes()).is_err(),
            "accepted {entry}"
        );
    }
}

#[test]
fn trust_is_reported_stale_only_after_an_hour_without_confirmation() {
    use super::sync::trust_is_stale;
    assert!(!trust_is_stale(Duration::from_secs(59 * 60)));
    assert!(!trust_is_stale(Duration::from_secs(60 * 60)));
    assert!(trust_is_stale(Duration::from_secs(60 * 60 + 1)));
}

#[tokio::test]
async fn an_unchanged_poll_confirms_the_installed_trust() {
    let key = test_key("local-1");
    let body = document(revision('a'), vec![local_issuer(&key.jwk, None)]);
    let source = ScriptedSource::new(vec![Ok(body.clone()), Ok(body)]);
    let (sync, verifier) = sync_with(source);
    sync.sync_once().await.expect("first");
    tokio::time::sleep(Duration::from_millis(30)).await;
    let before = verifier.trust().expect("trust").since_confirmed();
    sync.sync_once().await.expect("second");
    assert!(verifier.trust().expect("trust").since_confirmed() < before);
}

#[path = "sync_signed_tests.rs"]
mod signed;

#[path = "sync_session_tests.rs"]
mod session;

#[tokio::test]
async fn the_trusted_log_level_applies_before_identity_provider_discovery() {
    let key = test_key("local-1");
    let mut with_logging = document(
        revision('a'),
        vec![
            local_issuer(&key.jwk, None),
            enterprise_issuer("http://127.0.0.1:9/.well-known/openid-configuration"),
        ],
    );
    with_logging["logging"] = json!({ "level": "debug" });
    let without_logging = document(revision('b'), vec![local_issuer(&key.jwk, None)]);
    let source = ScriptedSource::new(vec![
        Ok(with_logging),
        Ok(without_logging),
        Err(TrustSyncError::Unavailable("console unreachable".into())),
    ]);
    let (filter, handle) = ellmgate_platform_log::reloadable_filter("warn", true);
    drop(filter);
    let (sync, _verifier) = sync_with(source);
    let sync = sync.applying_log_level_to(handle.clone());

    assert_eq!(
        sync.sync_once().await.expect("degraded"),
        SyncOutcome::Degraded
    );
    assert_eq!(
        handle.applied(),
        Some(ellmgate_platform_log::ManagedLevel::Debug)
    );

    assert_eq!(
        sync.sync_once().await.expect("installed"),
        SyncOutcome::Installed
    );
    assert_eq!(handle.applied(), None);

    handle.apply(Some(ellmgate_platform_log::ManagedLogging::new(
        ellmgate_platform_log::ManagedLevel::Error,
    )));
    assert!(sync.sync_once().await.is_err());
    assert_eq!(
        handle.applied(),
        Some(ellmgate_platform_log::ManagedLevel::Error)
    );
}
