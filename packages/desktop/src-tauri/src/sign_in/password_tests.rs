use desktop_oidc::refusal::{Rejection, Source};

use super::*;

const SESSION: &str = "c2Vzc2lvbi1oYW5kbGUtd2l0aC1hdC1sZWFzdC00My1jaGFyYWN0ZXJz";

fn settings(source: Source) -> SsoSettings {
    SsoSettings {
        discovery_url: String::from("https://console.example/.well-known/openid-configuration"),
        client_id: String::from("ellmgate-desktop"),
        scopes: vec![String::from("openid")],
        tenant_id: None,
        provider: None,
        source,
        token_exchange: None,
    }
}

fn reply_of(settled: Settled) -> (Option<String>, PasswordSignIn) {
    match settled {
        Settled::Reply {
            keep_session,
            reply,
        } => (keep_session, reply),
        Settled::Tokens(_) => (None, local_reply(PasswordRefusal::Refused)),
    }
}

fn wire(reply: &PasswordSignIn) -> String {
    serde_json::to_string(reply).unwrap_or_default()
}

#[test]
fn a_forced_change_keeps_the_session_native_and_tells_the_webview_only_the_state() {
    let (kept, reply) = reply_of(settle(ChallengeOutcome::PasswordChangeRequired {
        auth_session: String::from(SESSION),
    }));
    assert_eq!(kept.as_deref(), Some(SESSION));
    assert_eq!(reply, PasswordSignIn::PasswordChangeRequired);
    assert_eq!(wire(&reply), r#"{"outcome":"password_change_required"}"#);
    assert!(!wire(&reply).contains(SESSION));
}

#[test]
fn a_rejected_new_password_keeps_the_session_and_shows_the_rule() {
    let (kept, reply) = reply_of(settle(ChallengeOutcome::InvalidNewPassword {
        auth_session: String::from(SESSION),
        message: String::from("Password must be at least 12 characters."),
    }));
    assert_eq!(kept.as_deref(), Some(SESSION));
    assert_eq!(
        reply,
        PasswordSignIn::Refused {
            refusal: PasswordRefusal::InvalidNewPassword,
            message: String::from("Password must be at least 12 characters."),
        }
    );
    assert!(!wire(&reply).contains(SESSION));
}

#[test]
fn every_other_refusal_drops_the_session_and_uses_a_fixed_message() {
    let cases = [
        (
            ChallengeOutcome::InvalidCredentials,
            PasswordRefusal::InvalidCredentials,
        ),
        (
            ChallengeOutcome::TemporaryPasswordExpired,
            PasswordRefusal::TemporaryPasswordExpired,
        ),
        (
            ChallengeOutcome::SessionExpired,
            PasswordRefusal::SessionExpired,
        ),
        (
            ChallengeOutcome::RateLimited {
                retry_after_secs: 30,
            },
            PasswordRefusal::RateLimited,
        ),
        (
            ChallengeOutcome::NotAvailable,
            PasswordRefusal::NotAvailable,
        ),
        (
            ChallengeOutcome::Refused(String::from("<script>x</script>")),
            PasswordRefusal::Refused,
        ),
    ];
    for (outcome, expected) in cases {
        let (kept, reply) = reply_of(settle(outcome));
        assert_eq!(kept, None);
        match reply {
            PasswordSignIn::Refused { refusal, message } => {
                assert_eq!(refusal, expected);
                assert!(!message.contains("<script>"));
                assert!(!message.is_empty());
            }
            other => panic!("unexpected {other:?}"),
        }
    }
}

#[test]
fn unknown_and_wrong_credentials_read_the_same() {
    let reply = local_reply(PasswordRefusal::InvalidCredentials);
    let (_, remote) = reply_of(settle(ChallengeOutcome::InvalidCredentials));
    assert_eq!(reply, remote);
    assert_eq!(
        wire(&reply),
        r#"{"outcome":"refused","refusal":"invalid_credentials","message":"Invalid credentials."}"#
    );
}

#[test]
fn a_signed_in_reply_carries_only_the_display_state() {
    let reply = PasswordSignIn::SignedIn {
        state: SignInState {
            signed_in: true,
            expires_at: None,
            subject: Some(String::from("user")),
            email: Some(String::from("member@corp.example")),
            display_name: None,
        },
    };
    let text = wire(&reply);
    assert!(text.starts_with(r#"{"outcome":"signed_in","state":{"signedIn":true"#));
    assert!(!text.contains("access"));
    assert!(!text.contains("token"));
}

#[test]
fn the_pending_change_slot_is_single_use() {
    let slot = PendingChange::default();
    assert!(!slot.holds());
    slot.put(Some(String::from(SESSION)));
    assert!(slot.holds());
    assert_eq!(slot.take().as_deref(), Some(SESSION));
    assert_eq!(slot.take(), None);
    slot.put(Some(String::from(SESSION)));
    slot.put(None);
    assert!(!slot.holds());
}

#[test]
fn credentials_are_bounded_before_anything_is_sent() {
    assert!(credentials_acceptable("member@corp.example", "pw"));
    assert!(!credentials_acceptable("", "pw"));
    assert!(!credentials_acceptable("member@corp.example", ""));
    assert!(!credentials_acceptable(
        &"a".repeat(MAX_EMAIL_CHARS + 1),
        "pw"
    ));
    assert!(!credentials_acceptable(
        "member@corp.example",
        &"p".repeat(MAX_PASSWORD_CHARS + 1)
    ));
    assert!(new_password_acceptable("a new password"));
    assert!(!new_password_acceptable(""));
}

#[test]
fn password_sign_in_is_offered_only_for_the_local_issuer() {
    assert_eq!(require_community(&settings(Source::Community)), Ok(()));
    assert_eq!(
        require_community(&settings(Source::Enterprise)),
        Err(SignInFailure::NotConfigured)
    );
    assert_eq!(
        super::super::method::issuer_of(&settings(Source::Community)),
        "https://console.example"
    );
}

#[test]
fn transport_failures_read_as_unreachable_and_the_rest_as_rejected() {
    assert_eq!(failure_of(&TokenError::NotSent), SignInFailure::Unreachable);
    assert_eq!(
        failure_of(&TokenError::Indeterminate),
        SignInFailure::Unreachable
    );
    assert_eq!(
        failure_of(&TokenError::Rejected(Rejection::from_reply(
            400,
            r#"{"error":"invalid_grant"}"#
        ))),
        SignInFailure::SignInRejected
    );
    assert_eq!(
        failure_of(&TokenError::InvalidResponse),
        SignInFailure::SignInRejected
    );
}

#[test]
fn the_password_never_reaches_the_reply() {
    let password = "correct horse battery staple";
    for refusal in [
        PasswordRefusal::InvalidCredentials,
        PasswordRefusal::SessionExpired,
        PasswordRefusal::InvalidNewPassword,
    ] {
        assert!(!wire(&local_reply(refusal)).contains(password));
    }
}
