use axum::body::{Body, Bytes};
use axum::extract::Request;
use axum::http::HeaderValue;

use super::*;

fn key(label: &str) -> StoreKey {
    ("unitTestOperation", format!("{label}-0123456789abcdef"))
}

fn sample(method: &str, uri: &str) -> Request {
    Request::builder()
        .method(method)
        .uri(uri)
        .body(Body::empty())
        .expect("request")
}

fn recorded_body(text: &'static str) -> Recorded {
    Recorded {
        location: Some(HeaderValue::from_static("/api/v1/sessions/sn_1")),
        content_type: None,
        body: Bytes::from_static(text.as_bytes()),
    }
}

#[test]
fn a_key_is_sixteen_to_128_url_safe_characters() {
    assert!(well_formed("0192f1c2-7a4e-7b1d-9c3a-5e6f7a8b9c0d"));
    assert!(well_formed(&"a".repeat(16)));
    assert!(well_formed(&"_".repeat(128)));
    assert!(!well_formed(&"a".repeat(15)));
    assert!(!well_formed(&"a".repeat(129)));
    assert!(!well_formed("0192f1c2 7a4e 7b1d 9c3a"));
    assert!(!well_formed("0192f1c2/7a4e/7b1d/9c3a"));
}

#[test]
fn the_fingerprint_covers_the_target_and_the_body() {
    let body = Bytes::from_static(b"{}");
    let base = fingerprint(&sample("POST", "/api/v1/sessions"), &body);
    assert_eq!(
        base,
        fingerprint(&sample("POST", "/api/v1/sessions"), &body)
    );
    assert_ne!(
        base,
        fingerprint(&sample("POST", "/api/v1/sessions?x=1"), &body)
    );
    assert_ne!(
        base,
        fingerprint(
            &sample("POST", "/api/v1/sessions"),
            &Bytes::from_static(b"{\"title\":\"a\"}")
        )
    );
}

#[test]
fn a_running_key_is_in_use_and_a_different_request_reuses_it() {
    let fingerprint = [1u8; 32];
    let Claim::Run(reservation) = claim(key("running"), fingerprint) else {
        panic!("the first claim runs");
    };
    assert!(matches!(
        claim(key("running"), fingerprint),
        Claim::Refuse(ErrorCode::IdempotencyKeyInProgress)
    ));
    assert!(matches!(
        claim(key("running"), [2u8; 32]),
        Claim::Refuse(ErrorCode::IdempotencyKeyReused)
    ));
    reservation.commit(recorded_body("{\"data\":1}"));
    let Claim::Replay(replayed) = claim(key("running"), fingerprint) else {
        panic!("a committed key replays");
    };
    assert_eq!(replayed.body, Bytes::from_static(b"{\"data\":1}"));
}

#[test]
fn a_dropped_reservation_releases_the_key() {
    let fingerprint = [3u8; 32];
    let Claim::Run(reservation) = claim(key("released"), fingerprint) else {
        panic!("the first claim runs");
    };
    drop(reservation);
    assert!(matches!(claim(key("released"), [4u8; 32]), Claim::Run(_)));
}

#[tokio::test]
async fn a_replay_answers_200_with_the_recorded_location() {
    let response = replay(recorded_body("{}"));
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        response
            .headers()
            .get(header::LOCATION)
            .and_then(|value| value.to_str().ok()),
        Some("/api/v1/sessions/sn_1")
    );
}
