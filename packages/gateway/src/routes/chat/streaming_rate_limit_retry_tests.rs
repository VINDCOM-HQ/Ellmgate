use super::*;

fn a_tool_call() -> ToolCall {
    ToolCall {
        id: "call_1".into(),
        r#type: "function".into(),
        function: ToolCallFunction {
            name: "run".into(),
            arguments: "{}".into(),
        },
    }
}

#[test]
fn base_backoff_doubles_each_attempt_and_starts_at_eight_seconds() {
    assert_eq!(
        rate_limit_retry_base_backoff(1),
        std::time::Duration::from_millis(8000)
    );
    assert_eq!(
        rate_limit_retry_base_backoff(2),
        std::time::Duration::from_millis(16000)
    );
}

#[test]
fn base_backoff_never_exceeds_the_cap_even_for_a_hypothetically_larger_attempt_count() {
    assert_eq!(
        rate_limit_retry_base_backoff(10),
        std::time::Duration::from_millis(20_000)
    );
}

#[test]
fn jitter_at_zero_random_leaves_the_base_delay_unchanged() {
    let base = std::time::Duration::from_millis(8000);
    assert_eq!(apply_jitter(base, 0.0), base);
}

#[test]
fn jitter_at_full_random_adds_the_full_jitter_fraction() {
    let base = std::time::Duration::from_secs(8);
    assert_eq!(apply_jitter(base, 1.0), std::time::Duration::from_secs(10));
}

#[test]
fn jitter_clamps_an_out_of_range_random_input() {
    let base = std::time::Duration::from_secs(8);
    assert_eq!(apply_jitter(base, 5.0), apply_jitter(base, 1.0));
    assert_eq!(apply_jitter(base, -5.0), apply_jitter(base, 0.0));
}

#[test]
fn jittered_backoff_always_falls_within_the_documented_range_of_the_base() {
    for attempt in [1u32, 2] {
        let base = rate_limit_retry_base_backoff(attempt);
        let max = apply_jitter(base, 1.0);
        for _ in 0..200 {
            let got = rate_limit_retry_backoff(attempt);
            assert!(
                got >= base && got <= max,
                "{got:?} outside [{base:?}, {max:?}]"
            );
        }
    }
}

#[test]
fn effective_backoff_prefers_a_present_server_retry_after_over_the_computed_schedule() {
    let retry_after = Some(std::time::Duration::from_secs(3));
    assert_eq!(
        effective_rate_limit_backoff(1, retry_after),
        std::time::Duration::from_secs(3)
    );
}

#[test]
fn effective_backoff_falls_back_to_the_jittered_schedule_when_no_retry_after_is_given() {
    let base = rate_limit_retry_base_backoff(1);
    let max = apply_jitter(base, 1.0);
    let got = effective_rate_limit_backoff(1, None);
    assert!(
        got >= base && got <= max,
        "{got:?} outside [{base:?}, {max:?}]"
    );
}

#[test]
fn effective_backoff_caps_an_excessive_server_retry_after() {
    let retry_after = Some(std::time::Duration::from_secs(600));
    assert_eq!(
        effective_rate_limit_backoff(1, retry_after),
        MAX_RATE_LIMIT_BACKOFF
    );
}

#[test]
fn a_clean_rate_limit_with_retries_left_is_safe_to_retry() {
    assert!(safe_to_retry_rate_limit(
        &ProviderError::RateLimited(None),
        "",
        &[],
        false,
        false,
        MAX_RATE_LIMIT_RETRIES,
        1,
    ));
}

#[test]
fn a_non_rate_limit_error_is_never_retried_even_when_otherwise_clean() {
    for err in [
        ProviderError::Unauthorized,
        ProviderError::Timeout,
        ProviderError::Unavailable,
        ProviderError::BadRequest("bad".into()),
        ProviderError::Upstream(gateway_core::providers::UpstreamFault::ReportedFailure),
    ] {
        assert!(
            !safe_to_retry_rate_limit(&err, "", &[], false, false, MAX_RATE_LIMIT_RETRIES, 1),
            "{err} must not trigger a retry -- retrying would just repeat a non-transient failure"
        );
    }
}

#[test]
fn exhausted_retries_stop_retrying_even_for_a_clean_rate_limit() {
    assert!(!safe_to_retry_rate_limit(
        &ProviderError::RateLimited(None),
        "",
        &[],
        false,
        false,
        0,
        1,
    ));
}

#[test]
fn any_already_generated_content_blocks_a_retry() {
    assert!(!safe_to_retry_rate_limit(
        &ProviderError::RateLimited(None),
        "partial reply",
        &[],
        false,
        false,
        MAX_RATE_LIMIT_RETRIES,
        1,
    ));
}

#[test]
fn any_already_buffered_tool_call_blocks_a_retry() {
    assert!(!safe_to_retry_rate_limit(
        &ProviderError::RateLimited(None),
        "",
        &[a_tool_call()],
        false,
        false,
        MAX_RATE_LIMIT_RETRIES,
        1,
    ));
}

#[test]
fn content_already_delivered_to_the_client_blocks_a_retry_even_if_buffers_are_somehow_empty() {
    assert!(!safe_to_retry_rate_limit(
        &ProviderError::RateLimited(None),
        "",
        &[],
        true,
        false,
        MAX_RATE_LIMIT_RETRIES,
        1,
    ));
}

#[test]
fn tool_deltas_already_delivered_to_the_client_block_a_retry_even_if_buffers_are_somehow_empty() {
    assert!(!safe_to_retry_rate_limit(
        &ProviderError::RateLimited(None),
        "",
        &[],
        false,
        true,
        MAX_RATE_LIMIT_RETRIES,
        1,
    ));
}

#[test]
fn a_request_just_under_the_large_payload_threshold_still_retries() {
    assert!(safe_to_retry_rate_limit(
        &ProviderError::RateLimited(None),
        "",
        &[],
        false,
        false,
        MAX_RATE_LIMIT_RETRIES,
        LARGE_PAYLOAD_RETRY_SKIP_MESSAGE_COUNT - 1,
    ));
}

#[test]
fn a_request_at_or_above_the_large_payload_threshold_skips_the_retry() {
    for message_count in [
        LARGE_PAYLOAD_RETRY_SKIP_MESSAGE_COUNT,
        LARGE_PAYLOAD_RETRY_SKIP_MESSAGE_COUNT + 63,
    ] {
        assert!(
            !safe_to_retry_rate_limit(
                &ProviderError::RateLimited(None),
                "",
                &[],
                false,
                false,
                MAX_RATE_LIMIT_RETRIES,
                message_count,
            ),
            "a {message_count}-message payload must not be blindly retried unchanged"
        );
    }
}

#[test]
fn a_mid_stream_timeout_is_never_retried_because_the_idle_window_was_already_spent() {
    assert!(!safe_to_retry_transient_error(
        &ProviderError::Timeout,
        "",
        &[],
        false,
        false,
        MAX_TRANSIENT_RETRIES,
    ));
}

#[tokio::test]
async fn a_retry_notice_reaches_native_clients_only() {
    let (tx, mut rx) = mpsc::channel(4);
    emit_retry_notice(Some(&tx), WireMode::Native, ProviderRetryStage::Waiting).await;
    emit_retry_notice(Some(&tx), WireMode::OpenAi, ProviderRetryStage::Waiting).await;
    emit_retry_notice(Some(&tx), WireMode::Responses, ProviderRetryStage::Waiting).await;
    drop(tx);
    let mut delivered = 0;
    while rx.recv().await.is_some() {
        delivered += 1;
    }
    assert_eq!(delivered, 1);
}

#[tokio::test(start_paused = true)]
async fn open_attempts_never_outlast_the_overall_budget() {
    struct SlowRateLimitedProvider;
    #[async_trait::async_trait]
    impl ChatProvider for SlowRateLimitedProvider {
        async fn chat_stream(
            &self,
            _creds: &Credential,
            _req: ChatRequest,
        ) -> std::result::Result<
            BoxStream<'static, std::result::Result<ChatEvent, ProviderError>>,
            ProviderError,
        > {
            tokio::time::sleep(std::time::Duration::from_secs(80)).await;
            Err(ProviderError::RateLimited(Some(
                std::time::Duration::from_secs(30),
            )))
        }
    }
    let provider: Arc<dyn ChatProvider> = Arc::new(SlowRateLimitedProvider);
    let started = tokio::time::Instant::now();
    let result = super::stream_open::open_chat_stream_with_retry(super::stream_open::StreamOpen {
        provider: &provider,
        cred: &Credential::new(secrecy::SecretString::from("test-key".to_string())),
        chat_req: &ChatRequest::default(),
        request_id: Uuid::now_v7(),
        provider_id: "fireworks-ai",
        model_id: "glm",
        incoming_trace: None,
        retries_allowed: true,
    })
    .await;
    assert!(matches!(result, Err(ProviderError::Timeout)));
    assert_eq!(
        started.elapsed(),
        crate::providers::stream_deadline::OPEN_ATTEMPTS_BUDGET
    );
}

#[test]
fn a_provider_timeout_frame_carries_the_stable_code_and_fixed_message() {
    let payload = provider_failure_payload(&ProviderError::Timeout);
    assert_eq!(payload.code.as_str(), crate::error::PROVIDER_TIMEOUT_CODE);
    assert_eq!(payload.message, crate::error::PROVIDER_TIMEOUT_MESSAGE);
    let generic = provider_failure_payload(&ProviderError::Upstream(
        gateway_core::providers::UpstreamFault::ReportedFailure,
    ));
    assert_eq!(generic, TurnFailed::of(TurnFailureCode::UpstreamFailed));
}

#[tokio::test(start_paused = true)]
async fn opening_a_provider_that_never_answers_gives_up_after_one_retry() {
    struct SilentProvider;
    #[async_trait::async_trait]
    impl ChatProvider for SilentProvider {
        async fn chat_stream(
            &self,
            _creds: &Credential,
            _req: ChatRequest,
        ) -> std::result::Result<
            BoxStream<'static, std::result::Result<ChatEvent, ProviderError>>,
            ProviderError,
        > {
            futures::future::pending().await
        }
    }
    let provider: Arc<dyn ChatProvider> = Arc::new(SilentProvider);
    let started = tokio::time::Instant::now();
    let result = super::stream_open::open_chat_stream_with_retry(super::stream_open::StreamOpen {
        provider: &provider,
        cred: &Credential::new(secrecy::SecretString::from("test-key".to_string())),
        chat_req: &ChatRequest::default(),
        request_id: Uuid::now_v7(),
        provider_id: "fireworks-ai",
        model_id: "glm",
        incoming_trace: None,
        retries_allowed: true,
    })
    .await;
    assert!(matches!(result, Err(ProviderError::Timeout)));
    let deadlines = crate::providers::stream_deadline::StreamDeadlines::configured();
    let expected =
        deadlines.first_response * (MAX_TIMEOUT_RETRIES + 1) + transient_retry_backoff(1);
    assert_eq!(started.elapsed(), expected);
}

#[test]
fn an_unavailable_error_with_retries_left_is_safe_to_retry() {
    assert!(safe_to_retry_transient_error(
        &ProviderError::Unavailable,
        "",
        &[],
        false,
        false,
        MAX_TRANSIENT_RETRIES,
    ));
}

#[test]
fn a_non_transient_error_is_never_retried_by_the_transient_path_even_when_otherwise_clean() {
    for err in [
        ProviderError::Unauthorized,
        ProviderError::RateLimited(None),
        ProviderError::BadRequest("bad".into()),
        ProviderError::Upstream(gateway_core::providers::UpstreamFault::ReportedFailure),
    ] {
        assert!(
            !safe_to_retry_transient_error(&err, "", &[], false, false, MAX_TRANSIENT_RETRIES),
            "{err} must not trigger a transient retry -- it has its own retry policy or none"
        );
    }
}

#[test]
fn exhausted_transient_retries_stop_retrying_even_for_a_clean_timeout() {
    assert!(!safe_to_retry_transient_error(
        &ProviderError::Timeout,
        "",
        &[],
        false,
        false,
        0,
    ));
}

#[test]
fn any_already_generated_content_blocks_a_transient_retry() {
    assert!(!safe_to_retry_transient_error(
        &ProviderError::Unavailable,
        "partial reply",
        &[],
        false,
        false,
        MAX_TRANSIENT_RETRIES,
    ));
}

#[test]
fn any_already_buffered_tool_call_blocks_a_transient_retry() {
    assert!(!safe_to_retry_transient_error(
        &ProviderError::Unavailable,
        "",
        &[a_tool_call()],
        false,
        false,
        MAX_TRANSIENT_RETRIES,
    ));
}

#[test]
fn content_already_delivered_to_the_client_blocks_a_transient_retry_even_if_buffers_are_somehow_empty()
 {
    assert!(!safe_to_retry_transient_error(
        &ProviderError::Unavailable,
        "",
        &[],
        true,
        false,
        MAX_TRANSIENT_RETRIES,
    ));
}

#[test]
fn tool_deltas_already_delivered_to_the_client_block_a_transient_retry_even_if_buffers_are_somehow_empty()
 {
    assert!(!safe_to_retry_transient_error(
        &ProviderError::Unavailable,
        "",
        &[],
        false,
        true,
        MAX_TRANSIENT_RETRIES,
    ));
}

#[test]
fn transient_retry_backoff_is_short_and_grows_across_attempts() {
    let first = transient_retry_backoff(1);
    let second = transient_retry_backoff(2);
    assert!(first < second, "backoff should grow between attempts");
    assert!(
        second <= std::time::Duration::from_secs(2),
        "transient backoff must stay short -- it is not the TPM-aware rate-limit schedule"
    );
}

#[test]
fn transient_retry_backoff_clamps_beyond_the_configured_schedule() {
    let last_configured = transient_retry_backoff(MAX_TRANSIENT_RETRIES);
    let beyond = transient_retry_backoff(MAX_TRANSIENT_RETRIES + 5);
    assert_eq!(beyond, last_configured);
}
