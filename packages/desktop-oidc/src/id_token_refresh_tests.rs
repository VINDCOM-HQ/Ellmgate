use serde_json::{Value, json};

use super::*;

const NOW: u64 = 1_800_000_000;
const CLIENT: &str = "ellmgate-desktop";

fn token(claims: &Value) -> String {
    format!(
        "{}.{}.sig",
        URL_SAFE_NO_PAD.encode(br#"{"alg":"RS256"}"#),
        URL_SAFE_NO_PAD.encode(claims.to_string())
    )
}

fn original() -> Value {
    json!({
        "iss": "https://console.example",
        "sub": "user-1",
        "aud": CLIENT,
        "iat": NOW - 3600,
        "exp": NOW - 60,
        "auth_time": NOW - 3600,
    })
}

fn refreshed(change: impl FnOnce(&mut Value)) -> Value {
    let mut claims = json!({
        "iss": "https://console.example/",
        "sub": "user-1",
        "aud": CLIENT,
        "iat": NOW,
        "exp": NOW + 900,
        "auth_time": NOW - 3600,
    });
    change(&mut claims);
    claims
}

fn check(claims: &Value) -> Result<(), String> {
    verify_refreshed_id_token(&token(claims), Some(&token(&original())), CLIENT, NOW)
}

#[test]
fn a_refreshed_id_token_for_the_same_sign_in_is_accepted() {
    assert_eq!(check(&refreshed(|_| {})), Ok(()));
}

#[test]
fn a_refreshed_id_token_for_another_user_issuer_or_app_is_refused() {
    for (name, value) in [
        ("sub", json!("user-2")),
        ("iss", json!("https://evil.example")),
        ("aud", json!("other-app")),
        ("auth_time", json!(NOW)),
    ] {
        let claims = refreshed(|claims| claims[name] = value);
        assert_eq!(
            check(&claims),
            Err(String::from(NOT_FOR_THIS_APP)),
            "{name}"
        );
    }
}

#[test]
fn a_refreshed_id_token_without_a_subject_is_refused() {
    let claims = refreshed(|claims| {
        if let Some(object) = claims.as_object_mut() {
            object.remove("sub");
        }
    });
    assert_eq!(check(&claims), Err(String::from(NOT_FOR_THIS_APP)));
}

#[test]
fn an_expired_or_future_or_undated_refreshed_id_token_is_refused() {
    for change in [
        json!({ "exp": NOW - 120 }),
        json!({ "iat": NOW + 600 }),
        json!({ "iat": null }),
    ] {
        let claims = refreshed(|claims| {
            if let (Some(target), Some(source)) = (claims.as_object_mut(), change.as_object()) {
                for (key, value) in source {
                    target.insert(key.clone(), value.clone());
                }
            }
        });
        assert_eq!(check(&claims), Err(String::from(MISMATCHED)), "{change}");
    }
}

#[test]
fn a_refresh_without_the_original_id_token_cannot_be_checked() {
    assert_eq!(
        verify_refreshed_id_token(&token(&refreshed(|_| {})), None, CLIENT, NOW),
        Err(String::from(MISMATCHED))
    );
}
