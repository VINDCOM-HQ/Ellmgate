use std::collections::{BTreeSet, HashMap};
use std::sync::{Arc, Mutex};

use axum::http::StatusCode;
use axum::response::IntoResponse;
use serde_json::{Value, json};

use super::client::{FeedClient, since_value};
use super::consumer::{Cycle, FeedConsumer, retry_delay};
use super::model::RevokedEntry;
use super::readiness::{FeedReadiness, FeedReadinessGate};
use super::store::{FeedHealth, MAX_ENTRIES, RETENTION_SECONDS, RevocationQuery, RevocationStore};
use crate::trusted_issuers::anchor::ConsoleAnchor;
use crate::trusted_issuers::signature::{TrustAnchor, parse_anchor};
use crate::trusted_issuers::test_support::TrustSigner;

const TENANT: &str = "deployment-tenant";
const NOW: u64 = 1_800_000_000;
const ENROLLMENT: &str = "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f";
const USER_KEY: &str = "HlHgCcjrhbeyw80VMef51yPwhyRqjiwLdwSLRqo7hSI";
const SINCE_FIXTURE: &str = include_str!(
    "../../../platform-core/test/fixtures/enrollment/user-key-revocation-feed-v2-since.json"
);

#[derive(Clone)]
enum Answer {
    Status(StatusCode),
    RetryAfter(StatusCode, &'static str),
    Page {
        entries: Vec<Value>,
        next_cursor: Option<String>,
    },
}

#[derive(Clone)]
struct Console {
    seed: u8,
    answers: Arc<Mutex<HashMap<String, Answer>>>,
    queries: Arc<Mutex<Vec<String>>>,
    identities: Arc<Mutex<Vec<(String, String)>>>,
    position_override: Arc<Mutex<Option<Value>>>,
}

impl Console {
    fn new(seed: u8) -> Self {
        Self {
            seed,
            answers: Arc::default(),
            queries: Arc::default(),
            identities: Arc::default(),
            position_override: Arc::default(),
        }
    }

    fn answer(&self, key: &str, answer: Answer) {
        if let Ok(mut answers) = self.answers.lock() {
            answers.insert(key.to_string(), answer);
        }
    }

    fn queries(&self) -> Vec<String> {
        self.queries
            .lock()
            .map(|queries| queries.clone())
            .unwrap_or_default()
    }
}

fn page(entries: Vec<Value>, next_cursor: Option<&str>) -> Answer {
    Answer::Page {
        entries,
        next_cursor: next_cursor.map(str::to_string),
    }
}

fn credential_page(entries: Vec<Value>) -> Answer {
    Answer::Page {
        entries,
        next_cursor: None,
    }
}

fn decoded(value: &str) -> String {
    urlencoding::decode(value)
        .map(|decoded| decoded.into_owned())
        .unwrap_or_default()
}

fn position_of(query: &str) -> (String, Value) {
    let parts: Vec<&str> = query.split('&').collect();
    if let Some(cursor) = parts.iter().find_map(|part| part.strip_prefix("cursor=")) {
        return (
            cursor.to_string(),
            json!({ "kind": "cursor", "value": decoded(cursor) }),
        );
    }
    if let Some(since) = parts.iter().find_map(|part| part.strip_prefix("since=")) {
        return (
            "since".to_string(),
            json!({ "kind": "since", "value": decoded(since) }),
        );
    }
    ("start".to_string(), json!({ "kind": "start" }))
}

fn header(request: &axum::extract::Request, name: &str) -> String {
    request
        .headers()
        .get(name)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
        .to_string()
}

async fn serve(console: Console) -> String {
    let app = axum::Router::new().fallback(move |request: axum::extract::Request| {
        let console = console.clone();
        async move {
            let query = request.uri().query().unwrap_or_default().to_string();
            if let Ok(mut queries) = console.queries.lock() {
                queries.push(query.clone());
            }
            if let Ok(mut identities) = console.identities.lock() {
                identities.push((
                    header(&request, crate::gateway_identity::CAPABILITIES_HEADER),
                    header(&request, crate::gateway_identity::REPLICA_HEADER),
                ));
            }
            let (key, position) = position_of(&query);
            let position = console
                .position_override
                .lock()
                .ok()
                .and_then(|overridden| overridden.clone())
                .unwrap_or(position);
            let answer = console
                .answers
                .lock()
                .ok()
                .and_then(|answers| answers.get(&key).cloned());
            match answer {
                Some(Answer::Page {
                    entries,
                    next_cursor,
                }) => {
                    let body = json!({
                        "v": 2,
                        "revocations": entries,
                        "nextCursor": next_cursor,
                        "pollIntervalSeconds": 30,
                        "position": position,
                    });
                    let body = body.to_string();
                    let signature = TrustSigner::new(console.seed).sign_envelope(
                        &body,
                        "revocation-v2",
                        NOW,
                        json!({ "typ": "revocation", "aud": "gateway", "exp": NOW + 300 }),
                    );
                    ([("x-ellmgate-config-signature", signature)], body).into_response()
                }
                Some(Answer::Status(status)) => status.into_response(),
                Some(Answer::RetryAfter(status, wait)) => {
                    (status, [(axum::http::header::RETRY_AFTER, wait)]).into_response()
                }
                None => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
            }
        }
    });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .unwrap_or_else(|error| panic!("bind: {error}"));
    let address = listener
        .local_addr()
        .unwrap_or_else(|error| panic!("address: {error}"));
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    format!("http://{address}")
}

fn entry(index: usize) -> Value {
    let thumbprint = if index == 0 {
        USER_KEY.to_string()
    } else {
        base64::Engine::encode(
            &base64::engine::general_purpose::URL_SAFE_NO_PAD,
            [u8::try_from(index % 250).unwrap_or(0); 32],
        )
    };
    json!({
        "kind": "user_key",
        "enrollmentId": ENROLLMENT,
        "userKeyId": "7a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d",
        "userKeyThumbprint": thumbprint,
        "revokedAt": "2027-01-15T07:30:00.000Z",
    })
}

fn anchor(signer: &TrustSigner) -> ConsoleAnchor {
    let pinned = parse_anchor(&signer.pin()).unwrap_or_else(|| panic!("pin"));
    let console = ConsoleAnchor::new();
    console.publish(
        &TrustAnchor {
            tenant_id: Some(TENANT.to_string()),
            ..pinned
        },
        &BTreeSet::new(),
    );
    console
}

async fn consumer_with(
    anchor: ConsoleAnchor,
    console: &Console,
) -> (FeedConsumer, RevocationStore) {
    let base = serve(console.clone()).await;
    let store = RevocationStore::new();
    let client = FeedClient::new(
        &base,
        secrecy::SecretString::from("service-token-value"),
        anchor,
    )
    .unwrap_or_else(|error| panic!("client: {error}"));
    (FeedConsumer::new(client, store.clone()), store)
}

async fn consumer(signer: &TrustSigner, console: &Console) -> (FeedConsumer, RevocationStore) {
    consumer_with(anchor(signer), console).await
}

fn revoked(store: &RevocationStore) -> bool {
    store.is_revoked(&RevocationQuery::for_test("other", "other", USER_KEY), NOW)
}

#[test]
fn the_gateway_resync_query_is_a_valid_since_query() {
    let fixture: Value = serde_json::from_str(SINCE_FIXTURE).unwrap_or_default();
    let now = fixture["nowSeconds"].as_u64().unwrap_or_default();
    assert_eq!(
        since_value(now),
        fixture["resyncSince"].as_str().unwrap_or_default()
    );
}

#[tokio::test]
async fn a_restart_resyncs_the_retention_window_then_follows_the_cursor() {
    let signer = TrustSigner::new(7);
    let console = Console::new(7);
    console.answer("since", page(vec![entry(0)], Some("c1")));
    console.answer("c1", page(vec![], Some("c1")));
    let (mut consumer, store) = consumer(&signer, &console).await;
    assert!(matches!(consumer.cycle(NOW).await, Cycle::Synced { .. }));
    assert!(revoked(&store));
    assert_eq!(store.health(NOW), FeedHealth::Fresh);
    assert!(matches!(consumer.cycle(NOW).await, Cycle::Synced { .. }));
    let queries = console.queries();
    assert!(
        queries[0].contains(&format!("since={}", since_value(NOW).replace(':', "%3A"))),
        "{queries:?}"
    );
    assert!(!queries[0].contains("v="), "{queries:?}");
    assert!(queries[1].contains("cursor=c1"), "{queries:?}");
}

#[tokio::test]
async fn every_poll_names_the_gateway_capability_and_replica() {
    let signer = TrustSigner::new(7);
    let console = Console::new(7);
    console.answer("since", page(vec![], None));
    let (mut consumer, _) = consumer(&signer, &console).await;
    assert!(matches!(consumer.cycle(NOW).await, Cycle::Synced { .. }));
    let identities = console
        .identities
        .lock()
        .map(|ids| ids.clone())
        .unwrap_or_default();
    assert_eq!(
        identities,
        vec![(
            crate::gateway_identity::capabilities().to_string(),
            crate::gateway_identity::replica_id().to_string()
        )]
    );
}

#[tokio::test]
async fn full_pages_are_followed_within_one_cycle() {
    let signer = TrustSigner::new(7);
    let console = Console::new(7);
    let full: Vec<Value> = (1..=super::client::PAGE_LIMIT).map(entry).collect();
    console.answer("since", page(full, Some("c1")));
    console.answer("c1", page(vec![entry(0)], Some("c2")));
    let (mut consumer, store) = consumer(&signer, &console).await;
    assert!(matches!(consumer.cycle(NOW).await, Cycle::Synced { .. }));
    assert!(revoked(&store));
    assert_eq!(console.queries().len(), 2);
}

#[tokio::test]
async fn a_refused_since_poll_fails_the_cycle_and_the_next_cycle_asks_with_since_again() {
    let signer = TrustSigner::new(7);
    let console = Console::new(7);
    console.answer("since", Answer::Status(StatusCode::BAD_REQUEST));
    let (mut consumer, store) = consumer(&signer, &console).await;
    assert!(matches!(consumer.cycle(NOW).await, Cycle::Failed));
    assert_eq!(store.health(NOW), FeedHealth::NeverSynced);
    assert!(!store.health(NOW).knows_revocations());
    assert!(matches!(consumer.cycle(NOW + 60).await, Cycle::Failed));
    let queries = console.queries();
    assert_eq!(queries.len(), 2, "{queries:?}");
    assert!(
        queries.iter().all(|query| query.contains("since=")),
        "{queries:?}"
    );
}

#[tokio::test]
async fn a_feed_route_the_console_does_not_serve_fails_closed() {
    let signer = TrustSigner::new(7);
    let console = Console::new(7);
    console.answer("since", Answer::Status(StatusCode::NOT_FOUND));
    let (mut consumer, store) = consumer(&signer, &console).await;
    let gate = FeedReadinessGate::awaiting_first_sync(store.clone(), NOW);
    assert!(matches!(consumer.cycle(NOW).await, Cycle::Failed));
    assert_eq!(gate.readiness(NOW), FeedReadiness::AwaitingFirstSync);
    assert_eq!(store.health(NOW), FeedHealth::NeverSynced);
}

#[tokio::test]
async fn an_unsigned_or_foreign_signed_feed_is_never_applied() {
    let signer = TrustSigner::new(7);
    let console = Console::new(9);
    console.answer("since", page(vec![entry(0)], Some("c1")));
    let (mut consumer, store) = consumer(&signer, &console).await;
    assert!(matches!(consumer.cycle(NOW).await, Cycle::Failed));
    assert!(!revoked(&store));
    assert_eq!(store.health(NOW), FeedHealth::NeverSynced);
}

#[tokio::test]
async fn a_signed_page_for_another_request_position_is_never_applied() {
    let signer = TrustSigner::new(7);
    let console = Console::new(7);
    console.answer("since", page(vec![entry(0)], Some("c1")));
    if let Ok(mut overridden) = console.position_override.lock() {
        *overridden = Some(json!({ "kind": "cursor", "value": "older" }));
    }
    let (mut consumer, store) = consumer(&signer, &console).await;
    assert!(matches!(consumer.cycle(NOW).await, Cycle::Failed));
    assert!(!revoked(&store));
}

#[tokio::test]
async fn polling_waits_briefly_while_the_console_anchor_is_not_published_yet() {
    let console = Console::new(7);
    console.answer("since", page(vec![], None));
    let (mut consumer, store) = consumer_with(ConsoleAnchor::new(), &console).await;
    assert!(matches!(consumer.cycle(NOW).await, Cycle::AnchorPending));
    assert!(console.queries().is_empty());
    assert_eq!(store.health(NOW), FeedHealth::NeverSynced);
}

#[tokio::test]
async fn a_rejected_cursor_restarts_from_the_resync_window() {
    let signer = TrustSigner::new(7);
    let console = Console::new(7);
    console.answer("since", page(vec![], Some("c1")));
    console.answer("c1", Answer::Status(StatusCode::BAD_REQUEST));
    let (mut consumer, _) = consumer(&signer, &console).await;
    assert!(matches!(consumer.cycle(NOW).await, Cycle::Synced { .. }));
    assert!(matches!(
        consumer.cycle(NOW + 30).await,
        Cycle::Synced { .. }
    ));
    let queries = console.queries();
    assert!(queries[1].contains("cursor=c1"), "{queries:?}");
    assert!(queries[2].contains("since="), "{queries:?}");
}

#[tokio::test]
async fn a_failing_console_leaves_the_last_known_set_in_force_and_goes_stale() {
    let signer = TrustSigner::new(7);
    let console = Console::new(7);
    console.answer("since", page(vec![entry(0)], Some("c1")));
    console.answer("c1", Answer::Status(StatusCode::SERVICE_UNAVAILABLE));
    let (mut consumer, store) = consumer(&signer, &console).await;
    assert!(matches!(consumer.cycle(NOW).await, Cycle::Synced { .. }));
    assert!(matches!(consumer.cycle(NOW + 200).await, Cycle::Failed));
    assert_eq!(store.health(NOW + 200), FeedHealth::Stale);
    assert!(revoked(&store));
}

#[tokio::test]
async fn a_rate_limited_or_unavailable_console_is_retried_after_its_retry_after() {
    let signer = TrustSigner::new(7);
    let console = Console::new(7);
    console.answer(
        "since",
        Answer::RetryAfter(StatusCode::TOO_MANY_REQUESTS, "120"),
    );
    let (mut consumer, _) = consumer(&signer, &console).await;
    let cycle = consumer.cycle(NOW).await;
    assert_eq!(cycle, Cycle::Deferred(std::time::Duration::from_secs(120)));
    assert_eq!(consumer.failures(), 1);
    assert_eq!(
        consumer.delay_for(cycle, NOW),
        std::time::Duration::from_secs(120)
    );
    console.answer(
        "since",
        Answer::RetryAfter(StatusCode::SERVICE_UNAVAILABLE, "86400"),
    );
    let capped = consumer.cycle(NOW).await;
    assert_eq!(
        consumer.delay_for(capped, NOW),
        crate::retry_after::MAX_RETRY_AFTER
    );
}

#[test]
fn failures_back_off_exponentially_up_to_two_minutes() {
    let seconds: Vec<u64> = (1..=6)
        .map(|failures| retry_delay(failures).as_secs())
        .collect();
    assert_eq!(seconds, vec![15, 30, 60, 120, 120, 120]);
    assert_eq!(retry_delay(u32::MAX).as_secs(), 120);
}

#[tokio::test]
async fn consecutive_failures_lengthen_the_retry_and_a_success_resets_it() {
    let signer = TrustSigner::new(4);
    let console = Console::new(4);
    console.answer("since", Answer::Status(StatusCode::BAD_GATEWAY));
    let (mut consumer, _) = consumer(&signer, &console).await;
    assert_eq!(consumer.cycle(NOW).await, Cycle::Failed);
    assert_eq!(consumer.cycle(NOW).await, Cycle::Failed);
    assert_eq!(consumer.failures(), 2);
    console.answer("since", page(vec![entry(0)], Some("c1")));
    assert!(matches!(consumer.cycle(NOW).await, Cycle::Synced { .. }));
    assert_eq!(consumer.failures(), 0);
}

#[tokio::test]
async fn an_overflowing_page_restarts_from_the_resync_window_and_clears_only_after_a_full_resync() {
    let signer = TrustSigner::new(4);
    let console = Console::new(4);
    console.answer("since", page(vec![entry(0), entry(1)], Some("c1")));
    let (mut consumer, store) = consumer(&signer, &console).await;
    let expiring = (NOW - RETENTION_SECONDS as u64) + 5;
    let filler: Vec<RevokedEntry> = (0..MAX_ENTRIES - 1)
        .map(|index| RevokedEntry::user_key(ENROLLMENT, &format!("filler-{index}"), expiring))
        .collect();
    store.apply(&filler, NOW);
    assert_eq!(consumer.cycle(NOW).await, Cycle::Overflowed);
    assert_eq!(store.health(NOW), FeedHealth::Overflowed);
    assert_eq!(consumer.cursor(), None);
    assert_eq!(consumer.cycle(NOW + 1).await, Cycle::Overflowed);
    assert!(matches!(
        consumer.cycle(NOW + 10).await,
        Cycle::Synced { .. }
    ));
    assert_eq!(store.health(NOW + 10), FeedHealth::Fresh);
    assert!(revoked(&store));
    let queries = console.queries();
    assert_eq!(queries.len(), 3);
    assert!(
        queries.iter().all(|query| query.contains("since=")),
        "{queries:?}"
    );
}

#[tokio::test]
async fn readiness_waits_for_the_first_verified_page_and_survives_later_failures() {
    let signer = TrustSigner::new(7);
    let console = Console::new(7);
    console.answer("since", page(vec![entry(0)], Some("c1")));
    console.answer("c1", Answer::Status(StatusCode::SERVICE_UNAVAILABLE));
    let (mut consumer, store) = consumer(&signer, &console).await;
    let gate = FeedReadinessGate::awaiting_first_sync(store.clone(), NOW);
    assert_eq!(gate.readiness(NOW), FeedReadiness::AwaitingFirstSync);
    assert!(matches!(consumer.cycle(NOW).await, Cycle::Synced { .. }));
    assert_eq!(gate.readiness(NOW), FeedReadiness::Synced);
    assert!(matches!(consumer.cycle(NOW + 200).await, Cycle::Failed));
    assert_eq!(store.health(NOW + 200), FeedHealth::Stale);
    assert_eq!(gate.readiness(NOW + 200), FeedReadiness::Synced);
}

#[tokio::test]
async fn a_page_that_fails_verification_never_grants_readiness() {
    let signer = TrustSigner::new(7);
    let console = Console::new(9);
    console.answer("since", page(vec![entry(0)], Some("c1")));
    let (mut consumer, store) = consumer(&signer, &console).await;
    let gate = FeedReadinessGate::awaiting_first_sync(store, NOW);
    assert!(matches!(consumer.cycle(NOW).await, Cycle::Failed));
    assert_eq!(gate.readiness(NOW + 1), FeedReadiness::AwaitingFirstSync);
}

#[tokio::test]
async fn a_pending_console_anchor_withholds_readiness() {
    let console = Console::new(7);
    console.answer("since", page(vec![], None));
    let (mut consumer, store) = consumer_with(ConsoleAnchor::new(), &console).await;
    let gate = FeedReadinessGate::awaiting_first_sync(store, NOW);
    assert!(matches!(consumer.cycle(NOW).await, Cycle::AnchorPending));
    assert_eq!(gate.readiness(NOW), FeedReadiness::AwaitingFirstSync);
}

const CREDENTIAL_USER: &str = "0f7c2b18-6a5d-4e39-9c81-4d3b5a6e7f20";

fn credential_entry(version: u64) -> Value {
    json!({
        "kind": "user_credentials",
        "userId": CREDENTIAL_USER,
        "credentialVersion": version,
        "tokensValidAfter": null,
        "revokedAt": "2027-01-15T07:30:00.000Z",
    })
}

fn console_token(version: u64) -> super::credential_epochs::Presented {
    super::credential_epochs::Presented::Console {
        version: Some(version),
        issued_at: Some(i64::try_from(crate::clock::unix_now()).unwrap_or(i64::MAX)),
    }
}

#[tokio::test]
async fn a_signed_credential_page_is_enforced() {
    use super::credential_epochs::CredentialEpochState;
    let signer = TrustSigner::new(7);
    let console = Console::new(7);
    console.answer("since", credential_page(vec![credential_entry(3)]));
    let (mut consumer, store) = consumer(&signer, &console).await;
    let now = NOW;
    let synced = consumer.cycle(now).await;
    assert!(matches!(synced, Cycle::Synced { .. }), "{synced:?}");
    let user = super::model::test_uuid(CREDENTIAL_USER);
    assert!(store.credentials_refused(user, console_token(2), now));
    assert!(!store.credentials_refused(user, console_token(3), now));
    assert_eq!(
        store.credential_epoch_state(now),
        CredentialEpochState::Enforced
    );
}
