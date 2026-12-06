use ellmgate_product_version::{
    API_REVISION, API_VERSION, CLIENT_API, PROVISIONING_FORMAT, ParseError, channel, compare,
    current, parse, release_line,
};
use std::cmp::Ordering;

#[test]
fn constants_come_from_the_release_file() {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../release/version.json");
    let text = std::fs::read_to_string(path).expect("release/version.json");
    let file: serde_json::Value =
        serde_json::from_str(&text).expect("release/version.json is JSON");
    assert_eq!(release_line(), file["product"].as_str().expect("product"));
    assert_eq!(channel(), file["channel"].as_str().expect("channel"));
    assert_eq!(
        u64::from(API_VERSION),
        file["api"]["version"].as_u64().expect("api")
    );
    assert_eq!(
        u64::from(API_REVISION),
        file["api"]["revision"].as_u64().expect("rev")
    );
    assert_eq!(
        u64::from(CLIENT_API.min),
        file["clientApi"]["min"].as_u64().expect("min")
    );
    assert_eq!(
        u64::from(CLIENT_API.max),
        file["clientApi"]["max"].as_u64().expect("max")
    );
    assert_eq!(
        u64::from(PROVISIONING_FORMAT),
        file["provisioningFormat"].as_u64().expect("format")
    );
}

#[test]
fn an_unstamped_build_reports_the_release_line_as_a_local_build() {
    let stamped = option_env!("ELLMGATE_VERSION").filter(|value| !value.trim().is_empty());
    match stamped {
        Some(value) => assert_eq!(current(), value.trim()),
        None => assert_eq!(current(), format!("{}+local", release_line())),
    }
    assert!(parse(current()).is_ok());
}

#[test]
fn the_client_api_range_contains_the_engine_api() {
    assert!(CLIENT_API.contains(API_VERSION));
    assert!(!CLIENT_API.contains(CLIENT_API.max + 1));
}

#[test]
fn parses_release_pre_release_and_build_versions() {
    for text in [
        "0.1.0",
        "1.0.0",
        "0.1.0-dev.202611150930",
        "1.0.0-beta.2",
        "0.1.0+local",
    ] {
        assert_eq!(parse(text).expect(text).as_str(), text);
    }
    let version = parse("1.2.3-beta.4+sha.5").expect("full");
    assert_eq!(version.core(), (1, 2, 3));
    assert!(version.is_pre_release());
    assert!(version.has_build_metadata());
    assert!(!parse("1.2.3").expect("plain").is_pre_release());
}

#[test]
fn rejects_versions_outside_semver() {
    assert_eq!(parse("").map(|_| ()), Err(ParseError::Empty));
    assert_eq!(parse(&"1".repeat(65)).map(|_| ()), Err(ParseError::TooLong));
    for text in [
        "1",
        "1.2",
        "v1.2.3",
        "01.2.3",
        "1.2.3-",
        "1.2.3-01",
        "1.2.3+",
        "1.2.3-a..b",
        "1.2.3.4",
        "1.2.3-\u{e9}",
        "1.2.3\"",
        "local",
        " 1.2.3",
    ] {
        assert!(
            matches!(parse(text), Err(ParseError::Malformed(_))),
            "{text}"
        );
    }
}

#[test]
fn compares_by_semver_precedence() {
    let ordered = [
        "0.1.0-alpha",
        "0.1.0-alpha.1",
        "0.1.0-alpha.beta",
        "0.1.0-beta",
        "0.1.0-beta.2",
        "0.1.0-beta.11",
        "0.1.0-dev.202611150930",
        "0.1.0",
        "0.1.1",
        "0.2.0",
        "1.0.0",
    ];
    for pair in ordered.windows(2) {
        assert_eq!(compare(pair[0], pair[1]), Ok(Ordering::Less), "{pair:?}");
        assert_eq!(compare(pair[1], pair[0]), Ok(Ordering::Greater), "{pair:?}");
    }
    assert_eq!(compare("0.1.0+local", "0.1.0"), Ok(Ordering::Equal));
    assert!(compare("0.1.0", "nope").is_err());
}
