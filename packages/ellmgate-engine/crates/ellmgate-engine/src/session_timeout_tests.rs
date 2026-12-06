use axum::http::{Method, StatusCode};
use serde_json::{Value, json};

use super::*;
use crate::session_timeout::record::ExpiryReason;

const MINUTE_MS: u64 = 60 * 1000;
const HOUR_MS: u64 = 60 * MINUTE_MS;

struct Fixture {
    root: std::path::PathBuf,
    state: AppState,
    console: AdminConsole,
    _serialised: std::sync::MutexGuard<'static, ()>,
    _credential: std::sync::MutexGuard<'static, ()>,
}

impl Fixture {
    fn new(label: &str) -> Self {
        let credential = crate::runtime_auth::credential_test_lock();
        let serialised = crate::config_get::managed_config_test_lock()
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let mut random = [0u8; 8];
        getrandom::getrandom(&mut random).expect("random");
        let root = std::env::temp_dir().join(format!(
            "ellmgate-session-timeout-{label}-{}-{}",
            std::process::id(),
            hex::encode(random)
        ));
        let storage = crate::storage::Storage::enterprise_at(root.join("enterprise"));
        Self {
            root,
            state: AppState {
                client: reqwest::Client::new(),
                storage,
            },
            console: AdminConsole::parse(&format!("https://{label}.timeout.example.com"))
                .expect("console"),
            _serialised: serialised,
            _credential: credential,
        }
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

fn authenticated(at_ms: u64) -> HandOff {
    HandOff {
        authenticated_at_ms: Some(at_ms),
        fresh_token: false,
    }
}

#[derive(Debug, PartialEq)]
enum Outcome {
    Accepted,
    Unavailable,
    Refused(String, String),
}

fn refused(code: &str, reason: &str) -> Outcome {
    Outcome::Refused(code.to_string(), reason.to_string())
}

async fn sign_in(
    console: &AdminConsole,
    binding: &StorageBinding,
    hand_off: &HandOff,
    now_ms: u64,
) -> Outcome {
    match admit(console, binding, hand_off, false, now_ms).await {
        Admission::Accepted => Outcome::Accepted,
        Admission::Unavailable => Outcome::Unavailable,
        Admission::Refused(response) => {
            assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
            let body = body(response).await;
            let text = |pointer: &str| {
                body.pointer(pointer)
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string()
            };
            Outcome::Refused(text("/error/code"), text("/error/details/reason"))
        }
    }
}

fn fresh_token() -> HandOff {
    HandOff {
        authenticated_at_ms: None,
        fresh_token: true,
    }
}

fn reused_token() -> HandOff {
    HandOff::default()
}

fn binding() -> StorageBinding {
    StorageBinding {
        tenant_id: String::from("deployment"),
        issuer: String::from("https://issuer.example.com"),
        subject: String::from("user"),
    }
}

async fn body(response: Response) -> Value {
    let bytes = axum::body::to_bytes(response.into_body(), 4096)
        .await
        .expect("body");
    serde_json::from_slice(&bytes).expect("json")
}

fn expired_events(
    receiver: &mut tokio::sync::broadcast::Receiver<crate::event_hub::Notice>,
) -> Vec<Value> {
    let mut found = Vec::new();
    while let Ok(event) = receiver.try_recv() {
        if event.payload["type"] == crate::event_kind::EventKind::SignInExpired.name() {
            assert_eq!(event.directory, crate::event_hub::GLOBAL_DIRECTORY);
            found.push(event.payload["properties"].clone());
        }
    }
    found
}

#[tokio::test]
async fn an_idle_session_locks_managed_routes_announces_itself_and_needs_a_fresh_sign_in() {
    let fixture = Fixture::new("idle");
    let now = crate::clock::now_ms();
    assert_eq!(
        sign_in(
            &fixture.console,
            &binding(),
            &authenticated(now - 2 * HOUR_MS),
            now - 2 * HOUR_MS
        )
        .await,
        Outcome::Accepted
    );
    let mut receiver = crate::event_hub::subscribe();

    let locked = guard(&fixture.state, &Method::GET, "/api/v1/sessions", now).expect("locked");
    assert_eq!(locked.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(
        body(locked).await,
        json!({"error": {"code": "session_expired", "message": crate::api_errors::ErrorCode::SessionExpired.message(), "status": 401, "details": {"reason": "idle"}}})
    );
    assert!(
        expired_events(&mut receiver)
            .contains(&json!({"code": "session_expired", "reason": "idle"}))
    );
    assert!(fixture.state.storage.ensure_access().is_err());

    assert!(guard(&fixture.state, &Method::GET, "/api/v1/system/health", now).is_none());
    assert!(
        guard(
            &fixture.state,
            &Method::POST,
            "/api/v1/sessions/sn_1/turns",
            now
        )
        .is_some()
    );
    for spec in crate::route_catalog::ROUTES {
        let method = match spec.verb {
            crate::route_catalog::Verb::Get => Method::GET,
            crate::route_catalog::Verb::Post => Method::POST,
            crate::route_catalog::Verb::Put => Method::PUT,
            crate::route_catalog::Verb::Patch => Method::PATCH,
            crate::route_catalog::Verb::Delete => Method::DELETE,
        };
        let path = spec.path.replace(":sessionId", "sn_1").replace(':', "x_");
        let answer = guard(&fixture.state, &method, &path, now);
        if spec.expiry == crate::route_catalog::Expiry::Locked {
            let answer = answer.unwrap_or_else(|| panic!("{} stays open", spec.operation_id));
            assert_eq!(
                answer.status(),
                StatusCode::UNAUTHORIZED,
                "{}",
                spec.operation_id
            );
            let expected = if spec.needs_signed_in_session {
                "sign_in_required"
            } else {
                "session_expired"
            };
            assert_eq!(
                body(answer).await["error"]["code"],
                expected,
                "{}",
                spec.operation_id
            );
        } else {
            assert!(answer.is_none(), "{} is locked", spec.operation_id);
        }
    }

    assert_eq!(
        sign_in(
            &fixture.console,
            &binding(),
            &authenticated(now - 2 * HOUR_MS),
            now + 1000
        )
        .await,
        refused("session_expired", "idle")
    );
    let interactive = now + 2000;
    assert_eq!(
        sign_in(
            &fixture.console,
            &binding(),
            &authenticated(interactive),
            interactive
        )
        .await,
        Outcome::Accepted
    );
    assert!(
        guard(
            &fixture.state,
            &Method::GET,
            "/api/v1/sessions",
            interactive
        )
        .is_none()
    );
}

#[tokio::test]
async fn only_user_actions_reset_the_idle_timer() {
    let fixture = Fixture::new("activity");
    let start = crate::clock::now_ms();
    sign_in(&fixture.console, &binding(), &authenticated(start), start).await;
    for _ in 0..10 {
        assert!(
            guard(
                &fixture.state,
                &Method::GET,
                "/api/v1/sessions/sn_1/messages",
                start + 59 * MINUTE_MS
            )
            .is_none()
        );
        assert!(
            guard(
                &fixture.state,
                &Method::POST,
                "/api/v1/provisioning/applications",
                start + 59 * MINUTE_MS
            )
            .is_none()
        );
    }
    assert_eq!(
        enforce(&fixture.state, start + 60 * MINUTE_MS),
        Some(ExpiryReason::Idle)
    );

    drop(fixture);
    let fixture = Fixture::new("activity-reset");
    sign_in(&fixture.console, &binding(), &authenticated(start), start).await;
    assert!(
        guard(
            &fixture.state,
            &Method::POST,
            "/api/v1/sessions/sn_1/turns",
            start + 59 * MINUTE_MS
        )
        .is_none()
    );
    assert_eq!(enforce(&fixture.state, start + 118 * MINUTE_MS), None);
    assert_eq!(
        enforce(&fixture.state, start + 119 * MINUTE_MS),
        Some(ExpiryReason::Idle)
    );
}

#[tokio::test]
async fn the_verified_policy_decides_and_zero_applies_the_console_defaults() {
    let fixture = Fixture::new("policy");
    let start = crate::clock::now_ms();
    apply_bootstrap_policy(
        &fixture.state,
        &fixture.console,
        "deployment",
        Some(&json!({"agentIdleTimeoutMinutes": 0, "agentAbsoluteTimeoutHours": 0})),
    )
    .await;
    assert_eq!(
        effective_timeouts_for_test(),
        (60 * MINUTE_MS, 24 * HOUR_MS)
    );
    sign_in(&fixture.console, &binding(), &authenticated(start), start).await;
    assert_eq!(enforce(&fixture.state, start + 59 * MINUTE_MS), None);
    assert_eq!(
        enforce(&fixture.state, start + 60 * MINUTE_MS),
        Some(ExpiryReason::Idle)
    );
}

#[tokio::test]
async fn a_config_refresh_applies_new_timeouts_and_keeps_the_deployment_assurance() {
    let fixture = Fixture::new("policy-refresh");
    apply_bootstrap_policy(
        &fixture.state,
        &fixture.console,
        "deployment",
        Some(&json!({
            "agentIdleTimeoutMinutes": 60,
            "agentAbsoluteTimeoutHours": 24,
            "agentSessionAssurance": "engine_tracked"
        })),
    )
    .await;
    let assurance = with_tracker(|tracker| tracker.deployment_assurance());
    assert!(assurance.is_some());
    apply_config_timeouts(
        &fixture.state,
        &fixture.console,
        "deployment",
        ellmgate_engine_config::SessionTimeouts {
            agent_idle_timeout_minutes: 45,
            agent_absolute_timeout_hours: 12,
        },
    )
    .await;
    assert_eq!(
        effective_timeouts_for_test(),
        (45 * MINUTE_MS, 12 * HOUR_MS)
    );
    assert_eq!(
        with_tracker(|tracker| tracker.deployment_assurance()),
        assurance
    );
    let start = crate::clock::now_ms();
    sign_in(&fixture.console, &binding(), &authenticated(start), start).await;
    assert_eq!(enforce(&fixture.state, start + 44 * MINUTE_MS), None);
    assert_eq!(
        enforce(&fixture.state, start + 45 * MINUTE_MS),
        Some(ExpiryReason::Idle)
    );
}

#[tokio::test]
async fn an_out_of_range_policy_applies_the_console_defaults() {
    let fixture = Fixture::new("policy-range");
    apply_bootstrap_policy(
        &fixture.state,
        &fixture.console,
        "deployment",
        Some(&json!({"agentIdleTimeoutMinutes": 481, "agentAbsoluteTimeoutHours": 721})),
    )
    .await;
    assert_eq!(
        effective_timeouts_for_test(),
        (60 * MINUTE_MS, 24 * HOUR_MS)
    );
}

#[tokio::test]
async fn a_restored_engine_keeps_the_sign_in_time() {
    let fixture = Fixture::new("restore");
    let start = crate::clock::now_ms() - 7 * HOUR_MS;
    apply_bootstrap_policy(
        &fixture.state,
        &fixture.console,
        "deployment",
        Some(&json!({"agentIdleTimeoutMinutes": 480, "agentAbsoluteTimeoutHours": 8})),
    )
    .await;
    sign_in(&fixture.console, &binding(), &authenticated(start), start).await;
    with_tracker(|tracker| *tracker = Tracker::default());
    restore(&fixture.console);
    assert_eq!(
        sign_in(
            &fixture.console,
            &binding(),
            &authenticated(start),
            start + 7 * HOUR_MS
        )
        .await,
        Outcome::Accepted
    );
    assert_eq!(
        enforce(&fixture.state, start + 8 * HOUR_MS),
        Some(ExpiryReason::Absolute)
    );
}

#[tokio::test]
async fn without_a_managed_sign_in_nothing_is_locked_or_tracked() {
    let fixture = Fixture::new("untracked");
    let now = crate::clock::now_ms();
    assert!(
        guard(
            &fixture.state,
            &Method::POST,
            "/api/v1/sessions/sn_1/turns",
            now
        )
        .is_none()
    );
    assert_eq!(enforce(&fixture.state, now + 10_000 * HOUR_MS), None);
    sign_out(now);
    assert_eq!(enforce(&fixture.state, now + 10_000 * HOUR_MS), None);
}

#[tokio::test]
async fn the_absolute_timeout_runs_from_the_identity_provider_authentication() {
    let fixture = Fixture::new("auth-time");
    let now = crate::clock::now_ms();
    apply_bootstrap_policy(
        &fixture.state,
        &fixture.console,
        "deployment",
        Some(&json!({"agentIdleTimeoutMinutes": 480, "agentAbsoluteTimeoutHours": 8})),
    )
    .await;
    assert_eq!(
        sign_in(
            &fixture.console,
            &binding(),
            &authenticated(now - 9 * HOUR_MS),
            now
        )
        .await,
        refused("session_expired", "absolute")
    );
    let fresh = now + 2000;
    assert_eq!(
        sign_in(&fixture.console, &binding(), &authenticated(fresh), fresh).await,
        Outcome::Accepted
    );
    assert_eq!(enforce(&fixture.state, fresh + 8 * HOUR_MS - 1000), None);
    assert_eq!(
        enforce(&fixture.state, fresh + 8 * HOUR_MS),
        Some(ExpiryReason::Absolute)
    );
}

#[tokio::test]
async fn a_console_sending_zero_never_leaves_a_device_without_auth_time_unlimited() {
    let fixture = Fixture::new("no-auth-time-zero");
    let now = crate::clock::now_ms();
    assert_eq!(
        sign_in(&fixture.console, &binding(), &reused_token(), now).await,
        Outcome::Accepted
    );
    apply_bootstrap_policy(
        &fixture.state,
        &fixture.console,
        "deployment",
        Some(&json!({"agentIdleTimeoutMinutes": 0, "agentAbsoluteTimeoutHours": 0})),
    )
    .await;
    assert!(guard(&fixture.state, &Method::GET, "/api/v1/sessions", now).is_none());
    assert_eq!(
        enforce(&fixture.state, now + 60 * MINUTE_MS),
        Some(ExpiryReason::Idle)
    );
    assert!(
        guard(
            &fixture.state,
            &Method::GET,
            "/api/v1/sessions",
            now + 61 * MINUTE_MS
        )
        .is_some()
    );
    assert_eq!(
        sign_in(
            &fixture.console,
            &binding(),
            &reused_token(),
            now + 62 * MINUTE_MS
        )
        .await,
        refused("session_expired", "idle")
    );
}

#[tokio::test]
async fn a_fresh_device_without_auth_time_falls_back_to_engine_tracked_timers() {
    let fixture = Fixture::new("no-auth-time-enforced");
    let now = crate::clock::now_ms();
    assert_eq!(
        sign_in(&fixture.console, &binding(), &reused_token(), now).await,
        Outcome::Accepted
    );
    apply_bootstrap_policy(
        &fixture.state,
        &fixture.console,
        "deployment",
        Some(&json!({
            "agentIdleTimeoutMinutes": 15,
            "agentAbsoluteTimeoutHours": 8,
            "agentSessionAssurance": "engine_tracked"
        })),
    )
    .await;
    let status = status_body(true);
    assert_eq!(
        status.session_assurance,
        Some(ellmgate_engine_api::enrollment::SessionAssurance::EngineTracked)
    );
    assert_eq!(
        status.deployment_session_assurance,
        Some(ellmgate_engine_api::enrollment::SessionAssurance::EngineTracked)
    );
    assert!(status.policy_verified);
    assert_eq!(status.idle_timeout_minutes, 15);
    assert!(guard(&fixture.state, &Method::GET, "/api/v1/sessions", now).is_none());
    assert_eq!(
        enforce(&fixture.state, now + 15 * MINUTE_MS),
        Some(ExpiryReason::Idle)
    );
    assert_eq!(
        sign_in(
            &fixture.console,
            &binding(),
            &reused_token(),
            now + 16 * MINUTE_MS
        )
        .await,
        refused("session_expired", "idle")
    );
    let interactive = now + 17 * MINUTE_MS;
    assert!(matches!(
        admit(
            &fixture.console,
            &binding(),
            &fresh_token(),
            true,
            interactive
        )
        .await,
        Admission::Accepted
    ));
    assert!(
        guard(
            &fixture.state,
            &Method::GET,
            "/api/v1/sessions",
            interactive
        )
        .is_none()
    );
}

#[tokio::test]
async fn a_new_device_session_without_auth_time_needs_the_interactive_marker_once_verified() {
    let fixture = Fixture::new("marker-required");
    let now = crate::clock::now_ms();
    apply_bootstrap_policy(
        &fixture.state,
        &fixture.console,
        "deployment",
        Some(&json!({"agentIdleTimeoutMinutes": 15, "agentAbsoluteTimeoutHours": 8})),
    )
    .await;
    assert_eq!(
        sign_in(&fixture.console, &binding(), &reused_token(), now).await,
        refused("reauthentication_required", "interactive_sign_in_required")
    );
    assert!(matches!(
        admit(&fixture.console, &binding(), &fresh_token(), true, now).await,
        Admission::Accepted
    ));
}

#[tokio::test]
async fn the_verified_bootstrap_sets_the_session_timeouts() {
    let fixture = Fixture::new("bootstrap-policy");
    apply_bootstrap_policy(
        &fixture.state,
        &fixture.console,
        "deployment",
        Some(&json!({"id": "deployment", "agentIdleTimeoutMinutes": 15, "agentAbsoluteTimeoutHours": 8})),
    )
    .await;
    assert_eq!(
        effective_timeouts_for_test(),
        (15 * 60 * 1000, 8 * 60 * 60 * 1000)
    );
}

#[tokio::test]
async fn terminal_keystrokes_keep_a_session_alive_and_stop_after_expiry() {
    let fixture = Fixture::new("terminal");
    let start = crate::clock::now_ms();
    sign_in(&fixture.console, &binding(), &authenticated(start), start).await;
    assert!(terminal_input(&fixture.state, start + 59 * MINUTE_MS));
    assert_eq!(enforce(&fixture.state, start + 118 * MINUTE_MS), None);
    assert_eq!(
        enforce(&fixture.state, start + 119 * MINUTE_MS),
        Some(ExpiryReason::Idle)
    );
    assert!(!terminal_input(&fixture.state, start + 120 * MINUTE_MS));
}

#[tokio::test]
async fn an_honoured_interactive_sign_in_is_announced_to_the_console_for_a_while() {
    let fixture = Fixture::new("fresh-sign-in");
    let now = crate::clock::now_ms();
    assert!(!fresh_interactive_sign_in(now));
    assert!(matches!(
        admit(&fixture.console, &binding(), &fresh_token(), true, now).await,
        Admission::Accepted
    ));
    assert!(fresh_interactive_sign_in(now + 60_000));
    assert!(!fresh_interactive_sign_in(now + 11 * MINUTE_MS));
}

#[test]
fn a_fresh_interactive_hand_off_is_announced_on_the_identity_check() {
    let now = crate::clock::now_ms();
    assert!(fresh_hand_off(true, &fresh_token()));
    assert!(!fresh_hand_off(false, &fresh_token()));
    assert!(!fresh_hand_off(true, &reused_token()));
    assert!(!fresh_hand_off(true, &authenticated(now)));
}

#[tokio::test]
async fn a_managed_install_needs_a_signed_in_session_to_open_a_terminal() {
    let fixture = Fixture::new("pty-sign-in");
    let now = crate::clock::now_ms();
    let refused = guard(&fixture.state, &Method::POST, "/api/v1/terminals", now).expect("refused");
    assert_eq!(refused.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(body(refused).await["error"]["code"], "sign_in_required");
    assert!(guard(&fixture.state, &Method::GET, "/api/v1/terminals", now).is_none());
}

#[tokio::test]
async fn a_community_install_opens_terminals_without_a_managed_sign_in() {
    let fixture = Fixture::new("pty-community");
    let local = AppState {
        client: reqwest::Client::new(),
        storage: crate::storage::Storage::at(fixture.root.join("local")),
    };
    assert!(
        guard(
            &local,
            &Method::POST,
            "/api/v1/terminals",
            crate::clock::now_ms()
        )
        .is_none()
    );
}

#[tokio::test]
async fn every_locked_route_answers_session_expired_through_the_served_router() {
    use axum::body::Body;
    use base64::Engine as _;
    use tower::ServiceExt;

    let fixture = Fixture::new("served-expiry");
    let now = crate::clock::now_ms();
    assert_eq!(
        sign_in(
            &fixture.console,
            &binding(),
            &authenticated(now - 2 * HOUR_MS),
            now - 2 * HOUR_MS
        )
        .await,
        Outcome::Accepted
    );
    let user = "ellmgate:expiry-password";
    let security = crate::serve_layers::ServeSecurity {
        credentials: crate::auth::ExpectedCredentials::exactly(user.to_string()),
        origins: crate::origin_guard::AllowedOrigins::for_engine(Some(4096), None)
            .expect("origins")
            .shared(),
        trusted_transport: true,
    };
    let router =
        crate::serve_layers::secured(crate::api_v1::v1_routes(), fixture.state.clone(), security);
    let authorization = format!(
        "Basic {}",
        base64::engine::general_purpose::STANDARD.encode(user)
    );
    let mut expired = 0usize;
    for spec in crate::route_catalog::ROUTES {
        let method = match spec.verb {
            crate::route_catalog::Verb::Get => Method::GET,
            crate::route_catalog::Verb::Post => Method::POST,
            crate::route_catalog::Verb::Put => Method::PUT,
            crate::route_catalog::Verb::Patch => Method::PATCH,
            crate::route_catalog::Verb::Delete => Method::DELETE,
        };
        let path = spec
            .path
            .split('/')
            .map(|segment| {
                if segment.starts_with(':') {
                    "sn_00000000000000000000000000"
                } else {
                    segment
                }
            })
            .collect::<Vec<_>>()
            .join("/");
        let request = axum::http::Request::builder()
            .method(method)
            .uri(&path)
            .header(axum::http::header::HOST, "127.0.0.1:4096")
            .header(axum::http::header::AUTHORIZATION, &authorization)
            .header("x-ellmgate-client", "desktop/0.1.0; api=1; rev=1")
            .body(Body::empty())
            .expect("request");
        let response = router.clone().oneshot(request).await.expect("answers");
        let status = response.status();
        let answer = body_or_null(response).await;
        let code = answer["error"]["code"].as_str().unwrap_or_default();
        if spec.expiry == crate::route_catalog::Expiry::Locked {
            assert_eq!(status, StatusCode::UNAUTHORIZED, "{}", spec.operation_id);
            let expected = if spec.needs_signed_in_session {
                "sign_in_required"
            } else {
                "session_expired"
            };
            assert_eq!(code, expected, "{}", spec.operation_id);
            if expected == "session_expired" {
                expired += 1;
                assert_eq!(
                    answer["error"]["details"]["reason"], "idle",
                    "{}",
                    spec.operation_id
                );
            }
        } else {
            assert_ne!(code, "session_expired", "{}", spec.operation_id);
        }
    }
    assert!(expired > 40, "{expired} routes locked");
}

async fn body_or_null(response: Response) -> Value {
    let bytes = axum::body::to_bytes(response.into_body(), 1024 * 1024)
        .await
        .unwrap_or_default();
    serde_json::from_slice(&bytes).unwrap_or(Value::Null)
}
