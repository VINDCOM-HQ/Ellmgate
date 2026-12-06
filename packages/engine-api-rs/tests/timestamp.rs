use ellmgate_engine_api::Timestamp;
use ellmgate_engine_api::session::AgentSession;
use serde_json::json;

#[test]
fn serialises_as_an_rfc3339_utc_string() {
    let stamp = Timestamp::from_millis(1_731_550_000_123);
    assert_eq!(
        serde_json::to_value(stamp).unwrap(),
        json!("2024-11-14T02:06:40.123Z")
    );
    assert_eq!(
        serde_json::to_value(Timestamp::from_millis(0)).unwrap(),
        json!("1970-01-01T00:00:00.000Z")
    );
}

#[test]
fn round_trips_through_milliseconds() {
    let stamp: Timestamp = serde_json::from_value(json!("2024-11-14T02:06:40.123Z")).unwrap();
    assert_eq!(stamp.as_millis(), 1_731_550_000_123);
    assert_eq!(Timestamp::from_millis(stamp.as_millis()), stamp);
}

#[test]
fn reads_whole_and_fractional_seconds() {
    let whole: Timestamp = serde_json::from_value(json!("2024-11-14T02:06:40Z")).unwrap();
    assert_eq!(whole.as_millis(), 1_731_550_000_000);
    let fine: Timestamp = serde_json::from_value(json!("2024-11-14T02:06:40.123456Z")).unwrap();
    assert_eq!(fine.as_millis(), 1_731_550_000_123);
}

#[test]
fn refuses_epoch_numbers_and_malformed_strings() {
    for raw in [
        json!(1_731_550_000_123u64),
        json!("1731550000123"),
        json!("2024-11-14"),
        json!("2024-11-14 02:06:40Z"),
        json!("2024-11-14T12:06:40.123+10:00"),
        json!("2024-11-14T02:06:40.123+00:00"),
        json!("2024-11-14T02:06:40.123z"),
        json!(null),
    ] {
        assert!(
            serde_json::from_value::<Timestamp>(raw.clone()).is_err(),
            "accepted {raw}"
        );
    }
}

#[test]
fn clamps_out_of_range_milliseconds_to_a_four_digit_year() {
    let latest = serde_json::to_value(Timestamp::from_millis(u64::MAX)).unwrap();
    assert_eq!(latest, json!("9999-12-31T23:59:59.999Z"));
}

#[test]
fn orders_by_instant() {
    assert!(Timestamp::from_millis(1) < Timestamp::from_millis(2));
}

#[test]
fn session_timestamps_are_strings_on_the_wire() {
    let session: AgentSession = serde_json::from_value(json!({
        "id": "sn_1",
        "workspaceId": "ws_1",
        "workspacePath": "/abs",
        "slug": "s",
        "title": "t",
        "engineVersion": "0.1.0",
        "createdAt": "2024-11-14T02:06:40.000Z",
        "updatedAt": "2024-11-14T02:06:41.000Z"
    }))
    .unwrap();
    assert_eq!(session.updated_at.as_millis(), 1_731_550_001_000);
    assert!(
        serde_json::from_value::<AgentSession>(json!({
            "id": "sn_1",
            "workspaceId": "ws_1",
            "workspacePath": "/abs",
            "slug": "s",
            "title": "t",
            "engineVersion": "0.1.0",
            "createdAt": 1_731_550_000_000u64,
            "updatedAt": 1_731_550_001_000u64
        }))
        .is_err()
    );
}
