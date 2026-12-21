use std::collections::HashMap;

use super::test_support::{
    ScratchFile, TestCa, TestProxy, TlsUpstream, UPSTREAM_HOST, upstream_route,
};
use super::*;
use crate::test_support::credentials::credential_url;

fn settings(proxy: Option<&str>, no_proxy: Option<&str>) -> OutboundSettings {
    OutboundSettings {
        proxy: proxy.map(String::from),
        no_proxy: no_proxy.map(String::from),
        extra_ca_file: None,
        proxy_resolves_names: None,
    }
}

fn network(proxy: Option<&str>, no_proxy: Option<&str>) -> OutboundNetwork {
    OutboundNetwork::from_settings(&settings(proxy, no_proxy)).expect("valid outbound settings")
}

fn url(raw: &str) -> reqwest::Url {
    reqwest::Url::parse(raw).expect("url")
}

fn network_with_ca(
    proxy: Option<&str>,
    no_proxy: Option<&str>,
    ca: &ScratchFile,
) -> OutboundNetwork {
    OutboundNetwork::from_settings(&OutboundSettings {
        proxy: proxy.map(String::from),
        no_proxy: no_proxy.map(String::from),
        extra_ca_file: Some(ca.path_str()),
        proxy_resolves_names: None,
    })
    .expect("valid outbound settings")
}

#[test]
fn accepts_http_and_https_proxy_urls_with_and_without_credentials() {
    let credentialled = credential_url("http", "svc-gateway", "p%40ss", "proxy.bank.internal:8080");
    for raw in [
        "http://proxy.bank.internal:3128",
        "https://proxy.bank.internal:8443/",
        credentialled.as_str(),
    ] {
        assert!(network(Some(raw), None).is_proxied(), "{raw}");
    }
}

#[test]
fn refuses_proxy_urls_that_are_not_a_plain_http_or_https_proxy_address() {
    let refused = |raw: &str| OutboundNetwork::from_settings(&settings(Some(raw), None)).err();
    assert_eq!(
        refused("socks5://proxy:1080"),
        Some(OutboundError::ProxyScheme(String::from("socks5")))
    );
    assert_eq!(
        refused("http://proxy:3128/path"),
        Some(OutboundError::ProxyUrlExtra)
    );
    assert_eq!(
        refused("http://proxy:3128/?x=1"),
        Some(OutboundError::ProxyUrlExtra)
    );
    assert_eq!(
        refused("proxy:3128"),
        Some(OutboundError::ProxyScheme(String::from("proxy")))
    );
    assert_eq!(refused("not a url"), Some(OutboundError::ProxyUrlInvalid));
}

#[test]
fn a_bypass_list_without_a_proxy_is_a_configuration_error() {
    assert_eq!(
        OutboundNetwork::from_settings(&settings(None, Some("console.internal"))).err(),
        Some(OutboundError::BypassWithoutProxy)
    );
}

#[test]
fn refuses_bypass_entries_that_are_not_hosts_domains_ips_or_cidrs() {
    for entry in [
        "console.internal:443",
        "https://console.internal",
        "bad!host",
        "a/b",
        "-x.example",
    ] {
        assert_eq!(
            OutboundNetwork::from_settings(&settings(Some("http://proxy:3128"), Some(entry))).err(),
            Some(OutboundError::BypassEntry(entry.to_string())),
            "{entry}"
        );
    }
}

#[test]
fn loopback_is_never_proxied() {
    let network = network(Some("http://proxy:3128"), None);
    for raw in [
        "http://localhost:4096/x",
        "http://api.localhost/x",
        "http://127.0.0.1:8080/x",
        "http://127.9.9.9/x",
        "http://[::1]:8080/x",
    ] {
        assert_eq!(network.route(&url(raw)), Route::Direct, "{raw}");
    }
}

#[test]
fn bypass_rules_match_domains_subdomains_ips_and_cidrs() {
    let network = network(
        Some("http://proxy:3128"),
        Some("console.bank.internal, .corp.example, *.svc.cluster.local 10.0.0.0/8,192.168.1.7"),
    );
    for raw in [
        "https://console.bank.internal/api",
        "https://admin.console.bank.internal/api",
        "https://corp.example/x",
        "https://wiki.corp.example/x",
        "https://searxng.web.svc.cluster.local/search",
        "http://10.20.30.40:8080/x",
        "http://192.168.1.7/x",
        "https://CONSOLE.BANK.INTERNAL./api",
    ] {
        assert_eq!(network.route(&url(raw)), Route::Direct, "{raw}");
    }
    for raw in [
        "https://api.openai.com/v1",
        "https://notcorp.example/x",
        "http://192.168.1.8/x",
        "https://console.bank.internal.attacker.example/",
    ] {
        assert_eq!(network.route(&url(raw)), Route::Proxy, "{raw}");
    }
}

#[test]
fn the_internal_console_is_proxied_unless_the_bypass_list_names_it() {
    let console = url("https://console.bank.internal/internal/v1/gateway/logs");
    assert_eq!(
        network(Some("http://proxy:3128"), None).route(&console),
        Route::Proxy
    );
    assert_eq!(
        network(Some("http://proxy:3128"), Some("console.bank.internal")).route(&console),
        Route::Direct
    );
}

#[test]
fn without_a_proxy_everything_is_direct() {
    let network = network(None, None);
    assert!(!network.is_proxied());
    assert_eq!(
        network.route(&url("https://api.openai.com/")),
        Route::Direct
    );
}

#[test]
fn settings_lookup_trims_and_ignores_blank_values() {
    let settings = OutboundSettings::from_lookup(|name| match name {
        PROXY_ENV => Some(String::from("  http://proxy:3128  ")),
        NO_PROXY_ENV => Some(String::from("   ")),
        _ => None,
    })
    .expect("settings");
    assert_eq!(settings.proxy.as_deref(), Some("http://proxy:3128"));
    assert_eq!(settings.no_proxy, None);
    assert_eq!(settings.extra_ca_file, None);
}

#[test]
fn debug_and_errors_never_reveal_proxy_credentials() {
    let network = network(
        Some(
            credential_url(
                "http",
                "svc-user",
                "s3cr3t-pass",
                "proxy.bank.internal:8080",
            )
            .as_str(),
        ),
        None,
    );
    let rendered = format!("{network:?}");
    assert!(!rendered.contains("s3cr3t-pass"), "{rendered}");
    assert!(!rendered.contains("svc-user"), "{rendered}");
    assert!(rendered.contains("proxy.bank.internal:8080"), "{rendered}");
    assert_eq!(
        network.proxy_address().as_deref(),
        Some("http://proxy.bank.internal:8080")
    );
    let error = OutboundNetwork::from_settings(&settings(
        Some(credential_url("http", "svc-user", "s3cr3t-pass", "proxy:8080/path").as_str()),
        None,
    ))
    .err()
    .map(|error| error.to_string())
    .unwrap_or_default();
    assert!(!error.contains("s3cr3t-pass"), "{error}");
}

#[test]
fn ambient_proxy_variables_are_reported_so_operators_can_move_them() {
    let found = ambient_proxy_settings(|name| match name {
        "HTTPS_PROXY" => Some(String::from("http://proxy:3128")),
        "http_proxy" => Some(String::from(" ")),
        _ => None,
    });
    assert_eq!(found, vec!["HTTPS_PROXY"]);
}

fn ca_error(contents: &[u8]) -> Option<OutboundError> {
    let file = ScratchFile::with_contents("bundle.pem", contents);
    OutboundNetwork::from_settings(&OutboundSettings {
        extra_ca_file: Some(file.path_str()),
        ..OutboundSettings::default()
    })
    .err()
}

#[test]
fn an_invalid_extra_ca_file_fails_startup_with_a_clear_error() {
    let missing = OutboundNetwork::from_settings(&OutboundSettings {
        extra_ca_file: Some(String::from("Z:/definitely/missing/ca.pem")),
        ..OutboundSettings::default()
    })
    .err();
    assert!(matches!(missing, Some(OutboundError::CaUnreadable { .. })));
    assert!(matches!(ca_error(b""), Some(OutboundError::CaEmpty { .. })));
    assert!(matches!(
        ca_error(b"just some text\n"),
        Some(OutboundError::CaEmpty { .. })
    ));
    assert!(matches!(
        ca_error(b"-----BEGIN CERTIFICATE-----\n!!!!\n-----END CERTIFICATE-----\n"),
        Some(OutboundError::CaNotPem { .. })
    ));
    assert!(matches!(
        ca_error(b"-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n"),
        Some(OutboundError::CaCertificateInvalid { position: 1, .. })
    ));
    assert!(matches!(
        ca_error(b"-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n"),
        Some(OutboundError::CaPrivateKey { .. })
    ));
    assert!(matches!(
        ca_error(b"-----BEGIN X509 CRL-----\nAAAA\n-----END X509 CRL-----\n"),
        Some(OutboundError::CaUnsupportedBlock { position: 1, .. })
    ));
    let message = ca_error(b"")
        .map(|error| error.to_string())
        .unwrap_or_default();
    assert!(message.starts_with(EXTRA_CA_FILE_ENV), "{message}");
}

#[test]
fn a_bundle_with_one_bad_certificate_is_refused_whole() {
    let good = TestCa::new("Bank Inspection Root");
    let bundle = format!(
        "{}-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n",
        good.pem
    );
    assert!(matches!(
        ca_error(bundle.as_bytes()),
        Some(OutboundError::CaCertificateInvalid { position: 2, .. })
    ));
}

#[test]
fn a_valid_bundle_loads_every_certificate() {
    let first = TestCa::new("Bank Inspection Root");
    let second = TestCa::new("Bank Issuing Root");
    let file = ScratchFile::with_contents(
        "bundle.pem",
        format!("# corporate roots\n{}\n{}", first.pem, second.pem).as_bytes(),
    );
    let network = network_with_ca(None, None, &file);
    assert_eq!(network.extra_ca_count(), 2);
    assert_eq!(network.expired_extra_ca_count(), 0);
}

async fn get(client: reqwest::Client, target: &str) -> Result<String, reqwest::Error> {
    client
        .get(target)
        .send()
        .await?
        .error_for_status()?
        .text()
        .await
}

#[tokio::test]
async fn proxied_https_tunnels_with_connect_and_trusts_the_extra_ca() {
    let ca = TestCa::new("Bank Inspection Root");
    let upstream = TlsUpstream::start(&ca, UPSTREAM_HOST).await;
    let proxy = TestProxy::start(upstream_route(&upstream)).await;
    let bundle = ScratchFile::with_contents("bundle.pem", ca.pem.as_bytes());
    let network = network_with_ca(Some(&proxy.url()), None, &bundle);

    let body = get(
        network.client_builder().build().expect("client"),
        &upstream.url("/v1/models"),
    )
    .await
    .expect("request through proxy");

    assert_eq!(body, "ok");
    let seen = proxy.requests();
    assert_eq!(seen.len(), 1);
    assert_eq!(seen[0].method, "CONNECT");
    assert_eq!(seen[0].target, format!("{UPSTREAM_HOST}:{}", upstream.port));
    assert_eq!(
        upstream.request_lines(),
        vec![String::from("GET /v1/models HTTP/1.1")]
    );
}

#[tokio::test]
async fn certificate_verification_is_never_disabled_without_the_extra_ca() {
    let ca = TestCa::new("Bank Inspection Root");
    let upstream = TlsUpstream::start(&ca, UPSTREAM_HOST).await;
    let proxy = TestProxy::start(upstream_route(&upstream)).await;
    let network = network(Some(&proxy.url()), None);

    let outcome = get(
        network.client_builder().build().expect("client"),
        &upstream.url("/v1/models"),
    )
    .await;

    assert!(outcome.is_err());
    assert!(upstream.request_lines().is_empty());
}

#[tokio::test]
async fn a_different_extra_ca_does_not_make_an_untrusted_upstream_trusted() {
    let real = TestCa::new("Bank Inspection Root");
    let other = TestCa::new("Some Other Root");
    let upstream = TlsUpstream::start(&real, UPSTREAM_HOST).await;
    let proxy = TestProxy::start(upstream_route(&upstream)).await;
    let bundle = ScratchFile::with_contents("bundle.pem", other.pem.as_bytes());
    let network = network_with_ca(Some(&proxy.url()), None, &bundle);

    let outcome = get(
        network.client_builder().build().expect("client"),
        &upstream.url("/"),
    )
    .await;

    assert!(outcome.is_err());
    assert!(upstream.request_lines().is_empty());
}

#[tokio::test]
async fn proxy_credentials_from_the_url_are_sent_as_basic_proxy_authorization() {
    let ca = TestCa::new("Bank Inspection Root");
    let upstream = TlsUpstream::start(&ca, UPSTREAM_HOST).await;
    let expected = format!(
        "Basic {}",
        base64::Engine::encode(&base64::engine::general_purpose::STANDARD, "svc:p@ss")
    );
    let proxy = TestProxy::start_with_auth(upstream_route(&upstream), Some(expected.clone())).await;
    let bundle = ScratchFile::with_contents("bundle.pem", ca.pem.as_bytes());
    let network = network_with_ca(
        Some(&proxy.url_with_credentials("svc", "p%40ss")),
        None,
        &bundle,
    );

    let body = get(
        network.client_builder().build().expect("client"),
        &upstream.url("/"),
    )
    .await
    .expect("authenticated request");

    assert_eq!(body, "ok");
    assert_eq!(
        proxy.requests()[0].authorization.as_deref(),
        Some(expected.as_str())
    );
}

#[tokio::test]
async fn bypassed_hosts_connect_directly_and_still_use_the_extra_ca() {
    let ca = TestCa::new("Bank Inspection Root");
    let upstream = TlsUpstream::start(&ca, UPSTREAM_HOST).await;
    let proxy = TestProxy::start(HashMap::new()).await;
    let bundle = ScratchFile::with_contents("bundle.pem", ca.pem.as_bytes());
    let network = network_with_ca(Some(&proxy.url()), Some(UPSTREAM_HOST), &bundle);

    let client = network
        .client_builder()
        .resolve(UPSTREAM_HOST, upstream.address())
        .build()
        .expect("client");
    let body = get(client, &upstream.url("/direct"))
        .await
        .expect("direct request");

    assert_eq!(body, "ok");
    assert!(proxy.requests().is_empty());
}

#[tokio::test]
async fn bedrock_traffic_uses_the_same_proxy_and_extra_ca() {
    use aws_sdk_bedrockruntime::config::{BehaviorVersion, Credentials, Region};

    let ca = TestCa::new("Bank Inspection Root");
    let upstream = TlsUpstream::start(&ca, UPSTREAM_HOST).await;
    let proxy = TestProxy::start(upstream_route(&upstream)).await;
    let bundle = ScratchFile::with_contents("bundle.pem", ca.pem.as_bytes());
    let network = network_with_ca(Some(&proxy.url()), None, &bundle);

    let config = aws_sdk_bedrockruntime::Config::builder()
        .behavior_version(BehaviorVersion::latest())
        .region(Region::new("ap-southeast-2"))
        .endpoint_url(format!("https://{UPSTREAM_HOST}:{}", upstream.port))
        .credentials_provider(Credentials::new(
            "AKIDEXAMPLE",
            "secret",
            None,
            None,
            "test",
        ))
        .http_client(network.aws_http_client().expect("aws client"))
        .build();
    let client = aws_sdk_bedrockruntime::Client::from_conf(config);
    let _ = client.converse().model_id("test-model").send().await;

    let seen = proxy.requests();
    assert!(!seen.is_empty());
    assert!(seen.iter().all(|request| request.method == "CONNECT"));
    assert!(
        upstream
            .request_lines()
            .iter()
            .any(|line| line.starts_with("POST ") && line.contains("/model/test-model/converse")),
        "{:?}",
        upstream.request_lines()
    );
}

fn resolves_names(proxy: Option<&str>, raw: &str) -> Result<OutboundNetwork, OutboundError> {
    OutboundNetwork::from_lookup(|name| match name {
        PROXY_ENV => proxy.map(String::from),
        PROXY_RESOLVES_NAMES_ENV => Some(raw.to_string()),
        _ => None,
    })
}

#[test]
fn proxy_name_resolution_is_off_unless_the_operator_turns_it_on() {
    assert!(!network(Some("http://proxy:3128"), None).proxy_resolves_names());
    for raw in ["true", "1", "yes", "on", " TRUE "] {
        let network = resolves_names(Some("http://proxy:3128"), raw).expect(raw);
        assert!(network.proxy_resolves_names(), "{raw}");
    }
    for raw in ["false", "0", "no", "off", ""] {
        let network = resolves_names(Some("http://proxy:3128"), raw).expect(raw);
        assert!(!network.proxy_resolves_names(), "{raw}");
    }
}

#[test]
fn an_invalid_or_proxyless_name_resolution_setting_fails_startup() {
    let invalid = resolves_names(Some("http://proxy:3128"), "maybe")
        .err()
        .map(|error| error.to_string())
        .unwrap_or_default();
    assert!(invalid.contains(PROXY_RESOLVES_NAMES_ENV), "{invalid}");
    assert_eq!(
        resolves_names(None, "true").err(),
        Some(OutboundError::ResolvesNamesWithoutProxy)
    );
    assert!(resolves_names(None, "false").is_ok());
}

#[test]
fn metadata_internal_and_single_label_names_never_go_to_the_proxy_by_name() {
    for host in [
        "metadata.google.internal",
        "metadata.goog",
        "db.internal",
        "internal",
        "intranet",
        "localhost",
        "10.0.0.1",
        "[::1]",
        "",
    ] {
        assert!(!name_may_go_to_proxy(host), "{host}");
    }
    for host in [
        "api.vendor.example",
        "Wiki.Corp.Example.",
        "internal.example.com",
    ] {
        assert!(name_may_go_to_proxy(host), "{host}");
    }
}

async fn user_agent_seen_by(client: reqwest::Client) -> String {
    use std::time::Duration;
    use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind user-agent fixture");
    let address = listener.local_addr().expect("read fixture address");
    let serve = async {
        let (stream, _) = listener.accept().await.expect("accept fixture request");
        let mut stream = BufReader::new(stream.take(4096));
        let mut line = String::new();
        let mut user_agent = None;
        loop {
            line.clear();
            let length = stream
                .read_line(&mut line)
                .await
                .expect("read request header");
            assert!(length > 0, "incomplete fixture request headers");
            if line == "\r\n" {
                break;
            }
            if let Some((name, value)) = line.split_once(':')
                && name.eq_ignore_ascii_case("user-agent")
            {
                user_agent = Some(value.trim().to_owned());
            }
        }
        stream
            .into_inner()
            .into_inner()
            .write_all(b"HTTP/1.1 204 No Content\r\nconnection: close\r\n\r\n")
            .await
            .expect("send fixture response");
        user_agent.expect("fixture request must include its user agent")
    };
    let request = async {
        let response = client
            .get(format!("http://{address}/"))
            .send()
            .await
            .expect("send user-agent fixture request");
        assert_eq!(response.status(), reqwest::StatusCode::NO_CONTENT);
    };
    let (user_agent, ()) = tokio::time::timeout(Duration::from_secs(10), async {
        tokio::join!(serve, request)
    })
    .await
    .expect("user-agent fixture did not finish within ten seconds");
    user_agent
}

#[tokio::test]
async fn every_shared_builder_names_the_gateway_in_the_user_agent() {
    let network = network(None, None);
    let expected = crate::gateway_identity::user_agent();
    for client in [
        network.client_builder().build().expect("client"),
        network.direct_client_builder().build().expect("client"),
        network
            .configure(reqwest::Client::builder())
            .build()
            .expect("client"),
    ] {
        assert_eq!(user_agent_seen_by(client).await, expected);
    }
}

#[test]
fn production_proxies_require_tls_including_credentials() {
    for proxy in ["http://proxy:3128", "http://fixture:fixture@proxy:3128"] {
        assert!(super::ProxyTarget::parse_with_policy(proxy, false).is_err());
        assert!(super::ProxyTarget::parse_with_policy(proxy, true).is_ok());
    }
    assert!(super::ProxyTarget::parse_with_policy("https://proxy:3128", false).is_ok());
}

#[tokio::test]
async fn a_scoped_certificate_excludes_global_extra_roots() {
    let designated = TestCa::new("Designated Service CA");
    let other = TestCa::new("Unrelated Deployment CA");
    let allowed = TlsUpstream::start(&designated, UPSTREAM_HOST).await;
    let refused = TlsUpstream::start(&other, UPSTREAM_HOST).await;
    let global = ScratchFile::with_contents("global.pem", other.pem.as_bytes());
    let network = network_with_ca(None, None, &global);
    let scoped = |upstream: &TlsUpstream| {
        network
            .client_builder_with_certificate(
                reqwest::Certificate::from_pem(designated.pem.as_bytes()).unwrap(),
            )
            .resolve(UPSTREAM_HOST, upstream.address())
            .build()
            .unwrap()
    };
    assert_eq!(
        get(scoped(&allowed), &allowed.url("/verified"))
            .await
            .unwrap(),
        "ok"
    );
    assert!(
        get(scoped(&refused), &refused.url("/refused"))
            .await
            .is_err()
    );
    assert!(refused.request_lines().is_empty());
    let ordinary = network
        .client_builder()
        .resolve(UPSTREAM_HOST, refused.address())
        .build()
        .unwrap();
    assert_eq!(get(ordinary, &refused.url("/global")).await.unwrap(), "ok");
}
