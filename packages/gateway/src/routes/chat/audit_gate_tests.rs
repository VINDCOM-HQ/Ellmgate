use super::{AuditGate, chat_audit_enabled};
use crate::admin::LicenseStatus;
use crate::error::GatewayError;

fn license(audit_trail: Option<bool>) -> LicenseStatus {
    LicenseStatus {
        enforced: false,
        status: crate::admin::LicenseState::Active,
        licensed: true,
        tier: crate::admin::LicenseTier::Enterprise,
        expires_at: None,
        entitlement_token: None,
        audit_trail,
    }
}

fn ok(audit_trail: Option<bool>) -> Result<LicenseStatus, GatewayError> {
    Ok(license(audit_trail))
}

fn console_down() -> Result<LicenseStatus, GatewayError> {
    Err(GatewayError::AdminConsoleUnavailable)
}

#[test]
fn chat_audit_enabled_when_audit_trail_is_licensed() {
    assert!(chat_audit_enabled(&ok(Some(true))));
}

#[test]
fn chat_audit_disabled_when_audit_trail_is_not_licensed() {
    assert!(!chat_audit_enabled(&ok(Some(false))));
}

#[test]
fn chat_audit_enabled_for_older_console_without_the_flag() {
    assert!(chat_audit_enabled(&ok(None)));
}

#[test]
fn chat_audit_fails_open_when_the_console_licence_lookup_errors() {
    assert!(chat_audit_enabled(&console_down()));
}

#[test]
fn audit_gate_posts_without_metrics_when_only_the_audit_trail_is_licensed() {
    let gate = AuditGate::from_license(&ok(Some(true)));
    assert_eq!(
        gate,
        AuditGate {
            chat_audit: true,
            record_metrics: false,
        }
    );
    assert!(gate.should_post());
}

#[test]
fn audit_gate_skips_posting_when_unlicensed_and_not_observability_entitled() {
    let gate = AuditGate::from_license(&ok(Some(false)));
    assert!(!gate.chat_audit);
    assert!(!gate.record_metrics);
    assert!(!gate.should_post());
}

#[test]
fn audit_gate_posts_when_observability_alone_is_entitled() {
    let gate = AuditGate {
        chat_audit: false,
        record_metrics: true,
    };
    assert!(gate.should_post());
}

#[test]
fn audit_gate_never_records_metrics_when_the_console_lookup_errors() {
    let gate = AuditGate::from_license(&console_down());
    assert!(gate.chat_audit);
    assert!(!gate.record_metrics);
    assert!(gate.should_post());
}

#[test]
fn audit_gate_without_entitlement_token_never_records_metrics() {
    for flag in [None, Some(true), Some(false)] {
        assert!(!AuditGate::from_license(&ok(flag)).record_metrics);
    }
}
