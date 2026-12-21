use super::*;

#[test]
fn only_explicit_development_without_a_certificate_uses_http() {
    for (development, has_certificate, expected) in [
        (false, false, "https"),
        (false, true, "https"),
        (true, false, "http"),
        (true, true, "https"),
    ] {
        assert_eq!(callback_scheme(development, has_certificate), expected);
    }
}

#[test]
fn the_redirect_always_uses_the_literal_ipv4_loopback_address() {
    for configured in [
        "http://localhost:19284/auth/callback",
        "http://127.0.0.1:19284/auth/callback",
        "http://[::1]:19284/auth/callback",
        "http://LOCALHOST:19284/auth/callback",
    ] {
        let redirected = loopback_redirect(configured, 19285).unwrap();
        let url = Url::parse(&redirected).unwrap();
        assert_eq!(url.host_str(), Some("127.0.0.1"), "{configured}");
        assert_eq!(url.port(), Some(19285), "{configured}");
        assert_eq!(url.path(), "/auth/callback", "{configured}");
    }
}

#[test]
fn the_configured_redirect_is_normalised_on_its_own_port() {
    for (configured, port, path) in [
        (
            "http://localhost:19284/auth/callback",
            19284,
            "/auth/callback",
        ),
        ("http://127.0.0.1:19286/cb?ignored=1#frag", 19286, "/cb"),
    ] {
        let canonical = canonical_redirect(configured).unwrap();
        let url = Url::parse(&canonical).unwrap();
        assert_eq!(url.host_str(), Some("127.0.0.1"), "{configured}");
        assert_eq!(url.port(), Some(port), "{configured}");
        assert_eq!(url.path(), path, "{configured}");
        assert!(url.query().is_none(), "{configured}");
        assert!(url.fragment().is_none(), "{configured}");
    }
}

#[test]
fn a_redirect_that_is_not_plain_http_loopback_with_a_port_is_refused() {
    for configured in [
        "http://example.com:19284/auth/callback",
        "http://127.0.0.2.example:19284/auth/callback",
        "http://localhost/auth/callback",
        "http://user:pw@127.0.0.1:19284/auth/callback",
        "not a url",
        "",
    ] {
        assert!(canonical_redirect(configured).is_err(), "{configured}");
    }
}

#[test]
fn reads_the_port_and_path_of_a_loopback_redirect() {
    assert_eq!(
        parse_loopback_redirect("http://localhost:19285/auth/callback"),
        Ok((19285, String::from("/auth/callback")))
    );
    assert_eq!(
        parse_loopback_redirect("http://127.0.0.1:8123"),
        Ok((8123, String::from("/")))
    );
}

#[test]
fn the_configured_port_is_tried_first_then_the_rest_of_the_range() {
    assert_eq!(candidate_ports(19284), vec![19284, 19285, 19286]);
    assert_eq!(candidate_ports(19285), vec![19285, 19284, 19286]);
    assert_eq!(candidate_ports(19286), vec![19286, 19284, 19285]);
    assert_eq!(candidate_ports(8123), vec![8123]);
}
