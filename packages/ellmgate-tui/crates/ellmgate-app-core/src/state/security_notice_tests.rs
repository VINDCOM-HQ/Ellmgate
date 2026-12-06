use super::*;
use ellmgate_engine_api::event_data::SecretSeverity;

fn detected(
    reason: SecretDetectionReason,
    findings: Vec<SecretFinding>,
    blocked: Option<bool>,
) -> SessionSecretDetectedEvent {
    SessionSecretDetectedEvent {
        session_id: String::from("ses_1"),
        reason,
        findings,
        blocked,
    }
}

fn finding(kind: SecretFindingKind, line: u64, occurrences: u64) -> SecretFinding {
    SecretFinding {
        kind,
        severity: SecretSeverity::High,
        line,
        occurrences,
    }
}

#[test]
fn a_redaction_notice_counts_the_values() {
    let one = SessionDlpRedactedEvent {
        session_id: String::from("ses_1"),
        redaction_count: 1,
    };
    assert_eq!(
        redaction_notice(&one).as_deref(),
        Some("1 sensitive value was redacted by policy before this reached the model.")
    );
    let none = SessionDlpRedactedEvent {
        redaction_count: 0,
        ..one
    };
    assert_eq!(redaction_notice(&none), None);
}

#[test]
fn a_secret_notice_is_built_from_the_closed_kinds_only() {
    let notice = secret_notice(&detected(
        SecretDetectionReason::Findings,
        vec![
            finding(SecretFindingKind::DetectedSecret, 4, 1),
            finding(SecretFindingKind::ConfiguredTerm, 2, 3),
        ],
        Some(true),
    ))
    .expect("a notice");
    assert_eq!(
        notice,
        "This message was not sent: possible secret (line 4), restricted term (line 2, 3 occurrences)."
    );
}

#[test]
fn an_unreadable_policy_has_its_own_notice() {
    let notice = secret_notice(&detected(
        SecretDetectionReason::PolicyUnreadable,
        Vec::new(),
        Some(true),
    ));
    assert_eq!(notice.as_deref(), Some(POLICY_UNREADABLE_NOTICE));
}

#[test]
fn findings_free_events_show_nothing() {
    assert_eq!(
        secret_notice(&detected(SecretDetectionReason::Findings, Vec::new(), None)),
        None
    );
}
