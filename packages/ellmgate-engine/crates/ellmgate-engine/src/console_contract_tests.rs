use super::{HEADER, RELEASE_CONTRACT, accepts, advertised, parse, record, record_reply};

const SHARED_CONTRACT: &str =
    include_str!("../../../../platform-core/src/device-api/console-contract.ts");

#[test]
fn the_release_contract_matches_the_console_contract() {
    let declared = SHARED_CONTRACT.lines().find_map(|line| {
        line.trim()
            .strip_prefix("export const CURRENT = ")
            .and_then(|rest| rest.split_whitespace().next())
            .and_then(|number| number.parse::<u32>().ok())
    });
    assert_eq!(declared, Some(RELEASE_CONTRACT));
    assert!(SHARED_CONTRACT.contains(&format!("\"{HEADER}\"")));
}

#[test]
fn only_a_whole_number_in_range_is_read_as_a_contract() {
    assert_eq!(parse(Some("1")), Some(1));
    assert_eq!(parse(Some(" 7 ")), Some(7));
    assert_eq!(parse(Some("10000")), Some(10_000));
    for refused in ["", "0", "-1", "1.5", "abc", "10001", "99999999999"] {
        assert_eq!(parse(Some(refused)), None, "{refused}");
    }
    assert_eq!(parse(None), None);
}

#[test]
fn the_latest_value_is_kept_per_console() {
    let first = "https://console-a.contract.test";
    let second = "https://console-b.contract.test";
    assert!(record(first, Some(1)));
    assert!(!record(first, Some(1)));
    assert_eq!(advertised(first), Some(1));
    assert_eq!(advertised(second), None);
    assert!(!record(first, None));
    assert_eq!(advertised(first), None);
    assert!(record(second, Some(2)));
    assert_eq!(advertised(second), Some(2));
}

#[test]
fn a_reply_header_is_recorded_for_its_console() {
    let console = "https://console-c.contract.test";
    let mut headers = reqwest::header::HeaderMap::new();
    headers.insert(HEADER, reqwest::header::HeaderValue::from_static("1"));
    assert!(record_reply(console, &headers));
    assert_eq!(advertised(console), Some(1));
}

#[test]
fn an_absent_or_older_contract_accepts_only_what_needs_none() {
    assert!(accepts(None, 0));
    assert!(!accepts(None, 1));
    assert!(!accepts(Some(0), 1));
    assert!(accepts(Some(1), 1));
    assert!(accepts(Some(2), 1));
}
