use super::*;
use crate::sign_in::{IdentityProvider, SessionEndCode, SignInFailure};

fn parsed(value: serde_json::Value) -> Result<AuditEvent, serde_json::Error> {
    serde_json::from_value(value)
}

#[test]
fn each_audit_event_arrives_as_a_tagged_camel_case_object() {
    assert_eq!(
        parsed(serde_json::json!({
            "action": "login_success",
            "kind": "reauthentication",
            "provider": "entra"
        }))
        .ok(),
        Some(AuditEvent::LoginSuccess {
            kind: SignInKind::Reauthentication,
            provider: Some(IdentityProvider::Entra),
        })
    );
    assert_eq!(
        parsed(serde_json::json!({ "action": "login_failure", "failure": "ports_busy" })).ok(),
        Some(AuditEvent::LoginFailure {
            failure: Some(SignInFailure::PortsBusy)
        })
    );
    assert_eq!(
        parsed(serde_json::json!({ "action": "token_refresh_failed", "code": "idp_refused" })).ok(),
        Some(AuditEvent::TokenRefreshFailed {
            code: SessionEndCode::IdpRefused
        })
    );
    assert_eq!(
        parsed(serde_json::json!({ "action": "logout" })).ok(),
        Some(AuditEvent::Logout {})
    );
    assert_eq!(
        parsed(serde_json::json!({ "action": "token_rejected" })).ok(),
        Some(AuditEvent::TokenRejected {})
    );
}

#[test]
fn free_text_unknown_actions_and_unknown_fields_are_refused() {
    for refused in [
        serde_json::json!({ "action": "anything", "payloadJson": "{}" }),
        serde_json::json!({ "action": "login_failure", "failure": "Token exchange failed (400)" }),
        serde_json::json!({ "action": "login_success", "kind": "interactive", "provider": null, "note": "x" }),
        serde_json::json!({ "category": "auth", "action": "logout" }),
        serde_json::json!({ "action": "token_refresh_failed", "code": "session_expired", "detail": "x" }),
    ] {
        assert!(parsed(refused.clone()).is_err(), "{refused}");
    }
}

#[test]
fn each_audit_event_maps_to_its_catalogue_kind_and_a_closed_reason_code() {
    let cases = [
        (
            AuditEvent::LoginSuccess {
                kind: SignInKind::Interactive,
                provider: Some(IdentityProvider::Okta),
            },
            ClientAuditKind::LoginSuccess,
            Some("interactive"),
        ),
        (
            AuditEvent::LoginSuccess {
                kind: SignInKind::Reauthentication,
                provider: None,
            },
            ClientAuditKind::LoginSuccess,
            Some("reauthentication"),
        ),
        (
            AuditEvent::LoginFailure {
                failure: Some(SignInFailure::PortsBusy),
            },
            ClientAuditKind::LoginFailure,
            Some("ports_busy"),
        ),
        (
            AuditEvent::LoginFailure { failure: None },
            ClientAuditKind::LoginFailure,
            None,
        ),
        (
            AuditEvent::TokenRejected {},
            ClientAuditKind::LoginFailure,
            Some("token_rejected"),
        ),
        (
            AuditEvent::TokenRefreshFailed {
                code: SessionEndCode::IdpRefused,
            },
            ClientAuditKind::TokenRefreshFailure,
            Some("idp_refused"),
        ),
        (
            AuditEvent::Logout {},
            ClientAuditKind::Logout,
            Some("signed_out"),
        ),
    ];
    for (event, kind, reason) in cases {
        let (mapped_kind, mapped_reason) = event.client_event();
        assert_eq!(mapped_kind, kind, "{event:?}");
        assert_eq!(mapped_reason.as_deref(), reason, "{event:?}");
        if let Some(code) = mapped_reason {
            assert!(
                ellmgate_engine_api::client_audit::ClientAuditReason::parse(&code).is_ok(),
                "{code}"
            );
        }
    }
}

#[test]
fn every_sign_in_failure_code_is_a_valid_audit_reason() {
    for failure in [
        SignInFailure::EngineUnavailable,
        SignInFailure::SignInRejected,
        SignInFailure::EnrolledDeviceRequired,
        SignInFailure::ConsoleInvalidResponse,
    ] {
        let (_, reason) = AuditEvent::LoginFailure {
            failure: Some(failure),
        }
        .client_event();
        assert!(
            reason.as_deref().is_some_and(|code| {
                ellmgate_engine_api::client_audit::ClientAuditReason::parse(code).is_ok()
            }),
            "{failure:?}"
        );
    }
}
