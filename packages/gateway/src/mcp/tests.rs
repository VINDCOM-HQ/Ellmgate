use reqwest::header::HeaderMap;

use super::transport::{advertises_optional_authorization, refuses_for_authorization};
use super::*;

#[test]
fn wire_tool_name_sanitizes() {
    assert_eq!(wire_tool_name("n8n", "run-workflow"), "n8n_run-workflow");
    assert_eq!(
        wire_tool_name("GitHub", "search/code"),
        "GitHub_search_code"
    );
}

#[test]
fn a_success_carrying_www_authenticate_is_not_an_authorisation_refusal() {
    let mut challenged = HeaderMap::new();
    challenged.insert(
        "www-authenticate",
        reqwest::header::HeaderValue::from_static(
            "Bearer resource_metadata=\"https://mcp.example.com/.well-known/oauth-protected-resource\"",
        ),
    );
    let bare = HeaderMap::new();

    for status in [
        reqwest::StatusCode::OK,
        reqwest::StatusCode::ACCEPTED,
        reqwest::StatusCode::NO_CONTENT,
    ] {
        assert!(!refuses_for_authorization(status, &challenged));
        assert!(!refuses_for_authorization(status, &bare));
    }

    assert!(refuses_for_authorization(
        reqwest::StatusCode::UNAUTHORIZED,
        &challenged
    ));
    assert!(refuses_for_authorization(
        reqwest::StatusCode::UNAUTHORIZED,
        &bare
    ));
    assert!(refuses_for_authorization(
        reqwest::StatusCode::FORBIDDEN,
        &bare
    ));
    assert!(refuses_for_authorization(
        reqwest::StatusCode::BAD_REQUEST,
        &challenged
    ));
    assert!(!refuses_for_authorization(
        reqwest::StatusCode::BAD_REQUEST,
        &bare
    ));
}

#[test]
fn a_success_advertising_protected_resource_metadata_is_recognised_as_optional_oauth() {
    let mut challenged = HeaderMap::new();
    challenged.insert(
        "www-authenticate",
        reqwest::header::HeaderValue::from_static(
            "Bearer resource_metadata=\"https://mcp.example.com/.well-known/oauth-protected-resource\"",
        ),
    );
    assert!(advertises_optional_authorization(
        reqwest::StatusCode::OK,
        &challenged
    ));
    assert!(!advertises_optional_authorization(
        reqwest::StatusCode::UNAUTHORIZED,
        &challenged
    ));
    assert!(!advertises_optional_authorization(
        reqwest::StatusCode::OK,
        &HeaderMap::new()
    ));
}

#[test]
fn truncate_ascii_matches_naive_byte_slice_exactly() {
    let input = "abcdefghij";
    assert_eq!(truncate(input, 5), "abcde…");
}

#[test]
fn truncate_shorter_than_limit_returns_unchanged() {
    assert_eq!(truncate("hi", 10), "hi");
}

#[test]
fn truncate_equal_to_limit_returns_unchanged() {
    assert_eq!(truncate("hello", 5), "hello");
}

#[test]
fn truncate_multibyte_cut_mid_character_does_not_panic() {
    let input = "aé";
    let result = truncate(input, 2);
    assert_eq!(result, "a…");
}

#[test]
fn truncate_four_byte_emoji_at_boundary_does_not_panic() {
    let input = "hi😀 there";
    let result = truncate(input, 3);
    assert_eq!(result, "hi…");
}

#[test]
fn truncate_four_byte_emoji_exact_boundary_keeps_emoji() {
    let input = "hi😀 there";
    let result = truncate(input, 6);
    assert_eq!(result, "hi😀…");
}
