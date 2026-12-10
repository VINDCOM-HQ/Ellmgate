const GATED: &[(&str, &[&str])] = &[
    ("sandbox/windows.rs", &["ELLMGATE_SANDBOX_BIN"]),
    ("sandbox/netproxy.rs", &["ELLMGATE_NETPROXY_BIN"]),
    (
        "enrollment/console.rs",
        &[
            "ELLMGATE_ADMIN_CONSOLE_URL",
            "NODE_ENV",
            "TLS_CERT",
            "ELLMGATE_REQUIRE_HTTPS",
        ],
    ),
    ("auth.rs", &["ELLMGATE_ALLOW_NONLOOPBACK"]),
    (
        "enrollment/elevation.rs",
        &["ELLMGATE_TEST_ASSUME_ADMINISTRATOR"],
    ),
    ("config_get.rs", &["ELLMGATE_PERMISSION", "XDG_CACHE_HOME"]),
    (
        "config.rs",
        &[
            "ELLMGATE_CONFIG_DIR",
            "ELLMGATE_CONFIG",
            "ELLMGATE_CONFIG_CONTENT",
            "XDG_STATE_HOME",
            "XDG_CONFIG_HOME",
            "ELLMGATE_VERSION",
        ],
    ),
    ("system_prompt.rs", &["ELLMGATE_CONFIG_DIR"]),
    (
        "gateway.rs",
        &["ELLMGATE_GATEWAY_URL", "ELLMGATE_GATEWAY_TOKEN"],
    ),
    (
        "prompt.rs",
        &["ELLMGATE_GATEWAY_URL", "ELLMGATE_GATEWAY_TOKEN"],
    ),
    ("declarative/plugins.rs", &["ELLMGATE_GATEWAY_URL"]),
    (
        "storage.rs",
        &[
            "ELLMGATE_ADMIN_CONSOLE_URL",
            "LOCALAPPDATA",
            "XDG_DATA_HOME",
        ],
    ),
    (
        "network_proxy.rs",
        &[
            "HTTPS_PROXY",
            "https_proxy",
            "HTTP_PROXY",
            "http_proxy",
            "ALL_PROXY",
            "all_proxy",
            "NO_PROXY",
            "no_proxy",
        ],
    ),
    ("retention.rs", &["ELLMGATE_LOCAL_SESSION_RETENTION_DAYS"]),
    ("managed_overlay.rs", &["ELLMGATE_DEV_PROVIDERS"]),
    ("session_export/sanitise.rs", &["HOME", "USERPROFILE"]),
    ("session_cwd.rs", &["HOME"]),
];

const ACCOUNT_LABEL_SITES: &[&str] =
    &["runtime_auth.rs", "storage.rs", "audit.rs", "config_get.rs"];

#[test]
fn account_labels_come_from_the_operating_system_accessor() {
    let offenders: Vec<_> = ACCOUNT_LABEL_SITES
        .iter()
        .filter(|file| {
            let source = production_source(file);
            ["\"USER\"", "\"USERNAME\"", "\"LOGNAME\""]
                .iter()
                .any(|name| source.contains(name))
        })
        .collect();
    assert!(offenders.is_empty(), "{offenders:?}");
}

#[cfg(not(debug_assertions))]
#[test]
fn a_release_build_takes_the_account_name_from_the_operating_system() {
    assert_eq!(
        crate::config::os_account_name(),
        ellmgate_local_storage::os_account::account_name().ok()
    );
}

fn production_source(relative: &str) -> String {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("src")
        .join(relative);
    let text = std::fs::read_to_string(&path).expect("engine source");
    let end = text.find("\n#[cfg(test)]\nmod ").unwrap_or(text.len());
    text[..end].to_string()
}

#[test]
fn release_settings_are_read_only_through_the_debug_only_accessor() {
    let mut offenders = Vec::new();
    for (file, names) in GATED {
        let source = production_source(file);
        for name in *names {
            for reader in ["env::var(", "env::var_os("] {
                if source.contains(&format!("{reader}\"{name}\"")) {
                    offenders.push(format!("{file}: {name}"));
                }
            }
        }
    }
    assert!(offenders.is_empty(), "{offenders:?}");
}

#[cfg(not(debug_assertions))]
#[test]
fn a_release_build_requires_an_https_console() {
    assert!(crate::enrollment::console::is_production());
}
