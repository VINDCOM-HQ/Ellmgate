use super::*;

#[test]
fn upstream_revocation_reasons_serialise_as_their_closed_codes() {
    for reason in [
        UpstreamRevocationReason::NoStoredCredentials,
        UpstreamRevocationReason::ServerNameAbsent,
        UpstreamRevocationReason::ClientUnavailable,
        UpstreamRevocationReason::DiscoveryRefused,
        UpstreamRevocationReason::NoRevocationEndpoint,
    ] {
        assert_eq!(
            serde_json::to_value(reason).expect("serialises"),
            serde_json::Value::String(reason.as_str().to_string())
        );
    }
}
