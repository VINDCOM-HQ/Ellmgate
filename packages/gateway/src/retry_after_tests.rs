use std::time::{Duration, SystemTime, UNIX_EPOCH};

use reqwest::header::{HeaderMap, HeaderValue, RETRY_AFTER};

use super::{MAX_RETRY_AFTER, from_headers};

fn at(seconds: u64) -> SystemTime {
    UNIX_EPOCH + Duration::from_secs(seconds)
}

fn headers(value: &str) -> HeaderMap {
    let mut headers = HeaderMap::new();
    headers.insert(
        RETRY_AFTER,
        HeaderValue::from_str(value).expect("header value"),
    );
    headers
}

const NOW: u64 = 1_794_879_000;

#[test]
fn delta_seconds_are_waited_exactly() {
    assert_eq!(
        from_headers(&headers("30"), at(NOW)),
        Some(Duration::from_secs(30))
    );
    assert_eq!(from_headers(&headers("0"), at(NOW)), Some(Duration::ZERO));
}

#[test]
fn an_http_date_is_waited_until_and_a_past_date_means_now() {
    assert_eq!(
        from_headers(&headers("Tue, 17 Nov 2026 01:31:00 GMT"), at(NOW)),
        Some(Duration::from_secs(60))
    );
    assert_eq!(
        from_headers(&headers("Mon, 16 Nov 2026 01:30:00 GMT"), at(NOW)),
        Some(Duration::ZERO)
    );
}

#[test]
fn the_wait_is_capped_at_one_hour() {
    assert_eq!(MAX_RETRY_AFTER, Duration::from_secs(3600));
    assert_eq!(
        from_headers(&headers("86400"), at(NOW)),
        Some(MAX_RETRY_AFTER)
    );
    assert_eq!(
        from_headers(&headers("Wed, 18 Nov 2026 01:30:00 GMT"), at(NOW)),
        Some(MAX_RETRY_AFTER)
    );
}

#[test]
fn a_missing_or_unreadable_value_is_ignored() {
    assert_eq!(from_headers(&HeaderMap::new(), at(NOW)), None);
    assert_eq!(from_headers(&headers("soon"), at(NOW)), None);
    assert_eq!(from_headers(&headers("-5"), at(NOW)), None);
}
