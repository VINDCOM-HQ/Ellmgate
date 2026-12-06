use desktop_oidc::refusal::Rejection;

use super::*;

fn config(idp_type: IdpType) -> AuthConfig {
    AuthConfig {
        admin_console_url: String::from("https://console.example.com"),
        idp_type,
        client_id: String::from("ellmgate-tui"),
        discovery_url: None,
        tenant_id: None,
        scopes: Vec::new(),
        redirect_uri: String::from("http://127.0.0.1:19284/auth/callback"),
        token_exchange: None,
    }
}

fn rejected(body: &str) -> TokenError {
    TokenError::Rejected(Rejection::from_reply(400, body))
}

#[test]
fn each_refusal_signal_is_honoured_only_from_its_own_issuer() {
    let console = rejected(r#"{"error":"access_denied","reason":"account_refused"}"#);
    let entra =
        rejected(r#"{"error":"invalid_grant","error_description":"AADSTS50057: disabled"}"#);
    assert_eq!(
        next_after_refresh_failure(&config(IdpType::Local), &console),
        RefreshNext::AccountRefused
    );
    assert_eq!(
        next_after_refresh_failure(&config(IdpType::Oidc), &console),
        RefreshNext::SignInAgain
    );
    assert_eq!(
        next_after_refresh_failure(&config(IdpType::Oidc), &entra),
        RefreshNext::AccountRefused
    );
    assert_eq!(
        next_after_refresh_failure(&config(IdpType::Local), &entra),
        RefreshNext::SignInAgain
    );
}

#[test]
fn a_refresh_token_is_presented_again_only_when_the_request_never_left() {
    let local = config(IdpType::Local);
    assert_eq!(
        next_after_refresh_failure(&local, &TokenError::NotSent),
        RefreshNext::RetryLater
    );
    for error in [
        TokenError::Indeterminate,
        TokenError::InvalidResponse,
        TokenError::WrongTokenType,
        TokenError::IdToken(String::from("x")),
        rejected(r#"{"error":"invalid_grant"}"#),
        TokenError::Rejected(Rejection::from_reply(503, "")),
    ] {
        assert_eq!(
            next_after_refresh_failure(&local, &error),
            RefreshNext::SignInAgain,
            "{error:?}"
        );
    }
}
