use std::net::IpAddr;
use std::sync::{Arc, OnceLock};

use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::StatusCode;
use axum::http::header::HOST;
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use base64::Engine;

pub fn allow_nonloopback() -> bool {
    crate::config::development_env("ELLMGATE_ALLOW_NONLOOPBACK")
        .is_some_and(|value| value == "1" || value.eq_ignore_ascii_case("true"))
}

pub fn is_loopback_authority(authority: &str) -> bool {
    let authority = authority.trim();
    if let Ok(ip) = authority.parse::<IpAddr>() {
        return ip.is_loopback();
    }
    let host = if let Some(rest) = authority.strip_prefix('[') {
        rest.split(']').next().unwrap_or(rest)
    } else if let Some((head, port)) = authority.rsplit_once(':') {
        if !port.is_empty() && port.bytes().all(|byte| byte.is_ascii_digit()) {
            head
        } else {
            authority
        }
    } else {
        authority
    };
    if host.eq_ignore_ascii_case("localhost") {
        return true;
    }
    host.parse::<IpAddr>()
        .map(|ip| ip.is_loopback())
        .unwrap_or(false)
}

pub async fn guard_host(request: Request, next: Next) -> Response {
    if allow_nonloopback() {
        return next.run(request).await;
    }
    let host_ok = request
        .headers()
        .get(HOST)
        .and_then(|value| value.to_str().ok())
        .map(is_loopback_authority)
        .unwrap_or(false);
    if host_ok {
        next.run(request).await
    } else {
        crate::api_errors::ApiError::new(crate::api_errors::ErrorCode::OriginForbidden)
            .into_response()
    }
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn credentials_match(header: Option<&str>, expected: &str) -> bool {
    header
        .and_then(|value| value.strip_prefix("Basic "))
        .and_then(|encoded| {
            base64::engine::general_purpose::STANDARD
                .decode(encoded.trim())
                .ok()
        })
        .map(|decoded| constant_time_eq(&decoded, expected.as_bytes()))
        .unwrap_or(false)
}

fn unauthorized() -> Response {
    Response::builder()
        .status(StatusCode::UNAUTHORIZED)
        .header("WWW-Authenticate", "Basic realm=\"Secure Area\"")
        .body(Body::from("Unauthorized"))
        .unwrap_or_else(|_| StatusCode::UNAUTHORIZED.into_response())
}

use ellmgate_engine_api::launch::{SERVER_PASSWORD_ENV, SERVER_USERNAME, SERVER_USERNAME_ENV};

static SERVER_CREDENTIALS: OnceLock<Option<String>> = OnceLock::new();

fn credentials_from(username: Option<String>, password: Option<String>) -> Option<String> {
    let password = password.filter(|value| !value.is_empty())?;
    let username = username
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| String::from(SERVER_USERNAME));
    Some(format!("{username}:{password}"))
}

fn take_credentials(username_key: &str, password_key: &str) -> Option<String> {
    let credentials = credentials_from(
        std::env::var(username_key).ok(),
        std::env::var(password_key).ok(),
    );
    unsafe {
        std::env::remove_var(username_key);
        std::env::remove_var(password_key);
    }
    credentials
}

pub fn capture_server_credentials() {
    let credentials = take_credentials(SERVER_USERNAME_ENV, SERVER_PASSWORD_ENV);
    let _ = SERVER_CREDENTIALS.set(credentials);
}

fn server_credentials() -> Option<&'static str> {
    SERVER_CREDENTIALS
        .get_or_init(|| {
            credentials_from(
                std::env::var(SERVER_USERNAME_ENV).ok(),
                std::env::var(SERVER_PASSWORD_ENV).ok(),
            )
        })
        .as_deref()
}

pub fn server_password_configured() -> bool {
    server_credentials().is_some()
}

#[derive(Clone)]
pub(crate) struct ExpectedCredentials(Option<Arc<str>>);

impl ExpectedCredentials {
    pub(crate) fn configured() -> Self {
        Self(server_credentials().map(Arc::from))
    }

    pub(crate) fn exactly(credentials: String) -> Self {
        Self(Some(Arc::from(credentials)))
    }

    pub(crate) fn required(&self) -> bool {
        self.0.is_some()
    }
}

pub(crate) async fn require_credentials(
    State(expected): State<ExpectedCredentials>,
    request: Request,
    next: Next,
) -> Response {
    let Some(expected) = expected.0.as_deref() else {
        return next.run(request).await;
    };
    let header = request
        .headers()
        .get("authorization")
        .and_then(|value| value.to_str().ok());
    if credentials_match(header, expected) {
        next.run(request).await
    } else {
        unauthorized()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn basic(user_pass: &str) -> String {
        format!(
            "Basic {}",
            base64::engine::general_purpose::STANDARD.encode(user_pass)
        )
    }

    #[test]
    fn credentials_default_the_username_and_require_a_password() {
        assert_eq!(
            credentials_from(None, Some("pw".into())).as_deref(),
            Some("ellmgate:pw")
        );
        assert_eq!(
            credentials_from(Some("bot".into()), Some("pw".into())).as_deref(),
            Some("bot:pw")
        );
        assert_eq!(credentials_from(Some("bot".into()), None), None);
        assert_eq!(credentials_from(None, Some(String::new())), None);
    }

    const SCRUB_CHILD_MARKER: &str = "ELLMGATE_TEST_SCRUB_CHILD";
    const SCRUB_USERNAME_KEY: &str = "ELLMGATE_TEST_SCRUB_USERNAME";
    const SCRUB_PASSWORD_KEY: &str = "ELLMGATE_TEST_SCRUB_PASSWORD";

    #[test]
    fn scrub_child_process_entry() {
        if std::env::var_os(SCRUB_CHILD_MARKER).is_none() {
            return;
        }
        let taken = take_credentials(SCRUB_USERNAME_KEY, SCRUB_PASSWORD_KEY);
        assert_eq!(taken.as_deref(), Some("scrub-user:scrub-secret-value"));
        assert!(std::env::var(SCRUB_PASSWORD_KEY).is_err());
        assert!(std::env::var(SCRUB_USERNAME_KEY).is_err());
        let output = if cfg!(windows) {
            std::process::Command::new("cmd")
                .args(["/C", "set"])
                .output()
        } else {
            std::process::Command::new("env").output()
        }
        .expect("grandchild process runs");
        let child_env = String::from_utf8_lossy(&output.stdout);
        assert!(!child_env.contains(SCRUB_PASSWORD_KEY));
        assert!(!child_env.contains("scrub-secret-value"));
    }

    #[test]
    fn taken_credentials_are_removed_before_any_child_process_starts() {
        let output = std::process::Command::new(
            ellmgate_process_self::image_path().expect("test binary path"),
        )
        .args([
            "--exact",
            "auth::tests::scrub_child_process_entry",
            "--test-threads=1",
        ])
        .env(SCRUB_CHILD_MARKER, "1")
        .env(SCRUB_USERNAME_KEY, "scrub-user")
        .env(SCRUB_PASSWORD_KEY, "scrub-secret-value")
        .output()
        .expect("child test process runs");
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert!(output.status.success(), "{stdout}");
        assert!(stdout.contains("1 passed"), "{stdout}");
    }

    #[test]
    fn matches_correct_credentials() {
        let header = basic("ellmgate:secret");
        assert!(credentials_match(Some(&header), "ellmgate:secret"));
    }

    #[test]
    fn rejects_wrong_password_and_missing_header() {
        let header = basic("ellmgate:wrong");
        assert!(!credentials_match(Some(&header), "ellmgate:secret"));
        assert!(!credentials_match(None, "ellmgate:secret"));
        assert!(!credentials_match(Some("Bearer abc"), "ellmgate:secret"));
    }

    #[test]
    fn loopback_authorities_are_accepted() {
        for authority in [
            "127.0.0.1",
            "127.0.0.1:4096",
            "127.9.9.9:80",
            "localhost",
            "localhost:47665",
            "LocalHost:8080",
            "[::1]",
            "[::1]:4096",
            "::1",
        ] {
            assert!(
                is_loopback_authority(authority),
                "expected loopback: {authority}"
            );
        }
    }

    #[test]
    fn non_loopback_authorities_are_rejected() {
        for authority in [
            "evil.com",
            "attacker.example:47665",
            "0.0.0.0",
            "0.0.0.0:4096",
            "192.168.1.5",
            "10.0.0.1:80",
            "example.com:443",
            "",
        ] {
            assert!(
                !is_loopback_authority(authority),
                "expected non-loopback: {authority}"
            );
        }
    }
}
