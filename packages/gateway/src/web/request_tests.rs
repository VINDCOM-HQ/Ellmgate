use axum::http::StatusCode;

use super::*;

fn search(body: &str) -> Result<SearchRequest, WebError> {
    parse_search_request(body.as_bytes())
}

#[test]
fn search_defaults_are_applied() {
    let request = search(r#"{"query":"  rust axum  "}"#).unwrap();
    assert_eq!(request.query, "rust axum");
    assert_eq!(request.num_results, 8);
    assert_eq!(request.category, SearchCategory::General);
    assert_eq!(request.page, 1);
    assert!(request.include_content);
    assert!(request.time_range.is_none());
    assert!(request.language.is_none());
}

#[test]
fn search_accepts_every_documented_field() {
    let request = search(
        r#"{"query":"q","numResults":20,"category":"it","timeRange":"week","language":"en-AU","page":5,"includeContent":false}"#,
    )
    .unwrap();
    assert_eq!(request.num_results, 20);
    assert_eq!(request.category, SearchCategory::It);
    assert_eq!(request.time_range, Some(TimeRange::Week));
    assert_eq!(request.language.as_deref(), Some("en-AU"));
    assert_eq!(request.page, 5);
    assert!(!request.include_content);
}

#[test]
fn search_rejects_an_unknown_category() {
    let error = search(r#"{"query":"q","category":"images"}"#).unwrap_err();
    assert_eq!(error.status(), StatusCode::BAD_REQUEST);
}

#[test]
fn search_rejects_zero_results() {
    let error = search(r#"{"query":"q","numResults":0}"#).unwrap_err();
    assert_eq!(error.status(), StatusCode::BAD_REQUEST);
    assert_eq!(error.details()["issues"][0]["path"], "numResults");
}

#[test]
fn search_rejects_more_than_twenty_results() {
    assert!(search(r#"{"query":"q","numResults":21}"#).is_err());
}

#[test]
fn search_rejects_a_query_over_five_hundred_characters() {
    let long = "a".repeat(501);
    let error = search(&format!(r#"{{"query":"{long}"}}"#)).unwrap_err();
    assert!(
        error.details()["issues"][0]["message"]
            .as_str()
            .unwrap_or_default()
            .contains("500")
    );
    let exact = "a".repeat(500);
    assert!(search(&format!(r#"{{"query":"{exact}"}}"#)).is_ok());
}

#[test]
fn search_rejects_a_blank_query() {
    assert!(search(r#"{"query":"   "}"#).is_err());
}

#[test]
fn search_rejects_an_unknown_field() {
    let error = search(r#"{"query":"q","engine":"google"}"#).unwrap_err();
    assert_eq!(error.status(), StatusCode::BAD_REQUEST);
    assert_eq!(
        error.details()["issues"][0]["message"].as_str(),
        Some(INVALID_BODY_MESSAGE)
    );
}

#[test]
fn search_rejects_an_invalid_language_and_page() {
    assert!(search(r#"{"query":"q","language":"english!"}"#).is_err());
    assert!(search(r#"{"query":"q","page":6}"#).is_err());
    assert!(search(r#"{"query":"q","page":0}"#).is_err());
}

#[test]
fn fetch_defaults_and_bounds() {
    let request = parse_fetch_request(br#"{"url":"https://docs.rs/axum"}"#).unwrap();
    assert_eq!(request.format, FetchFormat::Markdown);
    assert_eq!(request.timeout_secs, 30);
    assert!(parse_fetch_request(br#"{"url":"https://docs.rs","timeoutSeconds":0}"#).is_err());
    assert!(parse_fetch_request(br#"{"url":"https://docs.rs","timeoutSeconds":121}"#).is_err());
    assert!(parse_fetch_request(br#"{"url":"https://docs.rs","format":"pdf"}"#).is_err());
}

#[test]
fn fetch_rejects_non_web_schemes_credentials_and_unknown_fields() {
    assert!(parse_fetch_request(br#"{"url":"file:///etc/passwd"}"#).is_err());
    assert!(parse_fetch_request(br#"{"url":"ftp://example.com/"}"#).is_err());
    assert!(parse_fetch_request(br#"{"url":"https://user:pw@example.com/"}"#).is_err());
    assert!(parse_fetch_request(br#"{"url":"not a url"}"#).is_err());
    assert!(parse_fetch_request(br#"{"url":"https://example.com","headers":{}}"#).is_err());
}

#[test]
fn fetch_max_chars_defaults_and_is_bounded() {
    let default = parse_fetch_request(br#"{"url":"https://docs.rs"}"#).unwrap();
    assert_eq!(default.max_chars, DEFAULT_FETCH_MAX_CHARS);
    let chosen = parse_fetch_request(br#"{"url":"https://docs.rs","maxChars":5000}"#).unwrap();
    assert_eq!(chosen.max_chars, 5000);
    for out_of_range in [999, 200_001] {
        let body = format!(r#"{{"url":"https://docs.rs","maxChars":{out_of_range}}}"#);
        assert!(
            parse_fetch_request(body.as_bytes()).is_err(),
            "{out_of_range}"
        );
    }
}

#[test]
fn a_body_that_does_not_match_the_contract_never_echoes_the_parser_text() {
    for body in [
        r#"{"query":"q","secretField":"sk-should-not-echo"}"#,
        r#"{"query":"q","numResults":"many"}"#,
        "not json",
    ] {
        let error = search(body).expect_err("refused");
        assert_eq!(error.status(), StatusCode::BAD_REQUEST);
        let details = serde_json::to_string(error.details()).unwrap();
        assert!(details.contains(INVALID_BODY_MESSAGE), "{details}");
        assert!(!details.contains("secretField"), "{details}");
        assert!(!details.contains("unknown field"), "{details}");
        assert!(!details.contains("invalid type"), "{details}");
    }
}
