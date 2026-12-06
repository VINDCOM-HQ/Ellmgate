use super::*;

#[test]
fn the_listening_announcement_is_one_line_of_the_shared_type() {
    let announcement = NetproxyAnnouncement::Listening(NetproxyListeners {
        http: String::from("127.0.0.1:1"),
        socks: String::from("127.0.0.1:2"),
        unix: path_text(Some(std::path::Path::new("/tmp/e/http.sock"))),
        unix_socks: None,
    });
    let line = announcement_line(&announcement).unwrap();
    assert!(!line.contains('\n'));
    let parsed: NetproxyAnnouncement = serde_json::from_str(&line).unwrap();
    assert_eq!(parsed, announcement);
    let value: serde_json::Value = serde_json::from_str(&line).unwrap();
    assert_eq!(value["event"], "listening");
    assert_eq!(value["unix"], "/tmp/e/http.sock");
    assert!(value.get("unixSocks").is_none());
}

#[test]
fn a_pack_digest_mismatch_is_announced_as_its_typed_event() {
    let error = anyhow::Error::new(web_policy::PackDigestMismatch(
        ellmgate_engine_api::netproxy::NetproxyPack::ThreatFeedPack,
    ))
    .context("loading --web-policy-stdin");
    let announcement = pack_rejection(&error).unwrap();
    let value: serde_json::Value =
        serde_json::from_str(&announcement_line(&announcement).unwrap()).unwrap();
    assert_eq!(
        value,
        serde_json::json!({ "event": "pack_digest_mismatch", "pack": "threat_feed_pack" })
    );
    assert!(pack_rejection(&anyhow::anyhow!("listening failed")).is_none());
}

#[cfg(unix)]
#[test]
fn only_a_leading_sandbox_shim_argument_selects_the_shim() {
    let owned = |values: &[&str]| values.iter().map(|value| value.to_string()).collect();
    assert_eq!(
        shim_arguments(Ok(owned(&["sandbox-shim", "--port", "1"]))),
        Some(owned(&["--port", "1"]))
    );
    assert_eq!(
        shim_arguments(Ok(owned(&["sandbox-shim"]))),
        Some(Vec::new())
    );
    assert_eq!(
        shim_arguments(Ok(owned(&["--allow-host", "sandbox-shim"]))),
        None
    );
    assert_eq!(shim_arguments(Ok(Vec::new())), None);
    assert_eq!(
        shim_arguments(Err(ellmgate_process_self::NonUnicodeArgument {
            position: 1
        })),
        None
    );
}

#[test]
fn a_release_proxy_ignores_rust_log_and_takes_the_engine_level() {
    assert_eq!(
        log_directive(Some("debug"), Some("trace".into()), true),
        "ellmgate_netproxy=debug"
    );
    assert_eq!(
        log_directive(None, Some("trace".into()), true),
        "ellmgate_netproxy=info"
    );
}

#[test]
fn a_development_proxy_keeps_rust_log() {
    assert_eq!(
        log_directive(Some("warn"), Some("trace".into()), false),
        "trace"
    );
    assert_eq!(
        log_directive(Some("warn"), Some(" ".into()), false),
        "ellmgate_netproxy=warn"
    );
    assert_eq!(
        log_directive(Some("error"), None, false),
        "ellmgate_netproxy=error"
    );
}
