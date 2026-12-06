use super::*;

const REQUIRE_REAL_BINARY: &str = "ELLMGATE_REQUIRE_NETPROXY_TESTS";

fn spec(mode: &str, network: bool, hosts: &[&str]) -> SandboxSpec {
    SandboxSpec {
        mode: mode.to_string(),
        allow_network: network,
        allow_hosts: hosts.iter().map(|s| s.to_string()).collect(),
        allow_paths: Vec::new(),
    }
}

fn request<'a>(
    hosts: &'a [String],
    policy: Option<&'a Value>,
    refuse_loopback: bool,
) -> ProxyRequest<'a> {
    ProxyRequest {
        allow_hosts: hosts,
        web_policy: policy,
        want_unix: false,
        refuse_loopback,
        internet_only: false,
    }
}

fn internet_only<'a>(policy: Option<&'a Value>) -> ProxyRequest<'a> {
    ProxyRequest {
        allow_hosts: &[],
        web_policy: policy,
        want_unix: false,
        refuse_loopback: false,
        internet_only: true,
    }
}

fn built_binary() -> Option<String> {
    let explicit = std::env::var("ELLMGATE_NETPROXY_BIN")
        .ok()
        .filter(|path| std::path::Path::new(path).is_file());
    let found = explicit.or_else(|| {
        [
            concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../../../sandbox-netproxy/target/debug/ellmgate-netproxy"
            ),
            concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../../../sandbox-netproxy/target/release/ellmgate-netproxy"
            ),
        ]
        .iter()
        .map(std::path::PathBuf::from)
        .find(|p| p.is_file())
        .and_then(|p| std::fs::canonicalize(p).ok())
        .map(|p| p.to_string_lossy().to_string())
    });
    let required = std::env::var(REQUIRE_REAL_BINARY).is_ok_and(|value| value == "1");
    assert!(
        found.is_some() || !required,
        "{REQUIRE_REAL_BINARY}=1 but ellmgate-netproxy is not built; run cargo build in packages/sandbox-netproxy"
    );
    found
}

fn connect_through(port: u16, target: &str) -> String {
    let mut stream = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    stream
        .write_all(format!("CONNECT {target} HTTP/1.1\r\nHost: {target}\r\n\r\n").as_bytes())
        .unwrap();
    let mut buffer = [0u8; 1024];
    let read = stream.read(&mut buffer).unwrap_or(0);
    String::from_utf8_lossy(&buffer[..read]).to_string()
}

fn blocklist(domains: &[&str], enforcement: &str) -> Value {
    serde_json::json!({
        "enabled": true,
        "mode": "blocklist",
        "blockedDomains": domains,
        "allowedDomains": [],
        "enforcement": enforcement
    })
}

#[test]
fn required_only_when_allow_hosts_present() {
    assert!(!required(&spec("off", true, &["a.example"])));
    assert!(!required(&spec("strict", false, &[])));
    assert!(!required(&spec("workspace", true, &[])));
    assert!(required(&spec("strict", false, &["a.example"])));
    assert!(required(&spec("workspace", true, &["a.example"])));
}

#[test]
fn parse_listening_extracts_ports_and_unix() {
    let listening = parse_listening(
        r#"{"event":"listening","http":"127.0.0.1:44889","socks":"127.0.0.1:44891","unix":"/tmp/e/http.sock","unixSocks":"/tmp/e/socks.sock"}"#,
    )
    .unwrap();
    assert_eq!(listening.http_port, 44889);
    assert_eq!(listening.socks_port, 44891);
    assert_eq!(listening.unix.as_deref(), Some("/tmp/e/http.sock"));
    assert!(bridge_matches(&listening, Some("/tmp/e")));
    assert!(!bridge_matches(&listening, Some("/tmp/other")));
    assert!(bridge_matches(&listening, None));
    let tcp_only =
        parse_listening(r#"{"event":"listening","http":"127.0.0.1:1","socks":"127.0.0.1:2"}"#)
            .unwrap();
    assert!(!bridge_matches(&tcp_only, Some("/tmp/e")));
}

#[test]
fn parse_listening_rejects_non_loopback_and_other_events() {
    assert!(
        parse_listening(r#"{"event":"listening","http":"10.0.0.1:80","socks":"127.0.0.1:1"}"#)
            .is_none()
    );
    assert!(
        parse_listening(r#"{"event":"connect","http":"127.0.0.1:1","socks":"127.0.0.1:2"}"#)
            .is_none()
    );
    assert!(parse_listening("not json").is_none());
}

#[test]
fn the_netproxy_lets_the_upstream_resolve_names_only_when_the_managed_proxy_allows_it() {
    let parse = |value: Value| crate::network_proxy::parse_managed(&value).expect("proxy");
    let resolving =
        parse(serde_json::json!({ "url": "http://proxy.corp:8080", "proxyResolvesNames": true }));
    let local_only =
        parse(serde_json::json!({ "url": "http://proxy.corp:8080", "proxyResolvesNames": false }));
    let unset = parse(serde_json::json!({ "url": "http://proxy.corp:8080" }));
    assert_eq!(
        resolves_names_args(Some(&resolving)),
        vec![String::from("--upstream-proxy-resolves-names")]
    );
    assert!(resolves_names_args(Some(&local_only)).is_empty());
    assert!(resolves_names_args(Some(&unset)).is_empty());
    assert!(resolves_names_args(None).is_empty());
}

#[test]
fn build_args_includes_hosts_and_unix() {
    let hosts = ["a.example".to_string()];
    let args = build_args(
        &request(&hosts, None, false),
        Some("/tmp/e"),
        42,
        "/tmp/p.log",
        None,
    );
    assert!(args.windows(2).any(|w| w == ["--parent-pid", "42"]));
    assert!(
        args.windows(2)
            .any(|w| w == ["--unix-listen", "/tmp/e/http.sock"])
    );
    assert!(
        args.windows(2)
            .any(|w| w == ["--unix-socks-listen", "/tmp/e/socks.sock"])
    );
    assert!(args.windows(2).any(|w| w == ["--allow-host", "a.example"]));
    assert!(!args.iter().any(|a| a.starts_with("--web-policy")));
    assert!(!args.iter().any(|a| a == "--decisions-stdout"));
}

#[test]
fn build_args_hands_the_policy_over_stdin_and_never_names_a_file() {
    let policy = blocklist(&["facebook.com"], "enforce");
    let web_only = build_args(
        &request(&[], Some(&policy), true),
        None,
        7,
        "/tmp/p.log",
        None,
    );
    for flag in [
        "--web-policy-stdin",
        "--decisions-stdout",
        "--web-policy-only",
        "--upstream-proxy-from-env",
        "--deny-loopback",
    ] {
        assert!(web_only.iter().any(|a| a == flag), "{flag}");
    }
    assert!(!web_only.iter().any(|a| a == "--web-policy"));
    assert!(
        web_only
            .windows(2)
            .any(|w| w == ["--max-connection-lifetime-sec", "0"])
    );

    let advisory = build_args(
        &request(&[], Some(&policy), false),
        None,
        7,
        "/tmp/p.log",
        None,
    );
    assert!(!advisory.iter().any(|a| a == "--deny-loopback"));
    assert!(advisory.iter().any(|a| a == "--upstream-proxy-from-env"));

    let hosts = ["a.example".to_string()];
    let layered = build_args(
        &request(&hosts, Some(&policy), true),
        None,
        7,
        "/tmp/p.log",
        None,
    );
    assert!(layered.iter().any(|a| a == "--web-policy-stdin"));
    assert!(layered.iter().any(|a| a == "--decisions-stdout"));
    assert!(layered.iter().any(|a| a == "--upstream-proxy-from-env"));
    for flag in [
        "--web-policy-only",
        "--max-connection-lifetime-sec",
        "--deny-loopback",
    ] {
        assert!(!layered.iter().any(|a| a == flag), "{flag}");
    }
}

#[test]
fn an_internet_only_proxy_is_asked_to_refuse_this_machine_and_private_networks() {
    let alone = build_args(&internet_only(None), Some("/tmp/e"), 7, "/tmp/p.log", None);
    assert!(alone.iter().any(|a| a == "--internet-only"));
    assert!(
        alone
            .windows(2)
            .any(|w| w == ["--max-connection-lifetime-sec", "0"])
    );
    assert!(alone.iter().any(|a| a == "--upstream-proxy-from-env"));
    assert!(!alone.iter().any(|a| a.starts_with("--web-policy")));
    assert!(!alone.iter().any(|a| a == "--allow-host"));
    assert!(!alone.iter().any(|a| a == "--deny-loopback"));

    let policy = blocklist(&["facebook.com"], "observe");
    let layered = build_args(&internet_only(Some(&policy)), None, 7, "/tmp/p.log", None);
    for flag in ["--internet-only", "--web-policy-only", "--web-policy-stdin"] {
        assert!(layered.iter().any(|a| a == flag), "{flag}");
    }
    assert_eq!(
        layered
            .iter()
            .filter(|a| *a == "--max-connection-lifetime-sec")
            .count(),
        1
    );

    let plain = build_args(
        &request(&[], Some(&policy), true),
        None,
        7,
        "/tmp/p.log",
        None,
    );
    assert!(!plain.iter().any(|a| a == "--internet-only"));
}

#[test]
fn an_internet_only_proxy_never_lets_commands_reach_local_services() {
    let policy = blocklist(&["facebook.com"], "enforce");
    assert_eq!(internet_only(None).scope(), ProxyScope::InternetOnly);
    assert_eq!(
        internet_only(Some(&policy)).scope(),
        ProxyScope::WebPolicyOnly
    );
    assert!(!internet_only(None).reaches_local_services());
    assert!(!internet_only(Some(&policy)).reaches_local_services());
}

#[test]
fn every_mode_chains_through_the_managed_proxy_and_trusts_the_managed_authorities() {
    let hosts = ["a.example".to_string()];
    let allow_host = build_args(
        &request(&hosts, None, false),
        None,
        7,
        "/tmp/p.log",
        Some("/home/u/.local/state/ellmgate/trust/extra-ca.pem"),
    );
    assert!(allow_host.iter().any(|a| a == "--upstream-proxy-from-env"));
    assert!(allow_host.windows(2).any(|w| w
        == [
            "--upstream-ca-file",
            "/home/u/.local/state/ellmgate/trust/extra-ca.pem"
        ]));
    let without_authorities =
        build_args(&request(&hosts, None, false), None, 7, "/tmp/p.log", None);
    assert!(
        !without_authorities
            .iter()
            .any(|a| a == "--upstream-ca-file")
    );
}

#[test]
fn request_scope_is_web_only_only_without_sandbox_hosts() {
    let policy = serde_json::json!({ "enabled": true, "mode": "blocklist" });
    let hosts = ["a.example".to_string()];
    assert_eq!(
        request(&[], Some(&policy), false).scope(),
        ProxyScope::WebPolicyOnly
    );
    assert_eq!(
        request(&hosts, Some(&policy), false).scope(),
        ProxyScope::HostAllowlist
    );
    assert_eq!(
        request(&hosts, None, false).scope(),
        ProxyScope::HostAllowlist
    );
}

#[test]
fn only_an_unrefused_web_only_proxy_lets_commands_reach_local_services() {
    let policy = serde_json::json!({ "enabled": true, "mode": "blocklist" });
    let hosts = ["a.example".to_string()];
    assert!(request(&[], Some(&policy), false).reaches_local_services());
    assert!(!request(&[], Some(&policy), true).reaches_local_services());
    assert!(!request(&hosts, Some(&policy), false).reaches_local_services());
    assert!(!request(&hosts, None, false).reaches_local_services());
}

#[test]
fn parse_web_events_reports_only_web_policy_decisions_once_each() {
    let log = [
        r#"{"event":"listening","http":"127.0.0.1:1","socks":"127.0.0.1:2"}"#,
        r#"{"event":"connect_denied","host":"facebook.com","port":443,"reason":"web_policy"}"#,
        r#"{"event":"connect_denied","host":"facebook.com","port":443,"reason":"web_policy"}"#,
        r#"{"event":"connect_would_deny","host":"reddit.com","port":443,"reason":"web_policy","detail":"category","categoryId":"adult"}"#,
        r#"{"event":"connect_denied","host":"odd.example","port":443,"reason":"web_policy","detail":"bad detail\nwith newline"}"#,
        r#"{"event":"connect_denied","host":"packed.example","port":443,"reason":"web_policy","detail":"category:adult"}"#,
        r#"{"event":"connect_denied","host":"nameless.example","port":443,"reason":"web_policy","detail":"category"}"#,
        r#"{"event":"connect_denied","host":"shouty.example","port":443,"reason":"web_policy","detail":"category","categoryId":"Adult"}"#,
        r#"{"event":"connect_denied","host":"feed.example","port":443,"reason":"web_policy","detail":"threat_feed"}"#,
        r#"{"event":"connect_denied","host":"other.example","port":443,"reason":"not_in_allowlist"}"#,
        r#"{"event":"connect_allowed","host":"docs.rs","port":443}"#,
        "not json",
    ]
    .join("\n");
    assert_eq!(
        parse_web_events(&log),
        vec![
            EgressEvent::blocked("facebook.com"),
            EgressEvent::would_block("reddit.com").with_detail(Denial::category("adult")),
            EgressEvent::blocked("nameless.example"),
            EgressEvent::blocked("shouty.example"),
            EgressEvent::blocked("feed.example")
                .with_detail(Denial::of(WebEgressDetail::ThreatFeed)),
        ]
    );
}

#[test]
fn start_completes_real_handshake_when_binary_built() {
    let Some(binary) = built_binary() else {
        return;
    };
    let hosts = ["example.com".to_string()];
    let handle = start_with(&binary, &request(&hosts, None, false))
        .expect("launcher should complete the listening handshake");
    assert!(handle.info.http_port > 0);
    assert!(handle.info.socks_port > 0);
    assert!(!handle.info.reach_local_services);
}

#[test]
fn web_policy_proxy_refuses_a_blocked_host_and_reports_it_over_its_own_pipe() {
    let Some(binary) = built_binary() else {
        return;
    };
    let policy = blocklist(&["facebook.com"], "enforce");
    let mut handle = start_with(&binary, &request(&[], Some(&policy), false))
        .expect("web policy proxy should start");
    assert_eq!(handle.info.scope, ProxyScope::WebPolicyOnly);

    let response = connect_through(handle.info.http_port, "www.facebook.com:443");
    assert!(response.starts_with("HTTP/1.1 403"), "{response}");
    assert!(response.contains("web access policy does not permit www.facebook.com"));

    let forged = [
        r#"{"event":"connect_denied","host":"forged.example","port":443,"reason":"web_policy"}"#,
        "",
    ]
    .join("\n");
    std::fs::write(&handle.log_file, forged).expect("the audit log is writable by its owner");
    assert_eq!(
        handle.web_egress_events(),
        vec![
            EgressEvent::blocked("www.facebook.com")
                .with_detail(Denial::of(WebEgressDetail::Policy))
        ]
    );
    assert_eq!(
        handle.web_egress_events(),
        vec![
            EgressEvent::blocked("www.facebook.com")
                .with_detail(Denial::of(WebEgressDetail::Policy))
        ]
    );
}

#[test]
fn observe_mode_proxy_records_would_block_without_refusing() {
    let Some(binary) = built_binary() else {
        return;
    };
    let policy = serde_json::json!({
        "enabled": true,
        "mode": "allowlist",
        "blockedDomains": [],
        "allowedDomains": [],
        "enforcement": "observe"
    });
    let mut handle = start_with(&binary, &request(&[], Some(&policy), false))
        .expect("observe proxy should start");
    let response = connect_through(handle.info.http_port, "unlisted.invalid:443");
    assert!(!response.starts_with("HTTP/1.1 403"), "{response}");
    assert_eq!(
        handle.web_egress_events(),
        vec![
            EgressEvent::would_block("unlisted.invalid")
                .with_detail(Denial::of(WebEgressDetail::Policy))
        ]
    );
}

#[test]
fn a_malformed_web_policy_stops_the_proxy_from_starting() {
    let Some(binary) = built_binary() else {
        return;
    };
    let policy = serde_json::json!({ "enabled": true, "mode": "denylist" });
    assert!(start_with(&binary, &request(&[], Some(&policy), false)).is_err());
}

#[test]
fn a_confined_proxy_refuses_to_relay_to_this_machine() {
    let Some(binary) = built_binary() else {
        return;
    };
    let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let port = listener.local_addr().unwrap().port();
    let policy = blocklist(&["facebook.com"], "enforce");

    let confined = start_with(&binary, &request(&[], Some(&policy), true))
        .expect("confined proxy should start");
    assert!(!confined.info.reach_local_services);
    for target in [format!("127.0.0.1:{port}"), format!("localhost:{port}")] {
        let response = connect_through(confined.info.http_port, &target);
        assert!(response.starts_with("HTTP/1.1 403"), "{target}: {response}");
    }

    let advisory = start_with(&binary, &request(&[], Some(&policy), false))
        .expect("advisory proxy should start");
    assert!(advisory.info.reach_local_services);
    let response = connect_through(advisory.info.http_port, &format!("127.0.0.1:{port}"));
    assert!(response.starts_with("HTTP/1.1 200"), "{response}");
}

#[cfg(target_os = "macos")]
#[test]
fn seatbelt_confines_a_web_policy_command_to_the_proxy_on_macos() {
    use std::process::Command;
    let Some(binary) = built_binary() else {
        return;
    };
    let loopback_listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let loopback_port = loopback_listener.local_addr().unwrap().port();
    let workspace = std::env::temp_dir().join(format!("ellmgate-web-egress-{}", unique_suffix()));
    std::fs::create_dir_all(&workspace).unwrap();
    let unix_path = workspace.join("relay.sock");
    let _unix_listener = std::os::unix::net::UnixListener::bind(&unix_path).unwrap();

    let policy = blocklist(&["facebook.com"], "enforce");
    let mut handle = start_with(&binary, &request(&[], Some(&policy), true))
        .expect("web policy proxy should start");
    assert!(!handle.info.reach_local_services);
    let workspace = workspace.to_string_lossy().to_string();
    let home = std::env::var("HOME").unwrap_or_else(|_| "/var/empty".to_string());
    let script = format!(
        "nc -z -G 2 127.0.0.1 {loopback_port}; echo loopback=$?; \
         curl -s -m 3 --unix-socket {unix} http://localhost/ -o /dev/null; echo unix=$?; \
         curl -sv --noproxy '*' --connect-timeout 2 http://192.0.2.1/ 2>&1 | grep -c 'Operation not permitted' | sed 's/^/direct_eperm=/'; \
         curl -s -o /dev/null -w 'relay=%{{http_connect}}\\n' -p -x http://127.0.0.1:{http} http://127.0.0.1:{loopback_port}/; \
         curl -s -o /dev/null -w 'proxy=%{{http_connect}}\\n' -x http://127.0.0.1:{http} https://www.facebook.com/",
        unix = unix_path.display(),
        http = handle.info.http_port
    );
    let (bin, args) = super::super::macos::build_argv(
        &spec("workspace", true, &[]),
        &workspace,
        &workspace,
        &home,
        "/bin/sh",
        &script,
        Some(&handle.info),
    )
    .unwrap();
    let output = Command::new(bin).args(&args).output().unwrap();
    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let _ = std::fs::remove_dir_all(&workspace);

    assert!(stdout.contains("loopback=1"), "{stdout}");
    assert!(stdout.contains("unix=7"), "{stdout}");
    assert!(stdout.contains("direct_eperm=1"), "{stdout}");
    assert!(stdout.contains("relay=403"), "{stdout}");
    assert!(stdout.contains("proxy=403"), "{stdout}");
    assert_eq!(
        handle.web_egress_events(),
        vec![
            EgressEvent::blocked("www.facebook.com")
                .with_detail(Denial::of(WebEgressDetail::Policy))
        ]
    );
}

#[cfg(target_os = "macos")]
fn serve_one_http_reply(listener: std::os::unix::net::UnixListener) {
    std::thread::spawn(move || {
        if let Ok((mut stream, _)) = listener.accept() {
            let mut request = [0u8; 1024];
            let _ = stream.read(&mut request);
            let _ = stream
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        }
    });
}

#[cfg(target_os = "macos")]
#[test]
fn seatbelt_lets_a_web_policy_command_reach_local_services_but_not_the_internet_on_macos() {
    use std::process::Command;
    let Some(binary) = built_binary() else {
        return;
    };
    let loopback_listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let loopback_port = loopback_listener.local_addr().unwrap().port();
    let workspace = std::env::temp_dir().join(format!("ellmgate-local-svc-{}", unique_suffix()));
    std::fs::create_dir_all(&workspace).unwrap();
    let unix_path = workspace.join("svc.sock");
    serve_one_http_reply(std::os::unix::net::UnixListener::bind(&unix_path).unwrap());

    let policy = blocklist(&["facebook.com"], "enforce");
    let mut handle = start_with(&binary, &request(&[], Some(&policy), false))
        .expect("web policy proxy should start");
    assert!(handle.info.reach_local_services);
    let workspace = workspace.to_string_lossy().to_string();
    let home = std::env::var("HOME").unwrap_or_else(|_| "/var/empty".to_string());
    let script = format!(
        "nc -z -G 2 127.0.0.1 {loopback_port}; echo loopback=$?; \
         curl -s -m 3 --unix-socket {unix} -o /dev/null -w 'unix=%{{http_code}}\\n' http://localhost/; \
         curl -sv --noproxy '*' --connect-timeout 2 http://192.0.2.1/ 2>&1 | grep -c 'Operation not permitted' | sed 's/^/direct_eperm=/'; \
         curl -s -o /dev/null -w 'relay=%{{http_connect}}\\n' -p -x http://127.0.0.1:{http} http://127.0.0.1:{loopback_port}/; \
         curl -s -o /dev/null -w 'proxy=%{{http_connect}}\\n' -x http://127.0.0.1:{http} https://www.facebook.com/",
        unix = unix_path.display(),
        http = handle.info.http_port
    );
    let (bin, args) = super::super::macos::build_argv(
        &spec("workspace", true, &[]),
        &workspace,
        &workspace,
        &home,
        "/bin/sh",
        &script,
        Some(&handle.info),
    )
    .unwrap();
    let output = Command::new(bin).args(&args).output().unwrap();
    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let _ = std::fs::remove_dir_all(&workspace);

    assert!(stdout.contains("loopback=0"), "{stdout}");
    assert!(stdout.contains("unix=200"), "{stdout}");
    assert!(stdout.contains("direct_eperm=1"), "{stdout}");
    assert!(stdout.contains("relay=200"), "{stdout}");
    assert!(stdout.contains("proxy=403"), "{stdout}");
    assert_eq!(
        handle.web_egress_events(),
        vec![
            EgressEvent::blocked("www.facebook.com")
                .with_detail(Denial::of(WebEgressDetail::Policy))
        ]
    );
}

const TINY_PACK: &[u8] =
    include_bytes!("../../../../../web-category-pack/tests/fixtures/tiny.pack");

fn category_pack_file(tag: &str) -> (std::path::PathBuf, String) {
    let path = std::env::temp_dir().join(format!(
        "ellmgate-engine-pack-{tag}-{}.pack",
        std::process::id()
    ));
    std::fs::write(&path, TINY_PACK).expect("write fixture pack");
    (path, ellmgate_web_category_pack::sha256_hex(TINY_PACK))
}

fn categories_only_policy(path: Option<&std::path::Path>, sha: &str) -> Value {
    let mut policy = serde_json::json!({
        "enabled": true,
        "mode": "blocklist",
        "blockedDomains": [],
        "allowedDomains": [],
        "blockedCategories": ["adult"],
        "categoryPack": { "version": "fixture", "sha256": sha }
    });
    if let (Some(path), Some(object)) = (path, policy.as_object_mut()) {
        object.insert(
            "categoryPackPath".to_string(),
            Value::String(path.to_string_lossy().to_string()),
        );
        object.insert(
            "categoryPackSha256".to_string(),
            Value::String(sha.to_string()),
        );
    }
    policy
}

#[test]
fn a_category_only_policy_proxy_refuses_a_blocked_category_and_names_it() {
    let Some(binary) = built_binary() else {
        return;
    };
    let (path, sha) = category_pack_file("proxy-category");
    let policy = categories_only_policy(Some(&path), &sha);
    let mut handle = start_with(&binary, &request(&[], Some(&policy), false))
        .expect("category proxy should start");
    let response = connect_through(handle.info.http_port, "www.adult-fixture.test:443");
    assert!(response.starts_with("HTTP/1.1 403"), "{response}");
    assert!(
        response.contains("(blocked category: Adult content)"),
        "{response}"
    );
    assert_eq!(
        handle.web_egress_events(),
        vec![EgressEvent::blocked("www.adult-fixture.test").with_detail(Denial::category("adult"))]
    );
    std::fs::remove_file(path).ok();
}

#[test]
fn a_pack_that_fails_verification_stops_the_proxy_from_starting() {
    let Some(binary) = built_binary() else {
        return;
    };
    let (path, _) = category_pack_file("proxy-tampered");
    let wrong = ellmgate_web_category_pack::sha256_hex(b"different bytes");
    let policy = categories_only_policy(Some(&path), &wrong);
    assert!(start_with_managed(&binary, &request(&[], Some(&policy), false), None).is_err());
    std::fs::remove_file(path).ok();
}

#[test]
fn a_pack_the_proxy_rejects_is_evicted_from_the_device_cache() {
    let Some(binary) = built_binary() else {
        return;
    };
    let managed = std::env::temp_dir().join(format!(
        "ellmgate-engine-evict-{}-{}",
        std::process::id(),
        unique_suffix()
    ));
    let expected = [TINY_PACK, b"newer"].concat();
    let sha = ellmgate_web_category_pack::sha256_hex(&expected);
    let cached = crate::web_category_packs::pack_path(&managed, &sha);
    std::fs::create_dir_all(cached.parent().expect("pack dir")).expect("create pack dir");
    std::fs::write(&cached, TINY_PACK).expect("write tampered pack");
    let policy = categories_only_policy(Some(&cached), &sha);
    assert!(
        start_with_managed(
            &binary,
            &request(&[], Some(&policy), false),
            Some(managed.clone())
        )
        .is_err()
    );
    assert!(!cached.exists());
    std::fs::remove_dir_all(&managed).ok();
}

#[test]
fn without_a_pack_path_the_proxy_fails_closed_for_categories_only() {
    let Some(binary) = built_binary() else {
        return;
    };
    let sha = ellmgate_web_category_pack::sha256_hex(TINY_PACK);
    let mut policy = categories_only_policy(None, &sha);
    if let Some(object) = policy.as_object_mut() {
        object.insert(
            "blockedDomains".to_string(),
            serde_json::json!(["custom-blocked.test"]),
        );
        object.insert("allowedDomains".to_string(), serde_json::json!(["docs.rs"]));
    }
    let mut handle = start_with(&binary, &request(&[], Some(&policy), false))
        .expect("proxy should start without category data");
    let unknown = connect_through(handle.info.http_port, "unknown-site.example:443");
    assert!(unknown.starts_with("HTTP/1.1 403"), "{unknown}");
    assert!(
        unknown.contains("category could not be checked"),
        "{unknown}"
    );
    let custom = connect_through(handle.info.http_port, "custom-blocked.test:443");
    assert!(custom.starts_with("HTTP/1.1 403"), "{custom}");
    let allowed = connect_through(handle.info.http_port, "docs.rs:443");
    assert!(!allowed.starts_with("HTTP/1.1 403"), "{allowed}");
    let events = handle.web_egress_events();
    assert!(
        events.contains(
            &EgressEvent::blocked("unknown-site.example")
                .with_detail(Denial::of(WebEgressDetail::CategoriesUnavailable))
        )
    );
    assert!(
        events.contains(
            &EgressEvent::blocked("custom-blocked.test")
                .with_detail(Denial::of(WebEgressDetail::Policy))
        )
    );
}

#[test]
fn a_host_with_an_underscore_label_does_not_escape_a_category_through_the_proxy() {
    let Some(binary) = built_binary() else {
        return;
    };
    let (path, sha) = category_pack_file("proxy-underscore");
    let policy = categories_only_policy(Some(&path), &sha);
    let mut handle = start_with(&binary, &request(&[], Some(&policy), false))
        .expect("category proxy should start");
    let response = connect_through(handle.info.http_port, "x_y.adult-fixture.test:443");
    assert!(response.starts_with("HTTP/1.1 403"), "{response}");
    assert!(
        response.contains("(blocked category: Adult content)"),
        "{response}"
    );
    assert_eq!(
        handle.web_egress_events(),
        vec![EgressEvent::blocked("x_y.adult-fixture.test").with_detail(Denial::category("adult"))]
    );
    std::fs::remove_file(path).ok();
}

#[cfg(target_os = "linux")]
#[path = "netproxy_linux_tests.rs"]
mod linux_confinement;

#[test]
fn the_netproxy_child_receives_the_managed_upstream_and_loses_inherited_proxies() {
    let mut command = Command::new("ellmgate-netproxy");
    with_upstream_env(
        &mut command,
        vec![
            ("HTTPS_PROXY", Some(String::from("http://proxy.corp:8080/"))),
            ("NO_PROXY", Some(String::from("corp.example"))),
            ("ALL_PROXY", None),
        ],
    );
    let envs: std::collections::BTreeMap<String, Option<String>> = command
        .get_envs()
        .map(|(name, value)| {
            (
                name.to_string_lossy().to_string(),
                value.map(|value| value.to_string_lossy().to_string()),
            )
        })
        .collect();
    assert_eq!(
        envs.get("HTTPS_PROXY"),
        Some(&Some(String::from("http://proxy.corp:8080/")))
    );
    assert_eq!(
        envs.get("NO_PROXY"),
        Some(&Some(String::from("corp.example")))
    );
    assert_eq!(envs.get("ALL_PROXY"), Some(&None));
}

#[test]
fn upstream_credentials_go_to_a_private_file_never_the_environment_or_arguments() {
    let base = crate::test_workspace_guard::isolated_dir("netproxy-credentials");
    let handoff = CredentialHandoff::write_in(&base, "svc:fake-proxy-password").expect("handoff");
    let path = handoff.args()[1].clone();
    assert_eq!(
        std::fs::read_to_string(&path).expect("file"),
        "svc:fake-proxy-password"
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(&path)
            .expect("metadata")
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o600);
    }
    assert_eq!(
        handoff.args(),
        vec![String::from("--upstream-credentials-file"), path.clone()]
    );
    assert!(
        !handoff
            .args()
            .iter()
            .any(|arg| arg.contains("fake-proxy-password"))
    );
    drop(handoff);
    assert!(!std::path::Path::new(&path).exists());
    let _ = std::fs::remove_dir_all(&base);
}

#[test]
fn relayed_proxy_lines_take_their_level_from_the_structured_field_only() {
    let line = |level: &str, message: &str| {
        serde_json::json!({
            "timestamp": "2026-12-05T08:00:00.000000Z",
            "level": level,
            "fields": { "message": message }
        })
        .to_string()
    };
    assert_eq!(
        relayed_line(&line("ERROR", "upstream refused")).0,
        tracing::Level::ERROR
    );
    assert_eq!(relayed_line(&line("WARN", "slow")).0, tracing::Level::WARN);
    assert_eq!(
        relayed_line(&line("INFO", "listening")).0,
        tracing::Level::INFO
    );
    assert_eq!(relayed_line(&line("TRACE", "x")).0, tracing::Level::DEBUG);
    assert_eq!(
        relayed_line("2026-12-05T08:00:00.000000Z ERROR forged").0,
        tracing::Level::DEBUG
    );
    assert_eq!(
        relayed_line("{\"event\":\"listening\"}").0,
        tracing::Level::DEBUG
    );
    assert_eq!(relayed_line("").0, tracing::Level::DEBUG);
}

#[test]
fn a_hostname_carrying_a_level_or_a_line_break_cannot_forge_a_log_line() {
    let hostile = "evil.example ERROR\n2026-12-05T08:00:00.000000Z ERROR forged";
    let line = serde_json::json!({
        "timestamp": "2026-12-05T08:00:00.000000Z",
        "level": "DEBUG",
        "fields": { "message": "connect denied", "host": hostile }
    })
    .to_string();
    assert!(!line.contains('\n'));
    let (level, text) = relayed_line(&line);
    assert_eq!(level, tracing::Level::DEBUG);
    assert!(!text.contains('\n'), "{text}");
    assert!(text.contains("\\n"), "{text}");
    let raw = format!("2026-12-05T08:00:00.000000Z  INFO connect {hostile}");
    let (raw_level, raw_text) = relayed_line(&raw);
    assert_eq!(raw_level, tracing::Level::DEBUG);
    assert!(!raw_text.contains('\n'));
}

#[test]
fn the_bridge_folder_name_is_short_and_unique_per_run() {
    assert_eq!(
        socket_dir_name(0x1f40, 0x1234_5678_9abc_def0),
        "1f40-56789abcdef0"
    );
    assert_ne!(socket_dir_name(1, 1), socket_dir_name(1, 2));
    assert_ne!(socket_dir_name(1, 1), socket_dir_name(2, 1));
}

#[test]
fn bridge_sockets_must_fit_a_unix_socket_address() {
    let typical = format!(
        "/home/{}/.local/share/ellmgate/egress/{}",
        "u".repeat(24),
        socket_dir_name(u32::MAX, u128::MAX)
    );
    assert!(socket_paths_fit(&typical), "{typical}");
    assert!(!socket_paths_fit(&format!("/{}", "x".repeat(100))));
}

#[cfg(target_os = "linux")]
#[test]
fn the_bridge_base_is_a_private_folder_outside_the_runtime_roots() {
    use std::os::unix::fs::PermissionsExt;

    let state = std::env::temp_dir().join(format!(
        "ellmgate-bridge-base-{}-{}",
        std::process::id(),
        unique_suffix()
    ));
    std::fs::create_dir_all(state.join("egress")).expect("state");
    std::fs::set_permissions(state.join("egress"), std::fs::Permissions::from_mode(0o755))
        .expect("loosen");
    let base = bridge_base_in(&state);
    let mode = std::fs::metadata(state.join("egress"))
        .map(|metadata| metadata.permissions().mode() & 0o777)
        .ok();
    let _ = std::fs::remove_dir_all(&state);
    let base = base.expect("private base");
    assert!(base.ends_with("egress"));
    assert!(!base.starts_with("/run") && !base.starts_with("/var/run"));
    assert_eq!(mode, Some(0o700));
}

#[test]
fn the_proxy_run_folder_is_private_fresh_and_removed_with_the_run() {
    let base = crate::test_workspace_guard::isolated_dir("netproxy-runs");
    let parent = base.join("state").join("netproxy");
    let first = RunDir::create_in(&parent).expect("first run");
    let second = RunDir::create_in(&parent).expect("second run");
    assert_ne!(first.path(), second.path());
    let kept = first.path().to_path_buf();
    assert_eq!(kept.parent(), Some(parent.as_path()));
    #[cfg(unix)]
    assert!(ellmgate_local_storage::user_runtime::private_folder(&kept).is_some());
    let handoff =
        CredentialHandoff::write_in(first.path(), "svc:fake-proxy-password").expect("handoff");
    assert!(handoff.args()[1].starts_with(&kept.to_string_lossy().into_owned()));
    drop(handoff);
    drop(first);
    assert!(!kept.exists());
    drop(second);
    let _ = std::fs::remove_dir_all(&base);
}

#[test]
fn the_proxy_keeps_its_trusted_files_out_of_every_folder_a_sandbox_writes() {
    let layout = ellmgate_local_storage::layout::UserLayout::at(std::path::PathBuf::from(
        "/home/u/.local/share/ellmgate",
    ));
    for trusted in [layout.netproxy_runs(), layout.egress()] {
        assert!(!trusted.starts_with(&layout.tmp));
        assert!(!trusted.starts_with(&layout.cache));
        assert!(!trusted.starts_with(&layout.sandbox_scratch));
    }
    assert!(layout.netproxy_runs().starts_with(&layout.state));
}
