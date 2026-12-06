use super::*;

fn console(raw: &str) -> AdminConsole {
    AdminConsole::parse(raw).expect("console")
}

fn issued(id: &str, secret: &str) -> IssuedDevice {
    IssuedDevice {
        id: id.to_string(),
        secret: secret.to_string(),
    }
}

#[test]
fn issued_device_is_kept_only_when_well_formed() {
    assert_eq!(
        from_issued(&issued("dev_1", "s3cr3t")),
        Some(DeviceCredential {
            id: String::from("dev_1"),
            secret: String::from("s3cr3t"),
        })
    );
    assert_eq!(from_issued(&issued("dev 1", "x")), None);
    assert_eq!(from_issued(&issued("d", "x\r\nInjected: 1")), None);
    assert_eq!(from_issued(&issued(&"d".repeat(129), "x")), None);
    assert_eq!(from_issued(&issued("", "x")), None);
}

#[test]
fn credential_roundtrips_through_secure_storage_per_console() {
    let credential = DeviceCredential {
        id: String::from("dev_roundtrip"),
        secret: String::from("secret-value"),
    };
    save(&console("https://console-a.example/"), &credential).unwrap();
    assert_eq!(
        load(&console("https://console-a.example")).unwrap(),
        Some(credential)
    );
    assert_eq!(load(&console("https://console-b.example")).unwrap(), None);
}

#[test]
fn a_rejected_credential_is_recognised_in_the_house_envelope() {
    assert!(rejects_credential(
        403,
        r#"{"error":{"code":"device_credential_invalid","message":"x","status":403}}"#
    ));
    assert!(!rejects_credential(
        403,
        r#"{"code":"device_credential_invalid"}"#
    ));
    assert!(!rejects_credential(
        401,
        r#"{"error":{"code":"device_credential_invalid","message":"x","status":403}}"#
    ));
    assert!(!rejects_credential(
        403,
        r#"{"error":{"code":"account_suspended","message":"x","status":403}}"#
    ));
    assert!(!rejects_credential(403, "not json"));
}

#[test]
fn a_forgotten_credential_is_no_longer_loaded() {
    let target = console("https://forget.console.test");
    let credential = DeviceCredential {
        id: String::from("dev_forget_00000000000000000000"),
        secret: "s".repeat(43),
    };
    save(&target, &credential).expect("save");
    assert!(load(&target).expect("load").is_some());
    forget(&target).expect("forget");
    assert!(load(&target).expect("load").is_none());
}

#[test]
fn malformed_credentials_are_never_saved() {
    let bad = DeviceCredential {
        id: String::new(),
        secret: String::from("x"),
    };
    let target = console("https://console-c.example");
    assert!(save(&target, &bad).is_err());
    assert_eq!(load(&target).unwrap(), None);
}

fn credential() -> DeviceCredential {
    DeviceCredential {
        id: String::from("dev_plan"),
        secret: String::from("secret"),
    }
}

const MINUTE: std::time::Duration = std::time::Duration::from_secs(60);

fn at(base: std::time::Instant, minutes: u32) -> std::time::Instant {
    base + MINUTE * minutes
}

#[test]
fn a_stored_credential_is_sent_and_clears_any_backoff() {
    let base = std::time::Instant::now();
    let (backoff, plan) = RegistrationBackoff::default().plan(Ok(None), base);
    assert_eq!(plan, HeartbeatCredential::Register { attempt: 1 });
    let (backoff, plan) = backoff.plan(Ok(Some(credential())), at(base, 1));
    assert_eq!(plan, HeartbeatCredential::Present(credential()));
    assert_eq!(backoff, RegistrationBackoff::default());
}

#[test]
fn registrations_without_a_stored_credential_back_off_exponentially_up_to_a_cap() {
    let base = std::time::Instant::now();
    let mut backoff = RegistrationBackoff::default();
    let mut registrations = Vec::new();
    for minute in 0..=(48 * 60) {
        let (next, plan) = backoff.plan(
            Err(anyhow::anyhow!("keystore unavailable")),
            at(base, minute),
        );
        if let HeartbeatCredential::Register { attempt } = plan {
            registrations.push((attempt, minute));
        }
        backoff = next;
    }
    assert_eq!(
        &registrations[..7],
        &[
            (1, 0),
            (2, 5),
            (3, 15),
            (4, 35),
            (5, 75),
            (6, 155),
            (7, 315)
        ]
    );
    let gaps: Vec<u32> = registrations
        .windows(2)
        .map(|pair| pair[1].1 - pair[0].1)
        .collect();
    assert!(gaps.iter().all(|gap| *gap <= 6 * 60));
    assert_eq!(gaps.last(), Some(&(6 * 60)));
    assert!(registrations.len() <= 16, "{registrations:?}");
}

#[test]
fn a_skipped_heartbeat_reports_when_the_next_registration_is_allowed() {
    let base = std::time::Instant::now();
    let (backoff, _) = RegistrationBackoff::default().plan(Ok(None), base);
    let (_, plan) = backoff.plan(Ok(None), at(base, 1));
    assert_eq!(
        plan,
        HeartbeatCredential::Skip {
            retry_in: MINUTE * 4
        }
    );
}

#[test]
fn a_stored_registration_resets_the_backoff() {
    let base = std::time::Instant::now();
    let (backoff, _) = RegistrationBackoff::default().plan(Ok(None), base);
    let (_, plan) = backoff.registered().plan(Ok(None), at(base, 1));
    assert_eq!(plan, HeartbeatCredential::Register { attempt: 1 });
}
