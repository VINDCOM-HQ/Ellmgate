use super::*;

fn headers(value: &str) -> reqwest::header::HeaderMap {
    let mut map = reqwest::header::HeaderMap::new();
    map.insert(
        reqwest::header::HeaderName::from_static(DLP_REDACTIONS_HEADER),
        reqwest::header::HeaderValue::from_str(value).expect("header value"),
    );
    map
}

#[test]
fn a_positive_count_is_read() {
    assert_eq!(dlp_redactions_from(&headers("3")), Some(3));
}

#[test]
fn a_zero_or_absent_count_yields_nothing() {
    assert_eq!(dlp_redactions_from(&headers("0")), None);
    assert_eq!(
        dlp_redactions_from(&reqwest::header::HeaderMap::new()),
        None
    );
}

#[test]
fn a_malformed_count_is_ignored_rather_than_surfaced() {
    for bad in ["", "abc", "-1", "1.5", "9999999999999999999999"] {
        assert_eq!(dlp_redactions_from(&headers(bad)), None, "{bad}");
    }
}

#[test]
fn the_attachments_left_out_notice_is_read_from_its_own_header() {
    let mut map = reqwest::header::HeaderMap::new();
    map.insert(
        reqwest::header::HeaderName::from_static(ATTACHMENTS_OMITTED_HEADER),
        reqwest::header::HeaderValue::from_static("2"),
    );
    assert_eq!(attachments_omitted_from(&map), Some(2));
    assert_eq!(dlp_redactions_from(&map), None);
    assert_eq!(attachments_omitted_from(&headers("5")), None);
    for bad in ["0", "", "x"] {
        let mut map = reqwest::header::HeaderMap::new();
        map.insert(
            reqwest::header::HeaderName::from_static(ATTACHMENTS_OMITTED_HEADER),
            reqwest::header::HeaderValue::from_str(bad).expect("header value"),
        );
        assert_eq!(attachments_omitted_from(&map), None, "{bad}");
    }
}
