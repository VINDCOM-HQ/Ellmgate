use super::*;
use crate::clock::now_ms;

#[test]
fn persist_state_stores_the_delivered_entries_and_roundtrips() {
    let dir = std::env::temp_dir().join(format!("ellmgate-sbx-persist-{}", now_ms()));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join(crate::local_integrity::TEST_KEY_FILE), "test-key").unwrap();
    let data = serde_json::json!({ "user": { "id": "u1" } });
    let entries: Vec<ellmgate_engine_config::ManagedSandboxEntry> =
        serde_json::from_value(serde_json::json!([{
            "scope": "user",
            "scopeId": "u1",
            "spec": { "mode": "strict", "allowNetwork": false, "allowHosts": [], "allowPaths": [] }
        }]))
        .unwrap();
    persist_state(&dir, Some("test-key"), &entries, &data).unwrap();
    match state::load_state(&dir, Signing::Required) {
        StateLoad::Valid(loaded) => {
            assert_eq!(loaded.entries.len(), 1);
            assert_eq!(loaded.entries[0].spec.mode, "strict");
            assert_eq!(loaded.user_id.as_deref(), Some("u1"));
        }
        _ => panic!("expected Valid after persist"),
    }
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn persist_state_with_no_sandbox_block_writes_empty_policy() {
    let dir = std::env::temp_dir().join(format!("ellmgate-sbx-empty-{}", now_ms()));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join(crate::local_integrity::TEST_KEY_FILE), "test-key").unwrap();
    let data = serde_json::json!({ "user": { "id": "u1" }, "config": {} });
    persist_state(&dir, Some("test-key"), &[], &data).unwrap();
    match state::load_state(&dir, Signing::Required) {
        StateLoad::Valid(loaded) => assert!(loaded.entries.is_empty()),
        _ => panic!("expected Valid empty policy"),
    }
    let _ = std::fs::remove_dir_all(&dir);
}

fn sandbox(mode: &str, network: bool, hosts: &[&str]) -> policy::SandboxSpec {
    policy::SandboxSpec {
        mode: mode.to_string(),
        allow_network: network,
        allow_hosts: hosts.iter().map(|h| h.to_string()).collect(),
        allow_paths: Vec::new(),
    }
}

const ENFORCE: Option<WebEgressMode> = Some(WebEgressMode::Enforce);
const OBSERVE: Option<WebEgressMode> = Some(WebEgressMode::Observe);

#[test]
fn web_egress_mode_follows_enabled_and_enforcement() {
    let enforce =
        serde_json::json!({ "enabled": true, "mode": "blocklist", "blockedDomains": ["a.test"] });
    let observe = serde_json::json!({
        "enabled": true, "mode": "blocklist", "blockedDomains": ["a.test"], "enforcement": "observe"
    });
    let disabled = serde_json::json!({ "enabled": false, "mode": "allowlist" });
    assert_eq!(web_egress_mode(Some(&enforce)), ENFORCE);
    assert_eq!(web_egress_mode(Some(&observe)), OBSERVE);
    assert_eq!(web_egress_mode(Some(&disabled)), None);
    assert_eq!(web_egress_mode(Some(&serde_json::json!({}))), None);
    assert_eq!(web_egress_mode(None), None);
}

#[test]
fn a_policy_with_nothing_to_enforce_starts_no_proxy() {
    let empty_blocklist = serde_json::json!({
        "enabled": true, "mode": "blocklist", "blockedDomains": [], "allowedDomains": ["docs.rs"]
    });
    let blank_entries =
        serde_json::json!({ "enabled": true, "mode": "blocklist", "blockedDomains": ["", "  "] });
    let missing_list = serde_json::json!({ "enabled": true, "mode": "blocklist" });
    let empty_allowlist =
        serde_json::json!({ "enabled": true, "mode": "allowlist", "allowedDomains": [] });
    assert_eq!(web_egress_mode(Some(&empty_blocklist)), None);
    assert_eq!(web_egress_mode(Some(&blank_entries)), None);
    assert_eq!(web_egress_mode(Some(&missing_list)), None);
    assert_eq!(web_egress_mode(Some(&empty_allowlist)), ENFORCE);
    for os in ["macos", "windows", "linux"] {
        assert_eq!(
            egress_plan(os, None, web_egress_mode(Some(&empty_blocklist))),
            EgressPlan::NoProxy
        );
    }
}

#[test]
fn a_policy_with_categories_or_a_threat_feed_but_no_custom_domains_is_enforced() {
    let categories = serde_json::json!({
        "enabled": true, "mode": "blocklist", "blockedDomains": [], "allowedDomains": [],
        "blockedCategories": ["adult"], "categoryPack": null
    });
    let feed = serde_json::json!({
        "enabled": true, "mode": "blocklist", "blockedDomains": [],
        "threatFeedPack": { "sha256": "0".repeat(64), "entryCount": 1, "updatedAt": null }
    });
    let unknown_only = serde_json::json!({
        "enabled": true, "mode": "blocklist", "blockedDomains": [], "blockedCategories": ["news"]
    });
    let disabled = serde_json::json!({
        "enabled": false, "mode": "blocklist", "blockedCategories": ["adult"]
    });
    assert_eq!(web_egress_mode(Some(&categories)), ENFORCE);
    assert_eq!(web_egress_mode(Some(&feed)), ENFORCE);
    assert_eq!(web_egress_mode(Some(&unknown_only)), None);
    assert_eq!(web_egress_mode(Some(&disabled)), None);
    let open = sandbox("workspace", true, &[]);
    assert_eq!(
        egress_plan("macos", Some(&open), web_egress_mode(Some(&categories))),
        EgressPlan::WebProxyConfined
    );
}

#[test]
fn only_verified_pack_paths_are_handed_to_the_proxy() {
    use crate::web_category_packs::{PackState, ResolvedPacks, VerifiedPack};
    let policy = serde_json::json!({
        "enabled": true, "blockedCategories": ["adult"],
        "categoryPackPath": "/forged/path.pack", "categoryPackSha256": "f".repeat(64),
        "threatFeedPack": { "sha256": "a".repeat(64) }
    });
    let bytes = include_bytes!("../../../../../web-category-pack/tests/fixtures/tiny.pack");
    let packs = ResolvedPacks {
        categories: PackState::Ready(VerifiedPack {
            pack: std::sync::Arc::new(
                ellmgate_web_category_pack::Pack::from_bytes(bytes).expect("fixture pack"),
            ),
            path: std::path::PathBuf::from("/managed/web-categories/abc.pack"),
            sha256: "b".repeat(64),
        }),
        threat_feed: PackState::Unavailable,
    };
    let enriched = with_pack_paths(&policy, &packs);
    assert_eq!(
        enriched["categoryPackPath"],
        serde_json::json!("/managed/web-categories/abc.pack")
    );
    assert_eq!(
        enriched["categoryPackSha256"],
        serde_json::json!("b".repeat(64))
    );
    assert!(enriched.get("threatFeedPackPath").is_none());
    assert!(enriched.get("threatFeedPackSha256").is_none());
    assert!(enriched["threatFeedPack"].is_object());
    let nothing = with_pack_paths(&policy, &ResolvedPacks::none());
    assert!(nothing.get("categoryPackPath").is_none());
}

#[test]
fn without_a_web_policy_the_existing_sandbox_plan_is_unchanged() {
    let open = sandbox("workspace", true, &[]);
    let hosts = sandbox("strict", false, &["api.example"]);
    for os in ["macos", "windows", "linux"] {
        assert_eq!(egress_plan(os, None, None), EgressPlan::NoProxy);
        assert_eq!(egress_plan(os, Some(&open), None), EgressPlan::NoProxy);
    }
    assert_eq!(
        egress_plan("macos", Some(&hosts), None),
        EgressPlan::HostAllowlistProxy
    );
    assert_eq!(
        egress_plan("windows", Some(&hosts), None),
        EgressPlan::HostAllowlistProxy
    );
    assert_eq!(
        egress_plan("linux", Some(&hosts), None),
        EgressPlan::HostAllowlistProxy
    );
}

#[test]
fn an_enforced_web_policy_is_confined_where_the_os_sandbox_can_force_the_proxy() {
    let open = sandbox("workspace", true, &[]);
    assert_eq!(
        egress_plan("macos", Some(&open), ENFORCE),
        EgressPlan::WebProxyConfined
    );
    assert_eq!(
        egress_plan("windows", Some(&open), ENFORCE),
        EgressPlan::WebProxyConfined
    );
    assert_eq!(
        egress_plan("linux", Some(&open), ENFORCE),
        EgressPlan::WebProxyConfined
    );
    assert_eq!(
        egress_plan("freebsd", Some(&open), ENFORCE),
        EgressPlan::WebProxyAdvisory
    );
}

#[test]
fn without_an_os_sandbox_a_web_policy_is_advisory_on_every_platform() {
    let off = sandbox("off", true, &[]);
    for os in ["macos", "windows", "linux"] {
        assert_eq!(egress_plan(os, None, ENFORCE), EgressPlan::WebProxyAdvisory);
        assert_eq!(
            egress_plan(os, Some(&off), ENFORCE),
            EgressPlan::WebProxyAdvisory
        );
        assert_eq!(egress_plan(os, None, OBSERVE), EgressPlan::WebProxyAdvisory);
    }
}

#[test]
fn observe_mode_never_confines_so_non_proxied_traffic_is_not_blocked() {
    let open = sandbox("workspace", true, &[]);
    assert_eq!(
        egress_plan("macos", Some(&open), OBSERVE),
        EgressPlan::WebProxyAdvisory
    );
    assert_eq!(
        egress_plan("linux", Some(&open), OBSERVE),
        EgressPlan::WebProxyAdvisory
    );
    assert_eq!(
        egress_plan("windows", Some(&open), OBSERVE),
        EgressPlan::NoProxy
    );
}

#[test]
fn a_web_policy_never_opens_network_that_the_sandbox_denies() {
    for mode in ["strict", "workspace"] {
        let denied = sandbox(mode, false, &[]);
        for os in ["macos", "windows", "linux"] {
            for web in [None, ENFORCE, OBSERVE] {
                assert_eq!(
                    egress_plan(os, Some(&denied), web),
                    EgressPlan::NoProxy,
                    "{mode} {os} {web:?}"
                );
            }
        }
    }
}

#[test]
fn switching_the_network_off_tells_the_command_it_is_denied_in_both_modes() {
    let net = |env: Vec<(String, String)>| {
        env.into_iter()
            .find(|(key, _)| key == "ELLMGATE_SANDBOX_NET")
            .map(|(_, value)| value)
    };
    for mode in ["strict", "workspace"] {
        let denied = sandbox(mode, false, &[]);
        let open = sandbox(mode, true, &[]);
        assert_eq!(
            net(proxy_env(Some(&denied), None, EgressPlan::NoProxy)).as_deref(),
            Some("denied"),
            "{mode}"
        );
        assert_eq!(
            net(proxy_env(Some(&open), None, EgressPlan::NoProxy)).as_deref(),
            Some("allowed"),
            "{mode}"
        );
    }
}

#[test]
fn a_web_policy_layers_onto_an_existing_host_allowlist() {
    let hosts = sandbox("workspace", true, &["api.example"]);
    assert_eq!(
        egress_plan("macos", Some(&hosts), ENFORCE),
        EgressPlan::HostAllowlistProxy
    );
    assert_eq!(
        egress_plan("windows", Some(&hosts), OBSERVE),
        EgressPlan::HostAllowlistProxy
    );
    assert_eq!(
        egress_plan("linux", Some(&hosts), ENFORCE),
        EgressPlan::HostAllowlistProxy
    );
}

#[test]
fn only_a_confined_linux_command_needs_the_namespace_bridge() {
    assert!(needs_namespace_bridge(
        "linux",
        EgressPlan::WebProxyConfined
    ));
    assert!(needs_namespace_bridge(
        "linux",
        EgressPlan::HostAllowlistProxy
    ));
    assert!(!needs_namespace_bridge(
        "linux",
        EgressPlan::WebProxyAdvisory
    ));
    assert!(!needs_namespace_bridge("linux", EgressPlan::NoProxy));
    for os in ["macos", "windows"] {
        assert!(!needs_namespace_bridge(os, EgressPlan::WebProxyConfined));
        assert!(!needs_namespace_bridge(os, EgressPlan::HostAllowlistProxy));
    }
}

fn local_services(value: Option<bool>) -> Value {
    let mut policy =
        serde_json::json!({ "enabled": true, "mode": "blocklist", "blockedDomains": [] });
    if let (Some(value), Some(object)) = (value, policy.as_object_mut()) {
        object.insert(String::from("allowLocalServices"), Value::Bool(value));
    }
    policy
}

#[test]
fn strict_mode_with_the_network_open_is_kept_to_the_internet_on_linux_and_macos() {
    let strict = sandbox("strict", true, &[]);
    let refused = local_services(Some(false));
    let unset = local_services(None);
    for os in ["linux", "macos"] {
        for policy in [None, Some(&refused), Some(&unset)] {
            assert_eq!(
                sandbox_egress_plan(os, Some(&strict), policy),
                EgressPlan::InternetOnlyProxy,
                "{os} {policy:?}"
            );
        }
        assert!(confines(EgressPlan::InternetOnlyProxy));
    }
    assert!(needs_namespace_bridge(
        "linux",
        EgressPlan::InternetOnlyProxy
    ));
    assert!(!needs_namespace_bridge(
        "macos",
        EgressPlan::InternetOnlyProxy
    ));
    assert_eq!(
        sandbox_egress_plan("windows", Some(&strict), Some(&refused)),
        EgressPlan::NoProxy
    );
}

#[test]
fn strict_mode_reaches_local_services_only_when_the_web_policy_allows_them() {
    let strict = sandbox("strict", true, &[]);
    let allowed = local_services(Some(true));
    for os in ["linux", "macos", "windows"] {
        assert_eq!(
            sandbox_egress_plan(os, Some(&strict), Some(&allowed)),
            EgressPlan::NoProxy,
            "{os}"
        );
    }
}

#[test]
fn internet_only_leaves_every_other_sandbox_plan_alone() {
    let refused = local_services(Some(false));
    let blocking = serde_json::json!({
        "enabled": true, "mode": "blocklist", "blockedDomains": ["a.test"], "allowLocalServices": false
    });
    let observing = serde_json::json!({
        "enabled": true, "mode": "blocklist", "blockedDomains": ["a.test"],
        "enforcement": "observe", "allowLocalServices": false
    });
    for os in ["linux", "macos"] {
        assert_eq!(
            sandbox_egress_plan(os, Some(&sandbox("workspace", true, &[])), Some(&refused)),
            EgressPlan::NoProxy
        );
        assert_eq!(
            sandbox_egress_plan(os, Some(&sandbox("strict", false, &[])), Some(&refused)),
            EgressPlan::NoProxy
        );
        assert_eq!(
            sandbox_egress_plan(os, Some(&sandbox("strict", true, &["a.example"])), None),
            EgressPlan::HostAllowlistProxy
        );
        assert_eq!(
            sandbox_egress_plan(os, Some(&sandbox("strict", true, &[])), Some(&blocking)),
            EgressPlan::WebProxyConfined
        );
        assert_eq!(
            sandbox_egress_plan(os, Some(&sandbox("strict", true, &[])), Some(&observing)),
            EgressPlan::InternetOnlyProxy
        );
        assert_eq!(
            sandbox_egress_plan(os, Some(&sandbox("off", true, &[])), Some(&refused)),
            EgressPlan::NoProxy
        );
        assert_eq!(sandbox_egress_plan(os, None, None), EgressPlan::NoProxy);
    }
}

#[test]
fn the_proxy_keeps_strict_mode_to_the_internet_whenever_it_confines_the_command() {
    let strict = sandbox("strict", true, &[]);
    let workspace = sandbox("workspace", true, &[]);
    let refused = local_services(Some(false));
    let allowed = local_services(Some(true));
    assert!(proxy_keeps_to_internet(
        EgressPlan::InternetOnlyProxy,
        Some(&strict),
        None
    ));
    for policy in [None, Some(&refused)] {
        assert!(proxy_keeps_to_internet(
            EgressPlan::WebProxyConfined,
            Some(&strict),
            policy
        ));
    }
    assert!(!proxy_keeps_to_internet(
        EgressPlan::WebProxyConfined,
        Some(&strict),
        Some(&allowed)
    ));
    assert!(!proxy_keeps_to_internet(
        EgressPlan::WebProxyConfined,
        Some(&workspace),
        Some(&refused)
    ));
    for plan in [
        EgressPlan::NoProxy,
        EgressPlan::HostAllowlistProxy,
        EgressPlan::WebProxyAdvisory,
    ] {
        assert!(
            !proxy_keeps_to_internet(plan, Some(&strict), Some(&refused)),
            "{plan:?}"
        );
    }
}

#[test]
fn an_internet_only_command_runs_behind_the_proxy() {
    let info = netproxy::ProxyInfo {
        http_port: 1000,
        socks_port: 1001,
        bridge: None,
        scope: netproxy::ProxyScope::InternetOnly,
        reach_local_services: false,
    };
    let strict = sandbox("strict", true, &[]);
    let env = proxy_env(Some(&strict), Some(&info), EgressPlan::InternetOnlyProxy);
    let value = |key: &str| env.iter().find(|(k, _)| k == key).map(|(_, v)| v.clone());
    assert_eq!(value("ELLMGATE_SANDBOX_NET").as_deref(), Some("proxy"));
    assert_eq!(
        value("HTTPS_PROXY").as_deref(),
        Some("http://127.0.0.1:1000")
    );
    assert_eq!(value("ELLMGATE_WEB_EGRESS"), None);
    let observed = netproxy::ProxyInfo {
        scope: netproxy::ProxyScope::WebPolicyOnly,
        ..info
    };
    let env = proxy_env(
        Some(&strict),
        Some(&observed),
        EgressPlan::InternetOnlyProxy,
    );
    assert_eq!(
        env.iter()
            .find(|(k, _)| k == "ELLMGATE_WEB_EGRESS")
            .map(|(_, v)| v.as_str()),
        Some("network-advisory")
    );
}

#[test]
fn proxy_env_labels_enforcement_strength_honestly() {
    let info = netproxy::ProxyInfo {
        http_port: 1000,
        socks_port: 1001,
        bridge: None,
        scope: netproxy::ProxyScope::WebPolicyOnly,
        reach_local_services: true,
    };
    let open = sandbox("workspace", true, &[]);
    let value = |env: &[(String, String)], key: &str| {
        env.iter().find(|(k, _)| k == key).map(|(_, v)| v.clone())
    };
    let confined = proxy_env(Some(&open), Some(&info), EgressPlan::WebProxyConfined);
    assert_eq!(
        value(&confined, "ELLMGATE_WEB_EGRESS").as_deref(),
        Some("network-enforced")
    );
    assert_eq!(
        value(&confined, "ELLMGATE_SANDBOX_NET").as_deref(),
        Some("proxy")
    );
    assert_eq!(
        value(&confined, "HTTPS_PROXY").as_deref(),
        Some("http://127.0.0.1:1000")
    );

    let advisory = proxy_env(None, Some(&info), EgressPlan::WebProxyAdvisory);
    assert_eq!(
        value(&advisory, "ELLMGATE_WEB_EGRESS").as_deref(),
        Some("network-advisory")
    );
    assert_eq!(
        value(&advisory, "ALL_PROXY").as_deref(),
        Some("socks5h://127.0.0.1:1001")
    );
    assert_eq!(value(&advisory, "ELLMGATE_SANDBOX_NET"), None);

    let sandboxed_advisory = proxy_env(Some(&open), Some(&info), EgressPlan::WebProxyAdvisory);
    assert_eq!(
        value(&sandboxed_advisory, "ELLMGATE_SANDBOX_NET").as_deref(),
        Some("allowed")
    );

    let no_proxy = proxy_env(Some(&open), None, EgressPlan::NoProxy);
    assert_eq!(value(&no_proxy, "HTTP_PROXY"), None);
    assert_eq!(value(&no_proxy, "ELLMGATE_WEB_EGRESS"), None);
}

#[test]
fn local_services_stay_reachable_unless_the_policy_literally_switches_them_off() {
    let policy = |value: Value| serde_json::json!({ "enabled": true, "allowLocalServices": value });
    assert!(allows_local_services(None));
    assert!(allows_local_services(Some(
        &serde_json::json!({ "enabled": true })
    )));
    assert!(allows_local_services(Some(&policy(Value::Bool(true)))));
    assert!(allows_local_services(Some(&policy(Value::Null))));
    assert!(allows_local_services(Some(&policy(serde_json::json!(
        "false"
    )))));
    assert!(allows_local_services(Some(&policy(serde_json::json!(0)))));
    assert!(!allows_local_services(Some(&policy(Value::Bool(false)))));
}

#[test]
fn only_a_confined_web_proxy_with_local_services_off_refuses_loopback() {
    let on = serde_json::json!({ "enabled": true, "mode": "allowlist" });
    let off =
        serde_json::json!({ "enabled": true, "mode": "allowlist", "allowLocalServices": false });
    assert!(!proxy_refuses_loopback(
        EgressPlan::WebProxyConfined,
        Some(&on)
    ));
    assert!(proxy_refuses_loopback(
        EgressPlan::WebProxyConfined,
        Some(&off)
    ));
    for plan in [
        EgressPlan::NoProxy,
        EgressPlan::HostAllowlistProxy,
        EgressPlan::WebProxyAdvisory,
    ] {
        assert!(!proxy_refuses_loopback(plan, Some(&off)), "{plan:?}");
        assert!(!proxy_refuses_loopback(plan, Some(&on)), "{plan:?}");
    }
}

#[test]
fn a_proxy_only_launch_keeps_the_shell_invocation_and_its_command_transport() {
    let shell = crate::shell_cwd_probe::test_support::bash_shell();
    let raw =
        crate::tools::shell_invocation::direct(&shell, "printf '%s' \"$HTTP_PROXY\"").unwrap();
    let prepared = unsandboxed_prepared(
        &raw,
        vec![(
            String::from("HTTP_PROXY"),
            String::from("http://127.0.0.1:9"),
        )],
        None,
    );
    assert_eq!(prepared.args, raw.args);
    assert!(!prepared.args.iter().any(|arg| arg == "printf"));
    let output = prepared
        .std_command()
        .stdin(std::process::Stdio::null())
        .output()
        .unwrap();
    assert_eq!(
        String::from_utf8_lossy(&output.stdout),
        "http://127.0.0.1:9"
    );
}

#[cfg(target_os = "windows")]
#[test]
fn a_proxy_only_cmd_launch_uses_the_verbatim_command_line_not_dash_c() {
    let cmd = crate::tools::trusted_program::shell_program("cmd.exe").unwrap();
    let raw = crate::tools::shell_invocation::direct(&cmd, "echo \"a b\" ^& x").unwrap();
    let prepared = unsandboxed_prepared(&raw, Vec::new(), None);
    assert!(!prepared.args.iter().any(|arg| arg == "-c"));
    let output = prepared
        .std_command()
        .stdin(std::process::Stdio::null())
        .output()
        .unwrap();
    assert_eq!(
        String::from_utf8_lossy(&output.stdout).trim_end(),
        "\"a b\" & x"
    );
}

#[test]
fn an_enrolled_device_whose_provisioned_folder_or_state_is_missing_is_refused() {
    let base = crate::test_workspace_guard::isolated_dir("sandbox-missing-state");
    let missing = base.join("renamed-away");
    let empty = base.join("managed");
    std::fs::create_dir_all(&empty).unwrap();
    assert!(matches!(
        load_sandbox_state(None, Enrolment::Enrolled),
        SandboxState::Tampered
    ));
    assert!(matches!(
        load_sandbox_state(Some(&missing), Enrolment::Enrolled),
        SandboxState::Tampered
    ));
    assert!(matches!(
        load_sandbox_state(Some(&empty), Enrolment::Enrolled),
        SandboxState::Tampered
    ));
    let _ = std::fs::remove_dir_all(&base);
}

#[test]
fn a_device_with_no_enrolment_and_no_policy_stays_unmanaged() {
    let base = crate::test_workspace_guard::isolated_dir("sandbox-unenrolled");
    let missing = base.join("never-provisioned");
    let empty = base.join("managed");
    std::fs::create_dir_all(&empty).unwrap();
    assert!(matches!(
        load_sandbox_state(None, Enrolment::None),
        SandboxState::Unmanaged
    ));
    assert!(matches!(
        load_sandbox_state(Some(&missing), Enrolment::None),
        SandboxState::Unmanaged
    ));
    assert!(matches!(
        load_sandbox_state(Some(&empty), Enrolment::None),
        SandboxState::Unmanaged
    ));
    let _ = std::fs::remove_dir_all(&base);
}

#[test]
fn an_unreadable_console_setting_counts_as_enrolled() {
    let none: Result<Option<()>, ()> = Ok(None);
    let invalid: Result<Option<()>, ()> = Err(());
    let resolved: Result<Option<()>, ()> = Ok(Some(()));
    assert_eq!(Enrolment::from_console(&none), Enrolment::None);
    assert_eq!(Enrolment::from_console(&invalid), Enrolment::Enrolled);
    assert_eq!(Enrolment::from_console(&resolved), Enrolment::Enrolled);
}

#[test]
fn the_windows_sandbox_runs_powershell_only_as_a_sandbox_account_in_unconfined_workspace_mode() {
    for network in [true, false] {
        for web in [None, OBSERVE] {
            assert_eq!(
                windows_shell_for(
                    &sandbox("workspace", network, &[]),
                    web,
                    windows::SandboxAccounts::Absent
                ),
                "cmd.exe"
            );
        }
    }
    assert_eq!(
        windows_shell_for(
            &sandbox("workspace", false, &[]),
            None,
            windows::SandboxAccounts::Installed
        ),
        "powershell.exe"
    );
    let cases = [
        (sandbox("workspace", true, &[]), None, "powershell.exe"),
        (sandbox("workspace", false, &[]), None, "powershell.exe"),
        (sandbox("strict", true, &[]), None, "cmd.exe"),
        (sandbox("strict", true, &[]), OBSERVE, "cmd.exe"),
        (sandbox("strict", false, &[]), None, "cmd.exe"),
        (
            sandbox("workspace", true, &["api.example"]),
            None,
            "cmd.exe",
        ),
        (sandbox("strict", false, &["api.example"]), None, "cmd.exe"),
        (sandbox("workspace", true, &[]), ENFORCE, "cmd.exe"),
        (sandbox("workspace", true, &[]), OBSERVE, "powershell.exe"),
        (sandbox("strict", false, &[]), ENFORCE, "cmd.exe"),
    ];
    for (spec, web, shell) in cases {
        assert_eq!(
            windows_shell_for(&spec, web, windows::SandboxAccounts::Installed),
            shell,
            "{spec:?} {web:?}"
        );
    }
}

fn strict_stored() -> StoredState {
    StoredState {
        entries: vec![
            serde_json::from_value(serde_json::json!({
                "scope": "user",
                "scopeId": "u1",
                "spec": { "mode": "strict", "allowNetwork": false, "allowHosts": [], "allowPaths": [] }
            }))
            .unwrap(),
        ],
        ..StoredState::default()
    }
}

#[test]
fn an_unsigned_policy_on_an_enrolled_device_without_its_device_key_is_refused() {
    let base = crate::test_workspace_guard::isolated_dir("sandbox-unsigned-enrolled");
    let dir = base.join("managed");
    std::fs::create_dir_all(&dir).unwrap();
    state::write_state(&dir, None, &strict_stored()).unwrap();
    assert!(matches!(
        load_sandbox_state(Some(&dir), Enrolment::Enrolled),
        SandboxState::Tampered
    ));
    assert!(matches!(
        load_sandbox_state(Some(&dir), Enrolment::None),
        SandboxState::Resolved(_)
    ));
    let _ = std::fs::remove_dir_all(&base);
}

#[test]
fn a_policy_signed_before_the_purpose_labels_is_refused_until_provisioning_rewrites_it() {
    let base = crate::test_workspace_guard::isolated_dir("sandbox-unmigrated");
    let dir = base.join("managed");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join(crate::local_integrity::TEST_KEY_FILE), "test-key").unwrap();
    let preference = policy::SandboxSpec {
        mode: String::from("workspace"),
        allow_network: false,
        allow_hosts: Vec::new(),
        allow_paths: Vec::new(),
    };
    let legacy = StoredState {
        local_preference: Some(preference.clone()),
        ..strict_stored()
    };
    state::write_unlabelled_for_tests(&dir, "test-key", &legacy);
    assert!(matches!(
        load_sandbox_state(Some(&dir), Enrolment::Enrolled),
        SandboxState::Tampered
    ));
    let data = serde_json::json!({ "user": { "id": "u1" } });
    persist_state(&dir, Some("test-key"), &[], &data).unwrap();
    match state::load_state(&dir, Signing::Required) {
        StateLoad::Valid(migrated) => assert_eq!(migrated.local_preference, Some(preference)),
        _ => panic!("expected the rewritten state to verify"),
    }
    assert!(matches!(
        load_sandbox_state(Some(&dir), Enrolment::Enrolled),
        SandboxState::Resolved(_)
    ));
    let _ = std::fs::remove_dir_all(&base);
}

fn protected_for(engine: Option<&str>, helper: Option<&str>) -> Vec<windows_roots::Protected> {
    windows_protected_programs(
        Path::new(r"C:\Users\u\AppData\Local\Ellmgate\managed"),
        Path::new(r"C:\Users\u\AppData\Local\Ellmgate\managed-sandbox\ws-1"),
        None,
        &windows::Programs {
            engine: engine.map(std::path::PathBuf::from),
            helper: helper.map(std::path::PathBuf::from),
        },
        &|_| None,
    )
}

fn names(
    protected: &[windows_roots::Protected],
    path: &str,
    protects: windows_roots::Protects,
) -> bool {
    protected.contains(&windows_roots::Protected {
        path: path.to_string(),
        protects,
    })
}

fn refuses(protected: &[windows_roots::Protected], root: &str) -> bool {
    windows_roots::refuse_covering_roots(&[root.to_string()], protected).is_err()
}

const INSTALLED: &str = r"C:\Users\u\AppData\Local\Programs\Ellmgate";

#[test]
fn the_engine_folder_is_protected_when_the_helper_sits_beside_it() {
    let protected = protected_for(
        Some(r"C:\Users\u\AppData\Local\Programs\Ellmgate\ellmgate-engine.exe"),
        Some(r"C:\Users\u\AppData\Local\Programs\Ellmgate\ellmgate-sandbox.exe"),
    );
    assert!(names(
        &protected,
        INSTALLED,
        windows_roots::Protects::EngineProgram
    ));
    assert!(names(
        &protected,
        INSTALLED,
        windows_roots::Protects::SandboxHelper
    ));
    assert_eq!(
        windows_roots::helper_protected_paths(&protected)
            .iter()
            .filter(|path| path.as_str() == INSTALLED)
            .count(),
        1
    );
    for root in [
        INSTALLED,
        r"C:\Users\u\AppData\Local\Programs\Ellmgate\",
        r"C:\Users\u\AppData\Local\Programs",
    ] {
        assert!(refuses(&protected, root), "{root}");
    }
    assert!(!refuses(
        &protected,
        r"C:\Users\u\AppData\Local\Programs\Other"
    ));
}

#[test]
fn an_overridden_helper_elsewhere_leaves_the_engine_folder_protected() {
    let engine_folder = r"D:\src\ellmgate\target\debug";
    let helper_folder = r"D:\tools\sandbox-build";
    let protected = protected_for(
        Some(r"D:\src\ellmgate\target\debug\ellmgate-engine.exe"),
        Some(r"D:\tools\sandbox-build\ellmgate-sandbox.exe"),
    );
    assert!(names(
        &protected,
        engine_folder,
        windows_roots::Protects::EngineProgram
    ));
    assert!(names(
        &protected,
        helper_folder,
        windows_roots::Protects::SandboxHelper
    ));
    assert!(!names(
        &protected,
        helper_folder,
        windows_roots::Protects::EngineProgram
    ));
    assert!(
        windows_roots::helper_protected_paths(&protected)
            .iter()
            .any(|path| path == engine_folder)
    );
    for root in [
        engine_folder,
        r"D:\src\ellmgate\target",
        helper_folder,
        r"D:\tools",
    ] {
        assert!(refuses(&protected, root), "{root}");
    }
    assert!(!refuses(&protected, r"D:\src\ellmgate\workspace"));
}

#[test]
fn a_helper_found_on_the_path_leaves_the_engine_folder_protected() {
    let protected = protected_for(
        Some(r"C:\dev\engine\ellmgate-engine.exe"),
        Some(r"C:\Users\u\.cargo\bin\ellmgate-sandbox.exe"),
    );
    assert!(names(
        &protected,
        r"C:\dev\engine",
        windows_roots::Protects::EngineProgram
    ));
    assert!(names(
        &protected,
        r"C:\Users\u\.cargo\bin",
        windows_roots::Protects::SandboxHelper
    ));
    assert!(refuses(&protected, r"C:\dev\engine"));
    assert!(refuses(&protected, r"C:\Users\u\.cargo"));
}

#[test]
fn without_a_helper_the_engine_folder_is_still_protected() {
    let protected = protected_for(Some(r"C:\dev\engine\ellmgate-engine.exe"), None);
    assert!(names(
        &protected,
        r"C:\dev\engine",
        windows_roots::Protects::EngineProgram
    ));
    assert!(
        !protected
            .iter()
            .any(|entry| entry.protects == windows_roots::Protects::SandboxHelper)
    );
    assert!(refuses(&protected, r"C:\dev\engine"));
}

#[test]
fn without_either_program_no_program_folder_is_named() {
    let protected = protected_for(None, None);
    assert!(!protected.iter().any(|entry| matches!(
        entry.protects,
        windows_roots::Protects::EngineProgram | windows_roots::Protects::SandboxHelper
    )));
}

#[test]
fn the_engine_program_is_this_process_image() {
    let engine = windows::programs().engine.expect("engine image path");
    assert!(engine.is_absolute());
    assert!(engine.is_file());
}
