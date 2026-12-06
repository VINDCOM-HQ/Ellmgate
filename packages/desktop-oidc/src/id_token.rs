use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use serde_json::Value;

const CLOCK_SKEW_SECS: u64 = 60;
const ENTRA_TENANT_TEMPLATE: &str = "{tenantid}";

pub const STALE_SIGN_IN: &str = "Your identity provider reused an earlier sign-in, but a fresh sign-in is required. Sign out of your identity provider in the browser you used, then try again.";

pub const MISMATCHED: &str = "The sign-in response did not match this sign-in request";
pub const NOT_FOR_THIS_APP: &str =
    "The identity provider issued a token that is not valid for this app";
pub const TENANT_NOT_CONFIGURED: &str = "Your identity provider's discovery address serves many tenants, but no tenant ID is configured for this deployment. Ask IT to use the tenant-specific discovery address.";
pub const ISSUER_UNKNOWN: &str = "The identity provider's discovery document does not name its issuer, so the sign-in cannot be checked.";

#[derive(Clone, Copy, Debug)]
pub struct IdTokenExpectations<'a> {
    pub issuer: Option<&'a str>,
    pub client_id: &'a str,
    pub tenant: Option<&'a str>,
    pub now_secs: u64,
    pub authenticated_after_secs: Option<u64>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct SignInChecks<'a> {
    pub tenant: Option<&'a str>,
    pub authenticated_after_secs: Option<u64>,
}

pub fn expectations_for<'a>(
    issuer: Option<&'a str>,
    client_id: &'a str,
    checks: SignInChecks<'a>,
    now_secs: u64,
) -> Result<IdTokenExpectations<'a>, String> {
    let issuer = issuer
        .filter(|issuer| !issuer.is_empty())
        .ok_or_else(|| String::from(ISSUER_UNKNOWN))?;
    Ok(IdTokenExpectations {
        issuer: Some(issuer),
        client_id,
        tenant: checks.tenant,
        now_secs,
        authenticated_after_secs: checks.authenticated_after_secs,
    })
}

fn payload(id_token: Option<&str>) -> Result<Value, String> {
    let refused = || String::from(MISMATCHED);
    let encoded = id_token
        .and_then(|token| token.split('.').nth(1))
        .ok_or_else(refused)?;
    let decoded = URL_SAFE_NO_PAD.decode(encoded).map_err(|_| refused())?;
    serde_json::from_slice(&decoded).map_err(|_| refused())
}

pub fn authenticated_at<T: crate::BearerTokens + ?Sized>(tokens: &T) -> Option<u64> {
    payload(tokens.id_token()).ok()?.get("auth_time")?.as_u64()
}

pub fn verify_id_token_nonce(id_token: Option<&str>, expected: &str) -> Result<(), String> {
    let claims = payload(id_token)?;
    match claims.get("nonce").and_then(Value::as_str) {
        Some(nonce) if !expected.is_empty() && nonce == expected => Ok(()),
        _ => Err(String::from(MISMATCHED)),
    }
}

fn without_trailing_slash(value: &str) -> &str {
    value.trim_end_matches('/')
}

fn resolved_issuer(
    claims: &Value,
    expected: &str,
    tenant: Option<&str>,
) -> Result<Option<String>, String> {
    if !expected.contains(ENTRA_TENANT_TEMPLATE) {
        return Ok(Some(expected.to_string()));
    }
    let configured = tenant
        .filter(|tenant| !tenant.is_empty())
        .ok_or_else(|| String::from(TENANT_NOT_CONFIGURED))?;
    Ok(claims
        .get("tid")
        .and_then(Value::as_str)
        .filter(|issued_for| issued_for.eq_ignore_ascii_case(configured))
        .map(|issued_for| expected.replace(ENTRA_TENANT_TEMPLATE, issued_for)))
}

fn issuer_matches(claims: &Value, expected: &str, tenant: Option<&str>) -> Result<bool, String> {
    let Some(issued_by) = claims.get("iss").and_then(Value::as_str) else {
        return Ok(false);
    };
    Ok(
        resolved_issuer(claims, expected, tenant)?.is_some_and(|resolved| {
            without_trailing_slash(issued_by) == without_trailing_slash(&resolved)
        }),
    )
}

fn audience_matches(claims: &Value, client_id: &str) -> bool {
    match claims.get("aud") {
        Some(Value::String(audience)) => audience == client_id,
        Some(Value::Array(audiences)) => {
            let listed = audiences
                .iter()
                .any(|audience| audience.as_str() == Some(client_id));
            let authorised = audiences.len() == 1
                || claims.get("azp").and_then(Value::as_str) == Some(client_id);
            listed && authorised
        }
        _ => false,
    }
}

fn unexpired(claims: &Value, now_secs: u64) -> bool {
    claims
        .get("exp")
        .and_then(Value::as_u64)
        .is_some_and(|expiry| expiry.saturating_add(CLOCK_SKEW_SECS) > now_secs)
}

fn check_auth_time(claims: &Value, expected: &IdTokenExpectations<'_>) -> Result<(), String> {
    let Some(authenticated_at) = claims.get("auth_time").and_then(Value::as_u64) else {
        return Ok(());
    };
    if authenticated_at > expected.now_secs.saturating_add(CLOCK_SKEW_SECS) {
        return Err(String::from(NOT_FOR_THIS_APP));
    }
    match expected.authenticated_after_secs {
        Some(after) if authenticated_at.saturating_add(CLOCK_SKEW_SECS) < after => {
            Err(String::from(STALE_SIGN_IN))
        }
        _ => Ok(()),
    }
}

pub fn verify_id_token_claims(
    id_token: Option<&str>,
    expected: &IdTokenExpectations<'_>,
) -> Result<(), String> {
    let claims = payload(id_token)?;
    let issuer_ok = match expected.issuer {
        Some(issuer) => issuer_matches(&claims, issuer, expected.tenant)?,
        None => true,
    };
    if !issuer_ok || !audience_matches(&claims, expected.client_id) {
        return Err(String::from(NOT_FOR_THIS_APP));
    }
    if !unexpired(&claims, expected.now_secs) {
        return Err(String::from(MISMATCHED));
    }
    check_auth_time(&claims, expected)
}

fn text_claim<'a>(claims: &'a Value, name: &str) -> Option<&'a str> {
    claims.get(name).and_then(Value::as_str)
}

fn issued_in_time(claims: &Value, now_secs: u64) -> bool {
    claims
        .get("iat")
        .and_then(Value::as_u64)
        .is_some_and(|issued_at| issued_at <= now_secs.saturating_add(CLOCK_SKEW_SECS))
}

fn same_original_sign_in(refreshed: &Value, original: &Value) -> bool {
    let same_subject = text_claim(refreshed, "sub").is_some()
        && text_claim(refreshed, "sub") == text_claim(original, "sub");
    let same_issuer = text_claim(refreshed, "iss").is_some()
        && text_claim(refreshed, "iss").map(without_trailing_slash)
            == text_claim(original, "iss").map(without_trailing_slash);
    let auth_time_kept = match (refreshed.get("auth_time"), original.get("auth_time")) {
        (Some(refreshed), Some(original)) => refreshed == original,
        _ => true,
    };
    same_subject && same_issuer && auth_time_kept
}

pub fn verify_refreshed_id_token(
    refreshed: &str,
    original: Option<&str>,
    client_id: &str,
    now_secs: u64,
) -> Result<(), String> {
    let claims = payload(Some(refreshed))?;
    let original = payload(original)?;
    if !same_original_sign_in(&claims, &original) || !audience_matches(&claims, client_id) {
        return Err(String::from(NOT_FOR_THIS_APP));
    }
    if !unexpired(&claims, now_secs) || !issued_in_time(&claims, now_secs) {
        return Err(String::from(MISMATCHED));
    }
    Ok(())
}

#[cfg(test)]
#[path = "id_token_refresh_tests.rs"]
mod refresh_tests;

#[cfg(test)]
mod tests {
    use super::*;

    const SHARED_CASES: &str =
        include_str!("../../platform-core/test/fixtures/auth/id-token-claims.json");

    fn refusal_for(outcome: &str) -> Option<String> {
        match outcome {
            "ok" => None,
            "mismatched" => Some(String::from(MISMATCHED)),
            "not_for_this_app" => Some(String::from(NOT_FOR_THIS_APP)),
            "stale_sign_in" => Some(String::from(STALE_SIGN_IN)),
            "tenant_not_configured" => Some(String::from(TENANT_NOT_CONFIGURED)),
            other => panic!("unknown outcome {other}"),
        }
    }

    #[test]
    fn every_shared_claim_case_has_the_expected_outcome() {
        let fixture: Value = serde_json::from_str(SHARED_CASES).expect("fixture");
        let cases = fixture["cases"].as_array().expect("cases");
        assert!(cases.len() > 20);
        for case in cases {
            let name = case["name"].as_str().unwrap_or_default();
            let expect = &case["expect"];
            let expected = IdTokenExpectations {
                issuer: expect["issuer"].as_str(),
                client_id: expect["clientId"].as_str().unwrap_or_default(),
                tenant: expect["tenant"].as_str(),
                now_secs: expect["now"].as_u64().unwrap_or_default(),
                authenticated_after_secs: expect["authenticatedAfter"].as_u64(),
            };
            let token = id_token(&case["claims"].to_string());
            let outcome = verify_id_token_claims(Some(&token), &expected).err();
            let wanted = refusal_for(case["outcome"].as_str().unwrap_or_default());
            assert_eq!(outcome, wanted, "{name}");
        }
    }

    #[test]
    fn sign_in_expectations_need_the_discovered_issuer() {
        let checks = SignInChecks {
            tenant: Some("t-1"),
            authenticated_after_secs: Some(NOW - 60),
        };
        let found = expectations_for(Some("https://idp.example"), "tui", checks, NOW);
        let found = found.expect("expectations");
        assert_eq!(found.issuer, Some("https://idp.example"));
        assert_eq!(found.client_id, "tui");
        assert_eq!(found.tenant, Some("t-1"));
        assert_eq!(found.now_secs, NOW);
        assert_eq!(found.authenticated_after_secs, Some(NOW - 60));
        assert_eq!(
            expectations_for(None, "tui", checks, NOW).err(),
            Some(String::from(ISSUER_UNKNOWN))
        );
        assert_eq!(
            expectations_for(Some(""), "tui", checks, NOW).err(),
            Some(String::from(ISSUER_UNKNOWN))
        );
    }

    fn id_token(claims: &str) -> String {
        format!(
            "{}.{}.sig",
            URL_SAFE_NO_PAD.encode(br#"{"alg":"RS256"}"#),
            URL_SAFE_NO_PAD.encode(claims.as_bytes())
        )
    }

    const NOW: u64 = 1_800_000_000;

    fn expect(issuer: Option<&'static str>, after: Option<u64>) -> IdTokenExpectations<'static> {
        IdTokenExpectations {
            issuer,
            client_id: "tui",
            tenant: None,
            now_secs: NOW,
            authenticated_after_secs: after,
        }
    }

    #[test]
    fn the_authentication_time_is_read_from_the_id_token_never_the_access_token() {
        let tokens = crate::OidcTokens {
            access_token: id_token(r#"{"auth_time":1700000000}"#),
            refresh_token: None,
            id_token: Some(id_token(r#"{"auth_time":1794879000}"#)),
            expires_at: NOW,
        };
        assert_eq!(authenticated_at(&tokens), Some(1_794_879_000));
        let without = crate::OidcTokens {
            id_token: None,
            ..tokens.clone()
        };
        assert_eq!(authenticated_at(&without), None);
        let textual = crate::OidcTokens {
            id_token: Some(id_token(r#"{"auth_time":"1794879000"}"#)),
            ..tokens
        };
        assert_eq!(authenticated_at(&textual), None);
    }

    fn claims(extra: &str) -> String {
        format!(
            r#"{{"iss":"https://idp.example","aud":"tui","exp":{},"sub":"u"{extra}}}"#,
            NOW + 600
        )
    }

    #[test]
    fn the_id_token_must_echo_the_nonce() {
        assert!(verify_id_token_nonce(Some(&id_token(r#"{"nonce":"n0nce"}"#)), "n0nce").is_ok());
        assert!(verify_id_token_nonce(Some(&id_token(r#"{"nonce":"other"}"#)), "n0nce").is_err());
        assert!(verify_id_token_nonce(Some(&id_token(r#"{"sub":"x"}"#)), "n0nce").is_err());
        assert!(verify_id_token_nonce(Some("garbage"), "n0nce").is_err());
        assert!(verify_id_token_nonce(None, "n0nce").is_err());
    }

    #[test]
    fn a_token_for_this_client_from_the_discovered_issuer_is_accepted() {
        let token = id_token(&claims(""));
        assert_eq!(
            verify_id_token_claims(Some(&token), &expect(Some("https://idp.example"), None)),
            Ok(())
        );
        assert_eq!(
            verify_id_token_claims(Some(&token), &expect(Some("https://idp.example/"), None)),
            Ok(())
        );
    }

    #[test]
    fn a_missing_or_unreadable_id_token_is_refused() {
        let expected = expect(Some("https://idp.example"), None);
        assert!(verify_id_token_claims(None, &expected).is_err());
        assert!(verify_id_token_claims(Some("garbage"), &expected).is_err());
        assert!(verify_id_token_claims(Some("a.%%%.c"), &expected).is_err());
    }

    #[test]
    fn a_token_from_another_issuer_is_refused() {
        let token = id_token(&claims("").replace("idp.example", "evil.example"));
        assert!(
            verify_id_token_claims(Some(&token), &expect(Some("https://idp.example"), None))
                .is_err()
        );
        let missing = id_token(&format!(r#"{{"aud":"tui","exp":{}}}"#, NOW + 600));
        assert!(
            verify_id_token_claims(Some(&missing), &expect(Some("https://idp.example"), None))
                .is_err()
        );
    }

    #[test]
    fn an_entra_issuer_template_accepts_only_the_configured_tenant() {
        let issued_for = |tenant: &str| {
            id_token(&format!(
                r#"{{"iss":"https://login.microsoftonline.com/{tenant}/v2.0","tid":"{tenant}","aud":"tui","exp":{}}}"#,
                NOW + 600
            ))
        };
        let template = Some("https://login.microsoftonline.com/{tenantid}/v2.0");
        let configured = |tenant: Option<&'static str>| IdTokenExpectations {
            tenant,
            ..expect(template, None)
        };
        assert_eq!(
            verify_id_token_claims(Some(&issued_for("t-1")), &configured(Some("t-1"))),
            Ok(())
        );
        assert_eq!(
            verify_id_token_claims(Some(&issued_for("t-2")), &configured(Some("t-1"))),
            Err(String::from(NOT_FOR_THIS_APP))
        );
        assert_eq!(
            verify_id_token_claims(Some(&issued_for("t-1")), &configured(None)),
            Err(String::from(TENANT_NOT_CONFIGURED))
        );
        assert_eq!(
            verify_id_token_claims(Some(&issued_for("t-1")), &configured(Some(""))),
            Err(String::from(TENANT_NOT_CONFIGURED))
        );
    }

    #[test]
    fn a_token_for_another_audience_is_refused() {
        let other = id_token(&claims("").replace(r#""aud":"tui""#, r#""aud":"other""#));
        assert!(verify_id_token_claims(Some(&other), &expect(None, None)).is_err());
        let listed =
            id_token(&claims("").replace(r#""aud":"tui""#, r#""aud":["tui","api"],"azp":"tui""#));
        assert_eq!(
            verify_id_token_claims(Some(&listed), &expect(None, None)),
            Ok(())
        );
        let no_azp = id_token(&claims("").replace(r#""aud":"tui""#, r#""aud":["tui","api"]"#));
        assert!(verify_id_token_claims(Some(&no_azp), &expect(None, None)).is_err());
        let wrong_azp =
            id_token(&claims("").replace(r#""aud":"tui""#, r#""aud":["tui","api"],"azp":"api""#));
        assert!(verify_id_token_claims(Some(&wrong_azp), &expect(None, None)).is_err());
        let missing = id_token(&format!(r#"{{"iss":"x","exp":{}}}"#, NOW + 600));
        assert!(verify_id_token_claims(Some(&missing), &expect(None, None)).is_err());
    }

    #[test]
    fn an_expired_token_is_refused() {
        let expired =
            id_token(&claims("").replace(&(NOW + 600).to_string(), &(NOW - 600).to_string()));
        assert!(verify_id_token_claims(Some(&expired), &expect(None, None)).is_err());
        let missing = id_token(r#"{"aud":"tui"}"#);
        assert!(verify_id_token_claims(Some(&missing), &expect(None, None)).is_err());
    }

    #[test]
    fn a_fresh_sign_in_refuses_an_auth_time_from_before_the_request() {
        let started = NOW - 120;
        let fresh = id_token(&claims(&format!(r#","auth_time":{}"#, NOW - 30)));
        assert_eq!(
            verify_id_token_claims(Some(&fresh), &expect(None, Some(started))),
            Ok(())
        );
        let reused = id_token(&claims(&format!(r#","auth_time":{}"#, NOW - 7200)));
        let refusal = verify_id_token_claims(Some(&reused), &expect(None, Some(started)));
        assert_eq!(refusal, Err(String::from(STALE_SIGN_IN)));
        assert_eq!(
            verify_id_token_claims(Some(&reused), &expect(None, None)),
            Ok(())
        );
        let unstated = id_token(&claims(""));
        assert_eq!(
            verify_id_token_claims(Some(&unstated), &expect(None, Some(started))),
            Ok(())
        );
    }

    #[test]
    fn an_auth_time_in_the_future_is_refused() {
        let future = id_token(&claims(&format!(r#","auth_time":{}"#, NOW + 3600)));
        assert!(verify_id_token_claims(Some(&future), &expect(None, None)).is_err());
    }
}
