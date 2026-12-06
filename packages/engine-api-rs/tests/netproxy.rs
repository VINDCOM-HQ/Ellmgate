use ellmgate_engine_api::netproxy::{
    NetproxyAnnouncement, NetproxyEventKind, NetproxyListeners, NetproxyPack,
    NetproxyPackRejection, NetproxyProto, WebDecision, WebDecisionDetail, WebDecisionReason,
    WebDecisionRecord,
};
use serde_json::{Value, json};

fn to_value<T: serde::Serialize>(value: &T) -> Value {
    serde_json::to_value(value).unwrap_or_else(|error| panic!("serialise: {error}"))
}

#[test]
fn event_kinds_and_protocols_use_snake_case_wire_names() {
    let kinds = [
        (NetproxyEventKind::Listening, "listening"),
        (NetproxyEventKind::Accept, "accept"),
        (NetproxyEventKind::AcceptDropped, "accept_dropped"),
        (NetproxyEventKind::ConnectAllowed, "connect_allowed"),
        (NetproxyEventKind::ConnectDenied, "connect_denied"),
        (NetproxyEventKind::ConnectWouldDeny, "connect_would_deny"),
        (NetproxyEventKind::Error, "error"),
        (NetproxyEventKind::Shutdown, "shutdown"),
    ];
    for (kind, wire) in kinds {
        assert_eq!(to_value(&kind), json!(wire));
        assert_eq!(kind.as_str(), wire);
    }
    assert_eq!(to_value(&NetproxyProto::Http), json!("http"));
    assert_eq!(to_value(&NetproxyProto::Socks5), json!("socks5"));
}

#[test]
fn the_listening_announcement_round_trips_with_its_tag() {
    let announcement = NetproxyAnnouncement::Listening(NetproxyListeners {
        http: String::from("127.0.0.1:44889"),
        socks: String::from("127.0.0.1:44891"),
        unix: Some(String::from("/tmp/e/http.sock")),
        unix_socks: Some(String::from("/tmp/e/socks.sock")),
    });
    let value = to_value(&announcement);
    assert_eq!(
        value,
        json!({
            "event": "listening",
            "http": "127.0.0.1:44889",
            "socks": "127.0.0.1:44891",
            "unix": "/tmp/e/http.sock",
            "unixSocks": "/tmp/e/socks.sock"
        })
    );
    let parsed: NetproxyAnnouncement =
        serde_json::from_value(value).unwrap_or_else(|error| panic!("parse: {error}"));
    assert_eq!(parsed, announcement);
}

#[test]
fn a_listening_announcement_without_unix_sockets_omits_them() {
    let announcement = NetproxyAnnouncement::Listening(NetproxyListeners {
        http: String::from("127.0.0.1:1"),
        socks: String::from("127.0.0.1:2"),
        unix: None,
        unix_socks: None,
    });
    assert_eq!(
        to_value(&announcement),
        json!({ "event": "listening", "http": "127.0.0.1:1", "socks": "127.0.0.1:2" })
    );
}

#[test]
fn another_event_is_not_a_listening_announcement() {
    let parsed = serde_json::from_str::<NetproxyAnnouncement>(
        r#"{"event":"connect","http":"127.0.0.1:1","socks":"127.0.0.1:2"}"#,
    );
    assert!(parsed.is_err());
}

#[test]
fn web_decisions_carry_only_the_host_reason_and_detail() {
    let denied = WebDecision::ConnectDenied(WebDecisionRecord {
        host: String::from("facebook.com"),
        reason: WebDecisionReason::WebPolicy,
        detail: Some(WebDecisionDetail::Policy),
        category_id: None,
    });
    assert_eq!(
        to_value(&denied),
        json!({ "event": "connect_denied", "host": "facebook.com", "reason": "web_policy", "detail": "policy" })
    );
    let observed = WebDecision::ConnectWouldDeny(WebDecisionRecord {
        host: String::from("reddit.com"),
        reason: WebDecisionReason::WebPolicy,
        detail: None,
        category_id: None,
    });
    assert_eq!(
        to_value(&observed),
        json!({ "event": "connect_would_deny", "host": "reddit.com", "reason": "web_policy" })
    );
    assert_eq!(denied.kind(), NetproxyEventKind::ConnectDenied);
    assert_eq!(observed.kind(), NetproxyEventKind::ConnectWouldDeny);
    assert_eq!(denied.record().host, "facebook.com");
    let category = WebDecision::ConnectDenied(WebDecisionRecord {
        host: String::from("adult.example"),
        reason: WebDecisionReason::WebPolicy,
        detail: Some(WebDecisionDetail::Category),
        category_id: Some(String::from("adult")),
    });
    assert_eq!(
        to_value(&category),
        json!({ "event": "connect_denied", "host": "adult.example", "reason": "web_policy", "detail": "category", "categoryId": "adult" })
    );
    assert!(
        serde_json::from_value::<WebDecision>(json!({ "event": "connect_denied", "host": "a.example", "reason": "web_policy", "detail": "category:adult" }))
            .is_err()
    );
}

#[test]
fn web_decisions_refuse_other_reasons_and_events() {
    for line in [
        r#"{"event":"connect_denied","host":"a.example","reason":"not_in_allowlist"}"#,
        r#"{"event":"connect_allowed","host":"a.example","reason":"web_policy"}"#,
        r#"{"event":"connect_denied","reason":"web_policy"}"#,
    ] {
        assert!(
            serde_json::from_str::<WebDecision>(line).is_err(),
            "{line} must not parse as a web decision"
        );
    }
}

#[test]
fn a_web_decision_tolerates_audit_fields_it_does_not_carry() {
    let parsed: WebDecision = serde_json::from_str(
        r#"{"event":"connect_denied","host":"a.example","port":443,"reason":"web_policy"}"#,
    )
    .unwrap_or_else(|error| panic!("parse: {error}"));
    assert_eq!(parsed.record().host, "a.example");
}

#[test]
fn a_pack_digest_mismatch_names_the_rejected_pack() {
    for (pack, wire) in [
        (NetproxyPack::CategoryPack, "category_pack"),
        (NetproxyPack::ThreatFeedPack, "threat_feed_pack"),
    ] {
        let announcement = NetproxyAnnouncement::PackDigestMismatch(NetproxyPackRejection { pack });
        let value = to_value(&announcement);
        assert_eq!(
            value,
            json!({ "event": "pack_digest_mismatch", "pack": wire })
        );
        let parsed: NetproxyAnnouncement =
            serde_json::from_value(value).unwrap_or_else(|error| panic!("parse: {error}"));
        assert_eq!(parsed, announcement);
    }
}
