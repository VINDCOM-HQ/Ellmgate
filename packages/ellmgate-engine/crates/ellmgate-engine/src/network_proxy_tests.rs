use std::sync::Arc;

use serde::Deserialize;
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

use super::*;
use crate::credential_fixtures::{FixtureUrl, credential_url};

const FIXTURE: &str =
    include_str!("../../../../platform-core/test/fixtures/network-proxy/managed-proxy.json");

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct UrlCase {
    name: String,
    input: FixtureUrl,
    canonical: Option<String>,
    error: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TextCase {
    name: String,
    input: String,
    canonical: Option<String>,
    error: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DocumentCase {
    name: String,
    input: Value,
    canonical: Option<Value>,
    error: Option<bool>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Fixture {
    urls: Vec<UrlCase>,
    bypass: Vec<TextCase>,
    documents: Vec<DocumentCase>,
}

fn fixture() -> Fixture {
    serde_json::from_str(FIXTURE).expect("network proxy fixture parses")
}

fn managed(value: Value) -> ManagedProxy {
    parse_managed(&value).expect("managed proxy parses")
}

fn url(raw: &str) -> url::Url {
    url::Url::parse(raw).expect("test url parses")
}

#[test]
fn proxy_urls_canonicalise_or_reject_exactly_like_platform_core() {
    for case in fixture().urls {
        let result = canonical_url(&case.input.resolve()).map_err(UrlError::code);
        match (&case.canonical, &case.error) {
            (Some(canonical), None) => {
                assert_eq!(result.as_deref(), Ok(canonical.as_str()), "{}", case.name);
                assert_eq!(
                    canonical_url(canonical).as_deref(),
                    Ok(canonical.as_str()),
                    "{} is idempotent",
                    case.name
                );
            }
            (None, Some(error)) => assert_eq!(result, Err(error.as_str()), "{}", case.name),
            _ => panic!("fixture {} must have exactly one outcome", case.name),
        }
    }
}

#[test]
fn bypass_entries_canonicalise_or_reject_exactly_like_platform_core() {
    for case in fixture().bypass {
        let result = canonical_bypass_entry(&case.input).map_err(BypassError::code);
        match (&case.canonical, &case.error) {
            (Some(canonical), None) => {
                assert_eq!(result.as_deref(), Ok(canonical.as_str()), "{}", case.name);
                assert_eq!(
                    canonical_bypass_entry(canonical).as_deref(),
                    Ok(canonical.as_str()),
                    "{} is idempotent",
                    case.name
                );
            }
            (None, Some(error)) => assert_eq!(result, Err(error.as_str()), "{}", case.name),
            _ => panic!("fixture {} must have exactly one outcome", case.name),
        }
    }
}

#[test]
fn fixtures_cover_every_rejection_reason() {
    let fixture = fixture();
    let url_codes: std::collections::BTreeSet<String> = fixture
        .urls
        .into_iter()
        .filter_map(|case| case.error)
        .collect();
    let bypass_codes: std::collections::BTreeSet<String> = fixture
        .bypass
        .into_iter()
        .filter_map(|case| case.error)
        .collect();
    let expected_urls: std::collections::BTreeSet<String> = UrlError::ALL
        .iter()
        .map(|error| error.code().to_string())
        .collect();
    let expected_bypass: std::collections::BTreeSet<String> = BypassError::ALL
        .iter()
        .map(|error| error.code().to_string())
        .collect();
    assert_eq!(url_codes, expected_urls);
    assert_eq!(bypass_codes, expected_bypass);
}

#[test]
fn managed_documents_parse_or_reject_exactly_like_platform_core() {
    for case in fixture().documents {
        let result = parse_managed(&case.input);
        match (&case.canonical, case.error) {
            (Some(canonical), None) => {
                let parsed = result.unwrap_or_else(|_| panic!("{} parses", case.name));
                assert_eq!(&parsed.to_value(), canonical, "{}", case.name);
            }
            (None, Some(true)) => assert!(result.is_err(), "{} is rejected", case.name),
            _ => panic!("fixture {} must have exactly one outcome", case.name),
        }
    }
}

#[test]
fn managed_documents_enforce_the_shared_limits() {
    let bypass: Vec<String> = (0..=LIMIT_BYPASS_ENTRIES)
        .map(|index| format!("host{index}.corp"))
        .collect();
    assert!(parse_managed(&json!({ "url": "http://proxy.corp", "bypass": bypass })).is_err());
    let username = "u".repeat(LIMIT_USERNAME + 1);
    let password = "p".repeat(LIMIT_PASSWORD + 1);
    assert!(
        parse_managed(&json!({ "url": "http://proxy.corp", "credentials": { "username": username, "password": "x" } }))
            .is_err()
    );
    assert!(
        parse_managed(&json!({ "url": "http://proxy.corp", "credentials": { "username": "u", "password": password } }))
            .is_err()
    );
}

#[test]
fn the_debug_form_never_shows_the_password() {
    let proxy = managed(json!({
        "url": "http://proxy.corp:8080",
        "credentials": { "username": "svc", "password": "hunter2-secret" }
    }));
    let shown = format!("{proxy:?}");
    assert!(!shown.contains("hunter2-secret"), "{shown}");
    assert!(shown.contains("proxy.corp"), "{shown}");
}

#[test]
fn remote_traffic_goes_through_the_managed_proxy() {
    let proxy = managed(json!({ "url": "http://proxy.corp:8080" }));
    for target in [
        "https://gateway.example.com/api/v1/chat",
        "https://console.example.com/api/v1/device/config",
        "http://203.0.113.10/",
    ] {
        let routed = route(&url(target), Some(&proxy), None).map(|via| via.to_string());
        assert_eq!(
            routed.as_deref(),
            Some("http://proxy.corp:8080/"),
            "{target}"
        );
    }
}

#[test]
fn loopback_traffic_never_goes_through_any_proxy() {
    let proxy = managed(json!({ "url": "http://proxy.corp:8080" }));
    let development = managed(json!({ "url": "http://dev-proxy.corp:3128" }));
    for target in [
        "http://127.0.0.1:4096/session",
        "http://127.10.20.30/",
        "http://localhost:4096/",
        "http://LOCALHOST/",
        "http://engine.localhost/",
        "http://[::1]:4096/",
        "http://[::ffff:127.0.0.1]/",
        "http://0.0.0.0:4096/",
        "http://[::]/",
    ] {
        assert_eq!(
            route(&url(target), Some(&proxy), Some(&development)),
            None,
            "{target}"
        );
    }
}

#[test]
fn bypass_rules_match_domains_subdomains_addresses_ranges_and_plain_hosts() {
    let proxy = managed(json!({
        "url": "http://proxy.corp:8080",
        "bypass": ["corp.example", "10.0.0.0/8", "192.0.2.7", "fd00::/8", "<local>"]
    }));
    for direct in [
        "https://corp.example/",
        "https://git.corp.example/",
        "https://a.b.corp.example:8443/",
        "http://10.200.3.4/",
        "http://192.0.2.7:8080/",
        "http://[fd12::1]/",
        "http://intranet/",
    ] {
        assert_eq!(route(&url(direct), Some(&proxy), None), None, "{direct}");
    }
    for proxied in [
        "https://notcorp.example/",
        "https://corp.example.attacker.test/",
        "http://11.0.0.1/",
        "http://192.0.2.8/",
        "http://[fe80::1]/",
        "https://gateway.example.com/",
    ] {
        assert!(
            route(&url(proxied), Some(&proxy), None).is_some(),
            "{proxied}"
        );
    }
}

#[test]
fn the_managed_proxy_wins_over_a_development_proxy() {
    let proxy = managed(json!({ "url": "http://proxy.corp:8080" }));
    let development = managed(json!({ "url": "http://dev-proxy.corp:3128" }));
    let routed = route(
        &url("https://gateway.example.com/"),
        Some(&proxy),
        Some(&development),
    );
    assert_eq!(
        routed.map(|via| via.to_string()).as_deref(),
        Some("http://proxy.corp:8080/")
    );
    let fallback = route(
        &url("https://gateway.example.com/"),
        None,
        Some(&development),
    );
    assert_eq!(
        fallback.map(|via| via.to_string()).as_deref(),
        Some("http://dev-proxy.corp:3128/")
    );
    assert_eq!(
        route(&url("https://gateway.example.com/"), None, None),
        None
    );
}

#[test]
fn credentials_travel_inside_the_proxy_url_percent_encoded() {
    let proxy = managed(json!({
        "url": "http://proxy.corp:8080",
        "credentials": { "username": "CORP\\svc", "password": "p@ss:w/rd%" }
    }));
    let routed = route(&url("https://gateway.example.com/"), Some(&proxy), None)
        .expect("remote traffic is proxied");
    assert_eq!(routed.host_str(), Some("proxy.corp"));
    assert_eq!(routed.port(), Some(8080));
    assert_eq!(routed.username(), "CORP%5Csvc");
    assert_eq!(routed.password(), Some("p%40ss%3Aw%2Frd%25"));
}

#[test]
fn development_proxies_are_read_from_the_environment_only_in_debug_builds() {
    let lookup = |name: &str| match name {
        "HTTPS_PROXY" => Some(String::from("http://dev-proxy.corp:3128")),
        "NO_PROXY" => Some(String::from("internal.corp, 10.0.0.0/8, *, bad entry")),
        _ => None,
    };
    let development = development_proxy_from(&lookup).expect("a development proxy is found");
    assert_eq!(
        route(
            &url("https://gateway.example.com/"),
            None,
            Some(&development)
        )
        .map(|via| via.to_string())
        .as_deref(),
        Some("http://dev-proxy.corp:3128/")
    );
    assert_eq!(
        route(&url("https://git.internal.corp/"), None, Some(&development)),
        None
    );
    assert_eq!(
        route(&url("http://10.1.1.1/"), None, Some(&development)),
        None
    );
    assert!(development_proxy_from(&|_: &str| None).is_none());
    assert!(development_proxy_from(&|_: &str| Some(String::from("not a url"))).is_none());
}

#[test]
fn proxy_settings_are_read_from_the_managed_config_key() {
    let config = json!({
        "networkProxy": { "url": "http://proxy.corp:8080", "bypass": ["corp.example"] },
        "dlp": { "redactToolOutputSecrets": true }
    });
    let proxy = from_config(&config).expect("managed proxy is read");
    assert_eq!(proxy.url(), "http://proxy.corp:8080");
    assert!(from_config(&json!({})).is_none());
    assert!(from_config(&json!({ "networkProxy": { "url": "ftp://proxy.corp" } })).is_none());
    assert!(from_config(&json!({ "networkProxy": null })).is_none());
}

#[test]
fn the_sandbox_network_proxy_gets_no_inherited_proxy_in_release_builds() {
    let release = upstream_env_for(None, false);
    assert_eq!(release.len(), UPSTREAM_VARIABLES.len());
    assert!(release.iter().all(|(_, value)| value.is_none()));
    assert!(upstream_env_for(None, true).is_empty());
}

async fn one_shot_server(
    reply: &'static str,
) -> (std::net::SocketAddr, tokio::task::JoinHandle<String>) {
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .expect("listener binds");
    let address = listener.local_addr().expect("listener address");
    let handle = tokio::spawn(async move {
        let Ok((mut stream, _)) = listener.accept().await else {
            return String::new();
        };
        let mut buffer = vec![0u8; 8192];
        let mut received = Vec::new();
        while !received.windows(4).any(|window| window == b"\r\n\r\n") {
            match stream.read(&mut buffer).await {
                Ok(0) | Err(_) => break,
                Ok(read) => received.extend_from_slice(&buffer[..read]),
            }
        }
        let _ = stream.write_all(reply.as_bytes()).await;
        String::from_utf8_lossy(&received).to_string()
    });
    (address, handle)
}

const OK_REPLY: &str = "HTTP/1.1 200 OK\r\ncontent-length: 2\r\nconnection: close\r\n\r\nok";

#[tokio::test]
async fn a_built_client_sends_remote_requests_to_the_proxy_with_basic_credentials() {
    let (proxy_address, proxy_seen) = one_shot_server(OK_REPLY).await;
    let proxy = Arc::new(managed(json!({
        "url": format!("http://{proxy_address}"),
        "credentials": { "username": "svc", "password": "secret" }
    })));
    let source: ProxySource = Arc::new(move || Some(proxy.clone()));
    let client = apply_with(reqwest::Client::builder(), source, Arc::new(|| None))
        .build()
        .expect("client builds");
    let response = client
        .get("http://upstream.example.invalid/check")
        .send()
        .await
        .expect("request reaches the proxy");
    assert_eq!(response.status(), 200);
    let seen = proxy_seen.await.expect("proxy task finishes");
    assert!(
        seen.starts_with("GET http://upstream.example.invalid/check HTTP/1.1"),
        "{seen}"
    );
    assert!(
        seen.to_ascii_lowercase()
            .contains("proxy-authorization: basic "),
        "{seen}"
    );
    assert!(seen.contains("c3ZjOnNlY3JldA=="), "{seen}");
}

#[tokio::test]
async fn a_built_client_reaches_loopback_directly_even_with_a_managed_proxy() {
    let (direct_address, direct_seen) = one_shot_server(OK_REPLY).await;
    let proxy = Arc::new(managed(json!({ "url": "http://192.0.2.1:9" })));
    let source: ProxySource = Arc::new(move || Some(proxy.clone()));
    let client = apply_with(
        reqwest::Client::builder().timeout(std::time::Duration::from_secs(5)),
        source,
        Arc::new(|| None),
    )
    .build()
    .expect("client builds");
    let response = client
        .get(format!("http://{direct_address}/session"))
        .send()
        .await
        .expect("loopback is reached directly");
    assert_eq!(response.status(), 200);
    let seen = direct_seen.await.expect("server task finishes");
    assert!(seen.starts_with("GET /session HTTP/1.1"), "{seen}");
}

#[tokio::test]
async fn a_built_client_picks_up_a_proxy_installed_after_it_was_built() {
    let (proxy_address, proxy_seen) = one_shot_server(OK_REPLY).await;
    let slot: Arc<std::sync::RwLock<Option<Arc<ManagedProxy>>>> =
        Arc::new(std::sync::RwLock::new(None));
    let reader = slot.clone();
    let source: ProxySource = Arc::new(move || reader.read().ok().and_then(|guard| guard.clone()));
    let client = apply_with(reqwest::Client::builder(), source, Arc::new(|| None))
        .build()
        .expect("client builds");
    if let Ok(mut guard) = slot.write() {
        *guard = Some(Arc::new(managed(
            json!({ "url": format!("http://{proxy_address}") }),
        )));
    }
    let response = client
        .get("http://late.example.invalid/")
        .send()
        .await
        .expect("request reaches the late proxy");
    assert_eq!(response.status(), 200);
    let seen = proxy_seen.await.expect("proxy task finishes");
    assert!(
        seen.starts_with("GET http://late.example.invalid/ HTTP/1.1"),
        "{seen}"
    );
}

#[test]
fn installing_and_clearing_the_process_proxy_is_visible_to_readers() {
    install(Some(managed(json!({ "url": "http://proxy.corp:8080" }))));
    assert_eq!(
        current().map(|proxy| proxy.url().to_string()).as_deref(),
        Some("http://proxy.corp:8080")
    );
    install(None);
    assert!(current().is_none());
}

#[test]
fn the_process_environment_is_read_only_through_the_debug_only_accessor() {
    for file in ["network_proxy.rs", "network_proxy/rules.rs"] {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("src")
            .join(file);
        let source = std::fs::read_to_string(&path).expect("engine source");
        assert!(!source.contains("env::var"), "{file}");
    }
}

fn env_map(env: Vec<(String, String)>) -> std::collections::BTreeMap<String, String> {
    env.into_iter().collect()
}

#[test]
fn agent_tools_get_the_proxy_without_credentials_unless_sharing_is_on() {
    let proxy = managed(json!({
        "url": "http://proxy.corp:8080",
        "bypass": ["corp.example", "10.0.0.0/8", "<local>", "fd00::1"],
        "credentials": { "username": "svc", "password": "fake-proxy-password" }
    }));
    let env = env_map(proxy_tool_env_for(Some(&proxy)));
    for name in ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"] {
        assert_eq!(
            env.get(name).map(String::as_str),
            Some("http://proxy.corp:8080"),
            "{name}"
        );
    }
    for name in ["NO_PROXY", "no_proxy"] {
        assert_eq!(
            env.get(name).map(String::as_str),
            Some("localhost,127.0.0.1,::1,corp.example,10.0.0.0/8,fd00::1"),
            "{name}"
        );
    }
    assert!(!format!("{env:?}").contains("fake-proxy-password"));

    let shared = managed(json!({
        "url": "http://proxy.corp:8080",
        "credentials": { "username": "svc", "password": "fake-proxy-password" },
        "shareCredentialsWithTools": true
    }));
    let env = env_map(proxy_tool_env_for(Some(&shared)));
    assert_eq!(
        env.get("HTTPS_PROXY").map(String::as_str),
        Some(credential_url("http", "svc", "fake-proxy-password", "proxy.corp:8080/").as_str())
    );
    assert!(proxy_tool_env_for(None).is_empty());
}

#[test]
fn the_share_flag_round_trips_and_only_appears_when_set() {
    let plain = managed(json!({ "url": "http://proxy.corp:8080" }));
    assert!(plain.to_value().get("shareCredentialsWithTools").is_none());
    let shared =
        managed(json!({ "url": "http://proxy.corp:8080", "shareCredentialsWithTools": true }));
    assert_eq!(shared.to_value()["shareCredentialsWithTools"], json!(true));
}

#[test]
fn the_machine_policy_proxy_applies_until_the_managed_config_has_one() {
    let machine = crate::enrollment::policy::parse_policy(
        br#"{"consoleUrl":"https://console.example.com","proxyUrl":"http://first-contact.corp:3128","proxyBypass":["corp.example"]}"#,
    )
    .expect("policy");
    let from_machine = choose_proxy(&json!({}), Some(&machine)).expect("machine proxy");
    assert_eq!(from_machine.url(), "http://first-contact.corp:3128");
    assert_eq!(
        route(&url("https://git.corp.example/"), Some(&from_machine), None),
        None
    );
    let managed_config = json!({ "networkProxy": { "url": "http://managed.corp:8080" } });
    let from_config = choose_proxy(&managed_config, Some(&machine)).expect("managed proxy");
    assert_eq!(from_config.url(), "http://managed.corp:8080");
    let without =
        crate::enrollment::policy::parse_policy(br#"{"consoleUrl":"https://console.example.com"}"#)
            .expect("policy");
    assert!(choose_proxy(&json!({}), Some(&without)).is_none());
    assert!(choose_proxy(&json!({}), None).is_none());
}

#[test]
fn the_sandbox_network_proxy_chains_https_proxies_and_every_bypass_form() {
    let proxy = managed(json!({
        "url": "https://proxy.corp:8443",
        "bypass": ["corp.example", "10.0.0.0/8", "<local>", "fd00::1"],
        "credentials": { "username": "svc", "password": "p@ss" }
    }));
    let env: std::collections::BTreeMap<&str, Option<String>> =
        upstream_env_for(Some(&proxy), false).into_iter().collect();
    assert_eq!(
        env.get("HTTPS_PROXY"),
        Some(&Some(String::from("https://proxy.corp:8443")))
    );
    assert!(env.values().flatten().all(|value| !value.contains("p@ss")
        && !value.contains("p%40ss")
        && !value.contains("svc")));
    assert_eq!(
        upstream_credentials(&proxy).as_deref().map(String::as_str),
        Some("svc:p@ss")
    );
    assert!(upstream_credentials(&managed(json!({ "url": "http://proxy.corp:8080" }))).is_none());
    assert_eq!(
        env.get("NO_PROXY"),
        Some(&Some(String::from(
            "corp.example,10.0.0.0/8,<local>,fd00::1"
        )))
    );
}

#[test]
fn the_persisted_form_never_contains_credentials() {
    let proxy = managed(json!({
        "url": "http://proxy.corp:8080",
        "credentials": { "username": "svc", "password": "fake-proxy-password" },
        "shareCredentialsWithTools": true,
        "proxyResolvesNames": true
    }));
    assert_eq!(
        proxy.to_persisted_value(),
        json!({
            "url": "http://proxy.corp:8080",
            "bypass": [],
            "shareCredentialsWithTools": true,
            "proxyResolvesNames": true
        })
    );
    assert!(proxy.proxy_resolves_names());
    assert!(!managed(json!({ "url": "http://proxy.corp:8080" })).proxy_resolves_names());
}

#[test]
fn proxy_credentials_live_in_the_secure_store_and_are_merged_back_for_the_same_url() {
    let delivered = settings(json!({
        "url": "http://proxy.corp:8080",
        "bypass": [],
        "credentials": { "username": "svc", "password": "fake-proxy-password" }
    }));
    persist_credentials(Some(&delivered)).expect("credentials stored");
    let from_file = from_config(&json!({ "networkProxy": {
        "url": "http://proxy.corp:8080",
        "proxyResolvesNames": true
    } }))
    .expect("persisted proxy");
    let merged = with_stored_credentials(from_file);
    assert!(merged.proxy_resolves_names());
    let via = route(&url("https://gateway.example.com/"), Some(&merged), None).expect("proxied");
    assert_eq!(via.username(), "svc");
    assert_eq!(via.password(), Some("fake-proxy-password"));

    let elsewhere = from_config(&json!({ "networkProxy": { "url": "http://other.corp:3128" } }))
        .expect("other proxy");
    let unmerged = with_stored_credentials(elsewhere);
    let via = route(&url("https://gateway.example.com/"), Some(&unmerged), None).expect("proxied");
    assert_eq!(via.username(), "");

    persist_credentials(Some(&settings(
        json!({ "url": "http://proxy.corp:8080", "bypass": [] }),
    )))
    .expect("credentials cleared");
    let cleared = with_stored_credentials(
        from_config(&json!({ "networkProxy": { "url": "http://proxy.corp:8080" } }))
            .expect("proxy"),
    );
    let via = route(&url("https://gateway.example.com/"), Some(&cleared), None).expect("proxied");
    assert_eq!(via.username(), "");
    persist_credentials(None).expect("nothing to store");
}

fn settings(value: Value) -> ellmgate_engine_config::NetworkProxySettings {
    serde_json::from_value(value).expect("typed proxy settings")
}

#[test]
fn typed_settings_that_fail_validation_are_ignored() {
    assert!(
        from_settings(&settings(
            json!({ "url": "ftp://proxy.corp", "bypass": [] })
        ))
        .is_none()
    );
    let proxy = from_settings(&settings(json!({
        "url": "HTTP://Proxy.Corp:8080/",
        "bypass": ["*.corp.example"]
    })))
    .expect("valid proxy");
    assert_eq!(proxy.url(), "http://proxy.corp:8080");
}

#[tokio::test]
async fn a_snapshot_client_uses_exactly_the_planned_route() {
    let (proxy_address, proxy_seen) = one_shot_server(OK_REPLY).await;
    let planned = Arc::new(managed(json!({ "url": format!("http://{proxy_address}") })));
    let proxied = apply_snapshot(reqwest::Client::builder(), Some(planned))
        .expect("snapshot builder")
        .build()
        .expect("client builds");
    let response = proxied
        .get("http://planned.example.invalid/")
        .send()
        .await
        .expect("request reaches the planned proxy");
    assert_eq!(response.status(), 200);
    let seen = proxy_seen.await.expect("proxy task finishes");
    assert!(
        seen.starts_with("GET http://planned.example.invalid/ HTTP/1.1"),
        "{seen}"
    );

    let (direct_address, direct_seen) = one_shot_server(OK_REPLY).await;
    let pinned = apply_snapshot(
        reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(5))
            .resolve("pinned.example.invalid", direct_address),
        None,
    )
    .expect("snapshot builder")
    .build()
    .expect("client builds");
    let response = pinned
        .get(format!(
            "http://pinned.example.invalid:{}/direct",
            direct_address.port()
        ))
        .send()
        .await
        .expect("a pinned hop connects to the checked address");
    assert_eq!(response.status(), 200);
    assert!(
        direct_seen
            .await
            .expect("server")
            .starts_with("GET /direct HTTP/1.1")
    );
}

#[test]
fn the_machine_policy_must_match_a_known_console_and_is_unscoped_only_before_one_exists() {
    use crate::enrollment::console::AdminConsole;
    use crate::enrollment::policy::{classify_policy, parse_policy};
    let policy = parse_policy(
        br#"{"consoleUrl":"https://console.example.com","proxyUrl":"http://first-contact.corp:3128"}"#,
    )
    .expect("policy");
    let ours = AdminConsole::parse("https://console.example.com").expect("console");
    let theirs = AdminConsole::parse("https://other.example.com").expect("console");
    let scoped = |console: &AdminConsole| classify_policy(Ok(Some(policy.clone())), console);
    let unscoped = || Some(policy.clone());
    assert_eq!(
        select_machine_policy(Some(&ours), &scoped, &unscoped),
        Some(policy.clone())
    );
    assert_eq!(
        select_machine_policy(Some(&theirs), &scoped, &unscoped),
        None
    );
    assert_eq!(
        select_machine_policy(None, &scoped, &unscoped),
        Some(policy.clone())
    );
}

#[test]
fn every_engine_client_names_itself_with_one_user_agent() {
    assert_eq!(
        super::user_agent(),
        format!("Ellmgate-Engine/{}", ellmgate_product_version::current())
    );
}
