const CONTROL_CLOCK_READERS: &[(&str, &str)] = &[
    ("auth.rs", include_str!("auth.rs")),
    ("dpop.rs", include_str!("dpop.rs")),
    ("ratelimit.rs", include_str!("ratelimit.rs")),
    ("session_retention.rs", include_str!("session_retention.rs")),
    (
        "session_compaction_summary.rs",
        include_str!("session_compaction_summary.rs"),
    ),
    (
        "device_assertion/audit.rs",
        include_str!("device_assertion/audit.rs"),
    ),
    (
        "device_assertion/mod.rs",
        include_str!("device_assertion/mod.rs"),
    ),
    (
        "device_assertion/runtime.rs",
        include_str!("device_assertion/runtime.rs"),
    ),
    (
        "revocation_feed/consumer.rs",
        include_str!("revocation_feed/consumer.rs"),
    ),
    (
        "trusted_issuers/source.rs",
        include_str!("trusted_issuers/source.rs"),
    ),
    ("routes/health.rs", include_str!("routes/health.rs")),
    (
        "routes/client_events.rs",
        include_str!("routes/client_events.rs"),
    ),
    ("routes/shared.rs", include_str!("routes/shared.rs")),
    ("routes/embeddings.rs", include_str!("routes/embeddings.rs")),
    (
        "routes/chat/prepare.rs",
        include_str!("routes/chat/prepare.rs"),
    ),
    (
        "routes/chat/pre_dispatch_gates.rs",
        include_str!("routes/chat/pre_dispatch_gates.rs"),
    ),
    (
        "routes/chat/stream_accounting.rs",
        include_str!("routes/chat/stream_accounting.rs"),
    ),
    (
        "core entitlement.rs",
        include_str!("../crates/core/src/entitlement.rs"),
    ),
    ("core error.rs", include_str!("../crates/core/src/error.rs")),
    (
        "core usage_meter.rs",
        include_str!("../crates/core/src/usage_meter.rs"),
    ),
    (
        "core provisional_usage.rs",
        include_str!("../crates/core/src/provisional_usage.rs"),
    ),
];

const DIRECT_READS: [&str; 3] = ["Utc::now()", "SystemTime::now()", "Local::now()"];

fn production(source: &str) -> &str {
    source.split("#[cfg(test)]").next().unwrap_or(source)
}

#[test]
fn control_code_reads_time_only_through_the_gateway_clock() {
    for (name, source) in CONTROL_CLOCK_READERS {
        for read in DIRECT_READS {
            assert!(
                !production(source).contains(read),
                "{name} reads {read} directly; use crate::clock"
            );
        }
    }
}

#[test]
fn the_test_clock_exists_only_behind_its_feature() {
    let clock = include_str!("../crates/core/src/clock.rs");
    assert!(clock.contains("#[cfg(feature = \"test-clock\")]\npub mod test_clock {"));
    assert!(clock.contains(
        "#[cfg(not(feature = \"test-clock\"))]\nfn read() -> SystemTime {\n    SystemTime::now()\n}"
    ));
    assert_eq!(clock.matches("pub const OFFSET_FILE_ENV").count(), 1);
    assert_eq!(
        clock.matches("std::env::var_os(OFFSET_FILE_ENV)").count(),
        1
    );
}

#[test]
fn only_the_activation_server_signed_entitlement_reads_the_wall_clock() {
    let entitlement = production(include_str!("../crates/core/src/entitlement.rs"));
    assert_eq!(entitlement.matches("crate::clock::wall::now()").count(), 3);
}
