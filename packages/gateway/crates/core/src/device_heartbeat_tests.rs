use crate::device_heartbeat::{
    DEVICE_AUDIT_REPORTING_VERSION, DeviceAuditHeartbeat, HeartbeatDropped, HeartbeatEvaluated,
    MAX_HEARTBEAT_COUNTER, MAX_INSTANCE_ID_LEN,
};

const FIXTURE: &str = include_str!(
    "../../../../platform-core/test/fixtures/enrollment/gateway-device-heartbeat.json"
);

fn fixture() -> Result<serde_json::Value, Box<dyn std::error::Error>> {
    Ok(serde_json::from_str(FIXTURE)?)
}

#[test]
fn the_reporting_version_and_bounds_match_the_shared_fixture()
-> Result<(), Box<dyn std::error::Error>> {
    let fixture = fixture()?;
    assert_eq!(
        fixture["reportingVersion"].as_u64(),
        Some(u64::from(DEVICE_AUDIT_REPORTING_VERSION))
    );
    assert_eq!(fixture["maxCounter"].as_u64(), Some(MAX_HEARTBEAT_COUNTER));
    assert_eq!(
        fixture["maxInstanceIdLength"].as_u64(),
        u64::try_from(MAX_INSTANCE_ID_LEN).ok()
    );
    Ok(())
}

#[test]
fn the_gateway_serialises_a_heartbeat_exactly_as_the_shared_fixture()
-> Result<(), Box<dyn std::error::Error>> {
    let fixture = fixture()?;
    let expected = fixture["valid"][0]["heartbeat"].clone();
    let heartbeat = DeviceAuditHeartbeat {
        instance_id: "gw:gateway-7f9c:0a1b2c3d4e5f".to_string(),
        gateway_version: "0.1.0".to_string(),
        reporting_version: DEVICE_AUDIT_REPORTING_VERSION,
        window_start: "2027-01-15T08:00:00.000Z".to_string(),
        window_end: "2027-01-15T08:10:00.000Z".to_string(),
        evaluated: HeartbeatEvaluated {
            enforce: 0,
            report: 1520,
        },
        refused: 3,
        would_refuse: 41,
        dropped: HeartbeatDropped {
            queue_full: 0,
            window_cap: 0,
            delivery_failed: 2,
        },
        dropped_requests: 7,
    };
    assert_eq!(serde_json::to_value(&heartbeat)?, expected);
    Ok(())
}

#[test]
fn an_instance_id_outside_the_console_contract_is_not_reportable() {
    assert!(DeviceAuditHeartbeat::instance_id_reportable(
        "gw:gateway:0a1b2c3d4e5f"
    ));
    assert!(!DeviceAuditHeartbeat::instance_id_reportable(""));
    assert!(!DeviceAuditHeartbeat::instance_id_reportable("gw gateway"));
    assert!(!DeviceAuditHeartbeat::instance_id_reportable(
        &"g".repeat(MAX_INSTANCE_ID_LEN + 1)
    ));
    assert!(DeviceAuditHeartbeat::instance_id_reportable(
        &"g".repeat(MAX_INSTANCE_ID_LEN)
    ));
}

#[test]
fn a_heartbeat_window_can_span_the_console_retention() {
    assert_eq!(super::MAX_HEARTBEAT_WINDOW_SECONDS, 30 * 86_400);
}
