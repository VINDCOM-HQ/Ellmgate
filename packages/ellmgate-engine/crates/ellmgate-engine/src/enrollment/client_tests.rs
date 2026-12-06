use super::*;
use crate::enrollment::protocol::parse_token;
use crate::enrollment::test_console::{self, Mode, TOKEN};

#[test]
fn only_https_or_debug_loopback_consoles_are_contacted() {
    assert!(transport_allowed("https://console.example.com"));
    assert!(transport_allowed("http://127.0.0.1:8080"));
    assert!(transport_allowed("http://localhost:8080"));
    assert!(transport_allowed("http://[::1]:8080"));
    assert!(!transport_allowed("http://console.example.com"));
    assert!(!transport_allowed("ftp://console.example.com"));
    assert!(!transport_allowed("not a url"));
}

#[test]
fn console_statuses_map_to_refused_or_retryable() {
    assert_eq!(classify_status(401, None), EnrollError::Refused);
    assert_eq!(classify_status(400, None), EnrollError::Refused);
    assert_eq!(
        classify_status(429, Some(30)),
        EnrollError::Unavailable {
            retry_after: Some(30)
        }
    );
    assert_eq!(
        classify_status(503, None),
        EnrollError::Unavailable { retry_after: None }
    );
    assert_eq!(
        classify_status(302, Some(5)),
        EnrollError::Unavailable { retry_after: None }
    );
}

async fn attempt_against(
    mode: Mode,
) -> (
    Result<VerifiedEnrollment, EnrollError>,
    test_console::Console,
) {
    let console = test_console::start(mode).await;
    let token = parse_token(TOKEN).expect("token");
    let device = DeviceSigningKey::generate().expect("device key");
    let http = http_client().expect("client");
    let result = enroll(
        &http,
        &EnrollAttempt {
            console_url: &console.url,
            token: &token,
            device: &device,
            pinned_keys: &[],
            expected_deployment: None,
            reported: reported_device(),
        },
    )
    .await;
    (result, console)
}

#[tokio::test]
async fn a_verified_enrolment_never_sends_the_token_secret() {
    let (result, console) = attempt_against(Mode::Accept).await;
    let verified = result.expect("verified");
    assert_eq!(verified.enrollment_id(), test_console::ENROLLMENT);
    assert_eq!(verified.deployment_id(), test_console::DEPLOYMENT);
    assert_eq!(verified.fingerprint.len(), 32);
    let seen = console.seen.lock().expect("seen");
    let body = seen.enroll_bodies.first().expect("request").to_string();
    assert!(!body.contains("AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"));
    assert!(body.contains("3b7d2f64-0c1e-4a8b-9d5f-6e2a1c4b8f90"));
}

#[tokio::test]
async fn console_refusals_and_outages_are_reported_without_detail() {
    assert_eq!(
        attempt_against(Mode::Refuse).await.0.map(|_| ()),
        Err(EnrollError::Refused)
    );
    assert_eq!(
        attempt_against(Mode::RateLimited).await.0.map(|_| ()),
        Err(EnrollError::Unavailable {
            retry_after: Some(42)
        })
    );
    assert_eq!(
        attempt_against(Mode::Unavailable).await.0.map(|_| ()),
        Err(EnrollError::Unavailable { retry_after: None })
    );
    assert_eq!(
        attempt_against(Mode::Redirect).await.0.map(|_| ()),
        Err(EnrollError::Unavailable { retry_after: None })
    );
}

#[tokio::test]
async fn a_response_for_another_console_or_with_a_forged_proof_is_refused() {
    assert_eq!(
        attempt_against(Mode::WrongConsole).await.0.map(|_| ()),
        Err(EnrollError::Verification(VerifyFailure::ConsoleMismatch))
    );
    assert_eq!(
        attempt_against(Mode::ForgedProof).await.0.map(|_| ()),
        Err(EnrollError::Verification(VerifyFailure::ServerProof))
    );
}

#[tokio::test]
async fn an_insecure_console_is_never_contacted() {
    let token = parse_token(TOKEN).expect("token");
    let device = DeviceSigningKey::generate().expect("device key");
    let http = http_client().expect("client");
    let result = enroll(
        &http,
        &EnrollAttempt {
            console_url: "http://console.example.com",
            token: &token,
            device: &device,
            pinned_keys: &[],
            expected_deployment: None,
            reported: None,
        },
    )
    .await;
    assert_eq!(result.map(|_| ()), Err(EnrollError::InsecureConsole));
}

#[tokio::test]
async fn unenrolment_is_signed_with_the_enrolled_device_key() {
    let console = test_console::start(Mode::Accept).await;
    let token = parse_token(TOKEN).expect("token");
    let device = DeviceSigningKey::generate().expect("device key");
    let http = http_client().expect("client");
    enroll(
        &http,
        &EnrollAttempt {
            console_url: &console.url,
            token: &token,
            device: &device,
            pinned_keys: &[],
            expected_deployment: None,
            reported: None,
        },
    )
    .await
    .expect("enrolled");
    assert_eq!(
        notify_unenroll(&http, &console.url, &device, test_console::ENROLLMENT).await,
        Ok(UnenrollOutcome::Unenrolled)
    );
    let stranger = DeviceSigningKey::generate().expect("device key");
    assert_eq!(
        notify_unenroll(&http, &console.url, &stranger, test_console::ENROLLMENT).await,
        Err(EnrollError::Refused)
    );
    let seen = console.seen.lock().expect("seen");
    assert_eq!(
        seen.unenroll_proofs,
        vec![
            (String::from(test_console::ENROLLMENT), true),
            (String::new(), false)
        ]
    );
}

#[test]
fn retry_after_accepts_delay_seconds_and_every_http_date_form() {
    let at = 784_111_777;
    let now = at - 60;
    assert_eq!(parse_retry_after("120", now), Some(120));
    assert_eq!(parse_retry_after(" 7 ", now), Some(7));
    assert_eq!(
        parse_retry_after("Sun, 06 Nov 1994 08:49:37 GMT", now),
        Some(60)
    );
    assert_eq!(
        parse_retry_after("Sunday, 06-Nov-94 08:49:37 GMT", now),
        Some(60)
    );
    assert_eq!(parse_retry_after("Sun Nov  6 08:49:37 1994", now), Some(60));
    assert_eq!(
        parse_retry_after("Sun, 06 Nov 1994 08:49:37 GMT", at + 3600),
        Some(0)
    );
    assert_eq!(parse_retry_after("999999999", now), Some(3_600));
    assert_eq!(parse_retry_after("3601", now), Some(3_600));
    for invalid in [
        "",
        "soon",
        "-5",
        "1.5",
        "Sun, 06 Nov 1994 08:49:37 +0100",
        "Sun, 06 Nov 1994 08:49:37",
        "Mon, 06 Nov 1994 08:49:37 GMT",
    ] {
        assert_eq!(parse_retry_after(invalid, now), None, "{invalid:?}");
    }
}
