use super::EllmgateClaims;
use serde_json::json;

const KEYCLOAK_ISSUER: &str = "https://keycloak.example.com/realms/ellmgate";
const KEYCLOAK_SUB: &str = "b1c2d3e4-5f60-4a7b-8c9d-0e1f2a3b4c5d";

fn claims_of(value: serde_json::Value) -> EllmgateClaims {
    serde_json::from_value(value).unwrap_or_else(|error| panic!("claims fixture: {error}"))
}

#[test]
fn auth_time_is_read_only_as_whole_seconds() {
    let base = || json!({ "sub": KEYCLOAK_SUB, "iss": KEYCLOAK_ISSUER, "exp": 4_102_444_800_i64 });
    let mut whole = base();
    whole["auth_time"] = json!(1_800_000_000_i64);
    assert_eq!(claims_of(whole).auth_time(), Some(1_800_000_000));
    assert_eq!(claims_of(base()).auth_time(), None);
    for odd in [json!("1800000000"), json!(1.5), json!(null), json!(true)] {
        let mut claims = base();
        claims["auth_time"] = odd;
        assert_eq!(claims_of(claims).auth_time(), None);
    }
}

#[test]
fn the_issue_time_is_iat_and_falls_back_to_nbf() {
    let base = || json!({ "sub": KEYCLOAK_SUB, "iss": KEYCLOAK_ISSUER, "exp": 4_102_444_800_i64 });
    let mut both = base();
    both["iat"] = json!(1_800_000_000_i64);
    both["nbf"] = json!(1_799_999_000_i64);
    assert_eq!(claims_of(both).issued_at(), Some(1_800_000_000));
    let mut nbf_only = base();
    nbf_only["nbf"] = json!(1_799_999_000_i64);
    assert_eq!(claims_of(nbf_only).issued_at(), Some(1_799_999_000));
    assert_eq!(claims_of(base()).issued_at(), None);
    for odd in [json!("1799999000"), json!(1.5), json!(null)] {
        let mut claims = base();
        claims["nbf"] = odd;
        assert_eq!(claims_of(claims).issued_at(), None);
    }
}
