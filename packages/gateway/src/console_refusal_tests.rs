use super::*;

const MINUTE: Duration = Duration::from_secs(60);

fn backoff(max: Duration) -> RefusalBackoff {
    RefusalBackoff::new(MINUTE, max, MINUTE * 5)
}

#[test]
fn only_the_first_refusal_of_a_streak_is_reported() {
    let backoff = backoff(MINUTE * 16);
    let now = Instant::now();
    assert!(backoff.refused(now).first);
    assert!(!backoff.refused(now + MINUTE).first);
    assert!(!backoff.refused(now + MINUTE * 3).first);
}

#[test]
fn a_refusal_pauses_sending_until_the_retry_time() {
    let backoff = backoff(MINUTE * 16);
    let now = Instant::now();
    assert!(!backoff.is_paused(now));
    let refusal = backoff.refused(now);
    assert!(backoff.is_paused(now + refusal.retry_after - Duration::from_secs(1)));
    assert!(!backoff.is_paused(now + refusal.retry_after));
}

#[test]
fn the_pause_doubles_up_to_the_cap() {
    let backoff = backoff(MINUTE * 4);
    let now = Instant::now();
    let delays: Vec<Duration> = (0..5).map(|_| backoff.refused(now).retry_after).collect();
    assert_eq!(
        delays,
        vec![MINUTE, MINUTE * 2, MINUTE * 4, MINUTE * 4, MINUTE * 4]
    );
}

#[test]
fn recovery_resets_the_streak_and_the_delay() {
    let backoff = backoff(MINUTE * 16);
    let now = Instant::now();
    backoff.refused(now);
    backoff.refused(now);
    assert!(backoff.recovered().is_some());
    assert!(backoff.recovered().is_none());
    assert!(!backoff.is_paused(now));
    let refusal = backoff.refused(now);
    assert!(refusal.first);
    assert_eq!(refusal.retry_after, MINUTE);
}

#[test]
fn records_skipped_while_paused_are_counted_and_reported_at_each_step_and_on_recovery() {
    let backoff = backoff(MINUTE * 16);
    let now = Instant::now();
    assert!(backoff.admit(now));
    assert_eq!(backoff.refused(now).dropped_while_paused, 0);
    for _ in 0..3 {
        assert!(!backoff.admit(now + Duration::from_secs(1)));
    }
    let after_first_pause = now + MINUTE;
    assert!(backoff.admit(after_first_pause));
    assert_eq!(backoff.refused(after_first_pause).dropped_while_paused, 3);
    assert!(!backoff.admit(after_first_pause + Duration::from_secs(1)));
    assert_eq!(
        backoff.recovered(),
        Some(Recovery {
            dropped_while_paused: 4
        })
    );
    assert!(backoff.admit(after_first_pause));
    assert_eq!(backoff.refused(after_first_pause).dropped_while_paused, 0);
}

#[test]
fn the_pause_is_capped_at_five_minutes_once_the_console_has_accepted_a_record() {
    let backoff = backoff(MINUTE * 30);
    let now = Instant::now();
    let before: Vec<Duration> = (0..6).map(|_| backoff.refused(now).retry_after).collect();
    assert_eq!(
        before,
        vec![
            MINUTE,
            MINUTE * 2,
            MINUTE * 4,
            MINUTE * 8,
            MINUTE * 16,
            MINUTE * 30
        ]
    );
    assert!(backoff.recovered().is_some());
    let after: Vec<Duration> = (0..5).map(|_| backoff.refused(now).retry_after).collect();
    assert_eq!(
        after,
        vec![MINUTE, MINUTE * 2, MINUTE * 4, MINUTE * 5, MINUTE * 5]
    );
}

#[test]
fn only_a_403_carrying_the_licence_code_is_a_licence_refusal() {
    assert!(is_licence_refusal_body(
        br#"{"error":{"code":"license_required","message":"This feature requires an Enterprise license.","status":403}}"#
    ));
    assert!(!is_licence_refusal_body(br#"{"error":"Forbidden"}"#));
    assert!(!is_licence_refusal_body(
        br#"{"error":"This feature requires an Enterprise license.","code":"license_required"}"#
    ));
    assert!(!is_licence_refusal_body(
        br#"{"error":{"code":"forbidden","message":"x","status":403}}"#
    ));
    assert!(!is_licence_refusal_body(br#"{"code":1}"#));
    assert!(!is_licence_refusal_body(b"license_required"));
    assert!(!is_licence_refusal_body(b""));
    let padded = format!(
        r#"{{"code":"license_required","pad":"{}"}}"#,
        "x".repeat(MAX_REFUSAL_BODY_BYTES)
    );
    assert!(!is_licence_refusal_body(padded.as_bytes()));
}

#[test]
fn a_reset_lifts_the_pause_and_starts_the_next_streak_from_the_first_delay() {
    let backoff = backoff(MINUTE * 16);
    let now = Instant::now();
    backoff.refused(now);
    backoff.refused(now + MINUTE);
    assert!(backoff.is_paused(now + MINUTE));
    backoff.reset();
    assert!(!backoff.is_paused(now + MINUTE));
    let next = backoff.refused(now + MINUTE);
    assert!(next.first);
    assert_eq!(next.retry_after, MINUTE);
}
