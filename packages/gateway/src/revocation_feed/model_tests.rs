use serde_json::Value;

use super::{RevokedEntry, parse_feed};

type TestResult = Result<(), Box<dyn std::error::Error>>;

const FEED: &str = include_str!(
    "../../../platform-core/test/fixtures/enrollment/user-key-revocation-feed-v2.json"
);

fn cases(kind: &str) -> Result<Vec<(String, Value)>, Box<dyn std::error::Error>> {
    let fixture: Value = serde_json::from_str(FEED)?;
    Ok(fixture[kind]
        .as_array()
        .ok_or("cases")?
        .iter()
        .map(|case| {
            (
                case["name"].as_str().unwrap_or_default().to_string(),
                case["value"].clone(),
            )
        })
        .collect())
}

#[test]
fn every_feed_case_matches_the_shared_contract() -> TestResult {
    for (kind, expected) in [("valid", true), ("invalid", false)] {
        for (name, value) in cases(kind)? {
            assert_eq!(
                parse_feed(value.to_string().as_bytes()).is_some(),
                expected,
                "{name}"
            );
        }
    }
    Ok(())
}

#[test]
fn a_feed_page_keeps_the_identifiers_the_gateway_enforces_and_drops_device_ids() -> TestResult {
    let (_, value) = cases("valid")?.into_iter().next().ok_or("first case")?;
    let page = parse_feed(value.to_string().as_bytes()).ok_or("page")?;
    assert_eq!(page.poll_interval_seconds, 30);
    assert!(page.next_cursor.is_some());
    assert!(matches!(
        &page.entries[0],
        RevokedEntry::Enrollment {
            mak_thumbprint: Some(_),
            ..
        }
    ));
    assert!(matches!(
        &page.entries[1],
        RevokedEntry::UserKey { user_key_thumbprint, .. }
            if *user_key_thumbprint == super::test_thumbprint("HlHgCcjrhbeyw80VMef51yPwhyRqjiwLdwSLRqo7hSI")
    ));
    Ok(())
}

#[test]
fn a_page_larger_than_the_contract_allows_is_refused() {
    let entry = serde_json::json!({
        "kind": "user_key",
        "enrollmentId": "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f",
        "userKeyId": "7a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d",
        "userKeyThumbprint": "HlHgCcjrhbeyw80VMef51yPwhyRqjiwLdwSLRqo7hSI",
        "revokedAt": "2027-01-15T07:05:00.000Z"
    });
    let feed = serde_json::json!({
        "v": 2,
        "revocations": vec![entry; super::MAX_FEED_PAGE + 1],
        "nextCursor": null,
        "pollIntervalSeconds": 30
    });
    assert!(parse_feed(feed.to_string().as_bytes()).is_none());
}

#[test]
fn the_echoed_request_position_is_read_strictly() {
    let base = |position: serde_json::Value| {
        serde_json::json!({
            "v": 2,
            "revocations": [],
            "nextCursor": null,
            "pollIntervalSeconds": 30,
            "position": position
        })
        .to_string()
    };
    let since = parse_feed(
        base(serde_json::json!({ "kind": "since", "value": "2027-01-15T06:00:00.000Z" }))
            .as_bytes(),
    );
    assert_eq!(
        since.and_then(|page| page.position),
        Some(super::FeedPosition::Since {
            value: "2027-01-15T06:00:00.000Z".to_string()
        })
    );
    assert!(parse_feed(base(serde_json::json!({ "kind": "start" })).as_bytes()).is_some());
    for invalid in [
        serde_json::json!({ "kind": "rewind" }),
        serde_json::json!({ "kind": "start", "value": "x" }),
        serde_json::json!(null),
    ] {
        assert!(
            parse_feed(base(invalid.clone()).as_bytes()).is_none(),
            "{invalid}"
        );
    }
}

const BOT_SCHEMAS: &str =
    include_str!("../../../platform-core/test/fixtures/enrollment/revocation-feed-v2.json");

fn bot_page(entry: &Value) -> Vec<u8> {
    serde_json::json!({
        "v": 2,
        "revocations": [entry],
        "nextCursor": null,
        "pollIntervalSeconds": 30,
    })
    .to_string()
    .into_bytes()
}

#[test]
fn bot_feed_entries_match_the_shared_contract() -> TestResult {
    let fixture: Value = serde_json::from_str(BOT_SCHEMAS)?;
    for entry in fixture["feedEntries"]["valid"].as_array().ok_or("valid")? {
        let page = parse_feed(&bot_page(entry)).ok_or("a valid bot entry must parse")?;
        assert_eq!(page.entries.len(), 1, "{entry}");
    }
    for case in fixture["feedEntries"]["invalid"]
        .as_array()
        .ok_or("invalid")?
    {
        assert!(
            parse_feed(&bot_page(&case["value"])).is_none(),
            "{}",
            case["name"]
        );
    }
    Ok(())
}

#[test]
fn bot_entries_keep_the_fields_the_gateway_enforces() -> TestResult {
    let fixture: Value = serde_json::from_str(BOT_SCHEMAS)?;
    let entries = fixture["feedEntries"]["valid"].as_array().ok_or("valid")?;
    let parsed: Vec<RevokedEntry> = entries
        .iter()
        .filter_map(|entry| parse_feed(&bot_page(entry)))
        .flat_map(|page| page.entries)
        .collect();
    assert!(matches!(parsed.first(), Some(RevokedEntry::BotHost { .. })));
    assert!(matches!(parsed.get(1), Some(RevokedEntry::BotKey { .. })));
    assert!(matches!(
        parsed.get(2),
        Some(RevokedEntry::BotEpoch { epoch: 7, .. })
    ));
    assert!(matches!(
        parsed.get(3),
        Some(RevokedEntry::UserOffboarded { .. })
    ));
    Ok(())
}

const CREDENTIAL_CONTRACT: &str =
    include_str!("../../../platform-core/test/fixtures/auth/credential-version.json");
const CREDENTIAL_FEEDS: &str = include_str!(
    "../../../platform-core/test/fixtures/enrollment/revocation-feed-v2-credential-versions.json"
);

#[test]
fn credential_entries_match_the_shared_contract() -> TestResult {
    let fixture: Value = serde_json::from_str(CREDENTIAL_CONTRACT)?;
    for entry in fixture["feedEntries"]["valid"].as_array().ok_or("valid")? {
        let page = parse_feed(&bot_page(&entry["value"]))
            .ok_or_else(|| format!("{} must parse", entry["name"]))?;
        assert_eq!(page.entries.len(), 1, "{}", entry["name"]);
    }
    for case in fixture["feedEntries"]["invalid"]
        .as_array()
        .ok_or("invalid")?
    {
        assert!(
            parse_feed(&bot_page(&case["value"])).is_none(),
            "{}",
            case["name"]
        );
    }
    Ok(())
}

#[test]
fn a_credential_entry_keeps_the_version_and_the_whole_second_epoch() -> TestResult {
    let fixture: Value = serde_json::from_str(CREDENTIAL_CONTRACT)?;
    let entries = fixture["feedEntries"]["valid"].as_array().ok_or("valid")?;
    let parsed: Vec<RevokedEntry> = entries
        .iter()
        .filter_map(|entry| parse_feed(&bot_page(&entry["value"])))
        .flat_map(|page| page.entries)
        .collect();
    assert_eq!(
        parsed.first(),
        Some(&RevokedEntry::UserCredentials {
            user_id: super::test_uuid("0f7c2b18-6a5d-4e39-9c81-4d3b5a6e7f20"),
            credential_version: 3,
            tokens_valid_after: Some(1_799_996_401),
            revoked_at: 1_799_996_400,
        })
    );
    assert!(matches!(
        parsed.get(1),
        Some(RevokedEntry::UserCredentials {
            credential_version: 1,
            tokens_valid_after: None,
            ..
        })
    ));
    Ok(())
}

#[test]
fn credential_feed_pages_match_the_shared_contract() -> TestResult {
    let fixture: Value = serde_json::from_str(CREDENTIAL_FEEDS)?;
    for case in fixture["valid"].as_array().ok_or("valid")? {
        assert!(
            parse_feed(case["value"].to_string().as_bytes()).is_some(),
            "{}",
            case["name"]
        );
    }
    for case in fixture["invalid"].as_array().ok_or("invalid")? {
        assert!(
            parse_feed(case["value"].to_string().as_bytes()).is_none(),
            "{}",
            case["name"]
        );
    }
    Ok(())
}
