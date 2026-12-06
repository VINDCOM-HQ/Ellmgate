use super::*;

async fn body_of(error: WebError) -> (StatusCode, Option<String>, Value) {
    let response = error.into_response();
    let status = response.status();
    let code = response
        .headers()
        .get("x-ellmgate-error-code")
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap();
    (status, code, serde_json::from_slice(&bytes).unwrap())
}

#[tokio::test]
async fn a_denial_has_fixed_text_and_typed_details() {
    let (status, code, body) = body_of(WebError::denied_for(
        "facebook.com",
        &Reason::Category(String::from("social")),
    ))
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(code.as_deref(), Some("web_access_denied"));
    assert_eq!(
        body,
        json!({ "error": {
            "code": "web_access_denied",
            "message": ACCESS_DENIED_MESSAGE,
            "status": 403,
            "details": { "host": "facebook.com", "reason": "category", "categoryId": "social" }
        } })
    );
}

#[test]
fn every_policy_reason_maps_to_a_closed_denial_reason() {
    let cases = [
        (Reason::ThreatFeed, "threat_feed"),
        (Reason::UnrecognisedHost, "unrecognised_host"),
        (Reason::CategoriesUnavailable, "check_unavailable"),
        (Reason::ThreatFeedUnavailable, "check_unavailable"),
        (Reason::CustomDomain, "custom_domain"),
        (Reason::NotAllowlisted, "not_allowlisted"),
    ];
    for (reason, expected) in cases {
        let error = WebError::denied_for("a.example", &reason);
        assert_eq!(error.message(), ACCESS_DENIED_MESSAGE);
        assert_eq!(error.reason(), Some(expected));
        assert_eq!(error.details().get("host"), Some(&json!("a.example")));
        assert!(error.details().get("categoryId").is_none());
        assert_eq!(
            error.detail(),
            Some(&crate::web::event_detail::EventDetail::from_reason(&reason))
        );
    }
}

#[tokio::test]
async fn an_invalid_request_lists_its_issues() {
    let (status, code, body) =
        body_of(WebError::invalid("url", "url must use http or https.")).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(code.as_deref(), Some("invalid_request"));
    assert_eq!(
        body,
        json!({ "error": {
            "code": "invalid_request",
            "message": "The request is not valid",
            "status": 400,
            "details": { "issues": [{ "path": "url", "message": "url must use http or https." }] }
        } })
    );
}

#[tokio::test]
async fn fetch_failures_and_outages_carry_a_closed_reason() {
    let (_, _, failed) = body_of(
        WebError::fetch_failed(FetchFailure::HttpError)
            .with_host("a.example")
            .with_upstream_status(404),
    )
    .await;
    assert_eq!(failed["error"]["message"], FETCH_FAILED_MESSAGE);
    assert_eq!(
        failed["error"]["details"],
        json!({ "reason": "http_error", "host": "a.example", "upstreamStatus": 404 })
    );
    let (status, _, outage) = body_of(WebError::unavailable(Unavailability::NotConfigured)).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(outage["error"]["message"], SEARCH_UNAVAILABLE_MESSAGE);
    assert_eq!(
        outage["error"]["details"],
        json!({ "reason": "not_configured" })
    );
    let (_, _, private) = body_of(WebError::private_address("10.0.0.1")).await;
    assert_eq!(private["error"]["message"], PRIVATE_ADDRESS_MESSAGE);
    assert_eq!(private["error"]["details"], json!({ "host": "10.0.0.1" }));
}

#[tokio::test]
async fn rate_limited_responses_say_when_to_retry() {
    let response = WebError::rate_limited().into_response();
    assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
    let retry_after: u64 = response
        .headers()
        .get(axum::http::header::RETRY_AFTER)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse().ok())
        .unwrap();
    assert!((1..=RATE_LIMIT_WINDOW_SECS).contains(&retry_after));
    let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap();
    let envelope = ErrorResponse::decode(&bytes).unwrap();
    assert_eq!(envelope.code(), WEB_RATE_LIMITED);
    assert_eq!(envelope.error.retry_after_seconds, Some(retry_after));
    assert!(
        WebError::invalid("", "x")
            .into_response()
            .headers()
            .get(axum::http::header::RETRY_AFTER)
            .is_none()
    );
}

#[test]
fn the_retry_delay_counts_down_to_the_next_minute_window() {
    assert_eq!(seconds_until_window_resets(120), 60);
    assert_eq!(seconds_until_window_resets(121), 59);
    assert_eq!(seconds_until_window_resets(179), 1);
}

#[test]
fn unrelated_internal_failures_are_not_reported_as_search_outages() {
    let internal = WebError::from_gateway(GatewayError::Internal(anyhow::anyhow!("boom")));
    assert_eq!(internal.status(), StatusCode::INTERNAL_SERVER_ERROR);
    assert_eq!(internal.code(), WEB_INTERNAL_ERROR);
    assert!(!internal.message().contains("boom"));
    let blocked = WebError::from_gateway(GatewayError::Forbidden(
        crate::error::ForbiddenReason::ContentPolicy,
    ));
    assert_eq!(blocked.status(), StatusCode::BAD_REQUEST);
}

#[test]
fn gateway_rate_limits_and_console_outages_map_to_web_errors() {
    assert_eq!(
        WebError::from_gateway(GatewayError::RateLimited).status(),
        StatusCode::TOO_MANY_REQUESTS
    );
    let outage = WebError::from_gateway(GatewayError::AdminConsoleUnavailable);
    assert_eq!(outage.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(outage.code(), WEB_SEARCH_UNAVAILABLE);
    assert_eq!(outage.reason(), Some("policy_unavailable"));
    let dlp = WebError::from_gateway(GatewayError::BadRequest(
        "DLP: credential or secret detected — message blocked.".into(),
    ));
    assert_eq!(dlp.status(), StatusCode::BAD_REQUEST);
    assert_eq!(dlp.message(), "The request is not valid");
    assert!(
        dlp.details()["issues"][0]["message"]
            .as_str()
            .is_some_and(|message| message.starts_with("DLP:"))
    );
}

#[test]
fn a_data_protection_refusal_of_a_web_query_stays_a_client_error() {
    let refusal = gateway_core::service_refusal::ServiceRefusal::new(
        StatusCode::UNPROCESSABLE_ENTITY,
        gateway_core::content_dlp::DLP_BLOCKED_CODE,
        "blocked by the data protection policy",
    );
    let dlp = WebError::from_gateway(GatewayError::Refused(refusal));
    assert_eq!(dlp.status(), StatusCode::BAD_REQUEST);
    assert_eq!(
        dlp.details()["issues"][0]["message"].as_str(),
        Some("blocked by the data protection policy")
    );
    let outage = WebError::from_gateway(GatewayError::Refused(
        gateway_core::advisor::ADVISOR_UNAVAILABLE,
    ));
    assert_eq!(outage.status(), StatusCode::INTERNAL_SERVER_ERROR);
}
