const COMMUNITY_SOURCES: [(&str, &str); 23] = [
    ("device_assertion/mod.rs", include_str!("mod.rs")),
    ("device_assertion/audit.rs", include_str!("audit.rs")),
    ("device_assertion/cache.rs", include_str!("cache.rs")),
    ("device_assertion/cert.rs", include_str!("cert.rs")),
    ("device_assertion/evaluate.rs", include_str!("evaluate.rs")),
    ("device_assertion/headers.rs", include_str!("headers.rs")),
    ("device_assertion/message.rs", include_str!("message.rs")),
    ("device_assertion/metrics.rs", include_str!("metrics.rs")),
    ("device_assertion/nonce.rs", include_str!("nonce.rs")),
    ("device_assertion/outcome.rs", include_str!("outcome.rs")),
    ("device_assertion/runtime.rs", include_str!("runtime.rs")),
    (
        "revocation_feed/mod.rs",
        include_str!("../revocation_feed/mod.rs"),
    ),
    (
        "revocation_feed/client.rs",
        include_str!("../revocation_feed/client.rs"),
    ),
    (
        "revocation_feed/consumer.rs",
        include_str!("../revocation_feed/consumer.rs"),
    ),
    (
        "revocation_feed/model.rs",
        include_str!("../revocation_feed/model.rs"),
    ),
    (
        "revocation_feed/readiness.rs",
        include_str!("../revocation_feed/readiness.rs"),
    ),
    (
        "revocation_feed/store.rs",
        include_str!("../revocation_feed/store.rs"),
    ),
    ("device_policy.rs", include_str!("../device_policy.rs")),
    (
        "trusted_issuers/anchor.rs",
        include_str!("../trusted_issuers/anchor.rs"),
    ),
    (
        "trusted_issuers/signed_document.rs",
        include_str!("../trusted_issuers/signed_document.rs"),
    ),
    (
        "trusted_issuers/model.rs",
        include_str!("../trusted_issuers/model.rs"),
    ),
    (
        "trusted_issuers/source.rs",
        include_str!("../trusted_issuers/source.rs"),
    ),
    ("routes/mod.rs", include_str!("../routes/mod.rs")),
];

const ROUTES: &str = include_str!("../routes/mod.rs");
const MAIN: &str = include_str!("../server.rs");
const CONFIG: &str = include_str!("../config.rs");

#[test]
fn device_enforcement_is_community_code_with_no_enterprise_seam() {
    for (path, source) in COMMUNITY_SOURCES {
        assert!(
            !source.contains("feature = \"enterprise\""),
            "{path} must not be gated on the enterprise feature"
        );
        assert!(
            !source.contains("gateway_enterprise"),
            "{path} must not depend on the enterprise crate"
        );
    }
}

fn gate_body() -> &'static str {
    ROUTES
        .split("async fn enforce_enterprise_inner(")
        .nth(1)
        .and_then(|rest| rest.split("\n}\n").next())
        .unwrap_or_default()
}

#[test]
fn the_device_check_runs_in_the_v1_gate_after_the_device_proof_and_before_the_handler() {
    let gate = gate_body();
    let proof = gate.find("device_proof::enforce(");
    let device = gate.find("device_assertion::enforce(");
    let handler = gate.find("next.run(request)");
    assert!(
        proof.is_some() && device.is_some() && handler.is_some(),
        "{gate}"
    );
    assert!(proof < device && device < handler, "{gate}");
}

#[test]
fn the_gate_has_no_optional_proof_mode() {
    let gate = gate_body();
    assert!(!gate.contains("require_dpop"), "{gate}");
    assert!(!CONFIG.contains("GATEWAY_REQUIRE_DPOP"));
    assert!(!CONFIG.contains("require_dpop"));
}

#[test]
fn every_gated_route_sits_behind_the_gate_and_no_other_router_serves_one() {
    assert!(MAIN.contains(
        "let gated = routes::gated_router()
        .route_layer("
    ));
    assert!(MAIN.contains("routes::enforce_enterprise,"));
    for router in ["pub fn health_router()", "pub fn admin_router()"] {
        let body = ROUTES
            .split(router)
            .nth(1)
            .and_then(|rest| rest.split("\n}\n").next())
            .unwrap_or_default();
        assert!(
            !body.contains("\"/v1/") && !body.contains("\"/api/v1/"),
            "{router} must not serve gated routes"
        );
    }
}
