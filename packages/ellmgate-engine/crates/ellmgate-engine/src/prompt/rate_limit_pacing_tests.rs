use super::*;

fn snapshot(remaining: u64, reset_ms: u64) -> RateLimitSnapshot {
    RateLimitSnapshot {
        remaining_tokens: Some(remaining),
        limit_tokens: Some(200_000),
        reset_tokens_ms: Some(reset_ms),
    }
}

#[tokio::test(start_paused = true)]
async fn no_rate_limit_data_does_not_pace() {
    let start = tokio::time::Instant::now();
    pace_for_rate_limit("/tmp/pace-test-dir", "ses_1", 3, &None, 50_000).await;
    assert_eq!(tokio::time::Instant::now(), start);
}

#[tokio::test(start_paused = true)]
async fn comfortable_remaining_budget_does_not_pace() {
    let start = tokio::time::Instant::now();
    let last = Some(snapshot(200_000, 5_000));
    pace_for_rate_limit("/tmp/pace-test-dir", "ses_1", 3, &last, 50_000).await;
    assert_eq!(tokio::time::Instant::now(), start);
}

#[tokio::test(start_paused = true)]
async fn low_remaining_budget_paces_for_the_reset_duration() {
    let start = tokio::time::Instant::now();
    let last = Some(snapshot(2_472, 5_000));
    pace_for_rate_limit("/tmp/pace-test-dir", "ses_1", 8, &last, 55_376).await;
    assert!(tokio::time::Instant::now() >= start + std::time::Duration::from_millis(5_000));
}

#[tokio::test(start_paused = true)]
async fn publishes_a_visible_status_before_pacing_so_a_wait_never_looks_like_a_stall() {
    let mut rx = crate::event_hub::subscribe();
    let before = clock::now_ms();
    let last = Some(snapshot(2_472, 5_000));
    pace_for_rate_limit(
        "/tmp/pace-test-dir-status-publish",
        "ses_pacing_status_publish_test",
        8,
        &last,
        55_376,
    )
    .await;
    let mut found = None;
    while let Ok(event) = rx.try_recv() {
        if event.payload["properties"]["sessionId"] == json!("ses_pacing_status_publish_test") {
            found = Some(event);
            break;
        }
    }
    let event =
        found.expect("pacing should publish a session.activity.changed event for this session");
    assert_eq!(event.directory, "/tmp/pace-test-dir-status-publish");
    assert_eq!(event.payload["type"], json!("session.activity.changed"));
    assert_eq!(
        event.payload["properties"]["status"]["type"],
        json!("retry")
    );
    assert_eq!(event.payload["properties"]["status"]["attempt"], json!(8));
    let next = event.payload["properties"]["status"]["next"]
        .as_u64()
        .expect("next should be a timestamp");
    assert!(next >= before + 5_000);
}

#[tokio::test(start_paused = true)]
async fn waits_close_to_the_real_reset_time_not_a_short_fixed_cap() {
    let start = tokio::time::Instant::now();
    let last = Some(snapshot(11_677, 56_496));
    pace_for_rate_limit("/tmp/pace-test-dir", "ses_1", 5, &last, 64_977).await;
    let elapsed = tokio::time::Instant::now() - start;
    assert!(elapsed >= std::time::Duration::from_millis(56_496));
}

#[tokio::test(start_paused = true)]
async fn wait_is_capped_at_the_tpm_rolling_window_length() {
    let start = tokio::time::Instant::now();
    let last = Some(snapshot(2_472, 120_000));
    pace_for_rate_limit("/tmp/pace-test-dir", "ses_1", 8, &last, 55_376).await;
    let elapsed = tokio::time::Instant::now() - start;
    assert!(elapsed >= std::time::Duration::from_millis(65_000));
    assert!(elapsed < std::time::Duration::from_millis(66_000));
}

#[tokio::test(start_paused = true)]
async fn missing_fields_in_the_snapshot_does_not_pace() {
    let start = tokio::time::Instant::now();
    let last = Some(RateLimitSnapshot {
        remaining_tokens: None,
        limit_tokens: Some(200_000),
        reset_tokens_ms: None,
    });
    pace_for_rate_limit("/tmp/pace-test-dir", "ses_1", 3, &last, 50_000).await;
    assert_eq!(tokio::time::Instant::now(), start);
}
