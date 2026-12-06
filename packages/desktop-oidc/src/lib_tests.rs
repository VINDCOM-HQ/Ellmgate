use super::*;

fn params(sign_in: SignIn<'static>) -> AuthorizationParams<'static> {
    AuthorizationParams {
        client_id: "tui",
        redirect_uri: "http://localhost:19284/auth/callback",
        scopes: &[],
        verifier: "verifier",
        state: "st&ate",
        nonce: "n0nce",
        sign_in,
    }
}

fn provider(claims: bool, prompts: Option<&[&str]>) -> ProviderMetadata {
    ProviderMetadata {
        authorization_endpoint: String::from("https://idp.example/authorize"),
        claims_parameter_supported: claims,
        prompt_values_supported: prompts
            .map(|values| values.iter().map(|value| value.to_string()).collect()),
    }
}

#[test]
fn requests_auth_time_as_an_essential_claim_only_when_the_provider_supports_claims()
-> Result<(), String> {
    let expected = serde_json::json!({ "id_token": { "auth_time": { "essential": true } } });
    for sign_in in [SignIn::Fresh, SignIn::Standard { prompt: None }] {
        let with = query(&authorization_url(&provider(true, None), &params(sign_in))?);
        let claims = value(&with, "claims").ok_or("claims missing")?;
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&claims).ok(),
            Some(expected.clone())
        );
        let without = query(&authorization_url(
            &provider(false, None),
            &params(sign_in),
        )?);
        assert_eq!(value(&without, "claims"), None);
    }
    Ok(())
}

#[test]
fn a_fresh_sign_in_uses_prompt_login_only_where_the_provider_allows_it() -> Result<(), String> {
    let unlisted = query(&authorization_url(
        &provider(false, None),
        &params(SignIn::Fresh),
    )?);
    assert_eq!(value(&unlisted, "prompt").as_deref(), Some("login"));
    let listed = query(&authorization_url(
        &provider(false, Some(&["none", "login", "consent"])),
        &params(SignIn::Fresh),
    )?);
    assert_eq!(value(&listed, "prompt").as_deref(), Some("login"));
    let without_login = query(&authorization_url(
        &provider(false, Some(&["none", "consent", "select_account"])),
        &params(SignIn::Fresh),
    )?);
    assert_eq!(
        value(&without_login, "prompt").as_deref(),
        Some("select_account")
    );
    assert_eq!(value(&without_login, "max_age").as_deref(), Some("0"));
    Ok(())
}

fn query(url: &str) -> Vec<(String, String)> {
    reqwest::Url::parse(url)
        .map(|url| url.query_pairs().into_owned().collect())
        .unwrap_or_default()
}

fn value(pairs: &[(String, String)], key: &str) -> Option<String> {
    pairs
        .iter()
        .find(|(name, _)| name == key)
        .map(|(_, value)| value.clone())
}

#[test]
fn a_standard_sign_in_always_asks_for_auth_time() -> Result<(), String> {
    let url = authorization_url(
        &provider(false, None),
        &params(SignIn::Standard {
            prompt: Some("select_account"),
        }),
    )?;
    assert!(url.starts_with("https://idp.example/authorize?"));
    let pairs = query(&url);
    assert_eq!(value(&pairs, "client_id").as_deref(), Some("tui"));
    assert_eq!(value(&pairs, "state").as_deref(), Some("st&ate"));
    assert_eq!(value(&pairs, "prompt").as_deref(), Some("select_account"));
    assert_eq!(
        value(&pairs, "max_age"),
        Some(DEFAULT_MAX_AGE_SECS.to_string())
    );
    let plain = query(&authorization_url(
        &provider(false, None),
        &params(SignIn::Standard { prompt: None }),
    )?);
    assert_eq!(value(&plain, "prompt"), None);
    assert!(value(&plain, "max_age").is_some());
    Ok(())
}

#[test]
fn a_fresh_sign_in_forces_login_with_max_age_zero() -> Result<(), String> {
    let pairs = query(&authorization_url(
        &provider(false, None),
        &params(SignIn::Fresh),
    )?);
    assert_eq!(value(&pairs, "prompt").as_deref(), Some("login"));
    assert_eq!(value(&pairs, "max_age").as_deref(), Some("0"));
    assert_eq!(pairs.iter().filter(|(name, _)| name == "prompt").count(), 1);
    Ok(())
}

#[test]
fn every_authorization_request_carries_the_nonce_and_pkce() -> Result<(), String> {
    let pairs = query(&authorization_url(
        &provider(false, None),
        &params(SignIn::Fresh),
    )?);
    assert_eq!(value(&pairs, "nonce").as_deref(), Some("n0nce"));
    assert_eq!(
        value(&pairs, "code_challenge"),
        Some(generate_pkce_challenge("verifier"))
    );
    assert_eq!(
        value(&pairs, "code_challenge_method").as_deref(),
        Some("S256")
    );
    Ok(())
}

#[test]
fn an_endpoint_that_is_not_a_url_is_refused() {
    assert!(
        authorization_url(
            &ProviderMetadata {
                authorization_endpoint: String::from("not a url"),
                claims_parameter_supported: false,
                prompt_values_supported: None,
            },
            &params(SignIn::Fresh)
        )
        .is_err()
    );
}

#[test]
fn test_pkce_challenge_is_deterministic() {
    let verifier = "test_verifier_value";
    assert_eq!(
        generate_pkce_challenge(verifier),
        generate_pkce_challenge(verifier)
    );
}

fn reply(refresh_token: Option<&str>, id_token: Option<&str>) -> TokenResponse {
    TokenResponse {
        access_token: String::from("new-access"),
        token_type: String::from("Bearer"),
        refresh_token: refresh_token.map(String::from),
        id_token: id_token.map(String::from),
        expires_in: Some(3600),
    }
}

#[test]
fn test_refresh_preserves_refresh_token_when_omitted() {
    let ts = token_set_from_refresh(
        reply(None, Some("new-id")),
        "previous-refresh-token",
        Some("previous-id-token"),
    );
    assert_eq!(ts.refresh_token.as_deref(), Some("previous-refresh-token"));
}

#[test]
fn test_refresh_uses_rotated_refresh_token_when_present() {
    let ts = token_set_from_refresh(
        reply(Some("rotated-refresh-token"), None),
        "previous-refresh-token",
        Some("previous-id-token"),
    );
    assert_eq!(ts.refresh_token.as_deref(), Some("rotated-refresh-token"));
}

#[test]
fn test_refresh_preserves_id_token_when_omitted() {
    let ts = token_set_from_refresh(
        reply(Some("new-refresh"), None),
        "prev-refresh",
        Some("previous-id-token"),
    );
    assert_eq!(ts.id_token.as_deref(), Some("previous-id-token"));
}

#[test]
fn a_reply_without_expires_in_gets_the_documented_default() {
    let parsed = parse_token_reply(r#"{"access_token":"a","token_type":"bearer"}"#);
    let tokens = match parsed {
        Ok(reply) => reply.into_tokens(),
        Err(error) => panic!("{error}"),
    };
    let remaining = tokens.expires_at.saturating_sub(current_epoch_secs());
    assert!((DEFAULT_EXPIRES_IN_SECS - 5..=DEFAULT_EXPIRES_IN_SECS).contains(&remaining));
}

#[test]
fn a_reply_must_name_the_bearer_token_type_and_carry_an_access_token() {
    assert_eq!(
        parse_token_reply(r#"{"access_token":"a","token_type":"DPoP"}"#).err(),
        Some(TokenError::WrongTokenType)
    );
    assert_eq!(
        parse_token_reply(r#"{"access_token":"a"}"#).err(),
        Some(TokenError::InvalidResponse)
    );
    assert_eq!(
        parse_token_reply(r#"{"access_token":"","token_type":"Bearer"}"#).err(),
        Some(TokenError::InvalidResponse)
    );
}

#[test]
fn the_api_bearer_is_always_the_access_token() {
    let tokens = OidcTokens {
        access_token: String::from("access"),
        refresh_token: None,
        id_token: Some(String::from("identity")),
        expires_at: 0,
    };
    assert_eq!(bearer_for(&tokens), "access");
}
