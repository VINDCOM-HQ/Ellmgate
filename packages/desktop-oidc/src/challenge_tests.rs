use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::mpsc;
use std::time::Duration;

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde_json::json;

use super::*;

const CLIENT: &str = "ellmgate-tui";
const SESSION: &str = "c2Vzc2lvbi1oYW5kbGUtd2l0aC1hdC1sZWFzdC00My1jaGFyYWN0ZXJz";

fn http(status: &str, headers: &str, body: &str) -> String {
    format!(
        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n{headers}\r\n{body}",
        body.len()
    )
}

fn read_request(stream: &mut std::net::TcpStream) -> String {
    let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
    let mut request = Vec::new();
    let mut buffer = [0u8; 4096];
    while let Ok(read) = stream.read(&mut buffer) {
        if read == 0 {
            break;
        }
        request.extend_from_slice(&buffer[..read]);
        let text = String::from_utf8_lossy(&request).to_string();
        if let Some((head, rest)) = text.split_once("\r\n\r\n") {
            let length = head
                .lines()
                .find_map(|line| {
                    line.to_ascii_lowercase()
                        .strip_prefix("content-length:")
                        .and_then(|value| value.trim().parse::<usize>().ok())
                })
                .unwrap_or(0);
            if rest.len() >= length {
                break;
            }
        }
    }
    String::from_utf8_lossy(&request).to_string()
}

struct FakeConsole {
    base: String,
    seen: mpsc::Receiver<String>,
}

impl FakeConsole {
    fn serve(replies: Vec<String>) -> Self {
        Self::serve_with(|_| replies)
    }

    fn serve_with(replies: impl FnOnce(&str) -> Vec<String>) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let base = format!("http://{}", listener.local_addr().expect("address"));
        let replies = replies(&base);
        let (sender, seen) = mpsc::channel();
        std::thread::spawn(move || {
            for reply in replies {
                let Ok((mut stream, _)) = listener.accept() else {
                    return;
                };
                let request = read_request(&mut stream);
                let _ = sender.send(request);
                let _ = stream.write_all(reply.as_bytes());
            }
        });
        Self { base, seen }
    }

    fn issuer(&self) -> LocalIssuer {
        LocalIssuer {
            issuer: self.base.clone(),
            token_endpoint: format!("{}/api/oidc/token", self.base),
            challenge_endpoint: format!("{}{CHALLENGE_PATH}", self.base),
        }
    }

    fn requests(&self) -> Vec<String> {
        self.seen.try_iter().collect()
    }
}

fn id_token(issuer: &str) -> String {
    let now = current_epoch_secs();
    let claims = json!({"iss": issuer, "aud": CLIENT, "sub": "user", "iat": now, "exp": now + 600, "auth_time": now});
    let payload = URL_SAFE_NO_PAD.encode(claims.to_string());
    format!("e30.{payload}.c2ln")
}

fn run<T>(future: impl std::future::Future<Output = T>) -> T {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("runtime")
        .block_on(future)
}

fn scopes() -> Vec<String> {
    vec![String::from("openid"), String::from("email")]
}

fn checks() -> SignInChecks<'static> {
    SignInChecks {
        tenant: None,
        authenticated_after_secs: None,
    }
}

#[test]
fn classifies_every_challenge_reply_from_its_fields_only() {
    assert_eq!(
        classify_challenge(200, None, r#"{"authorization_code":"abc"}"#),
        ChallengeReply::Code(String::from("abc"))
    );
    let change = format!(
        r#"{{"error":"insufficient_authorization","error_description":"password_change_required","auth_session":"{SESSION}"}}"#
    );
    assert_eq!(
        classify_challenge(403, None, &change),
        ChallengeReply::PasswordChangeRequired {
            auth_session: String::from(SESSION)
        }
    );
    assert_eq!(
        classify_challenge(
            400,
            None,
            r#"{"error":"access_denied","error_description":"Invalid credentials"}"#
        ),
        ChallengeReply::InvalidCredentials
    );
    assert_eq!(
        classify_challenge(
            400,
            None,
            r#"{"error":"access_denied","error_description":"temporary_password_expired"}"#
        ),
        ChallengeReply::TemporaryPasswordExpired
    );
    assert_eq!(
        classify_challenge(400, None, r#"{"error":"invalid_session"}"#),
        ChallengeReply::SessionExpired
    );
    assert_eq!(
        classify_challenge(429, Some("17"), "{}"),
        ChallengeReply::RateLimited {
            retry_after_secs: 17
        }
    );
    assert_eq!(
        classify_challenge(404, None, "{}"),
        ChallengeReply::NotAvailable
    );
    assert_eq!(
        classify_challenge(400, None, r#"{"error":"invalid_client"}"#),
        ChallengeReply::Refused(String::from("invalid_client"))
    );
    assert_eq!(
        classify_challenge(400, None, "<html>"),
        ChallengeReply::Refused(String::from("invalid_reply"))
    );
    assert_eq!(
        classify_challenge(400, None, r#"{"error":"Bad Thing"}"#),
        ChallengeReply::Refused(String::from("invalid_reply"))
    );
}

#[test]
fn a_change_reply_without_a_well_formed_session_is_refused() {
    let short = r#"{"error":"insufficient_authorization","error_description":"password_change_required","auth_session":"short"}"#;
    assert_eq!(
        classify_challenge(403, None, short),
        ChallengeReply::Refused(String::from("insufficient_authorization"))
    );
}

#[test]
fn a_password_rejection_keeps_the_session_and_a_clean_message() {
    let body = format!(
        r#"{{"error":"invalid_new_password","error_description":"Too\u0007short","auth_session":"{SESSION}"}}"#
    );
    assert_eq!(
        classify_challenge(400, None, &body),
        ChallengeReply::InvalidNewPassword {
            auth_session: String::from(SESSION),
            message: String::from("Too short"),
        }
    );
    assert_eq!(safe_message(None), "Choose a different password.");
    assert_eq!(safe_message(Some(&"x".repeat(2000))).chars().count(), 512);
}

#[test]
fn debug_output_never_shows_a_code_or_a_session() {
    let code = format!("{:?}", ChallengeReply::Code(String::from("secret-code")));
    let session = format!(
        "{:?}",
        ChallengeReply::PasswordChangeRequired {
            auth_session: String::from(SESSION)
        }
    );
    assert!(!code.contains("secret-code"));
    assert!(!session.contains(SESSION));
}

#[test]
fn retry_after_is_bounded() {
    assert_eq!(retry_after_secs(None), 60);
    assert_eq!(retry_after_secs(Some("0")), 60);
    assert_eq!(retry_after_secs(Some("soon")), 60);
    assert_eq!(retry_after_secs(Some("99999")), MAX_RETRY_AFTER_SECS);
}

#[test]
fn a_verifier_is_long_random_and_unreserved() -> Result<(), String> {
    let first = generate_verifier()?;
    let second = generate_verifier()?;
    assert_ne!(first, second);
    assert!((43..=128).contains(&first.len()));
    assert!(
        first
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
    );
    Ok(())
}

#[test]
fn the_form_carries_pkce_and_the_step_and_never_a_redirect() {
    let issuer = LocalIssuer {
        issuer: String::from("https://console.example"),
        token_endpoint: String::from("https://console.example/api/oidc/token"),
        challenge_endpoint: String::from("https://console.example/api/oidc/authorize-challenge"),
    };
    let scopes = scopes();
    let request = ChallengeRequest {
        issuer: &issuer,
        client_id: CLIENT,
        scopes: &scopes,
    };
    let step = ChallengeStep::Password {
        username: "a@corp.example",
        password: "pw",
    };
    let form = challenge_form(&request, "openid email", "challenge", &step);
    assert!(form.contains(&("code_challenge_method", "S256")));
    assert!(form.contains(&("response_type", "code")));
    assert!(form.contains(&("username", "a@corp.example")));
    assert!(!form.iter().any(|(name, _)| *name == "redirect_uri"));
    let change = ChallengeStep::PasswordChange {
        auth_session: SESSION,
        new_password: "new",
    };
    let form = challenge_form(&request, "openid", "challenge", &change);
    assert!(form.contains(&("auth_session", SESSION)));
    assert!(!form.iter().any(|(name, _)| *name == "password"));
}

#[test]
fn the_local_issuer_must_name_itself_and_keep_endpoints_on_its_origin() -> Result<(), String> {
    let document = |issuer: &str, challenge: &str| {
        format!(
            r#"{{"issuer":"{issuer}","token_endpoint":"https://console.example/api/oidc/token","authorization_challenge_endpoint":"{challenge}"}}"#
        )
    };
    let good = discovery::parse_document(
        &document(
            "https://console.example",
            "https://console.example/api/oidc/authorize-challenge",
        ),
        false,
    )?;
    let issuer = local_issuer_from("https://console.example/", &good, false)?;
    assert_eq!(issuer.issuer, "https://console.example");
    let foreign = discovery::parse_document(
        &document("https://console.example", "https://evil.example/c"),
        false,
    )?;
    assert!(local_issuer_from("https://console.example", &foreign, false).is_err());
    let renamed = discovery::parse_document(
        &document(
            "https://other.example",
            "https://console.example/api/oidc/authorize-challenge",
        ),
        false,
    )?;
    assert!(local_issuer_from("https://console.example", &renamed, false).is_err());
    Ok(())
}

#[test]
fn signs_in_with_a_challenge_and_exchanges_the_code_with_its_verifier() {
    let console = FakeConsole::serve_with(|base| {
        let token = json!({"access_token": "at", "token_type": "Bearer", "refresh_token": "rt", "id_token": id_token(base), "expires_in": 900});
        vec![
            http("200 OK", "", r#"{"authorization_code":"the-code"}"#),
            http("200 OK", "", &token.to_string()),
        ]
    });
    let issuer = console.issuer();
    let scopes = scopes();
    let request = ChallengeRequest {
        issuer: &issuer,
        client_id: CLIENT,
        scopes: &scopes,
    };
    let step = ChallengeStep::Password {
        username: "member@corp.example",
        password: "correct horse battery staple",
    };
    let outcome = run(sign_in(&request, &step, checks()));
    let requests = console.requests();
    assert_eq!(requests.len(), 2);
    let challenge = &requests[0];
    assert!(challenge.starts_with("POST /api/oidc/authorize-challenge "));
    assert!(challenge.contains("code_challenge_method=S256"));
    let token = &requests[1];
    assert!(token.contains("grant_type=authorization_code"));
    assert!(token.contains("code=the-code"));
    assert!(token.contains("code_verifier="));
    assert!(!token.contains("redirect_uri"));
    assert!(!token.contains("password"));
    let challenge_value = challenge
        .split('&')
        .find_map(|pair| pair.strip_prefix("code_challenge="))
        .map(str::to_string);
    let verifier = token
        .split(['&', '\n'])
        .find_map(|pair| pair.trim().strip_prefix("code_verifier="))
        .map(str::to_string);
    assert_eq!(
        challenge_value,
        verifier.as_deref().map(generate_pkce_challenge)
    );
    assert!(matches!(
        outcome,
        Ok(ChallengeOutcome::SignedIn(ref tokens)) if tokens.access_token == "at"
    ));
}

#[test]
fn a_forced_change_reply_returns_the_session_without_a_token_request() {
    let body = format!(
        r#"{{"error":"insufficient_authorization","error_description":"password_change_required","auth_session":"{SESSION}"}}"#
    );
    let console = FakeConsole::serve(vec![http("403 Forbidden", "", &body)]);
    let issuer = console.issuer();
    let scopes = scopes();
    let request = ChallengeRequest {
        issuer: &issuer,
        client_id: CLIENT,
        scopes: &scopes,
    };
    let step = ChallengeStep::Password {
        username: "member@corp.example",
        password: "temporary",
    };
    let outcome = run(sign_in(&request, &step, checks()));
    assert!(matches!(
        outcome,
        Ok(ChallengeOutcome::PasswordChangeRequired { ref auth_session }) if auth_session == SESSION
    ));
    assert_eq!(console.requests().len(), 1);
}

#[test]
fn never_follows_a_redirect_from_the_challenge_endpoint() {
    let console = FakeConsole::serve(vec![http(
        "302 Found",
        "Location: https://elsewhere.example/\r\n",
        "",
    )]);
    let issuer = console.issuer();
    let scopes = scopes();
    let request = ChallengeRequest {
        issuer: &issuer,
        client_id: CLIENT,
        scopes: &scopes,
    };
    let step = ChallengeStep::Password {
        username: "a@corp.example",
        password: "pw",
    };
    let outcome = run(sign_in(&request, &step, checks()));
    assert!(matches!(
        outcome,
        Ok(ChallengeOutcome::Refused(ref error)) if error == "invalid_reply"
    ));
}

#[test]
fn messages_never_echo_the_server_text_except_a_password_rule() {
    assert_eq!(
        outcome_message(&ChallengeOutcome::Refused(String::from(
            "<script>alert(1)</script>"
        ))),
        "The sign-in server refused this app."
    );
    assert_eq!(
        outcome_message(&ChallengeOutcome::InvalidCredentials),
        "Invalid credentials."
    );
}
