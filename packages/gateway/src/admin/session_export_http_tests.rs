use super::*;

fn refused(code: &str, issues: Vec<ConsoleIssue>) -> ConsoleError {
    ConsoleError {
        code: Some(code.to_string()),
        issues,
    }
}

#[test]
fn only_the_issues_of_an_invalid_request_are_relayed_stripped_and_bounded() {
    let issue = ConsoleIssue {
        path: String::from("audience"),
        message: format!("bad\r\ninput{}", "x".repeat(1000)),
    };
    let error = rejection(
        StatusCode::BAD_REQUEST,
        refused(INVALID_REQUEST_CODE, vec![issue]),
        "register",
    );
    let GatewayError::BadRequest(info) = error else {
        panic!("an invalid request is relayed as a validation issue");
    };
    assert!(!info.detail.contains('\r') && !info.detail.contains('\n'));
    assert_eq!(info.detail.chars().count(), MAX_CONSOLE_MESSAGE_CHARS);
    assert_eq!(info.param.as_deref(), Some("audience"));
}

#[test]
fn a_refusal_without_issues_or_with_another_code_is_not_relayed() {
    for error in [
        refused(INVALID_REQUEST_CODE, Vec::new()),
        refused("invalid_idempotency_key", Vec::new()),
        ConsoleError::default(),
    ] {
        assert!(matches!(
            rejection(StatusCode::BAD_REQUEST, error, "register"),
            GatewayError::AdminConsoleUnavailable
        ));
    }
}

#[test]
fn a_share_purpose_the_policy_does_not_allow_is_a_403_with_the_permission_code() {
    let refusal = rejection(
        StatusCode::FORBIDDEN,
        refused(PURPOSE_NOT_ALLOWED_CODE, Vec::new()),
        "register",
    );
    assert_eq!(refusal.status().as_u16(), 403);
    assert_eq!(refusal.house_code(), "forbidden");
    assert!(!matches!(refusal, GatewayError::BadRequest(_)));
}

#[test]
fn forbidden_refusals_are_read_by_their_code() {
    assert!(matches!(
        rejection(
            StatusCode::FORBIDDEN,
            refused(USER_DISABLED_CODE, Vec::new()),
            "register"
        ),
        GatewayError::Forbidden(ForbiddenReason::UserDisabled)
    ));
    assert!(matches!(
        rejection(
            StatusCode::FORBIDDEN,
            refused(TENANT_DISABLED_CODE, Vec::new()),
            "register"
        ),
        GatewayError::Forbidden(ForbiddenReason::TenantDisabled)
    ));
    assert!(matches!(
        rejection(
            StatusCode::FORBIDDEN,
            refused("forbidden", Vec::new()),
            "register"
        ),
        GatewayError::AdminConsoleUnavailable
    ));
    assert!(matches!(
        rejection(StatusCode::FORBIDDEN, ConsoleError::default(), "register"),
        GatewayError::AdminConsoleUnavailable
    ));
}

#[test]
fn the_disabled_code_maps_to_a_distinct_forbidden_reason() {
    let error = rejection(
        StatusCode::FORBIDDEN,
        refused(SESSION_EXPORTS_DISABLED_CODE, Vec::new()),
        "register",
    );
    assert!(matches!(
        error,
        GatewayError::Forbidden(ForbiddenReason::SessionExportsDisabled)
    ));
}

#[test]
fn an_unexpected_status_fails_closed_as_unavailable() {
    let error = rejection(
        StatusCode::INTERNAL_SERVER_ERROR,
        ConsoleError::default(),
        "register",
    );
    assert!(matches!(error, GatewayError::AdminConsoleUnavailable));
}
