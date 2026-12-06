use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use async_trait::async_trait;
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

use super::anchor::ConsoleAnchor;
use super::error::TrustSyncError;
use super::model::{TrustedIssuersDocument, parse_document};
use super::source::TrustedIssuerSource;
use super::sync::TrustSync;
use super::test_support::{TestKey, claims, mint, test_key};
use crate::auth::JwtVerifier;
use crate::error::{GatewayError, TokenRejection};

const LOCAL: &str = "https://console.example.com";
const OTHER: &str = "https://other-issuer.example.com";
const TENANT: &str = "11111111-2222-4333-8444-555555555555";
const AUDIENCE: &str = "ellmgate-gateway";
const AGENT_CLIENT: &str = "ellmgate-tui";
const CONSOLE_CLIENTS: [&str; 2] = ["ellmgate-console", "ellmgate-console-chat"];
const LONG_POLL: Duration = Duration::from_secs(3600);

fn revision(seed: char) -> String {
    std::iter::repeat_n(seed, 64).collect()
}

fn local_issuer(issuer: &str, key: &TestKey, allowed: Option<&[&str]>) -> Value {
    json!({
        "kind": "local",
        "issuer": issuer,
        "audiences": [AUDIENCE],
        "jwks": { "keys": [key.jwk.clone()] },
        "tenantDirectoryId": null,
        "tenantClaim": "tid",
        "userIdClaim": null,
        "allowedClientIds": allowed,
    })
}

fn document(seed: char, issuers: Vec<Value>) -> Value {
    json!({ "revision": revision(seed), "issuers": issuers })
}

fn local_document(seed: char, key: &TestKey, allowed: Option<&[&str]>) -> Value {
    document(seed, vec![local_issuer(LOCAL, key, allowed)])
}

struct Console {
    documents: std::sync::Mutex<Vec<Value>>,
    fetches: AtomicUsize,
}

impl Console {
    fn serving(documents: Vec<Value>) -> Arc<Self> {
        Arc::new(Self {
            documents: std::sync::Mutex::new(documents),
            fetches: AtomicUsize::new(0),
        })
    }

    fn fetches(&self) -> usize {
        self.fetches.load(Ordering::SeqCst)
    }
}

#[async_trait]
impl TrustedIssuerSource for Console {
    async fn fetch(&self) -> Result<TrustedIssuersDocument, TrustSyncError> {
        self.fetches.fetch_add(1, Ordering::SeqCst);
        let next = {
            let mut documents = self
                .documents
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if documents.len() > 1 {
                Some(documents.remove(0))
            } else {
                documents.first().cloned()
            }
        };
        let document =
            next.ok_or_else(|| TrustSyncError::Unavailable("no document scripted".into()))?;
        parse_document(document.to_string().as_bytes())
    }
}

struct Running {
    verifier: JwtVerifier,
    cancel: CancellationToken,
    sync: tokio::task::JoinHandle<()>,
}

impl Drop for Running {
    fn drop(&mut self) {
        self.cancel.cancel();
        self.sync.abort();
    }
}

async fn running(console: Arc<Console>, refreshing: bool) -> Running {
    let anchor = ConsoleAnchor::new();
    let managed = JwtVerifier::managed().unwrap_or_else(|error| panic!("verifier: {error}"));
    let verifier = if refreshing {
        managed.refreshing_trust_through(anchor.clone())
    } else {
        managed
    };
    let sync =
        TrustSync::new(verifier.clone(), console).unwrap_or_else(|error| panic!("sync: {error}"));
    let sync = if refreshing {
        sync.refreshing_on_request_from(anchor)
    } else {
        sync
    };
    let cancel = CancellationToken::new();
    let sync = sync.spawn(LONG_POLL, cancel.clone());
    let started = Instant::now();
    while verifier.trust().is_none() {
        assert!(
            started.elapsed() < Duration::from_secs(5),
            "the first trust sync never installed a set"
        );
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    Running {
        verifier,
        cancel,
        sync,
    }
}

fn agent_token(key: &TestKey, issuer: &str) -> String {
    mint(key, &claims(issuer, AUDIENCE, AGENT_CLIENT, TENANT))
}

#[tokio::test]
async fn a_client_refused_by_a_stale_snapshot_is_admitted_once_an_early_refresh_installs_the_new_trust()
 {
    let key = test_key("local-1");
    let console = Console::serving(vec![
        local_document('a', &key, Some(&CONSOLE_CLIENTS)),
        local_document('b', &key, None),
    ]);
    let gateway = running(console.clone(), true).await;
    assert_eq!(console.fetches(), 1);

    let verified = gateway.verifier.verify(&agent_token(&key, LOCAL)).await;

    assert!(
        verified.is_ok(),
        "the identity provider was removed at the console, so the agent client is admitted again: {verified:?}"
    );
    assert_eq!(console.fetches(), 2, "the refusal asked for one early sync");
}

#[tokio::test]
async fn a_client_the_console_still_does_not_admit_is_refused_after_the_refresh() {
    let key = test_key("local-1");
    let console = Console::serving(vec![local_document('a', &key, Some(&CONSOLE_CLIENTS))]);
    let gateway = running(console.clone(), true).await;

    let verified = gateway.verifier.verify(&agent_token(&key, LOCAL)).await;

    assert!(matches!(verified, Err(GatewayError::Unauthenticated)));
    assert_eq!(console.fetches(), 2, "the console was asked once more");
}

#[tokio::test]
async fn a_token_from_an_issuer_the_console_removed_is_still_refused_after_the_refresh() {
    let key = test_key("local-1");
    let removed_key = test_key("removed-1");
    let console = Console::serving(vec![
        document(
            'a',
            vec![
                local_issuer(LOCAL, &key, None),
                local_issuer(OTHER, &removed_key, None),
            ],
        ),
        local_document('b', &key, None),
    ]);
    let gateway = running(console.clone(), true).await;
    let token = agent_token(&removed_key, OTHER);
    assert!(gateway.verifier.verify(&token).await.is_ok());

    let next_poll = gateway
        .verifier
        .verify(&agent_token(&key, "https://unknown.example.com"))
        .await;
    assert!(next_poll.is_err());
    let verified = gateway.verifier.verify(&token).await;

    assert!(matches!(
        verified,
        Err(GatewayError::TokenRejected(TokenRejection::Untrusted))
    ));
}

#[tokio::test]
async fn an_issuer_added_at_the_console_is_trusted_without_waiting_for_the_next_poll() {
    let key = test_key("local-1");
    let added = test_key("added-1");
    let console = Console::serving(vec![
        local_document('a', &key, None),
        document(
            'b',
            vec![
                local_issuer(LOCAL, &key, None),
                local_issuer(OTHER, &added, None),
            ],
        ),
    ]);
    let gateway = running(console.clone(), true).await;

    let verified = gateway.verifier.verify(&agent_token(&added, OTHER)).await;

    assert!(verified.is_ok(), "{verified:?}");
}

#[tokio::test]
async fn refused_tokens_inside_the_interval_ask_the_console_only_once() {
    let key = test_key("local-1");
    let console = Console::serving(vec![local_document('a', &key, Some(&CONSOLE_CLIENTS))]);
    let gateway = running(console.clone(), true).await;
    let token = agent_token(&key, LOCAL);

    let first = gateway.verifier.verify(&token).await;
    let started = Instant::now();
    let second = gateway.verifier.verify(&token).await;

    assert!(first.is_err() && second.is_err());
    assert!(started.elapsed() < Duration::from_millis(500));
    assert_eq!(console.fetches(), 2, "one early sync for both refusals");
}

#[tokio::test]
async fn without_an_attached_refresher_a_refused_client_is_refused_at_once() {
    let key = test_key("local-1");
    let console = Console::serving(vec![
        local_document('a', &key, Some(&CONSOLE_CLIENTS)),
        local_document('b', &key, None),
    ]);
    let gateway = running(console.clone(), false).await;

    let verified = gateway.verifier.verify(&agent_token(&key, LOCAL)).await;

    assert!(matches!(verified, Err(GatewayError::Unauthenticated)));
    assert_eq!(console.fetches(), 1);
}
