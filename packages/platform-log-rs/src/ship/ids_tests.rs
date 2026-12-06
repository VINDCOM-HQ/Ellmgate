use super::*;

#[test]
fn ids_are_version_seven_uuids_with_the_rfc_variant() {
    let id = uuid_v7().expect("random bytes");
    let parts: Vec<&str> = id.split('-').collect();
    assert_eq!(
        parts.iter().map(|part| part.len()).collect::<Vec<_>>(),
        vec![8, 4, 4, 4, 12]
    );
    assert!(parts[2].starts_with('7'));
    assert!(matches!(
        parts[3].chars().next(),
        Some('8' | '9' | 'a' | 'b')
    ));
    assert!(id
        .chars()
        .all(|character| character == '-' || character.is_ascii_hexdigit()));
}

#[test]
fn ids_do_not_repeat_and_sort_by_time() {
    let ids: Vec<String> = (0..2000)
        .map(|_| uuid_v7().expect("random bytes"))
        .collect();
    let unique: std::collections::BTreeSet<&String> = ids.iter().collect();
    assert_eq!(unique.len(), ids.len());
    let first = &ids[0][..13];
    let last = &ids[ids.len() - 1][..13];
    assert!(first <= last);
}

#[test]
fn ids_match_the_shared_idempotency_key_pattern() {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../platform-core/test/fixtures/observability/log-ingest.json");
    let raw = std::fs::read_to_string(path).expect("fixture");
    let fixture: serde_json::Value = serde_json::from_str(&raw).expect("json");
    let pattern = fixture["idempotencyKeyPattern"].as_str().expect("pattern");
    let pattern = regex::Regex::new(pattern).expect("regex");
    assert!(pattern.is_match(&uuid_v7().expect("random bytes")));
}

#[test]
fn ids_come_from_the_shared_generator() {
    let id = uuid_v7().expect("random bytes");
    assert!(ellmgate_engine_api::request_id::is_uuid_v7(&id), "{id}");
}

#[test]
fn random_values_differ() {
    let first = random_u64().expect("random bytes");
    let second = random_u64().expect("random bytes");
    assert_ne!(first, second);
}
