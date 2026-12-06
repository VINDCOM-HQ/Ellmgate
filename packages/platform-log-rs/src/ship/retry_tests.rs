use super::*;

#[test]
fn backoff_doubles_from_one_second_and_caps() {
    let schedule: Vec<u64> = (0..=11)
        .map(|attempt| backoff_delay(attempt).as_secs())
        .collect();
    assert_eq!(
        schedule,
        vec![0, 1, 2, 4, 8, 16, 32, 64, 128, 256, 300, 300]
    );
    assert_eq!(backoff_delay(u32::MAX), MAX_BACKOFF);
}

#[test]
fn jitter_stays_between_half_and_the_whole_delay() {
    let base = Duration::from_secs(8);
    for random in [0, 1, 1234, 3999, 4000, 4001, u64::MAX] {
        let wait = jittered(base, random);
        assert!(wait >= Duration::from_secs(4), "{wait:?}");
        assert!(wait <= base, "{wait:?}");
    }
    assert_eq!(jittered(Duration::ZERO, 7), Duration::ZERO);
    let spread: std::collections::BTreeSet<Duration> =
        (0..50).map(|random| jittered(base, random * 97)).collect();
    assert!(spread.len() > 1);
}

#[test]
fn retry_after_reads_delta_seconds() {
    let now = SystemTime::now();
    assert_eq!(parse_retry_after("5", now), Some(Duration::from_secs(5)));
    assert_eq!(parse_retry_after(" 0 ", now), Some(Duration::ZERO));
    assert_eq!(parse_retry_after("999999999", now), Some(MAX_RETRY_AFTER));
    assert_eq!(parse_retry_after("-1", now), None);
    assert_eq!(parse_retry_after("1.5", now), None);
    assert_eq!(parse_retry_after("", now), None);
}

#[test]
fn retry_after_reads_an_http_date() {
    let date = parse_http_date("Sun, 06 Nov 1994 08:49:37 GMT").expect("date");
    assert_eq!(
        date.duration_since(UNIX_EPOCH)
            .map(|elapsed| elapsed.as_secs())
            .ok(),
        Some(784_111_777)
    );
    let now = UNIX_EPOCH + Duration::from_secs(784_111_770);
    assert_eq!(
        parse_retry_after("Sun, 06 Nov 1994 08:49:37 GMT", now),
        Some(Duration::from_secs(7))
    );
    let later = UNIX_EPOCH + Duration::from_secs(784_111_800);
    assert_eq!(
        parse_retry_after("Sun, 06 Nov 1994 08:49:37 GMT", later),
        Some(Duration::ZERO)
    );
    assert_eq!(
        parse_http_date("Tue, 29 Feb 2028 00:00:00 GMT")
            .and_then(|date| date.duration_since(UNIX_EPOCH).ok())
            .map(|elapsed| elapsed.as_secs()),
        Some(1_835_395_200)
    );
}

#[test]
fn retry_after_is_capped_at_one_hour_in_both_forms() {
    assert_eq!(MAX_RETRY_AFTER, Duration::from_secs(3600));
    let now = UNIX_EPOCH + Duration::from_secs(784_111_777);
    assert_eq!(parse_retry_after("3600", now), Some(MAX_RETRY_AFTER));
    assert_eq!(parse_retry_after("3601", now), Some(MAX_RETRY_AFTER));
    assert_eq!(
        parse_retry_after("Mon, 07 Nov 1994 08:49:37 GMT", now),
        Some(MAX_RETRY_AFTER)
    );
    assert_eq!(
        parse_retry_after("Sun, 06 Nov 1994 09:19:37 GMT", now),
        Some(Duration::from_secs(1800))
    );
}

#[test]
fn malformed_http_dates_are_ignored() {
    for value in [
        "Sunday, 06-Nov-94 08:49:37 GMT",
        "Sun Nov  6 08:49:37 1994",
        "Sun, 06 Nov 1994 08:49:37 UTC",
        "Sun, 32 Nov 1994 08:49:37 GMT",
        "Sun, 06 Foo 1994 08:49:37 GMT",
        "Sun, 06 Nov 1994 24:00:00 GMT",
        "Xyz, 06 Nov 1994 08:49:37 GMT",
    ] {
        assert_eq!(parse_http_date(value), None, "{value}");
    }
}
