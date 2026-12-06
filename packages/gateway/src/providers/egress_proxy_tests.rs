use super::*;
use crate::outbound::test_support::{
    ScratchFile, TestCa, TestProxy, TlsUpstream, UPSTREAM_HOST, upstream_route,
};
use crate::outbound::{OutboundNetwork, OutboundSettings};

fn proxied(no_proxy: Option<&str>) -> OutboundNetwork {
    OutboundNetwork::from_settings(&OutboundSettings {
        proxy: Some(String::from("http://proxy.bank.internal:3128")),
        no_proxy: no_proxy.map(String::from),
        extra_ca_file: None,
        proxy_resolves_names: None,
    })
    .expect("outbound settings")
}

#[tokio::test]
async fn an_unresolvable_https_provider_host_is_accepted_when_the_proxy_reaches_it() {
    let policy = EgressPolicy::new(&[".openai.test"], &[], false);
    assert!(
        validate_base_url_with("https://api.openai.test/v1", &policy, &proxied(None))
            .await
            .is_ok()
    );
    assert!(
        validate_base_url_with(
            "https://api.openai.test/v1",
            &policy,
            &OutboundNetwork::default()
        )
        .await
        .is_err()
    );
}

#[tokio::test]
async fn cleartext_provider_urls_still_need_a_proven_internal_address_when_proxied() {
    let policy = EgressPolicy::with_http(&[], &["ollama.test"], true, true);
    assert!(
        validate_base_url_with("http://ollama.test:11434/v1", &policy, &proxied(None))
            .await
            .is_err()
    );
}

#[tokio::test]
async fn proxied_provider_urls_keep_the_host_allowlist_and_ip_literal_refusals() {
    let network = proxied(None);
    let policy = EgressPolicy::new(&[".openai.test"], &[], false);
    for base in [
        "https://evil.attacker.test/",
        "https://metadata.google.internal/",
        "https://169.254.169.254/latest/meta-data/",
    ] {
        assert!(
            validate_base_url_with(base, &policy, &network)
                .await
                .is_err(),
            "{base}"
        );
    }
    let private = EgressPolicy::new(&[], &["10.0.0.9"], false);
    assert!(
        validate_base_url_with("https://10.0.0.9/v1", &private, &network)
            .await
            .is_err()
    );
}

#[tokio::test]
async fn a_bypassed_provider_host_must_still_resolve_locally() {
    let policy = EgressPolicy::new(&[".openai.test"], &[], false);
    assert!(
        validate_base_url_with(
            "https://api.openai.test/v1",
            &policy,
            &proxied(Some("openai.test"))
        )
        .await
        .is_err()
    );
}

#[tokio::test]
async fn the_provider_client_tunnels_through_the_proxy_and_trusts_the_extra_ca() {
    let ca = TestCa::new("Bank Inspection Root");
    let upstream = TlsUpstream::start(&ca, UPSTREAM_HOST).await;
    let proxy = TestProxy::start(upstream_route(&upstream)).await;
    let bundle = ScratchFile::with_contents("bundle.pem", ca.pem.as_bytes());
    let network = OutboundNetwork::from_settings(&OutboundSettings {
        proxy: Some(proxy.url()),
        no_proxy: None,
        extra_ca_file: Some(bundle.path_str()),
        proxy_resolves_names: None,
    })
    .expect("outbound settings");

    let body = http_client_for(&network)
        .expect("client")
        .post(upstream.url("/v1/chat/completions"))
        .send()
        .await
        .expect("provider request")
        .text()
        .await
        .expect("body");

    assert_eq!(body, "ok");
    assert_eq!(proxy.requests()[0].method, "CONNECT");
    assert_eq!(
        upstream.request_lines(),
        vec![String::from("POST /v1/chat/completions HTTP/1.1")]
    );
}
