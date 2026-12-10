use super::*;

#[test]
fn block_state_roundtrips_and_defaults() {
    let slot = Mutex::new(BlockState::default());
    assert_eq!(block_reason_in(&slot), None);

    assert!(replace_block_state(&slot, blocked(None)));
    assert_eq!(block_reason_in(&slot), Some(None));
    assert_eq!(blocked_text(None), QUOTA_EXCEEDED_TEXT);

    assert!(replace_block_state(
        &slot,
        blocked(Some(UsageBlockedReason::AccountSuspended))
    ));
    assert_eq!(
        block_reason_in(&slot),
        Some(Some(UsageBlockedReason::AccountSuspended))
    );
    assert_eq!(
        blocked_text(Some(UsageBlockedReason::AccountSuspended)),
        ACCOUNT_SUSPENDED_TEXT
    );
    assert!(!replace_block_state(
        &slot,
        blocked(Some(UsageBlockedReason::AccountSuspended))
    ));

    assert!(replace_block_state(&slot, BlockState::default()));
    assert_eq!(block_reason_in(&slot), None);
}

#[test]
fn sign_out_clears_the_global_block_and_replayed_status() {
    set_block_state(blocked(Some(UsageBlockedReason::QuotaExceeded)));
    remember_status(Some(
        json!({ "type": crate::event_kind::EventKind::UsageStatusChanged.name() }),
    ));
    forget_status();
    assert_eq!(block_reason(), None);
    assert_eq!(last_status(), None);
}

fn blocked(reason: Option<UsageBlockedReason>) -> BlockState {
    BlockState {
        blocked: true,
        reason,
        until: None,
    }
}

const UNBLOCKED: &str = r#"{"data":{"configVersion":"v1","serverTime":"2026-08-29T00:00:00.000Z","usageLimits":[],"blocked":false,"blockedReason":null,"blockedUntil":null,"license":{"tier":"community","licensed":true,"features":{},"expiresAt":null,"status":"active","warnings":[],"gracePeriodUntil":null,"enforced":false}}}"#;
const BLOCKED: &str = r#"{"data":{"configVersion":"v1","serverTime":"2026-08-29T00:00:00.000Z","usageLimits":[],"blocked":true,"blockedReason":"quota_exceeded","blockedUntil":"2026-08-30T00:00:00.000Z","license":{"tier":"enterprise","licensed":true,"features":{"auditExport":true},"expiresAt":null,"status":"active","warnings":[],"gracePeriodUntil":null,"enforced":true}}}"#;

fn decoded(raw: &str) -> HeartbeatResponse {
    DataBody::<HeartbeatResponse>::decode(raw).expect("contract reply")
}

#[test]
fn block_status_reads_the_contract_reply() {
    assert_eq!(block_status(&decoded(UNBLOCKED)), BlockState::default());
    assert_eq!(
        block_status(&decoded(BLOCKED)),
        BlockState {
            blocked: true,
            reason: Some(UsageBlockedReason::QuotaExceeded),
            until: Some(String::from("2026-08-30T00:00:00.000Z")),
        }
    );
}

#[test]
fn a_reply_outside_the_contract_is_not_decoded() {
    assert!(DataBody::<HeartbeatResponse>::decode("not json").is_none());
    let free_text = BLOCKED.replace("quota_exceeded", "Daily token limit reached");
    assert!(
        DataBody::<HeartbeatResponse>::decode(&free_text).is_none(),
        "a free-text blockedReason is outside the contract"
    );
    assert!(
        DataBody::<HeartbeatResponse>::decode(r#"{"configVersion":"v1","blocked":true}"#).is_none()
    );
}

#[test]
fn host_client_validation_accepts_known_hosts_and_rejects_others() {
    assert_eq!(validate_host_client(None, None), Ok(None));
    assert_eq!(
        validate_host_client(Some("vscode"), Some("1.4.0")),
        Ok(Some(HostClient {
            agent_type: String::from("vscode"),
            agent_version: String::from("1.4.0"),
        }))
    );
    assert_eq!(
        validate_host_client(Some("desktop"), None)
            .map(|client| client.map(|value| value.agent_version)),
        Ok(Some(agent_version().to_string()))
    );
    assert_eq!(
        validate_host_client(Some("integration"), None),
        Err(InvalidHostClient)
    );
    assert_eq!(
        validate_host_client(Some("webui"), None),
        Err(InvalidHostClient)
    );
    assert_eq!(
        validate_host_client(None, Some("1.0.0")),
        Err(InvalidHostClient)
    );
    assert_eq!(
        validate_host_client(Some("tui"), Some("1.0 \r\n")),
        Err(InvalidHostClient)
    );
    assert_eq!(
        validate_host_client(Some("tui"), Some(&"9".repeat(65))),
        Err(InvalidHostClient)
    );
}

#[test]
fn heartbeat_body_reports_the_host_client_once_set() {
    set_host_client(HostClient {
        agent_type: String::from("desktop"),
        agent_version: String::from("2.0.1"),
    });
    let body = heartbeat_body(
        &HostDetails {
            hostname: String::from("host-a"),
            machine_upn: Some(String::from("machine-user@example.com")),
        },
        12,
        None,
        Some(crate::console_contract::RELEASE_CONTRACT),
    );
    assert_eq!(body.agent_type, AgentType::Desktop);
    assert_eq!(body.agent_version, "2.0.1");
    assert_eq!(
        body.engine_version.as_deref(),
        Some(ellmgate_product_version::current())
    );
    assert_eq!(body.uptime_seconds, 12);
    assert_eq!(body.hostname, "host-a");
    assert_eq!(
        body.machine_upn.as_deref(),
        Some("machine-user@example.com")
    );
    let without_upn = heartbeat_body(
        &HostDetails {
            hostname: String::from("host-b"),
            machine_upn: None,
        },
        1,
        None,
        Some(crate::console_contract::RELEASE_CONTRACT),
    );
    let wire = serde_json::to_value(&without_upn).expect("serialises");
    assert!(wire.get("machineUpn").is_none());
    assert!(wire.get("hostnameEncrypted").is_none());
    assert!(wire.get("device").is_none());
    assert!(wire.get("usage").is_none());
    assert_eq!(wire["uptimeSeconds"], 1);
}

#[test]
fn heartbeat_body_presents_the_stored_device_credential_as_a_body_field() {
    let body = heartbeat_body(
        &HostDetails {
            hostname: String::from("host-d"),
            machine_upn: None,
        },
        5,
        Some(PresentedDevice {
            id: String::from("0f8fad5b-d9cb-469f-a165-70867728950e"),
            secret: String::from("q7mZ0b4Yc1vR8sT2uW5xA9eD3fG6hJ0kL4nP7rS1tUv"),
        }),
        Some(crate::console_contract::RELEASE_CONTRACT),
    );
    let wire = serde_json::to_value(&body).expect("serialises");
    assert_eq!(
        wire["device"],
        serde_json::json!({
            "id": "0f8fad5b-d9cb-469f-a165-70867728950e",
            "secret": "q7mZ0b4Yc1vR8sT2uW5xA9eD3fG6hJ0kL4nP7rS1tUv"
        })
    );
}

#[test]
fn heartbeat_body_reports_the_engine_version_apart_from_the_interface_claim() {
    let body = heartbeat_body(
        &HostDetails {
            hostname: String::from("host-c"),
            machine_upn: None,
        },
        0,
        None,
        Some(crate::console_contract::RELEASE_CONTRACT),
    );
    assert_eq!(
        body.config_contract,
        Some(ellmgate_engine_config::ENGINE_CONTRACT)
    );
    let wire = serde_json::to_value(&body).expect("heartbeat serialises");
    assert_eq!(
        wire["configContract"],
        serde_json::json!(ellmgate_engine_config::ENGINE_CONTRACT)
    );
    let reported = body.engine_version.unwrap_or_default();
    assert_eq!(reported, ellmgate_product_version::current());
    assert!(valid_agent_version(&reported));
}

#[test]
fn heartbeat_reports_an_unsupported_config_format_only_while_it_holds() {
    assert_eq!(
        config_status(Some(crate::provision::CONFIG_FORMAT_UNSUPPORTED)),
        Some(ConfigStatus::ConfigFormatUnsupported)
    );
    assert_eq!(
        config_status(Some(crate::provision::ENGINE_UPDATE_REQUIRED)),
        Some(ConfigStatus::EngineUpdateRequired)
    );
    assert_eq!(config_status(None), None);
}

#[test]
fn status_event_carries_block_and_license_for_hosts() {
    let heartbeat = decoded(BLOCKED);
    let event = status_event(&heartbeat, &block_status(&heartbeat));
    assert_eq!(event["blocked"], true);
    assert_eq!(event["reason"], "quota_exceeded");
    assert_eq!(event["blockedUntil"], "2026-08-30T00:00:00.000Z");
    assert_eq!(event["license"]["features"]["auditExport"], true);
    assert_eq!(event["license"]["tier"], "enterprise");
}

#[test]
fn a_licence_feature_is_unknown_until_a_status_arrives_and_false_when_absent() {
    assert_eq!(licence_feature_in(None, "auditExport"), None);
    let entitled = json!({ "type": "usage.status.changed", "properties": { "license": { "features": { "auditExport": true } } } });
    assert_eq!(
        licence_feature_in(Some(&entitled), "auditExport"),
        Some(true)
    );
    assert_eq!(
        licence_feature_in(Some(&entitled), "siemExport"),
        Some(false)
    );
    let unlicensed = json!({ "type": "usage.status.changed", "properties": { "license": null } });
    assert_eq!(licence_feature_in(Some(&unlicensed), "auditExport"), None);
}

#[test]
fn a_licence_grant_is_valid_until_the_later_of_expiry_and_grace() {
    let status = |licence: serde_json::Value| json!({ "type": "usage.status.changed", "properties": { "license": licence } });
    let open = status(
        json!({ "features": { "auditExport": true }, "expiresAt": null, "gracePeriodUntil": null }),
    );
    assert_eq!(
        licence_grant_in(Some(&open), "auditExport"),
        Some(LicenceGrant {
            granted: true,
            valid_until_ms: None
        })
    );
    let dated = status(json!({
        "features": { "auditExport": true },
        "expiresAt": "2027-01-01T00:00:00.000Z",
        "gracePeriodUntil": "2027-01-15T00:00:00.000Z"
    }));
    assert_eq!(
        licence_grant_in(Some(&dated), "auditExport"),
        Some(LicenceGrant {
            granted: true,
            valid_until_ms: crate::clock::parse_iso8601_millis("2027-01-15T00:00:00.000Z")
        })
    );
    let garbled = status(json!({ "features": { "auditExport": true }, "expiresAt": "next year" }));
    assert_eq!(
        licence_grant_in(Some(&garbled), "auditExport"),
        Some(LicenceGrant {
            granted: true,
            valid_until_ms: Some(0)
        })
    );
    assert_eq!(licence_grant_in(None, "auditExport"), None);
}

#[test]
fn an_older_console_gets_a_heartbeat_without_the_fields_it_rejects() {
    let host = HostDetails {
        hostname: String::from("host-older"),
        machine_upn: None,
    };
    for advertised in [None, Some(0)] {
        let wire = serde_json::to_value(heartbeat_body(&host, 3, None, advertised))
            .expect("heartbeat serialises");
        assert!(wire.get("configContract").is_none(), "{wire}");
        assert!(wire.get("execution").is_none(), "{wire}");
        assert_eq!(wire["hostname"], "host-older");
        assert_eq!(wire["uptimeSeconds"], 3);
    }
    let current = serde_json::to_value(heartbeat_body(
        &host,
        3,
        None,
        Some(crate::console_contract::RELEASE_CONTRACT),
    ))
    .expect("heartbeat serialises");
    assert!(current.get("configContract").is_some());
    assert!(current.get("execution").is_some());
}

#[test]
fn an_older_console_is_not_sent_engine_update_required() {
    let accepts = |advertised: Option<u32>, status: ConfigStatus| {
        crate::console_contract::accepts(advertised, status_contract(status))
    };
    assert!(!accepts(None, ConfigStatus::EngineUpdateRequired));
    assert!(accepts(None, ConfigStatus::ConfigFormatUnsupported));
    assert!(accepts(
        Some(crate::console_contract::RELEASE_CONTRACT),
        ConfigStatus::EngineUpdateRequired
    ));
}

#[test]
fn an_older_console_reply_without_the_header_is_read_without_failing() {
    let reply = serde_json::json!({
        "data": {
            "configVersion": "2026-01-01T00:00:00.000Z",
            "serverTime": "2026-01-01T00:00:00.000Z",
            "usageLimits": [],
            "blocked": false,
            "blockedReason": null,
            "blockedUntil": null,
            "license": {
                "tier": "community",
                "licensed": false,
                "features": {},
                "expiresAt": null,
                "status": "active",
                "warnings": [],
                "gracePeriodUntil": null,
                "enforced": false
            }
        }
    })
    .to_string();
    let decoded = DataBody::<HeartbeatResponse>::decode(&reply);
    assert!(decoded.is_some());
    let console = "https://older-console.example.test";
    let headers = reqwest::header::HeaderMap::new();
    assert!(!crate::console_contract::record_reply(console, &headers));
    assert_eq!(crate::console_contract::advertised(console), None);
    assert!(DataBody::<HeartbeatResponse>::decode("{\"data\":{\"unexpected\":true}}").is_none());
}
