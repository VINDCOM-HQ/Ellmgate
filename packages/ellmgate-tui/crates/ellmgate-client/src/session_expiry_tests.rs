use serde_json::json;

use super::*;
use crate::Client;
use crate::client::engine_error;
use crate::test_http::{one_shot, within};

fn expiry(status: u16, body: serde_json::Value) -> Option<SessionExpired> {
    session_expired_from(&engine_error(status, None, body.to_string().as_bytes()))
}

#[test]
fn a_coded_401_is_a_session_expiry_with_its_reason() {
    for (reason, expected) in [
        ("idle", ExpiryReason::Idle),
        ("absolute", ExpiryReason::Absolute),
        ("later", ExpiryReason::Unknown),
    ] {
        let body = json!({"error":{"code":"session_expired","message":"ignored","status":401,"details":{"reason":reason}}});
        assert_eq!(expiry(401, body), Some(SessionExpired { reason: expected }));
    }
    assert_eq!(
        expiry(
            401,
            json!({"error":{"code":"reauthentication_required","message":"m","status":401}})
        ),
        Some(SessionExpired {
            reason: ExpiryReason::InteractiveSignInRequired
        })
    );
    assert_eq!(
        expiry(
            401,
            json!({"error":{"code":"storage_locked","message":"m","status":401}})
        ),
        None
    );
    assert_eq!(
        expiry(
            403,
            json!({"error":{"code":"session_expired","message":"m","status":403}})
        ),
        None
    );
}

#[test]
fn the_sign_in_expired_event_carries_its_reason() {
    let event: SignInExpiredEvent =
        serde_json::from_value(json!({"code":"session_expired","reason":"absolute"}))
            .expect("event");
    assert_eq!(
        from_event(&event),
        SessionExpired {
            reason: ExpiryReason::Absolute
        }
    );
}

#[tokio::test]
async fn an_expired_stream_open_is_a_typed_expiry() {
    let (url, _task) = one_shot(
        401,
        "",
        r#"{"error":{"code":"session_expired","message":"Your session has expired. Sign in again to continue.","status":401,"details":{"reason":"idle"}}}"#,
    )
    .await;
    let error = match within(Client::new(url).events_global()).await {
        Ok(_) => panic!("the stream must be refused"),
        Err(error) => error,
    };
    assert!(is_session_expired(&error));
    assert_eq!(
        error
            .downcast_ref::<SessionExpired>()
            .map(|expired| expired.reason),
        Some(ExpiryReason::Idle)
    );
}

#[tokio::test]
async fn the_sign_in_status_is_read_from_the_v1_route() {
    let (url, task) = one_shot(
        200,
        "",
        r#"{"data":{"signedIn":true,"sessionAssurance":"idp_auth_time","policyVerified":true,"idleTimeoutMinutes":30,"absoluteTimeoutHours":12,"deploymentSessionAssurance":null}}"#,
    )
    .await;
    let status = within(Client::new(url).session_status())
        .await
        .expect("status");
    assert!(status.signed_in);
    assert_eq!(status.idle_timeout_minutes, 30);
    let request = within(task).await.expect("request");
    assert!(request.starts_with("GET /api/v1/sign-in "));
}
