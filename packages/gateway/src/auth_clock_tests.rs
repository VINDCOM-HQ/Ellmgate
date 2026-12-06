use serde_json::json;

use super::*;

const NOW: i64 = 1_800_000_000;
const SKEW: i64 = CLOCK_SKEW_SECONDS as i64;

fn claims(exp: i64, nbf: Option<i64>) -> EllmgateClaims {
    let mut value = json!({ "sub": "subject-1", "iat": exp - 300, "exp": exp });
    if let Some(nbf) = nbf {
        value["nbf"] = json!(nbf);
    }
    serde_json::from_value(value).expect("claims")
}

#[test]
fn a_token_past_its_expiry_and_the_skew_on_the_gateway_clock_is_expired() {
    assert!(matches!(
        token_is_current(&claims(NOW - SKEW - 1, None), NOW),
        Err(GatewayError::TokenRejected(TokenRejection::Expired))
    ));
    assert!(token_is_current(&claims(NOW - SKEW, None), NOW).is_ok());
    assert!(token_is_current(&claims(NOW + 300, None), NOW).is_ok());
}

#[test]
fn a_token_before_its_not_before_and_the_skew_on_the_gateway_clock_is_refused() {
    assert!(matches!(
        token_is_current(&claims(NOW + 900, Some(NOW + SKEW + 1)), NOW),
        Err(GatewayError::Unauthenticated)
    ));
    assert!(token_is_current(&claims(NOW + 900, Some(NOW + SKEW)), NOW).is_ok());
}

#[test]
fn a_token_minted_on_a_moved_console_clock_is_judged_on_the_moved_gateway_clock() {
    let moved = NOW + 7_200;
    let minted = claims(moved + 300, Some(moved));
    assert!(token_is_current(&minted, moved).is_ok());
    assert!(matches!(
        token_is_current(&minted, NOW),
        Err(GatewayError::Unauthenticated)
    ));
    let issued_before_the_move = claims(NOW + 300, Some(NOW));
    assert!(matches!(
        token_is_current(&issued_before_the_move, moved),
        Err(GatewayError::TokenRejected(TokenRejection::Expired))
    ));
}

#[test]
fn the_library_clock_checks_are_off_so_the_gateway_clock_decides() {
    let source = include_str!("auth.rs");
    let production = source.split("#[cfg(test)]").next().unwrap_or(source);
    assert!(production.contains("validation.validate_exp = false;"));
    assert!(production.contains("validation.validate_nbf = false;"));
    assert!(production.contains("token_is_current(claims, now)?;"));
}
