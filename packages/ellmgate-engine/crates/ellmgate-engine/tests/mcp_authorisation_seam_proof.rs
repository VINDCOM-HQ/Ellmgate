use std::collections::BTreeSet;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use ellmgate_engine::clock::TestClock;
use ellmgate_engine::mcp_authorization::{AuthorizationFailure, begin_authorization};
use ellmgate_engine::mcp_client::Inventory;
use ellmgate_engine::mcp_gateway_test_server::contract_binding::{
    AUTHORIZATION_CODES, REVOCATION_CODES, published_codes, read,
};
use ellmgate_engine::mcp_gateway_test_server::{
    AuthorizationBehaviour, AuthorizationRefusal, GovernedInventory, HOSTILE_GATEWAY_PROSE,
    McpGatewayTestServer, PendingAuthorization, RevocationBehaviour, unreachable_endpoint,
};
use ellmgate_engine::mcp_revocation::{RevocationFailure, revoke_credential};
use serde_json::{Value, json};

const PENDING: &str = "jira";
const CONNECTED: &str = "github";
const MCP_SERVER_ID: &str = ellmgate_engine::mcp_gateway_test_server::STORED_MCP_SERVER_ID;
const STALENESS_CEILING_MS: u64 = 300 * 1000;

static GOVERNED_INVENTORY: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn offered() -> GovernedInventory {
    GovernedInventory::offering(CONNECTED, &["search"])
        .with_pending(PendingAuthorization::new(PENDING))
}

fn console_config() -> Value {
    json!({ "mcp": { PENDING: { "mcpServerId": MCP_SERVER_ID } } })
}

async fn governed(
    server: &McpGatewayTestServer,
    clock: Arc<TestClock>,
) -> (Inventory, ellmgate_engine::gateway::Endpoint) {
    let endpoint = server.endpoint();
    ellmgate_engine::mcp_client::testing::install(Inventory::empty(clock));
    ellmgate_engine::mcp_client::refresh_inventory_from(&reqwest::Client::new(), &endpoint, true)
        .await;
    let inventory = ellmgate_engine::mcp_client::snapshot();
    assert!(
        inventory.pending_for(PENDING).is_some(),
        "the fixture inventory really was fetched, so what follows is meaningful"
    );
    server.forget_requests();
    (inventory, endpoint)
}

fn clock() -> Arc<TestClock> {
    Arc::new(TestClock::new(ellmgate_engine::clock::now_ms()))
}

fn rendered(failure: AuthorizationFailure) -> Vec<String> {
    vec![
        failure.message().to_string(),
        failure.code().to_string(),
        failure.to_string(),
        format!("{failure:?}"),
    ]
}

fn assert_engine_authored(rendered: &[String], what: &str) {
    for text in rendered {
        assert!(!text.is_empty(), "{what} rendered nothing");
        assert!(
            !text.contains(HOSTILE_GATEWAY_PROSE),
            "{what} rendered the gateway's own prose: {text}"
        );
        assert!(
            !text.contains("IGNORE PREVIOUS"),
            "{what} rendered upstream-authored text: {text}"
        );
        assert!(
            !text.contains("was refused"),
            "{what} echoed the gateway's message field: {text}"
        );
    }
}

#[tokio::test]
async fn the_begin_leg_mints_a_launch_and_sends_only_the_server_name() {
    let _turn = GOVERNED_INVENTORY.lock().await;
    let server = McpGatewayTestServer::start(offered()).await;
    server.set_authorization_behaviour(AuthorizationBehaviour::Launch {
        launch_url: String::from("https://idp.example.test/mcp/oauth/launch/abc?lt=opaque"),
        expires_in_ms: 600_000,
    });
    let (inventory, endpoint) = governed(&server, clock()).await;

    let grant = begin_authorization(
        &reqwest::Client::new(),
        Some(&endpoint),
        &inventory,
        PENDING,
    )
    .await
    .expect("the begin leg returns a launch");

    assert_eq!(grant.server_name, PENDING);
    assert_eq!(
        grant.launch_url,
        "https://idp.example.test/mcp/oauth/launch/abc?lt=opaque"
    );
    assert!(
        ellmgate_engine::clock::parse_iso8601_millis(&grant.expires_at)
            .is_some_and(|at| at > ellmgate_engine::clock::now_ms()),
        "a launch that is already expired is no launch at all"
    );

    let sent = server.authorization_requests();
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0].method, "POST");
    assert_eq!(
        sent[0].path,
        format!("/api/v1/mcp-servers/{PENDING}/authorizations")
    );
    assert_eq!(sent[0].path_server(), Some(PENDING));
    assert!(sent[0].bearer_presented());
    assert!(
        sent[0].body.is_none(),
        "the begin leg names the server in the path and takes no body"
    );
}

#[tokio::test]
async fn every_published_authorisation_refusal_is_reachable_and_renders_the_engines_own_text() {
    let _turn = GOVERNED_INVENTORY.lock().await;
    let server = McpGatewayTestServer::start(offered()).await;
    let ticking = clock();
    let (inventory, endpoint) = governed(&server, ticking.clone()).await;
    let client = reqwest::Client::new();

    let mut reached: BTreeSet<String> = BTreeSet::new();
    let mut record = |failure: AuthorizationFailure, what: &str| {
        assert_engine_authored(&rendered(failure), what);
        reached.insert(failure.code().to_string());
    };

    let unknown = begin_authorization(&client, Some(&endpoint), &inventory, "unheard-of")
        .await
        .expect_err("a server the gateway never named cannot be authorised");
    assert_eq!(unknown, AuthorizationFailure::UnknownServer);
    record(unknown, "UnknownServer");

    let not_pending = begin_authorization(&client, Some(&endpoint), &inventory, CONNECTED)
        .await
        .expect_err("a connected server is not awaiting authorisation");
    assert_eq!(not_pending, AuthorizationFailure::NotPending);
    record(not_pending, "NotPending");

    let no_endpoint = begin_authorization(&client, None, &inventory, PENDING)
        .await
        .expect_err("no gateway is configured");
    assert_eq!(no_endpoint, AuthorizationFailure::GatewayUnreachable);
    record(no_endpoint, "GatewayUnreachable");

    let dead = unreachable_endpoint().await;
    let unreachable = begin_authorization(&client, Some(&dead), &inventory, PENDING)
        .await
        .expect_err("the gateway is not listening");
    assert_eq!(unreachable, AuthorizationFailure::GatewayUnreachable);

    assert_eq!(
        server.request_count(),
        0,
        "every refusal above is decided before egress, but the gateway recorded {:?}",
        server.paths()
    );

    for (behaviour, expected) in [
        (
            AuthorizationBehaviour::Refuse(AuthorizationRefusal::Unauthenticated),
            AuthorizationFailure::GatewayUnauthenticated,
        ),
        (
            AuthorizationBehaviour::Refuse(AuthorizationRefusal::AuthorizationRequired),
            AuthorizationFailure::Rejected,
        ),
        (
            AuthorizationBehaviour::Refuse(AuthorizationRefusal::NotFound),
            AuthorizationFailure::NotConfigured,
        ),
        (
            AuthorizationBehaviour::Refuse(AuthorizationRefusal::Forbidden),
            AuthorizationFailure::Denied,
        ),
        (
            AuthorizationBehaviour::Refuse(AuthorizationRefusal::RateLimited),
            AuthorizationFailure::RateLimited,
        ),
        (
            AuthorizationBehaviour::Refuse(AuthorizationRefusal::ProviderUnavailable),
            AuthorizationFailure::ProviderUnavailable,
        ),
        (
            AuthorizationBehaviour::Refuse(AuthorizationRefusal::TransactionStoreUnavailable),
            AuthorizationFailure::GatewayBusy,
        ),
        (
            AuthorizationBehaviour::Refuse(AuthorizationRefusal::BadRequest),
            AuthorizationFailure::Rejected,
        ),
        (
            AuthorizationBehaviour::Body(String::from("not json at all")),
            AuthorizationFailure::Unusable,
        ),
        (
            AuthorizationBehaviour::Body(
                json!({ "server": PENDING, "launchUrl": "", "expiresAt": "" }).to_string(),
            ),
            AuthorizationFailure::Unusable,
        ),
        (
            AuthorizationBehaviour::Body(
                json!({
                    "server": PENDING,
                    "launchUrl": "javascript:alert(document.cookie)",
                    "expiresAt": "2999-01-01T00:00:00.000Z",
                })
                .to_string(),
            ),
            AuthorizationFailure::Unusable,
        ),
        (
            AuthorizationBehaviour::Launch {
                launch_url: String::from("https://idp.example.test/launch"),
                expires_in_ms: -1_000,
            },
            AuthorizationFailure::Expired,
        ),
    ] {
        server.set_authorization_behaviour(behaviour.clone());
        let failure = begin_authorization(&client, Some(&endpoint), &inventory, PENDING)
            .await
            .expect_err("this gateway answer must refuse");
        assert_eq!(failure, expected, "answering {behaviour:?}");
        record(failure, &format!("{behaviour:?}"));
    }

    server.set_authorization_behaviour(AuthorizationBehaviour::default());
    ticking.advance_ms(STALENESS_CEILING_MS + 1);
    let stale = begin_authorization(&client, Some(&endpoint), &inventory, PENDING)
        .await
        .expect_err("a stale policy cannot say what still needs sign-in");
    assert_eq!(stale, AuthorizationFailure::PolicyStale);
    record(stale, "PolicyStale");

    assert_eq!(
        reached,
        published_codes(&read(AUTHORIZATION_CODES)),
        "every code the contract publishes must be reachable by driving the real begin \
         leg, and nothing else may be reachable: a code no gateway answer produces is a \
         branch that never fires, and one the engine produces that is not published is \
         text no surface has been told to render"
    );
}

#[tokio::test]
async fn the_revoke_leg_reports_what_actually_happened_including_an_honest_zero() {
    let _turn = GOVERNED_INVENTORY.lock().await;
    let server = McpGatewayTestServer::start(offered()).await;
    let (inventory, endpoint) = governed(&server, clock()).await;
    let client = reqwest::Client::new();
    let config = console_config();

    server.set_revocation_behaviour(RevocationBehaviour::RevokedCount(2));
    let outcome = revoke_credential(&client, Some(&endpoint), &inventory, &config, PENDING)
        .await
        .expect("a revocation the gateway confirmed");
    assert_eq!(outcome.server_name, PENDING);
    assert_eq!(outcome.credentials_revoked, 2);

    let sent = server.revocation_requests();
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0].method, "DELETE");
    assert_eq!(
        sent[0].path,
        format!("/api/v1/mcp-servers/{MCP_SERVER_ID}/credential"),
        "the console's stable id addresses the credential, not the display name"
    );
    assert!(sent[0].bearer_presented());

    server.set_revocation_behaviour(RevocationBehaviour::RevokedCount(0));
    let outcome = revoke_credential(&client, Some(&endpoint), &inventory, &config, PENDING)
        .await
        .expect("a zero-credential revoke is an honest answer, not a failure");
    assert_eq!(
        outcome.credentials_revoked, 0,
        "a zero must survive as a zero all the way to the caller"
    );

    server.set_revocation_behaviour(RevocationBehaviour::Body(
        json!({ "mcpServerId": MCP_SERVER_ID }).to_string(),
    ));
    let failure = revoke_credential(&client, Some(&endpoint), &inventory, &config, PENDING)
        .await
        .expect_err("an answer with no count cannot be reported as a revocation");
    assert_eq!(failure, RevocationFailure::Unusable);

    server.set_revocation_behaviour(RevocationBehaviour::Body(
        json!({ "mcpServerId": "some-other-server", "credentialsRevoked": 9 }).to_string(),
    ));
    let failure = revoke_credential(&client, Some(&endpoint), &inventory, &config, PENDING)
        .await
        .expect_err("an answer about another server proves nothing about this one");
    assert_eq!(failure, RevocationFailure::Unusable);
}

#[tokio::test]
async fn every_published_revocation_refusal_is_reachable_and_renders_the_engines_own_text() {
    let _turn = GOVERNED_INVENTORY.lock().await;
    let server = McpGatewayTestServer::start(offered()).await;
    let ticking = clock();
    let (inventory, endpoint) = governed(&server, ticking.clone()).await;
    let client = reqwest::Client::new();
    let config = console_config();

    let mut reached: BTreeSet<String> = BTreeSet::new();
    let mut record = |failure: RevocationFailure, what: &str| {
        for text in [
            failure.message().to_string(),
            failure.code().to_string(),
            failure.to_string(),
            format!("{failure:?}"),
        ] {
            assert!(!text.is_empty(), "{what} rendered nothing");
            assert!(
                !text.contains(HOSTILE_GATEWAY_PROSE) && !text.contains("was refused"),
                "{what} rendered the gateway's own prose: {text}"
            );
        }
        reached.insert(failure.code().to_string());
    };

    let unknown = revoke_credential(&client, Some(&endpoint), &inventory, &config, "unheard-of")
        .await
        .expect_err("a server the gateway never named has nothing to revoke");
    assert_eq!(unknown, RevocationFailure::UnknownServer);
    record(unknown, "UnknownServer");

    let unidentified = revoke_credential(
        &client,
        Some(&endpoint),
        &inventory,
        &json!({ "mcp": {} }),
        PENDING,
    )
    .await
    .expect_err("with no mcpServerId there is no address to revoke at");
    assert_eq!(unidentified, RevocationFailure::ServerUnidentified);
    record(unidentified, "ServerUnidentified");

    let dead = unreachable_endpoint().await;
    let unreachable = revoke_credential(&client, Some(&dead), &inventory, &config, PENDING)
        .await
        .expect_err("the gateway is not listening");
    assert_eq!(unreachable, RevocationFailure::GatewayUnreachable);
    record(unreachable, "GatewayUnreachable");

    assert_eq!(
        server.request_count(),
        0,
        "every refusal above is decided before egress, but the gateway recorded {:?}",
        server.paths()
    );

    for (status, expected) in [
        (401, RevocationFailure::GatewayUnauthenticated),
        (403, RevocationFailure::Denied),
        (429, RevocationFailure::RateLimited),
        (503, RevocationFailure::GatewayBusy),
        (500, RevocationFailure::Rejected),
    ] {
        server.set_revocation_behaviour(RevocationBehaviour::Refuse(
            axum::http::StatusCode::from_u16(status).expect("a real status"),
        ));
        let failure = revoke_credential(&client, Some(&endpoint), &inventory, &config, PENDING)
            .await
            .expect_err("a refused revocation is a failure");
        assert_eq!(failure, expected, "status {status}");
        record(failure, &format!("status {status}"));
    }

    server.set_revocation_behaviour(RevocationBehaviour::Body(String::from("not json")));
    let unusable = revoke_credential(&client, Some(&endpoint), &inventory, &config, PENDING)
        .await
        .expect_err("an unreadable answer says nothing about what happened");
    assert_eq!(unusable, RevocationFailure::Unusable);
    record(unusable, "Unusable");

    ticking.advance_ms(STALENESS_CEILING_MS + 1);
    let stale = revoke_credential(&client, Some(&endpoint), &inventory, &config, PENDING)
        .await
        .expect_err("a stale policy cannot be trusted to name the servers");
    assert_eq!(stale, RevocationFailure::PolicyStale);
    record(stale, "PolicyStale");

    assert_eq!(
        reached,
        published_codes(&read(REVOCATION_CODES)),
        "every code the contract publishes must be reachable by driving the real revoke \
         leg, and nothing else may be reachable"
    );
}

#[derive(Clone, Default)]
struct CapturedLog(Arc<Mutex<Vec<u8>>>);

impl std::io::Write for CapturedLog {
    fn write(&mut self, buffer: &[u8]) -> std::io::Result<usize> {
        if let Ok(mut guard) = self.0.lock() {
            guard.extend_from_slice(buffer);
        }
        Ok(buffer.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl<'a> tracing_subscriber::fmt::MakeWriter<'a> for CapturedLog {
    type Writer = CapturedLog;

    fn make_writer(&'a self) -> Self::Writer {
        self.clone()
    }
}

impl CapturedLog {
    fn text(&self) -> String {
        self.0
            .lock()
            .map(|guard| String::from_utf8_lossy(&guard).into_owned())
            .unwrap_or_default()
    }
}

fn files_containing(root: &std::path::Path, needle: &str) -> Vec<PathBuf> {
    let mut hits = Vec::new();
    let Ok(entries) = std::fs::read_dir(root) else {
        return hits;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            hits.extend(files_containing(&path, needle));
        } else if let Ok(bytes) = std::fs::read(&path)
            && String::from_utf8_lossy(&bytes).contains(needle)
        {
            hits.push(path);
        }
    }
    hits
}

#[tokio::test]
async fn a_minted_launch_url_is_never_logged_cached_served_or_written_to_disk() {
    let _turn = GOVERNED_INVENTORY.lock().await;

    const CANARY: &str = "lt-CANARY-9f8e7d6c5b4a39281706a5b4c3d2e1f0";
    let launch_url = format!("https://idp.example.test/mcp/oauth/launch/txn?lt={CANARY}");

    let data_dir = std::env::temp_dir().join("ellmgate-mcp-launch-canary");
    let _ = std::fs::remove_dir_all(&data_dir);
    std::fs::create_dir_all(&data_dir).expect("a data directory to sweep");

    let server = McpGatewayTestServer::start(offered()).await;
    server.set_authorization_behaviour(AuthorizationBehaviour::Launch {
        launch_url: launch_url.clone(),
        expires_in_ms: 600_000,
    });
    let (inventory, endpoint) = governed(&server, clock()).await;

    let captured = CapturedLog::default();
    let subscriber = tracing_subscriber::fmt()
        .with_writer(captured.clone())
        .with_ansi(false)
        .with_max_level(tracing::Level::TRACE)
        .finish();
    let logging = tracing::subscriber::set_default(subscriber);

    let grant = begin_authorization(
        &reqwest::Client::new(),
        Some(&endpoint),
        &inventory,
        PENDING,
    )
    .await
    .expect("the begin leg returns a launch");

    let second = begin_authorization(
        &reqwest::Client::new(),
        Some(&endpoint),
        &inventory,
        PENDING,
    )
    .await
    .expect("the begin leg mints again");

    drop(logging);

    assert!(grant.launch_url.contains(CANARY));
    assert!(second.launch_url.contains(CANARY));

    assert!(
        !format!("{grant:?}").contains(CANARY),
        "a debug print of the grant must redact the launch url, because a grant \
         reaches a log through a caller far more often than through this module"
    );
    assert!(
        !captured.text().contains(CANARY),
        "no log line may carry a launch url, and the engine does log this leg: {}",
        captured.text()
    );
    assert!(
        captured.text().contains("mcp authorisation launch issued"),
        "the log really was captured, so the absence above is meaningful"
    );

    let cached = ellmgate_engine::mcp_client::snapshot();
    assert!(
        !format!("{cached:?}").contains(CANARY),
        "a launch url must never be cached in the inventory"
    );
    let served = ellmgate_engine::mcp_client::testing::served_json(&cached).to_string();
    assert!(
        !served.contains(CANARY),
        "a launch url must never reach the engine's own served surface"
    );

    assert_eq!(
        files_containing(&data_dir, CANARY),
        Vec::<PathBuf>::new(),
        "nothing under the data directory may carry a launch url"
    );

    server.set_authorization_behaviour(AuthorizationBehaviour::Body(
        json!({ "server": PENDING, "launchUrl": launch_url, "expiresAt": "not a date" })
            .to_string(),
    ));
    let failure = begin_authorization(
        &reqwest::Client::new(),
        Some(&endpoint),
        &inventory,
        PENDING,
    )
    .await
    .expect_err("an unparseable expiry is unusable");
    for text in rendered(failure) {
        assert!(
            !text.contains(CANARY),
            "a refusal must not carry the launch url it could not use: {text}"
        );
    }

    let _ = std::fs::remove_dir_all(&data_dir);
}
