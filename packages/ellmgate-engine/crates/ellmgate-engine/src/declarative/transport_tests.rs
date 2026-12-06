use std::sync::Arc;

use serde_json::json;

use super::*;

fn allowed(hosts: &[&str]) -> Vec<String> {
    hosts.iter().map(|host| host.to_string()).collect()
}

fn proxy() -> Arc<crate::network_proxy::ManagedProxy> {
    Arc::new(
        crate::network_proxy::parse_managed(&json!({ "url": "http://proxy.corp.example:8080" }))
            .expect("proxy"),
    )
}

fn resolving_proxy() -> Arc<crate::network_proxy::ManagedProxy> {
    Arc::new(
        crate::network_proxy::parse_managed(&json!({
            "url": "http://proxy.corp.example:8080",
            "proxyResolvesNames": true
        }))
        .expect("proxy"),
    )
}

#[tokio::test]
async fn a_proxied_call_checks_the_hostname_before_anything_else() {
    for (url, hosts) in [
        (
            "https://other.partner.invalid/",
            vec!["api.partner.invalid"],
        ),
        ("https://127.0.0.1/", vec!["127.0.0.1"]),
        ("https://10.1.2.3/", vec!["10.1.2.3"]),
        ("https://[::1]/", vec!["::1"]),
        ("https://localhost/", vec!["localhost"]),
        ("https://metadata.localhost/", vec!["*.localhost"]),
    ] {
        assert!(
            plan_egress_with(url, &allowed(&hosts), Some(proxy()))
                .await
                .is_err(),
            "{url}"
        );
        assert!(
            plan_egress_with(url, &allowed(&hosts), Some(resolving_proxy()))
                .await
                .is_err(),
            "{url} with the proxy resolving names"
        );
    }
}

#[tokio::test]
async fn an_unresolvable_proxied_call_is_refused_unless_the_proxy_may_resolve_names() {
    let refused = plan_egress_with(
        "https://api.partner.invalid/v1/items",
        &allowed(&["api.partner.invalid"]),
        Some(proxy()),
    )
    .await;
    assert!(refused.is_err());
}

#[tokio::test]
async fn an_unresolvable_proxied_call_lets_the_snapshot_proxy_resolve_the_name() {
    let egress = plan_egress_with(
        "https://api.partner.invalid/v1/items",
        &allowed(&["api.partner.invalid"]),
        Some(resolving_proxy()),
    )
    .await
    .expect("an allow-listed host that local DNS cannot resolve goes to the proxy by name");
    assert!(matches!(egress, Egress::ProxiedByName(_)));
}

#[tokio::test]
async fn a_direct_call_resolves_and_pins_so_rebinding_cannot_reach_private_addresses() {
    assert!(
        plan_egress_with(
            "https://api.partner.invalid/",
            &allowed(&["api.partner.invalid"]),
            None
        )
        .await
        .is_err()
    );
    assert!(
        plan_egress_with("https://127.0.0.1/", &allowed(&["127.0.0.1"]), None)
            .await
            .is_err()
    );
}
