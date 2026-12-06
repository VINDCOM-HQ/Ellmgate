use super::*;

fn event(message: &str, fields: Vec<(&str, Value)>) -> RawEvent {
    RawEvent {
        message: Some(message.to_string()),
        fields: fields
            .into_iter()
            .map(|(key, value)| (key.to_string(), value))
            .collect(),
    }
}

#[test]
fn formats_rfc3339_timestamps() {
    assert_eq!(format_rfc3339(0, 0), "1970-01-01T00:00:00.000Z");
    assert_eq!(format_rfc3339(1_791_244_800, 5), "2026-10-06T00:00:00.005Z");
    assert_eq!(format_rfc3339(951_782_400, 999), "2000-02-29T00:00:00.999Z");
}

#[test]
fn redacts_secrets_in_message_and_string_values() {
    let record = build_record(
        "gateway",
        &Level::INFO,
        "gateway::chat",
        event(
            "leak Bearer abcdefghijklmnopqrstuvwxyz0123456789ABCD",
            vec![(
                "note",
                Value::String(concat!("AKIA", "Z3QJ7XKP4M2NVB6R").into()),
            )],
        ),
        String::from("2026-10-08T00:00:00.000Z"),
    );
    assert!(!record
        .message
        .contains("abcdefghijklmnopqrstuvwxyz0123456789"));
    let note = record
        .attributes
        .get("note")
        .and_then(Value::as_str)
        .unwrap_or("");
    assert!(!note.contains(concat!("AKIA", "Z3QJ7XKP4M2NVB6R")));
}

#[test]
fn drops_denied_keys_including_prompts_and_tokens() {
    let record = build_record(
        "engine",
        &Level::WARN,
        "engine",
        event(
            "turn",
            vec![
                ("prompt", Value::String("tell me secrets".into())),
                ("access_token", Value::String("abc".into())),
                ("Authorization", Value::String("Bearer x".into())),
                ("message_content", Value::String("hello".into())),
                ("model", Value::String("gpt".into())),
                ("status", Value::from(500)),
            ],
        ),
        String::from("t"),
    );
    let keys: Vec<&str> = record.attributes.keys().map(String::as_str).collect();
    assert_eq!(keys, vec!["model", "status", "target"]);
}

#[test]
fn lifts_correlation_ids_out_of_attributes() {
    let record = build_record(
        "gateway",
        &Level::DEBUG,
        "t",
        event(
            "m",
            vec![
                ("request_id", Value::String("r-1".into())),
                (
                    "trace_id",
                    Value::String("4bf92f3577b34da6a3ce929d0e0e4736".into()),
                ),
                ("session_id", Value::String("s-1".into())),
            ],
        ),
        String::from("t"),
    );
    assert_eq!(record.request_id.as_deref(), Some("r-1"));
    assert_eq!(
        record.trace_id.as_deref(),
        Some("4bf92f3577b34da6a3ce929d0e0e4736")
    );
    assert_eq!(record.session_id.as_deref(), Some("s-1"));
    assert!(!record.attributes.contains_key("request_id"));
    assert_eq!(record.level, "debug");
}

#[test]
fn bounds_message_attribute_count_and_value_length_in_bytes() {
    let fields: Vec<(String, Value)> = (0..50)
        .map(|index| (format!("k{index:02}"), Value::String("é".repeat(5000))))
        .collect();
    let record = build_record(
        "gateway",
        &Level::ERROR,
        "t",
        RawEvent {
            message: Some("é".repeat(10_000)),
            fields,
        },
        String::from("t"),
    );
    assert!(record.message.len() <= MAX_MESSAGE_BYTES);
    assert!(record.message.len() > MAX_MESSAGE_BYTES - 4);
    assert!(record.attributes.len() <= MAX_ATTRIBUTES);
    assert!(record
        .attributes
        .values()
        .filter_map(Value::as_str)
        .all(|value| value.len() <= MAX_ATTRIBUTE_STRING_BYTES));
    assert!(attribute_bytes(&record.attributes) <= MAX_ATTRIBUTE_BYTES);
    assert!(fits_limits(&record));
}

#[test]
fn many_small_attributes_stop_at_the_count_limit() {
    let fields: Vec<(String, Value)> = (0..50)
        .map(|index| (format!("k{index:02}"), Value::from(index)))
        .collect();
    let record = build_record(
        "gateway",
        &Level::INFO,
        "t",
        RawEvent {
            message: Some(String::from("m")),
            fields,
        },
        String::from("t"),
    );
    assert_eq!(record.attributes.len(), MAX_ATTRIBUTES);
    assert!(record.attributes.contains_key("target"));
}

#[test]
fn truncation_never_splits_a_character() {
    assert_eq!(truncate_bytes("aé", 2), "a");
    assert_eq!(truncate_bytes("aé", 3), "aé");
    assert_eq!(truncate_bytes("😀😀", 5), "😀");
    assert_eq!(truncate_bytes("", 0), "");
}

#[test]
fn long_attribute_keys_are_cut_to_the_key_budget() {
    let key = "é".repeat(100);
    let record = build_record(
        "gateway",
        &Level::INFO,
        "t",
        RawEvent {
            message: Some(String::from("m")),
            fields: vec![(key, Value::Bool(true))],
        },
        String::from("t"),
    );
    assert!(record
        .attributes
        .keys()
        .all(|key| !key.is_empty() && key.len() <= MAX_ATTRIBUTE_KEY_BYTES));
    assert!(fits_limits(&record));
}

#[test]
fn oversized_correlation_ids_and_service_names_are_bounded() {
    let record = build_record(
        &"s".repeat(300),
        &Level::INFO,
        "t",
        event(
            "m",
            vec![
                ("request_id", Value::String("é".repeat(200))),
                ("trace_id", Value::String("é".repeat(200))),
                ("session_id", Value::String("é".repeat(200))),
            ],
        ),
        String::from("t"),
    );
    assert!(record.service.len() <= MAX_SERVICE_BYTES);
    assert!(record
        .request_id
        .as_deref()
        .is_some_and(|id| id.len() <= MAX_REQUEST_ID_BYTES));
    assert!(record
        .trace_id
        .as_deref()
        .is_some_and(|id| id.len() <= MAX_TRACE_ID_BYTES));
    assert!(record
        .session_id
        .as_deref()
        .is_some_and(|id| id.len() <= MAX_SESSION_ID_BYTES));
    assert!(fits_limits(&record));
}

#[test]
fn a_worst_case_record_fits_well_inside_one_batch() {
    let fields: Vec<(String, Value)> = (0..40)
        .map(|index| {
            (
                "k".repeat(120) + &index.to_string(),
                Value::String("\u{1}".repeat(3000)),
            )
        })
        .collect();
    let record = build_record(
        &"s".repeat(128),
        &Level::ERROR,
        &"t".repeat(4000),
        RawEvent {
            message: Some("\"".repeat(20_000)),
            fields,
        },
        now_rfc3339(),
    );
    assert!(fits_limits(&record));
    assert!(record_bytes(&record) * 4 < MAX_BATCH_BYTES);
}

fn fixture() -> Value {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../platform-core/test/fixtures/observability/log-ingest.json");
    let raw = std::fs::read_to_string(path).expect("shared log ingest fixture");
    serde_json::from_str(&raw).expect("fixture json")
}

#[test]
fn the_limits_are_the_shared_platform_core_fixture() {
    let shared = fixture();
    let limits = &shared["limits"];
    let expected = [
        ("maxEntries", MAX_ENTRIES),
        ("maxBatchBytes", MAX_BATCH_BYTES),
        ("maxTimestampBytes", MAX_TIMESTAMP_BYTES),
        ("maxMessageBytes", MAX_MESSAGE_BYTES),
        ("maxServiceBytes", MAX_SERVICE_BYTES),
        ("maxRequestIdBytes", MAX_REQUEST_ID_BYTES),
        ("maxTraceIdBytes", MAX_TRACE_ID_BYTES),
        ("maxSessionIdBytes", MAX_SESSION_ID_BYTES),
        ("maxAttributes", MAX_ATTRIBUTES),
        ("maxAttributeKeyBytes", MAX_ATTRIBUTE_KEY_BYTES),
        ("maxAttributeStringBytes", MAX_ATTRIBUTE_STRING_BYTES),
        ("maxAttributeBytes", MAX_ATTRIBUTE_BYTES),
    ];
    assert_eq!(
        limits.as_object().map(serde_json::Map::len),
        Some(expected.len())
    );
    for (name, value) in expected {
        assert_eq!(limits[name].as_u64(), Some(value as u64), "{name}");
    }
}

#[test]
fn records_serialise_only_fields_the_schema_knows() {
    let shared = fixture();
    let allowed: Vec<&str> = shared["entryFields"]
        .as_array()
        .expect("fields")
        .iter()
        .filter_map(Value::as_str)
        .collect();
    let levels: Vec<&str> = shared["levels"]
        .as_array()
        .expect("levels")
        .iter()
        .filter_map(Value::as_str)
        .collect();
    let record = build_record(
        "ellmgate-engine",
        &Level::TRACE,
        "t",
        event(
            "m",
            vec![
                ("request_id", Value::String("r".into())),
                ("trace_id", Value::String("t".into())),
                ("session_id", Value::String("s".into())),
                ("status", Value::from(1)),
            ],
        ),
        now_rfc3339(),
    );
    let json = serde_json::to_value(&record).expect("json");
    let keys: Vec<&String> = json.as_object().expect("object").keys().collect();
    assert_eq!(keys.len(), allowed.len());
    assert!(keys.iter().all(|key| allowed.contains(&key.as_str())));
    for level in [
        Level::ERROR,
        Level::WARN,
        Level::INFO,
        Level::DEBUG,
        Level::TRACE,
    ] {
        assert!(levels.contains(&level_name(&level)));
    }
}

#[test]
fn the_shipping_services_match_the_service_pattern() {
    let pattern = fixture()["servicePattern"]
        .as_str()
        .map(str::to_string)
        .expect("pattern");
    let pattern = regex::Regex::new(&pattern).expect("regex");
    for service in ["gateway", "ellmgate-engine"] {
        assert!(pattern.is_match(service));
    }
}

#[test]
fn non_finite_numbers_are_dropped() {
    let record = build_record(
        "gateway",
        &Level::INFO,
        "t",
        event("m", vec![("ratio", Value::from(f64::NAN))]),
        String::from("t"),
    );
    assert!(!record.attributes.contains_key("ratio"));
}

#[test]
fn empty_message_falls_back_to_target() {
    let record = build_record(
        "gateway",
        &Level::INFO,
        "gateway::target",
        RawEvent::default(),
        String::from("t"),
    );
    assert_eq!(record.message, "gateway::target");
}

#[test]
fn attribute_keys_are_shipped_in_house_camel_case() {
    let record = build_record(
        "gateway",
        &Level::INFO,
        "t",
        event(
            "m",
            vec![
                ("model_id", Value::String("gpt".into())),
                ("http.status", Value::from(200)),
                ("retry-count", Value::from(2)),
                ("Status", Value::from(1)),
                ("9lives", Value::from(9)),
                ("naïve", Value::from(1)),
            ],
        ),
        now_rfc3339(),
    );
    let keys: Vec<&str> = record.attributes.keys().map(String::as_str).collect();
    assert_eq!(
        keys,
        vec!["httpStatus", "modelId", "retryCount", "status", "target"]
    );
    let json = serde_json::to_value(&record).expect("json");
    assert!(json.get("occurredAt").is_some_and(Value::is_string));
    assert!(json.get("timestamp").is_none());
    let pattern = fixture()["attributeKeyPattern"]
        .as_str()
        .map(str::to_string)
        .expect("pattern");
    let pattern = regex::Regex::new(&pattern).expect("regex");
    assert!(record.attributes.keys().all(|key| pattern.is_match(key)));
}
