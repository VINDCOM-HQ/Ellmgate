use serde_json::Value;

use super::anchor::TrustAnchor;
use super::console::AdminConsole;
use super::protocol::deployment_fingerprint;
use super::record::{RecordSource, VerifiedRecord};
use super::schema::status::{EnrollmentState, EnrollmentStatus};
use super::schema::wire::{
    CanonicalConsoleUrl, ConsoleHost, DeploymentFingerprint, EnrollmentSource, Kid,
    Rfc3339Timestamp, Uuid,
};
use crate::config_signature::PublicKey;

#[derive(Default)]
pub(crate) struct StatusInputs<'a> {
    pub(crate) console: Option<&'a AdminConsole>,
    pub(crate) record: Option<&'a VerifiedRecord>,
    pub(crate) anchor: Option<&'a TrustAnchor>,
    pub(crate) revoked_enrollment: Option<&'a str>,
    pub(crate) expected_deployment: Option<&'a str>,
    pub(crate) enrolled_elsewhere: bool,
}

pub(crate) struct PendingSummary<'a> {
    pub(crate) console: &'a AdminConsole,
    pub(crate) deployment_id: &'a str,
    pub(crate) enrollment_id: &'a str,
    pub(crate) key: &'a PublicKey,
}

fn rfc3339(seconds: u64) -> Option<Rfc3339Timestamp> {
    let seconds = i64::try_from(seconds).ok()?;
    let text = chrono::DateTime::from_timestamp(seconds, 0)?
        .to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    Rfc3339Timestamp::try_from(text).ok()
}

fn empty(state: EnrollmentState, console: Option<&AdminConsole>) -> EnrollmentStatus {
    EnrollmentStatus {
        state,
        console_host: console.and_then(|console| ConsoleHost::try_from(console.host()).ok()),
        console_url: console
            .and_then(|console| CanonicalConsoleUrl::try_from(console.url().to_string()).ok()),
        deployment_fingerprint: None,
        enrollment_id: None,
        enrolled_at: None,
        source: None,
        kid: None,
        recovery_kid: None,
        user_key: None,
        machine: None,
    }
}

fn with_recovery(
    mut status: EnrollmentStatus,
    anchor: Option<&TrustAnchor>,
    deployment_id: &str,
) -> EnrollmentStatus {
    status.recovery_kid = anchor
        .filter(|anchor| anchor.deployment_id.as_deref() == Some(deployment_id))
        .and_then(|anchor| anchor.recovery.as_ref())
        .and_then(|recovery| Kid::try_from(recovery.kid.clone()).ok());
    status
}

fn with_key(
    mut status: EnrollmentStatus,
    deployment_id: &str,
    key: &PublicKey,
) -> EnrollmentStatus {
    status.deployment_fingerprint =
        deployment_fingerprint(deployment_id, &key.kid, &key.public_key)
            .and_then(|fingerprint| DeploymentFingerprint::try_from(fingerprint).ok());
    status.kid = Kid::try_from(key.kid.clone()).ok();
    status
}

fn from_record(
    state: EnrollmentState,
    console: &AdminConsole,
    record: &VerifiedRecord,
) -> EnrollmentStatus {
    let mut status = with_key(
        empty(state, Some(console)),
        &record.deployment_id,
        &record.key,
    );
    status.enrollment_id = Uuid::try_from(record.enrollment_id.clone()).ok();
    status.enrolled_at = rfc3339(record.enrolled_at);
    status.source = Some(match record.source {
        RecordSource::Machine => EnrollmentSource::Mdm,
        RecordSource::User => EnrollmentSource::User,
    });
    status
}

pub(in crate::enrollment) fn build_status(inputs: &StatusInputs<'_>) -> EnrollmentStatus {
    let Some(console) = inputs.console else {
        return empty(EnrollmentState::Unenrolled, None);
    };
    if let Some(record) = inputs.record {
        if inputs.revoked_enrollment == Some(record.enrollment_id.as_str()) {
            return from_record(EnrollmentState::Revoked, console, record);
        }
        let conflicting = inputs.anchor.is_some_and(|anchor| {
            anchor
                .deployment_id
                .as_deref()
                .is_some_and(|bound| bound != record.deployment_id)
                && !anchor.accepts_reroot_to(record)
                && anchor.enrollment_id() != Some(record.enrollment_id.as_str())
        });
        let state = if conflicting {
            EnrollmentState::Mismatch
        } else {
            EnrollmentState::Enrolled
        };
        return with_recovery(
            from_record(state, console, record),
            inputs.anchor,
            &record.deployment_id,
        );
    }
    let Some(anchor) = inputs.anchor else {
        let state = if inputs.enrolled_elsewhere {
            EnrollmentState::Mismatch
        } else {
            EnrollmentState::Unenrolled
        };
        return empty(state, Some(console));
    };
    let (Some(deployment), Some(key)) = (anchor.deployment_id.as_deref(), anchor.keys.first())
    else {
        return empty(EnrollmentState::Unenrolled, Some(console));
    };
    let state = if inputs
        .expected_deployment
        .is_some_and(|expected| expected != deployment)
    {
        EnrollmentState::Mismatch
    } else {
        EnrollmentState::Enrolled
    };
    with_recovery(
        with_key(empty(state, Some(console)), deployment, key),
        inputs.anchor,
        deployment,
    )
}

pub(in crate::enrollment) fn pending_status(pending: &PendingSummary<'_>) -> EnrollmentStatus {
    let mut status = with_key(
        empty(EnrollmentState::Pending, Some(pending.console)),
        pending.deployment_id,
        pending.key,
    );
    status.enrollment_id = Uuid::try_from(pending.enrollment_id.to_string()).ok();
    status
}

pub(in crate::enrollment) fn to_value(status: &EnrollmentStatus) -> Value {
    serde_json::to_value(status).unwrap_or(Value::Null)
}

pub(crate) fn render_text(status: &Value) -> String {
    let field = |name: &str| status.get(name).and_then(Value::as_str);
    let mut lines = vec![format!("State: {}", field("state").unwrap_or("unknown"))];
    for (label, name) in [
        ("Admin console", "consoleHost"),
        ("Deployment fingerprint", "deploymentFingerprint"),
        ("Enrolment ID", "enrollmentId"),
        ("Enrolled at", "enrolledAt"),
        ("Source", "source"),
        ("Signing key ID", "kid"),
    ] {
        if let Some(value) = field(name) {
            lines.push(format!("{label}: {value}"));
        }
    }
    if let Some(machine) = status.get("machine") {
        lines.extend(machine_lines(machine));
    }
    lines.join("\n")
}

fn text_of(value: Option<&Value>) -> &str {
    value.and_then(Value::as_str).unwrap_or("unknown")
}

fn machine_lines(machine: &Value) -> Vec<String> {
    let attestation = machine.get("attestation");
    let state = text_of(attestation.and_then(|attestation| attestation.get("state")));
    let attestation_line = match attestation
        .and_then(|attestation| attestation.get("protection"))
        .and_then(Value::as_str)
    {
        Some(protection) => format!("Machine attestation: {state} ({protection})"),
        None => format!("Machine attestation: {state}"),
    };
    vec![
        format!("Machine device key: {}", text_of(machine.get("deviceKey"))),
        attestation_line,
        format!("Machine user keys: {}", text_of(machine.get("userKeys"))),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const DEPLOYMENT: &str = "11111111-1111-4111-8111-111111111111";
    const ENROLLMENT: &str = "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f";

    fn console() -> AdminConsole {
        AdminConsole::parse("https://console.example.com:8443").expect("console")
    }

    fn key() -> PublicKey {
        PublicKey {
            kid: String::from("k1_AzliGSN_daZPEq63"),
            public_key: String::from("JUO5L_EJVRFHatyDadtt3JM2ZaEZeN2hQE7hBmypVZ0"),
        }
    }

    fn record(source: RecordSource) -> VerifiedRecord {
        VerifiedRecord {
            enrollment_id: String::from(ENROLLMENT),
            deployment_id: String::from(DEPLOYMENT),
            key: key(),
            enrolled_at: 1_800_000_000,
            source,
        }
    }

    #[test]
    fn an_enrolled_record_reports_host_fingerprint_and_origin() {
        let console = console();
        let record = record(RecordSource::User);
        let status = to_value(&build_status(&StatusInputs {
            console: Some(&console),
            record: Some(&record),
            ..StatusInputs::default()
        }));
        assert_eq!(
            status,
            json!({
                "state": "enrolled",
                "consoleHost": "console.example.com:8443",
                "consoleUrl": "https://console.example.com:8443",
                "deploymentFingerprint": "56e14d7e3cb7b2c63d511acf38704003",
                "enrollmentId": ENROLLMENT,
                "enrolledAt": "2027-01-15T08:00:00Z",
                "source": "user",
                "kid": "k1_AzliGSN_daZPEq63"
            })
        );
        assert!(
            render_text(&status)
                .contains("Deployment fingerprint: 56e14d7e3cb7b2c63d511acf38704003")
        );
    }

    #[test]
    fn revocation_mismatch_and_absence_are_distinguished() {
        let console = console();
        let record = record(RecordSource::Machine);
        let revoked = build_status(&StatusInputs {
            console: Some(&console),
            record: Some(&record),
            revoked_enrollment: Some(ENROLLMENT),
            ..StatusInputs::default()
        });
        assert_eq!(revoked.state, EnrollmentState::Revoked);
        let foreign = TrustAnchor {
            deployment_id: Some(String::from("22222222-2222-4222-8222-222222222222")),
            ..TrustAnchor::from_record(
                &VerifiedRecord {
                    enrolled_at: 1_900_000_000,
                    enrollment_id: String::from("44444444-4444-4444-8444-444444444444"),
                    ..record.clone()
                },
                None,
            )
        };
        let mismatch = build_status(&StatusInputs {
            console: Some(&console),
            record: Some(&record),
            anchor: Some(&foreign),
            ..StatusInputs::default()
        });
        assert_eq!(mismatch.state, EnrollmentState::Mismatch);
        assert_eq!(
            to_value(&build_status(&StatusInputs::default())),
            json!({ "state": "unenrolled" })
        );
        assert_eq!(
            to_value(&build_status(&StatusInputs {
                console: Some(&console),
                ..StatusInputs::default()
            })),
            json!({
                "state": "unenrolled",
                "consoleHost": "console.example.com:8443",
                "consoleUrl": "https://console.example.com:8443"
            })
        );
    }

    #[test]
    fn a_key_pinned_anchor_without_a_record_still_reports_its_deployment() {
        let console = console();
        let anchor = TrustAnchor {
            deployment_id: Some(String::from(DEPLOYMENT)),
            ..TrustAnchor::from_key(key())
        };
        let enrolled = build_status(&StatusInputs {
            console: Some(&console),
            anchor: Some(&anchor),
            ..StatusInputs::default()
        });
        assert_eq!(enrolled.state, EnrollmentState::Enrolled);
        assert!(enrolled.deployment_fingerprint.is_some());
        let mismatch = build_status(&StatusInputs {
            console: Some(&console),
            anchor: Some(&anchor),
            expected_deployment: Some("22222222-2222-4222-8222-222222222222"),
            ..StatusInputs::default()
        });
        assert_eq!(mismatch.state, EnrollmentState::Mismatch);
    }

    fn recovery() -> PublicKey {
        PublicKey {
            kid: String::from("k1_Rr0AcqmKP3IJDfww"),
            public_key: String::from("JUO5L_EJVRFHatyDadtt3JM2ZaEZeN2hQE7hBmypVZ0"),
        }
    }

    #[test]
    fn the_status_names_the_recovery_key_the_anchor_pinned_for_its_own_deployment() {
        let console = console();
        let record = record(RecordSource::User);
        let pinned = TrustAnchor {
            deployment_id: Some(String::from(DEPLOYMENT)),
            recovery: Some(recovery()),
            ..TrustAnchor::from_key(key())
        };
        let enrolled = build_status(&StatusInputs {
            console: Some(&console),
            record: Some(&record),
            anchor: Some(&pinned),
            ..StatusInputs::default()
        });
        assert_eq!(
            to_value(&enrolled)["recoveryKid"],
            json!("k1_Rr0AcqmKP3IJDfww")
        );
        let anchor_only = build_status(&StatusInputs {
            console: Some(&console),
            anchor: Some(&pinned),
            ..StatusInputs::default()
        });
        assert_eq!(
            to_value(&anchor_only)["recoveryKid"],
            json!("k1_Rr0AcqmKP3IJDfww")
        );
        let foreign = TrustAnchor {
            deployment_id: Some(String::from("22222222-2222-4222-8222-222222222222")),
            ..pinned.clone()
        };
        let other_deployment = build_status(&StatusInputs {
            console: Some(&console),
            record: Some(&record),
            anchor: Some(&foreign),
            ..StatusInputs::default()
        });
        assert!(other_deployment.recovery_kid.is_none());
        let unpinned = build_status(&StatusInputs {
            console: Some(&console),
            record: Some(&record),
            ..StatusInputs::default()
        });
        assert!(to_value(&unpinned).get("recoveryKid").is_none());
        assert_eq!(
            super::super::api_status::api_status(enrolled).recovery_kid,
            Some(String::from("k1_Rr0AcqmKP3IJDfww"))
        );
    }

    #[test]
    fn the_status_names_the_canonical_console_url_for_console_discovery() {
        let console = AdminConsole::parse("HTTPS://Console.Example.com:443/").expect("console");
        let status = to_value(&build_status(&StatusInputs {
            console: Some(&console),
            ..StatusInputs::default()
        }));
        assert_eq!(status["consoleUrl"], json!("https://console.example.com"));
        assert_eq!(status["consoleHost"], json!("console.example.com"));
        let pending = to_value(&pending_status(&PendingSummary {
            console: &console,
            deployment_id: DEPLOYMENT,
            enrollment_id: ENROLLMENT,
            key: &key(),
        }));
        assert_eq!(pending["consoleUrl"], json!("https://console.example.com"));
        let parsed: EnrollmentStatus = serde_json::from_value(status).expect("schema");
        assert!(parsed.console_url.is_some());
        assert!(
            serde_json::from_value::<EnrollmentStatus>(
                json!({ "state": "unenrolled", "consoleUrl": "HTTPS://console.example.com/" })
            )
            .is_err()
        );
    }

    #[test]
    fn a_pending_enrolment_shows_what_the_user_must_confirm() {
        let console = console();
        let status = to_value(&pending_status(&PendingSummary {
            console: &console,
            deployment_id: DEPLOYMENT,
            enrollment_id: ENROLLMENT,
            key: &key(),
        }));
        assert_eq!(status["state"], json!("pending"));
        assert_eq!(
            status["deploymentFingerprint"],
            json!("56e14d7e3cb7b2c63d511acf38704003")
        );
    }
}
