use super::*;

fn refused(body: &'static str) -> reqwest::Response {
    refused_with(403, body)
}

fn refused_with(status: u16, body: &'static str) -> reqwest::Response {
    reqwest::Response::from(
        axum::http::Response::builder()
            .status(status)
            .header("content-type", "application/json")
            .body(body)
            .unwrap(),
    )
}

#[tokio::test]
async fn a_principal_refusal_is_read_by_its_code() {
    assert!(matches!(
        principal_refusal(refused(
            r#"{"error":{"code":"user_disabled","message":"This user account is disabled","status":403}}"#
        ))
        .await,
        GatewayError::Forbidden(crate::error::ForbiddenReason::UserDisabled)
    ));
    assert!(matches!(
        principal_refusal(refused(
            r#"{"error":{"code":"tenant_disabled","message":"x","status":403}}"#
        ))
        .await,
        GatewayError::Forbidden(crate::error::ForbiddenReason::TenantDisabled)
    ));
}

#[tokio::test]
async fn a_forbidden_principal_without_a_known_code_is_an_outage() {
    for body in [
        r#"{"error":{"code":"forbidden","message":"x","status":403}}"#,
        "user disabled",
        "",
    ] {
        assert!(matches!(
            principal_refusal(refused(body)).await,
            GatewayError::AdminConsoleUnavailable
        ));
    }
}

#[tokio::test]
async fn only_the_unresolved_code_reads_as_an_unresolved_subject() {
    assert!(matches!(
        unresolved_subject(refused_with(
            404,
            r#"{"error":{"code":"subject_identity_unresolved","message":"The subject identity could not be resolved","status":404}}"#
        ))
        .await,
        Ok(None)
    ));
    for body in [
        r#"{"error":{"code":"not_found","message":"Not found","status":404}}"#,
        "<html>not found</html>",
        "",
    ] {
        assert!(matches!(
            unresolved_subject(refused_with(404, body)).await,
            Err(GatewayError::AdminConsoleUnavailable)
        ));
    }
}

#[tokio::test]
async fn only_a_licence_refusal_drops_an_audit_event_as_unlicensed() {
    assert!(
        audit_refusal(refused(
            r#"{"error":{"code":"license_required","message":"x","status":403,"details":{"requirement":"feature","feature":"auditTrail"}}}"#
        ))
        .await
        .is_ok()
    );
    for body in [
        r#"{"error":{"code":"forbidden","message":"x","status":403}}"#,
        r#"{"error":{"code":"foreign_deployment_tenant","message":"x","status":403}}"#,
        "",
    ] {
        assert!(matches!(
            audit_refusal(refused(body)).await,
            Err(GatewayError::AdminConsoleUnavailable)
        ));
    }
}

#[test]
fn a_console_refusal_of_self_rotation_keeps_its_403_and_code() {
    let headers = reqwest::header::HeaderMap::new();
    let refusal = self_rotation_status(reqwest::StatusCode::FORBIDDEN, &headers)
        .expect_err("a 403 is a refusal");
    assert_eq!(refusal.status().as_u16(), 403);
    assert_eq!(refusal.house_code(), "forbidden");
    for status in [
        reqwest::StatusCode::UNAUTHORIZED,
        reqwest::StatusCode::NOT_FOUND,
    ] {
        assert!(matches!(
            self_rotation_status(status, &headers),
            Err(GatewayError::Unauthenticated)
        ));
    }
}
