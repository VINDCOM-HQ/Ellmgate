use super::*;
use crate::admin::{WebAccessEventKind, WebAccessOutcome};
use crate::web::error::INVALID_REQUEST;
use crate::web::governance::{event, with_detail};

#[test]
fn well_formed_hosts_are_lowercased_and_kept() {
    assert_eq!(
        recordable_host("Evil.Example.COM.").as_deref(),
        Some("evil.example.com")
    );
    assert_eq!(recordable_host("10.0.0.1").as_deref(), Some("10.0.0.1"));
    assert_eq!(
        recordable_host("my_host.internal").as_deref(),
        Some("my_host.internal")
    );
    let longest_label = format!("{}.example", "a".repeat(63));
    assert_eq!(
        recordable_host(&longest_label).as_deref(),
        Some(longest_label.as_str())
    );
}

#[test]
fn bypass_shaped_labels_are_kept_since_they_are_the_blocks_worth_seeing() {
    for host in [
        "-evil.example",
        "evil-.example",
        "a.-b-.example",
        "_dmarc.example.com",
        "evil_.example",
    ] {
        assert_eq!(recordable_host(host).as_deref(), Some(host));
    }
}

#[test]
fn ipv6_is_kept_bare_and_canonical() {
    assert_eq!(recordable_host("[::1]").as_deref(), Some("::1"));
    assert_eq!(
        recordable_host("2001:DB8::1").as_deref(),
        Some("2001:db8::1")
    );
    assert_eq!(
        recordable_host("[2001:db8::1]").as_deref(),
        Some("2001:db8::1")
    );
}

#[test]
fn hosts_the_admin_console_would_refuse_are_not_recordable() {
    let long_label = format!("{}.example", "a".repeat(64));
    let long_host = format!("{}a", "a.".repeat(127));
    for host in [
        "a..b.example",
        ".lead.example",
        "",
        long_label.as_str(),
        long_host.as_str(),
        "m\u{fc}nchen.example",
        "*.example",
        "example.com:443",
        "https://example.com/",
    ] {
        assert_eq!(recordable_host(host), None, "{host} must not be recorded");
    }
}

#[test]
fn url_shaped_input_is_recognised() {
    for host in [
        "https://example.com/path",
        "example.com/secret",
        "user@example.com",
        "exa mple.com",
        "a.com?x=1",
        "a.com#frag",
        "example.com:443",
        "[example.com]",
        "a:b",
        "[::1]:80",
        "[::1",
        "evil\\host",
        "evil\u{0}.example",
        "evil\u{7f}.example",
    ] {
        assert!(is_url_shaped(host), "{host} is URL-shaped");
        assert_eq!(
            reported_host(host).unwrap_err().code(),
            INVALID_REQUEST,
            "{host} must be refused"
        );
    }
    for host in ["::1", "[2001:db8::1]", "a..b.example", "example.com"] {
        assert!(!is_url_shaped(host), "{host} is not URL-shaped");
    }
}

#[test]
fn a_reported_host_that_is_malformed_but_not_a_url_is_dropped() {
    assert_eq!(reported_host("a..b.example").unwrap(), None);
    assert_eq!(reported_host(&"a".repeat(254)).unwrap(), None);
    assert_eq!(
        reported_host("Fine.Example").unwrap().as_deref(),
        Some("fine.example")
    );
    assert!(reported_host("   ").is_err());
}

#[test]
fn an_event_keeps_everything_but_an_unusable_host() {
    let blocked = with_detail(
        WebAccessEvent {
            host: Some(String::from("a..b.example")),
            ..event(
                "user-1",
                WebAccessEventKind::Fetch,
                WebAccessOutcome::Blocked,
            )
        },
        crate::web::event_detail::EventDetail::of(
            ellmgate_gateway_api::web::WebAccessDetail::UnrecognisedHost,
        ),
    );
    let recorded = with_recordable_host(blocked.clone());
    assert!(recorded.host.is_none());
    assert_eq!(
        recorded.detail,
        Some(ellmgate_gateway_api::web::WebAccessDetail::UnrecognisedHost)
    );
    assert_eq!(recorded.outcome, WebAccessOutcome::Blocked);
    assert_eq!(recorded.kind, WebAccessEventKind::Fetch);
    assert_eq!(recorded.occurred_at, blocked.occurred_at);

    let usable = with_recordable_host(WebAccessEvent {
        host: Some(String::from("Docs.Example.com")),
        ..blocked
    });
    assert_eq!(usable.host.as_deref(), Some("docs.example.com"));
}
