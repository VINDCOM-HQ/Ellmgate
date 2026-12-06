use super::*;

fn mk_entry(scope: &str, scope_id: &str, mode: &str, allow_network: bool) -> SandboxEntry {
    SandboxEntry {
        scope: scope.to_string(),
        scope_id: scope_id.to_string(),
        spec: SandboxSpec {
            mode: mode.to_string(),
            allow_network,
            allow_hosts: vec![],
            allow_paths: vec![],
        },
    }
}

#[test]
fn validate_mode_rejects_unknown() {
    assert!(validate_mode("off").is_ok());
    assert!(validate_mode("workspace").is_ok());
    assert!(validate_mode("strict").is_ok());
    assert!(validate_mode("root").is_err());
    assert!(validate_mode("").is_err());
    assert!(validate_mode("OFF").is_err());
}

#[test]
fn validate_host_rejects_bad_chars() {
    assert!(validate_host("example.com").is_ok());
    assert!(validate_host("192.168.0.1").is_ok());
    assert!(validate_host("[::1]").is_ok());
    assert!(validate_host("host-with-hyphen.example").is_ok());
    assert!(validate_host("").is_err());
    assert!(validate_host("bad host").is_err());
    assert!(validate_host("bad\nhost").is_err());
    assert!(validate_host("bad\0host").is_err());
    assert!(validate_host(&"a".repeat(300)).is_err());
}

#[test]
fn validate_path_requires_absolute() {
    assert!(validate_path("/home/user").is_ok());
    assert!(validate_path("C:\\Users\\alice").is_ok());
    assert!(validate_path("C:/Users/alice").is_ok());
    assert!(validate_path("relative/path").is_err());
    assert!(validate_path("").is_err());
    assert!(validate_path("/path/with/../traversal").is_err());
    assert!(validate_path("/bad\npath").is_err());
}

#[test]
fn validate_spec_caps_list_lengths() {
    let hosts: Vec<String> = (0..200).map(|i| format!("h{}.example.com", i)).collect();
    let spec = SandboxSpec {
        mode: "strict".to_string(),
        allow_network: false,
        allow_hosts: hosts,
        allow_paths: vec![],
    };
    assert!(validate_spec(&spec).is_err());
}

#[test]
fn validate_spec_deduplicates() {
    let spec = SandboxSpec {
        mode: "strict".to_string(),
        allow_network: false,
        allow_hosts: vec!["a.example".into(), "a.example".into(), "b.example".into()],
        allow_paths: vec!["/a".into(), "/a".into()],
    };
    let out = validate_spec(&spec).unwrap();
    assert_eq!(out.allow_hosts.len(), 2);
    assert_eq!(out.allow_paths.len(), 1);
}

#[test]
fn resolve_falls_back_to_local_pref_when_no_entries() {
    let pref = SandboxSpec {
        mode: "workspace".to_string(),
        allow_network: true,
        allow_hosts: vec![],
        allow_paths: vec![],
    };
    let r = resolve_from_matches(&[], Some(&pref));
    assert!(!r.enforced);
    assert_eq!(r.spec.mode, "workspace");
    assert_eq!(r.enforced_by.as_deref(), Some("local"));
}

#[test]
fn resolve_returns_default_off_when_nothing_applies() {
    let r = resolve_from_matches(&[], None);
    assert!(!r.enforced);
    assert_eq!(r.spec.mode, "off");
}

#[test]
fn resolve_picks_most_restrictive_across_entries() {
    let entries = vec![
        mk_entry("user", "u1", "workspace", true),
        mk_entry("group", "engineers", "strict", false),
    ];
    let r = resolve_from_matches(&entries, None);
    assert!(r.enforced);
    assert_eq!(r.spec.mode, "strict");
    assert!(!r.spec.allow_network);
}

#[test]
fn resolve_reports_top_scope_as_enforced_by() {
    let entries = vec![
        mk_entry("user", "u1", "strict", false),
        mk_entry("hostname", "host-1", "workspace", true),
    ];
    let r = resolve_from_matches(&entries, None);
    assert!(r.enforced);
    assert_eq!(r.spec.mode, "strict");
    assert_eq!(r.enforced_by.as_deref(), Some("hostname"));
    assert_eq!(r.enforced_by_detail.as_deref(), Some("host-1"));
}

#[test]
fn resolve_local_can_only_tighten_enforced() {
    let entries = vec![mk_entry("group", "eng", "workspace", true)];
    let weak_pref = SandboxSpec {
        mode: "off".to_string(),
        allow_network: true,
        allow_hosts: vec![],
        allow_paths: vec![],
    };
    let r = resolve_from_matches(&entries, Some(&weak_pref));
    assert_eq!(r.spec.mode, "workspace");

    let strong_pref = SandboxSpec {
        mode: "strict".to_string(),
        allow_network: false,
        allow_hosts: vec![],
        allow_paths: vec![],
    };
    let r = resolve_from_matches(&entries, Some(&strong_pref));
    assert_eq!(r.spec.mode, "strict");
    assert!(!r.spec.allow_network);
}

#[test]
fn resolve_ignores_malformed_entries() {
    let entries = vec![
        mk_entry("user", "u1", "workspace", true),
        mk_entry("group", "eng", "bogus-mode", false),
    ];
    let r = resolve_from_matches(&entries, None);
    assert!(r.enforced);
    assert_eq!(r.spec.mode, "workspace");
}

#[test]
fn merge_spec_intersects_allow_lists() {
    let a = SandboxSpec {
        mode: "strict".to_string(),
        allow_network: true,
        allow_hosts: vec!["a.example".into(), "b.example".into()],
        allow_paths: vec!["/a".into(), "/b".into()],
    };
    let b = SandboxSpec {
        mode: "strict".to_string(),
        allow_network: true,
        allow_hosts: vec!["b.example".into(), "c.example".into()],
        allow_paths: vec!["/b".into(), "/c".into()],
    };
    let merged = merge_spec(&a, &b);
    assert_eq!(merged.allow_hosts, vec!["b.example".to_string()]);
    assert_eq!(merged.allow_paths, vec!["/b".to_string()]);
}

#[test]
fn deserialise_malformed_state_returns_default() {
    let result: Result<StoredState, _> = serde_json::from_str("\"oops\"");
    assert!(result.is_err());
}

#[test]
fn roundtrip_preserves_preference() {
    let spec = SandboxSpec {
        mode: "strict".to_string(),
        allow_network: false,
        allow_hosts: vec!["a.example".into()],
        allow_paths: vec!["/opt/app".into()],
    };
    let validated = validate_spec(&spec).unwrap();
    let json = serde_json::to_string(&validated).unwrap();
    let back: SandboxSpec = serde_json::from_str(&json).unwrap();
    assert_eq!(validated, back);
}

#[test]
fn atomic_write_uses_tempdir() {
    let tmp = std::env::temp_dir().join(format!("ellmgate-sandbox-test-{}", uuid_v4()));
    std::fs::create_dir_all(&tmp).unwrap();
    unsafe {
        std::env::set_var("SANDBOX_STATE_DIR_OVERRIDE", &tmp);
    }
    let state = StoredState {
        local_preference: Some(SandboxSpec {
            mode: "workspace".into(),
            allow_network: true,
            allow_hosts: vec![],
            allow_paths: vec![],
        }),
        ..StoredState::default()
    };
    write_state_atomic(&state).unwrap();
    let back = read_state();
    assert_eq!(
        back.local_preference.as_ref().map(|p| p.mode.as_str()),
        Some("workspace")
    );
    let written = std::fs::read_to_string(state_path().unwrap()).unwrap();
    assert!(!tmp.join(".config-key").exists());
    std::fs::write(
        state_path().unwrap(),
        written.replace("\"workspace\"", "\"off\""),
    )
    .unwrap();
    assert!(read_state().local_preference.is_none());
    let forged_key = compute_hmac(
        &serialise_body(&state).unwrap(),
        &ellmgate_local_storage::device_key::subkey_hex(
            &[9u8; 32],
            ellmgate_local_storage::device_key::Purpose::ManagedConfigIntegrity,
        ),
    );
    let forged = serde_json::to_string(&SignedEnvelope {
        version: STATE_SCHEMA_VERSION,
        state: &state,
        sig: forged_key,
    })
    .unwrap();
    std::fs::write(state_path().unwrap(), forged).unwrap();
    assert!(read_state().local_preference.is_none());
    unsafe {
        std::env::remove_var("SANDBOX_STATE_DIR_OVERRIDE");
    }
    let _ = std::fs::remove_dir_all(&tmp);
}

fn uuid_v4() -> String {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("{:x}", nanos)
}

#[test]
fn serialise_body_matches_typescript_canonical_form() {
    let state = StoredState::default();
    let body = serialise_body(&state).unwrap();
    let expected = r#"{"version":1,"state":{"entries":[],"updatedAt":0,"userId":null,"groupIds":[],"hostname":null,"localPreference":null}}"#;
    assert_eq!(body, expected);
}

#[test]
fn the_state_mac_is_the_engine_sandbox_state_purpose_mac() {
    let body = r#"{"version":1,"state":{"entries":[],"updatedAt":0,"userId":null,"groupIds":[],"hostname":null,"localPreference":null}}"#;
    let key = "test-key";
    let sig = compute_hmac(body, key);
    assert_ne!(
        sig,
        "89f7029df77bfb002e8ba5287a3e5bb9ac4098c29d7f9a54b4568f027d38245b"
    );
    assert_eq!(
        Some(sig),
        ellmgate_local_storage::device_key::unlabelled_mac_hex(
            key,
            &format!(
                "{}{body}",
                ellmgate_local_storage::device_key::MacPurpose::SandboxState.label()
            )
        )
    );
}

#[test]
fn device_integrity_key_matches_the_platform_core_vector() {
    let root: [u8; 32] = std::array::from_fn(|index| index as u8);
    assert_eq!(
        ellmgate_local_storage::device_key::subkey_hex(
            &root,
            ellmgate_local_storage::device_key::Purpose::ManagedConfigIntegrity,
        ),
        "1bf7cbb45595eac5a796f62687ac01bd5c711b00c63d5898228c1acac3d96b26"
    );
}

#[test]
fn the_sandbox_spec_crosses_ipc_in_camel_case_only() {
    let camel = serde_json::json!({
        "mode": "workspace",
        "allowNetwork": false,
        "allowHosts": ["example.com"],
        "allowPaths": []
    });
    let spec: Result<SandboxSpec, _> = serde_json::from_value(camel.clone());
    assert!(spec.is_ok());
    assert_eq!(
        spec.ok().and_then(|spec| serde_json::to_value(spec).ok()),
        Some(camel)
    );
    let snake = serde_json::json!({ "mode": "off", "allow_network": true });
    assert!(serde_json::from_value::<SandboxSpec>(snake).is_err());
}

#[test]
fn an_unavailable_adapter_is_reported_by_a_closed_code() {
    let status = build_status(
        &StoredState::default(),
        SandboxStatusProbe {
            available: false,
            name: Some("bwrap".to_string()),
            reason: Some(SandboxUnavailableReason::AdapterNotInstalled),
        },
    );
    let wire = serde_json::to_value(&status).expect("serialises");
    assert_eq!(wire["unavailableReason"], "adapter_not_installed");
    assert_eq!(
        serde_json::to_value(SandboxUnavailableReason::UnsupportedPlatform).expect("serialises"),
        "unsupported_platform"
    );
}

#[test]
fn the_probe_maps_each_adapter_state_to_a_closed_reason() {
    let missing = probe_from(None);
    assert!(!missing.available);
    assert_eq!(missing.name, None);
    assert_eq!(
        missing.reason,
        Some(SandboxUnavailableReason::UnsupportedPlatform)
    );

    let absent = probe_from(Some(AdapterProbe {
        name: "bwrap",
        installed: false,
    }));
    assert!(!absent.available);
    assert_eq!(absent.name.as_deref(), Some("bwrap"));
    assert_eq!(
        absent.reason,
        Some(SandboxUnavailableReason::AdapterNotInstalled)
    );

    let present = probe_from(Some(AdapterProbe {
        name: "bwrap",
        installed: true,
    }));
    assert!(present.available);
    assert_eq!(present.reason, None);
}
