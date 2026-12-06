use super::*;

fn allowed(hosts: &[&str]) -> Vec<String> {
    hosts.iter().map(|host| host.to_string()).collect()
}

fn credential_url(scheme: &str, user: &str, password: &str, location: &str) -> String {
    [scheme, "://", user, ":", password, "@", location].concat()
}

fn address(raw: &str) -> SocketAddr {
    raw.parse().expect("socket address")
}

#[test]
fn encoded_and_transition_loopback_literals_are_refused_even_when_allowlisted() {
    let six_to_four = format!(
        "http://[{}]/x",
        std::net::Ipv6Addr::new(0x2002, 0x7f00, 1, 0, 0, 0, 0, 0)
    );
    for url in [
        "http://2130706433/x",
        "http://[::ffff:127.0.0.1]/x",
        "http://[64:ff9b::7f00:1]/x",
        six_to_four.as_str(),
        "http://[::7f00:1]/x",
        "http://[fec0::1]/x",
    ] {
        let canonical = Url::parse(url).expect("url");
        let host = canonical
            .host_str()
            .expect("host")
            .trim_matches(['[', ']'])
            .to_string();
        assert!(check_host(url, &[host]).is_err(), "{url}");
    }
}

#[test]
fn reserved_ranges_are_blocked_and_public_addresses_are_not() {
    for blocked in [
        "0.1.2.3",
        "10.0.0.1",
        "100.64.0.1",
        "169.254.169.254",
        "198.18.0.1",
        "240.0.0.1",
        "fd00::1",
        "fe80::1",
        "2001:db8::1",
        "::",
    ] {
        assert!(blocked_ip(blocked.parse().expect("ip")), "{blocked}");
    }
    let teredo = std::net::Ipv6Addr::new(0x2001, 0, 0, 0, 0, 0, 0, 1);
    assert!(blocked_ip(IpAddr::V6(teredo)));
    for public in ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"] {
        assert!(!blocked_ip(public.parse().expect("ip")), "{public}");
    }
}

#[test]
fn a_hostname_prefix_is_not_misread_as_an_ipv6_range() {
    let target = check_host(
        "https://fc-api.example.com/x",
        &allowed(&["fc-api.example.com"]),
    )
    .expect("allowed");
    assert_eq!(
        target,
        GuardedTarget {
            host: String::from("fc-api.example.com"),
            port: 443
        }
    );
}

#[test]
fn a_wildcard_requires_a_subdomain_boundary() {
    let hosts = allowed(&["*.example.com"]);
    assert!(check_host("https://api.example.com", &hosts).is_ok());
    assert!(check_host("https://badexample.com", &hosts).is_err());
    assert!(check_host("https://example.com", &hosts).is_err());
}

#[test]
fn credentials_fragments_other_schemes_and_localhost_are_refused() {
    let hosts = allowed(&["api.example.com", "localhost", "*.localhost"]);
    let credentialled = credential_url("https", "user", "pass", "api.example.com/");
    for url in [
        credentialled.as_str(),
        "https://api.example.com/#frag",
        "ftp://api.example.com/",
        "https://localhost/",
        "https://metadata.localhost/",
        "not a url",
    ] {
        assert!(check_host(url, &hosts).is_err(), "{url}");
    }
}

#[test]
fn screened_answers_are_pinned_only_when_every_answer_is_public() {
    assert_eq!(
        screen_addresses(
            "api.partner.example",
            vec![address("8.8.8.8:443"), address("8.8.8.8:443")]
        ),
        Ok(Some(ResolvedHost {
            host: String::from("api.partner.example"),
            addresses: vec![address("8.8.8.8:443")],
        }))
    );
    for answers in [
        vec![address("10.0.0.5:443")],
        vec![address("8.8.8.8:443"), address("192.168.1.9:443")],
        vec![address("[fd00::1]:443")],
        vec![address("169.254.169.254:80")],
    ] {
        assert!(
            screen_addresses("api.partner.example", answers.clone()).is_err(),
            "{answers:?}"
        );
    }
    assert_eq!(
        screen_addresses("api.partner.example", Vec::new()),
        Ok(None)
    );
}
