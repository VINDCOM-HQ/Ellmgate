use super::*;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

fn openai_policy() -> EgressPolicy {
    EgressPolicy::new(&[".openai.com"], &[], false)
}

#[test]
fn host_allowed_matches_vendor_suffix_and_subdomain() {
    let p = openai_policy();
    assert!(p.host_allowed("api.openai.com"));
    assert!(p.host_allowed("openai.com"));
    assert!(p.host_allowed("eu.api.openai.com"));
}

#[test]
fn host_allowed_rejects_suffix_smuggling() {
    let p = openai_policy();
    assert!(!p.host_allowed("openai.com.attacker.com"));
    assert!(!p.host_allowed("notopenai.com"));
    assert!(!p.host_allowed("evil.com"));
}

#[test]
fn host_allowed_honours_operator_allowlist_exact() {
    let p = EgressPolicy::new(&[".openai.com"], &["llm.internal.example.com"], false);
    assert!(p.host_allowed("llm.internal.example.com"));
    assert!(!p.host_allowed("sub.llm.internal.example.com"));
}

#[test]
fn parse_allowed_hosts_splits_and_lowercases() {
    let hosts = parse_allowed_hosts(Some("A.example.com, b.example.com\tc.example.com"));
    assert_eq!(
        hosts,
        vec!["a.example.com", "b.example.com", "c.example.com"]
    );
    assert!(parse_allowed_hosts(None).is_empty());
    assert!(parse_allowed_hosts(Some("")).is_empty());
}

#[test]
fn metadata_ipv4_is_flagged() {
    assert!(is_metadata_ip(&IpAddr::V4(Ipv4Addr::new(
        169, 254, 169, 254
    ))));
    assert!(!is_metadata_ip(&IpAddr::V4(Ipv4Addr::new(8, 8, 8, 8))));
}

#[test]
fn metadata_ipv6_forms_are_flagged() {
    assert!(is_metadata_ip(&"fd00:ec2::254".parse::<IpAddr>().unwrap()));
    assert!(is_metadata_ip(
        &"::ffff:169.254.169.254".parse::<IpAddr>().unwrap()
    ));
}

#[test]
fn internal_ipv4_ranges_are_flagged() {
    for ip in [
        "127.0.0.1",
        "10.0.0.1",
        "172.16.5.4",
        "192.168.1.1",
        "169.254.1.1",
        "100.64.0.1",
        "0.0.0.0",
    ] {
        assert!(
            blocked_ip(ip.parse::<IpAddr>().unwrap()),
            "{ip} should be internal"
        );
    }
}

#[test]
fn public_ipv4_is_not_flagged() {
    assert!(!blocked_ip("8.8.8.8".parse::<IpAddr>().unwrap()));
    assert!(!blocked_ip("104.18.0.1".parse::<IpAddr>().unwrap()));
}

#[test]
fn internal_ipv6_ranges_are_flagged() {
    assert!(blocked_ip(Ipv6Addr::LOCALHOST.into()));
    assert!(blocked_ip("fe80::1".parse::<IpAddr>().unwrap()));
    assert!(blocked_ip("fc00::1".parse::<IpAddr>().unwrap()));
    assert!(blocked_ip("::".parse::<IpAddr>().unwrap()));
    assert!(blocked_ip("::ffff:10.0.0.1".parse::<IpAddr>().unwrap()));
}

#[test]
fn public_ipv6_is_not_flagged() {
    assert!(!blocked_ip(
        "2606:4700:4700::1111".parse::<IpAddr>().unwrap()
    ));
}

#[tokio::test]
async fn rejects_http_scheme() {
    let p = EgressPolicy::new(&[".openai.com"], &[], true);
    let err = validate_base_url("http://api.openai.com", &p).await;
    assert!(matches!(err, Err(ProviderError::NotConfigured(_))));
}

#[tokio::test]
async fn rejects_metadata_host_even_when_allowlisted() {
    let p = EgressPolicy::new(&[], &["metadata.google.internal"], true);
    let err = validate_base_url("https://metadata.google.internal/", &p).await;
    assert!(matches!(err, Err(ProviderError::NotConfigured(_))));
}

#[tokio::test]
async fn rejects_metadata_ip_literal() {
    let p = EgressPolicy::new(&[], &["169.254.169.254"], true);
    let err = validate_base_url("https://169.254.169.254/latest/meta-data/", &p).await;
    assert!(matches!(err, Err(ProviderError::NotConfigured(_))));
}

#[tokio::test]
async fn rejects_private_ip_literal_when_not_opted_in() {
    let p = EgressPolicy::new(&[], &["192.168.0.10"], false);
    let err = validate_base_url("https://192.168.0.10:11434/", &p).await;
    assert!(matches!(err, Err(ProviderError::NotConfigured(_))));
}

#[tokio::test]
async fn allows_private_ip_literal_when_opted_in_and_allowlisted() {
    let p = EgressPolicy::new(&[], &["192.168.0.10"], true);
    assert!(
        validate_base_url("https://192.168.0.10:11434/", &p)
            .await
            .is_ok()
    );
}

#[tokio::test]
async fn rejects_http_when_not_opted_in() {
    let p = EgressPolicy::with_http(&[], &["192.168.0.10"], true, false);
    let err = validate_base_url("http://192.168.0.10:11434/v1", &p).await;
    assert!(matches!(err, Err(ProviderError::NotConfigured(_))));
}

#[tokio::test]
async fn allows_http_to_allowlisted_private_host_when_opted_in() {
    let p = EgressPolicy::with_http(&[], &["192.168.0.10"], true, true);
    assert!(
        validate_base_url("http://192.168.0.10:11434/v1", &p)
            .await
            .is_ok()
    );
}

#[tokio::test]
async fn rejects_http_to_public_host_even_when_opted_in() {
    let p = EgressPolicy::with_http(&[], &["1.1.1.1"], true, true);
    let err = validate_base_url("http://1.1.1.1/v1", &p).await;
    assert!(matches!(err, Err(ProviderError::NotConfigured(_))));
}

#[tokio::test]
async fn rejects_http_to_non_allowlisted_host_when_opted_in() {
    let p = EgressPolicy::with_http(&[], &[], true, true);
    let err = validate_base_url("http://192.168.0.10:11434/v1", &p).await;
    assert!(matches!(err, Err(ProviderError::NotConfigured(_))));
}

#[tokio::test]
async fn rejects_host_not_on_vendor_or_allowlist() {
    let p = openai_policy();
    let err = validate_base_url("https://evil.attacker.com/", &p).await;
    assert!(matches!(err, Err(ProviderError::NotConfigured(_))));
}

#[tokio::test]
async fn rejects_suffix_smuggling_host() {
    let p = openai_policy();
    let err = validate_base_url("https://api.openai.com.attacker.com/", &p).await;
    assert!(matches!(err, Err(ProviderError::NotConfigured(_))));
}

#[tokio::test]
async fn rejects_loopback_literal_targeting_metadata_via_dns_is_blocked_by_range() {
    let p = EgressPolicy::new(&[".openai.com"], &["127.0.0.1"], false);
    let err = validate_base_url("https://127.0.0.1/", &p).await;
    assert!(matches!(err, Err(ProviderError::NotConfigured(_))));
}

#[tokio::test]
async fn provider_egress_uses_the_shared_guard_for_ranges_the_old_check_missed() {
    for host in [
        "198.18.0.1",
        "240.0.0.1",
        "[64:ff9b::a00:1]",
        "[2002:a00:1::]",
    ] {
        let p = EgressPolicy::new(&[], &[host], false);
        let err = validate_base_url(&format!("https://{host}"), &p).await;
        assert!(
            matches!(err, Err(ProviderError::NotConfigured(_))),
            "{host}: {err:?}"
        );
    }
}
