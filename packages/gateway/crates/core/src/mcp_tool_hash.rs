use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use thiserror::Error;

pub const MAX_CANONICAL_DEPTH: usize = 128;

#[derive(Debug, Error)]
pub enum CanonicalJsonError {
    #[error("canonical JSON cannot represent a non-finite number")]
    NonFiniteNumber,
    #[error("canonical JSON cannot represent this number as a binary64 double")]
    UnrepresentableNumber,
    #[error("canonical JSON nesting is deeper than the supported limit")]
    DepthExceeded,
}

fn render_decimal(digits: &str, significant: i32, position: i32) -> String {
    if significant <= position && position <= 21 {
        let padding = usize::try_from(position - significant).unwrap_or(0);
        return format!("{digits}{}", "0".repeat(padding));
    }
    if 0 < position && position <= 21 {
        let split = usize::try_from(position).unwrap_or(0).min(digits.len());
        return format!("{}.{}", &digits[..split], &digits[split..]);
    }
    if -6 < position && position <= 0 {
        let padding = usize::try_from(-position).unwrap_or(0);
        return format!("0.{}{digits}", "0".repeat(padding));
    }
    let exponent = position - 1;
    let sign = if exponent >= 0 { '+' } else { '-' };
    let magnitude = exponent.abs();
    if significant == 1 {
        return format!("{digits}e{sign}{magnitude}");
    }
    let split = 1.min(digits.len());
    format!(
        "{}.{}e{sign}{magnitude}",
        &digits[..split],
        &digits[split..]
    )
}

const MAX_SIGNIFICANT_DIGITS: usize = 17;

fn shortest_round_trip_exponential(magnitude: f64) -> String {
    for precision in 0..MAX_SIGNIFICANT_DIGITS {
        let candidate = format!("{magnitude:.precision$e}");
        if candidate
            .parse::<f64>()
            .is_ok_and(|parsed| parsed == magnitude)
        {
            return candidate;
        }
    }
    format!("{magnitude:.*e}", MAX_SIGNIFICANT_DIGITS)
}

fn format_json_number(value: f64) -> Result<String, CanonicalJsonError> {
    if !value.is_finite() {
        return Err(CanonicalJsonError::NonFiniteNumber);
    }
    if value == 0.0 {
        return Ok("0".to_string());
    }
    let negative = value < 0.0;
    let exponential = shortest_round_trip_exponential(value.abs());
    let (mantissa, exponent_text) = exponential
        .split_once('e')
        .ok_or(CanonicalJsonError::UnrepresentableNumber)?;
    let exponent: i32 = exponent_text
        .parse()
        .map_err(|_| CanonicalJsonError::UnrepresentableNumber)?;
    let digits: String = mantissa
        .chars()
        .filter(|character| *character != '.')
        .collect();
    let significant =
        i32::try_from(digits.len()).map_err(|_| CanonicalJsonError::UnrepresentableNumber)?;
    let body = render_decimal(&digits, significant, exponent + 1);
    Ok(if negative { format!("-{body}") } else { body })
}

fn encode_json_string(value: &str, out: &mut String) {
    out.push('"');
    for character in value.chars() {
        match character {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{8}' => out.push_str("\\b"),
            '\u{9}' => out.push_str("\\t"),
            '\u{a}' => out.push_str("\\n"),
            '\u{c}' => out.push_str("\\f"),
            '\u{d}' => out.push_str("\\r"),
            control if (control as u32) < 0x20 => {
                out.push_str(&format!("\\u{:04x}", control as u32));
            }
            plain => out.push(plain),
        }
    }
    out.push('"');
}

fn write_value(value: &Value, out: &mut String, depth: usize) -> Result<(), CanonicalJsonError> {
    if depth > MAX_CANONICAL_DEPTH {
        return Err(CanonicalJsonError::DepthExceeded);
    }
    match value {
        Value::Null => out.push_str("null"),
        Value::Bool(true) => out.push_str("true"),
        Value::Bool(false) => out.push_str("false"),
        Value::Number(number) => {
            let as_double = number
                .as_f64()
                .ok_or(CanonicalJsonError::UnrepresentableNumber)?;
            out.push_str(&format_json_number(as_double)?);
        }
        Value::String(text) => encode_json_string(text, out),
        Value::Array(items) => {
            out.push('[');
            for (index, item) in items.iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                write_value(item, out, depth + 1)?;
            }
            out.push(']');
        }
        Value::Object(members) => {
            let mut sorted: Vec<(&String, &Value)> = members.iter().collect();
            sorted.sort_unstable_by(|left, right| left.0.as_bytes().cmp(right.0.as_bytes()));
            out.push('{');
            for (index, (key, member)) in sorted.iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                encode_json_string(key, out);
                out.push(':');
                write_value(member, out, depth + 1)?;
            }
            out.push('}');
        }
    }
    Ok(())
}

pub fn canonical_json_text(value: &Value) -> Result<String, CanonicalJsonError> {
    let mut out = String::new();
    write_value(value, &mut out, 0)?;
    Ok(out)
}

pub fn canonical_json_bytes(value: &Value) -> Result<Vec<u8>, CanonicalJsonError> {
    Ok(canonical_json_text(value)?.into_bytes())
}

fn to_hex(bytes: &[u8]) -> String {
    let mut hex = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        hex.push(char::from_digit(u32::from(byte >> 4), 16).unwrap_or('0'));
        hex.push(char::from_digit(u32::from(byte & 0x0f), 16).unwrap_or('0'));
    }
    hex
}

pub fn canonical_json_digest(value: &Value) -> Result<String, CanonicalJsonError> {
    let mut hasher = Sha256::new();
    hasher.update(canonical_json_bytes(value)?);
    Ok(to_hex(&hasher.finalize()))
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpToolDefinition {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub input_schema: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output_schema: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub annotations: Option<Value>,
    pub requires_user_interaction: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct McpToolHashes {
    pub definition_hash: String,
    pub description_hash: String,
}

fn supplied(value: Option<&Value>) -> Option<&Value> {
    value.filter(|inner| !inner.is_null())
}

pub const ANNOTATIONS_TITLE_KEY: &str = "title";

fn split_annotations(annotations: Option<&Value>) -> (Option<Value>, Option<String>) {
    let Some(value) = supplied(annotations) else {
        return (None, None);
    };
    let Some(object) = value.as_object() else {
        return (Some(value.clone()), None);
    };
    let Some(display_title) = object.get(ANNOTATIONS_TITLE_KEY).and_then(Value::as_str) else {
        return (Some(value.clone()), None);
    };
    let hints: Map<String, Value> = object
        .iter()
        .filter(|(key, _)| key.as_str() != ANNOTATIONS_TITLE_KEY)
        .map(|(key, member)| (key.clone(), member.clone()))
        .collect();
    (Some(Value::Object(hints)), Some(display_title.to_string()))
}

fn definition_object(tool: &McpToolDefinition) -> Value {
    let (hints, _) = split_annotations(tool.annotations.as_ref());
    let mut object = Map::new();
    object.insert("name".to_string(), Value::String(tool.name.clone()));
    if let Some(description) = tool.description.as_ref() {
        object.insert(
            "description".to_string(),
            Value::String(description.clone()),
        );
    }
    object.insert("inputSchema".to_string(), tool.input_schema.clone());
    object.insert(
        "requiresUserInteraction".to_string(),
        Value::Bool(tool.requires_user_interaction),
    );
    if let Some(schema) = supplied(tool.output_schema.as_ref()) {
        object.insert("outputSchema".to_string(), schema.clone());
    }
    if let Some(annotations) = hints {
        object.insert("annotations".to_string(), annotations);
    }
    Value::Object(object)
}

fn description_object(tool: &McpToolDefinition) -> Value {
    let (_, display_title) = split_annotations(tool.annotations.as_ref());
    let mut object = Map::new();
    if let Some(title) = tool.title.as_ref() {
        object.insert("title".to_string(), Value::String(title.clone()));
    }
    if let Some(description) = tool.description.as_ref() {
        object.insert(
            "description".to_string(),
            Value::String(description.clone()),
        );
    }
    if let Some(annotations_title) = display_title {
        object.insert(
            "annotationsTitle".to_string(),
            Value::String(annotations_title),
        );
    }
    Value::Object(object)
}

pub fn mcp_tool_definition_hash(tool: &McpToolDefinition) -> Result<String, CanonicalJsonError> {
    canonical_json_digest(&definition_object(tool))
}

pub fn mcp_tool_description_hash(tool: &McpToolDefinition) -> Result<String, CanonicalJsonError> {
    canonical_json_digest(&description_object(tool))
}

pub fn mcp_tool_hashes(tool: &McpToolDefinition) -> Result<McpToolHashes, CanonicalJsonError> {
    Ok(McpToolHashes {
        definition_hash: mcp_tool_definition_hash(tool)?,
        description_hash: mcp_tool_description_hash(tool)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;
    use serde_json::Value;
    use std::collections::BTreeSet;

    const FIXTURE: &str = include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../sdk/contract/mcp-canonical-hash.fixture.json"
    ));

    #[derive(Deserialize)]
    struct CanonicalCase {
        id: String,
        #[serde(rename = "inputJson")]
        input_json: String,
        #[serde(rename = "expectedCanonical")]
        expected_canonical: String,
        #[serde(rename = "expectedSha256")]
        expected_sha256: String,
    }

    #[derive(Deserialize)]
    struct ToolCase {
        id: String,
        #[serde(rename = "toolJson")]
        tool_json: String,
        #[serde(rename = "expectedDefinitionCanonical")]
        expected_definition_canonical: String,
        #[serde(rename = "expectedDefinitionSha256")]
        expected_definition_sha256: String,
        #[serde(rename = "expectedDescriptionCanonical")]
        expected_description_canonical: String,
        #[serde(rename = "expectedDescriptionSha256")]
        expected_description_sha256: String,
    }

    #[derive(Deserialize)]
    struct DivergenceCase {
        literal: String,
        #[serde(rename = "serdeJsonBits")]
        serde_json_bits: String,
        #[serde(rename = "correctIeee754Bits")]
        correct_ieee754_bits: String,
    }

    #[derive(Deserialize)]
    struct KnownDivergences {
        cases: Vec<DivergenceCase>,
    }

    #[derive(Deserialize)]
    struct Fixture {
        #[serde(rename = "knownDivergences")]
        known_divergences: KnownDivergences,
        version: u32,
        rules: Vec<String>,
        #[serde(rename = "canonicalJson")]
        canonical_json: Vec<CanonicalCase>,
        #[serde(rename = "toolHashes")]
        tool_hashes: Vec<ToolCase>,
    }

    fn fixture() -> Fixture {
        serde_json::from_str(FIXTURE).expect("shared fixture parses")
    }

    fn tool_case<'a>(fixture: &'a Fixture, id: &str) -> &'a ToolCase {
        fixture
            .tool_hashes
            .iter()
            .find(|case| case.id == id)
            .unwrap_or_else(|| panic!("fixture is missing tool case {id}"))
    }

    fn parse_tool(tool_json: &str) -> McpToolDefinition {
        serde_json::from_str(tool_json).expect("tool case deserialises")
    }

    #[test]
    fn shared_fixture_is_the_expected_shape() {
        let fixture = fixture();
        assert_eq!(fixture.version, 1);
        assert!(!fixture.rules.is_empty());
        assert!(fixture.canonical_json.len() >= 20);
        assert!(fixture.tool_hashes.len() >= 5);
    }

    #[test]
    fn rust_and_typescript_produce_identical_hashes_for_a_shared_fixture() {
        let fixture = fixture();
        for case in &fixture.canonical_json {
            let value: Value = serde_json::from_str(&case.input_json)
                .unwrap_or_else(|error| panic!("case {} input does not parse: {error}", case.id));
            let text = canonical_json_text(&value)
                .unwrap_or_else(|error| panic!("case {} canonicalises: {error}", case.id));
            assert_eq!(
                text, case.expected_canonical,
                "canonical form for {}",
                case.id
            );
            let digest = canonical_json_digest(&value)
                .unwrap_or_else(|error| panic!("case {} digests: {error}", case.id));
            assert_eq!(digest, case.expected_sha256, "digest for {}", case.id);
        }
    }

    #[test]
    fn shared_fixture_tool_hashes_match() {
        let fixture = fixture();
        for case in &fixture.tool_hashes {
            let tool = parse_tool(&case.tool_json);
            let hashes = mcp_tool_hashes(&tool)
                .unwrap_or_else(|error| panic!("case {} hashes: {error}", case.id));
            assert_eq!(
                canonical_json_text(&definition_object(&tool)).expect("definition canonical"),
                case.expected_definition_canonical,
                "definition canonical form for {}",
                case.id
            );
            assert_eq!(
                canonical_json_text(&description_object(&tool)).expect("description canonical"),
                case.expected_description_canonical,
                "description canonical form for {}",
                case.id
            );
            assert_eq!(
                hashes.definition_hash, case.expected_definition_sha256,
                "definition hash for {}",
                case.id
            );
            assert_eq!(
                hashes.description_hash, case.expected_description_sha256,
                "description hash for {}",
                case.id
            );
        }
    }

    fn digest(text: &str) -> String {
        canonical_json_digest(&serde_json::from_str::<Value>(text).expect("parses"))
            .expect("digests")
    }

    #[test]
    fn object_keys_sort_on_utf8_bytes_not_utf16_code_units() {
        let value: Value =
            serde_json::from_str("{\"\\ud83d\\ude00\":2,\"\\ufffd\":1}").expect("parses");
        assert_eq!(
            canonical_json_text(&value).expect("canonicalises"),
            "{\"\u{fffd}\":1,\"\u{1f600}\":2}"
        );
    }

    #[test]
    fn object_keys_are_sorted_explicitly_and_not_left_to_map_iteration_order() {
        let value: Value =
            serde_json::from_str("{\"c\":3,\"a\":1,\"b\":2,\"10\":0,\"9\":0,\"2\":0}")
                .expect("parses");
        assert_eq!(
            canonical_json_text(&value).expect("canonicalises"),
            "{\"10\":0,\"2\":0,\"9\":0,\"a\":1,\"b\":2,\"c\":3}"
        );
    }

    #[test]
    fn no_unicode_normalisation_is_applied() {
        assert_ne!(digest("{\"caf\\u00e9\":1}"), digest("{\"cafe\\u0301\":1}"));
        let both: Value =
            serde_json::from_str("{\"caf\\u00e9\":1,\"cafe\\u0301\":2}").expect("parses");
        assert_eq!(
            canonical_json_text(&both).expect("canonicalises"),
            "{\"cafe\u{301}\":2,\"caf\u{e9}\":1}"
        );
    }

    #[test]
    fn empty_object_empty_array_and_null_stay_distinct() {
        let digests: BTreeSet<String> = ["{}", "[]", "null", "{\"a\":null}"]
            .iter()
            .map(|t| digest(t))
            .collect();
        assert_eq!(digests.len(), 4);
    }

    #[test]
    fn numbers_render_as_ecmascript_doubles() {
        assert_eq!(
            canonical_json_text(
                &serde_json::from_str::<Value>("[1,1.0,1e0,1.000]").expect("parses")
            )
            .expect("canonicalises"),
            "[1,1,1,1]"
        );
        assert_eq!(
            canonical_json_text(&serde_json::from_str::<Value>("[-0,0,-0.0]").expect("parses"))
                .expect("canonicalises"),
            "[0,0,0]"
        );
        assert_eq!(
            canonical_json_text(
                &serde_json::from_str::<Value>("[1e21,1e20,1e-7,1e-6,5e-324]").expect("parses")
            )
            .expect("canonicalises"),
            "[1e+21,100000000000000000000,1e-7,0.000001,5e-324]"
        );
    }

    #[test]
    fn integers_past_double_precision_collapse_the_same_way_javascript_collapses_them() {
        let value: Value =
            serde_json::from_str("[9007199254740992,9007199254740993]").expect("parses");
        assert_eq!(
            canonical_json_text(&value).expect("canonicalises"),
            "[9007199254740992,9007199254740992]"
        );
    }

    #[test]
    fn arrays_preserve_order() {
        assert_eq!(
            canonical_json_text(&serde_json::from_str::<Value>("[3,1,2]").expect("parses"))
                .expect("canonicalises"),
            "[3,1,2]"
        );
    }

    #[test]
    fn strings_escape_only_the_json_control_set() {
        let value = Value::String("a\"b\\c/d\u{8}\t\n\u{c}\r\u{0}\u{1f}\u{7f}\u{2028}".to_string());
        assert_eq!(
            canonical_json_text(&value).expect("canonicalises"),
            "\"a\\\"b\\\\c/d\\b\\t\\n\\f\\r\\u0000\\u001f\u{7f}\u{2028}\""
        );
    }

    #[test]
    fn shortest_representation_uses_the_ecmascript_tie_break_not_the_rust_builtin() {
        for (value, expected) in [
            (731580090170813.2f64, "731580090170813.2"),
            (733908143596215.2f64, "733908143596215.2"),
            (821809951810803.2f64, "821809951810803.2"),
        ] {
            assert_eq!(format_json_number(value).expect("formats"), expected);
            assert_ne!(
                format!("{value}"),
                expected,
                "Rust's built-in float Display now agrees; the tie-break workaround may be reviewable"
            );
        }
    }

    #[test]
    fn non_finite_numbers_are_rejected_by_the_formatter() {
        assert!(format_json_number(f64::NAN).is_err());
        assert!(format_json_number(f64::INFINITY).is_err());
        assert!(format_json_number(f64::NEG_INFINITY).is_err());
    }

    #[test]
    fn non_finite_numbers_cannot_be_represented_in_a_serde_json_value_at_all() {
        assert!(serde_json::Number::from_f64(f64::NAN).is_none());
        assert!(serde_json::Number::from_f64(f64::INFINITY).is_none());
        assert_eq!(Value::from(f64::NAN), Value::Null);
    }

    #[test]
    fn a_number_literal_that_overflows_a_double_never_yields_a_digest() {
        let parsed = serde_json::from_str::<Value>("1e400");
        let rejected = match parsed {
            Err(_) => true,
            Ok(value) => canonical_json_text(&value).is_err(),
        };
        assert!(rejected);
    }

    #[test]
    fn nesting_a_real_schema_reaches_is_accepted_and_deeper_nesting_is_rejected() {
        assert_eq!(MAX_CANONICAL_DEPTH, 128);
        let nest = |levels: usize| -> Value {
            let mut value = Value::from(1);
            for _ in 0..levels {
                value = Value::Array(vec![value]);
            }
            value
        };
        assert!(canonical_json_text(&nest(120)).is_ok());
        assert!(canonical_json_text(&nest(200)).is_err());
    }

    #[test]
    fn lone_surrogates_are_rejected_at_parse_time() {
        assert!(serde_json::from_str::<Value>("\"\\ud800\"").is_err());
        assert!(serde_json::from_str::<Value>("{\"\\udc00\":1}").is_err());
    }

    #[test]
    fn definition_hash_is_stable_across_key_order_and_whitespace() {
        let ordered = parse_tool(
            "{\"name\":\"t\",\"inputSchema\":{\"a\":1,\"b\":{\"c\":2,\"d\":3}},\"requiresUserInteraction\":false}",
        );
        let shuffled = parse_tool(
            "{ \"requiresUserInteraction\" : false ,\n \"inputSchema\" : { \"b\" : { \"d\" : 3 , \"c\" : 2 } , \"a\" : 1 } ,\t\"name\" : \"t\" }",
        );
        assert_eq!(
            mcp_tool_definition_hash(&ordered).expect("hashes"),
            mcp_tool_definition_hash(&shuffled).expect("hashes")
        );
    }

    #[test]
    fn definition_hash_includes_the_description_so_a_reworded_description_is_drift() {
        let fixture = fixture();
        let base = tool_case(&fixture, "tool_full_definition");
        let variant = tool_case(&fixture, "tool_description_reworded");
        assert_ne!(
            variant.expected_definition_sha256,
            base.expected_definition_sha256
        );
        let hashes = mcp_tool_hashes(&parse_tool(&variant.tool_json)).expect("hashes");
        assert_ne!(hashes.definition_hash, base.expected_definition_sha256);
        assert_ne!(hashes.description_hash, base.expected_description_sha256);
        let definition = canonical_json_text(&definition_object(&parse_tool(&base.tool_json)))
            .expect("canonical");
        assert!(
            definition
                .contains("\"description\":\"Create a new issue in the configured repository.\"")
        );
    }

    #[test]
    fn definition_hash_excludes_the_title() {
        let fixture = fixture();
        let base = tool_case(&fixture, "tool_full_definition");
        for id in ["tool_title_changed", "tool_annotations_title_reworded"] {
            let variant = tool_case(&fixture, id);
            assert_eq!(
                variant.expected_definition_sha256, base.expected_definition_sha256,
                "{id} must not move the definition hash"
            );
            let hashes = mcp_tool_hashes(&parse_tool(&variant.tool_json)).expect("hashes");
            assert_eq!(hashes.definition_hash, base.expected_definition_sha256);
            assert_ne!(hashes.description_hash, base.expected_description_sha256);
        }
    }

    #[test]
    fn annotation_change_alone_changes_the_definition_hash() {
        let fixture = fixture();
        let base = mcp_tool_hashes(&parse_tool(
            &tool_case(&fixture, "tool_full_definition").tool_json,
        ))
        .expect("hashes");
        for id in [
            "tool_annotation_flipped",
            "tool_requires_user_interaction_flipped",
            "tool_input_schema_property_added",
            "tool_annotations_unknown_field_added",
            "tool_annotations_with_object_model_key",
        ] {
            let hashes =
                mcp_tool_hashes(&parse_tool(&tool_case(&fixture, id).tool_json)).expect("hashes");
            assert_ne!(hashes.definition_hash, base.definition_hash, "{id}");
            assert_eq!(hashes.description_hash, base.description_hash, "{id}");
        }
    }

    #[test]
    fn annotations_title_is_prose_and_routes_to_the_reviewable_hash() {
        let fixture = fixture();
        let base = tool_case(&fixture, "tool_full_definition");
        let tool = parse_tool(&base.tool_json);
        let definition = canonical_json_text(&definition_object(&tool)).expect("canonical");
        let description = canonical_json_text(&description_object(&tool)).expect("canonical");
        assert!(!definition.contains("Create Issue"), "{definition}");
        assert!(definition.contains("\"annotations\":{\"destructiveHint\""));
        assert!(description.contains("\"annotationsTitle\":\"Create Issue\""));
    }

    #[test]
    fn every_annotation_hint_stays_injective_in_the_blocking_hash() {
        let hints = [
            "readOnlyHint",
            "destructiveHint",
            "idempotentHint",
            "openWorldHint",
        ];
        let build = |annotations: Value| McpToolDefinition {
            name: "t".to_string(),
            title: None,
            description: None,
            input_schema: Value::Object(Map::new()),
            output_schema: None,
            annotations: Some(annotations),
            requires_user_interaction: false,
        };
        let mut base_annotations = Map::new();
        base_annotations.insert("title".to_string(), Value::String("Display".to_string()));
        for hint in hints {
            base_annotations.insert(hint.to_string(), Value::Bool(false));
        }
        let base_hash = mcp_tool_definition_hash(&build(Value::Object(base_annotations.clone())))
            .expect("hash");
        let mut seen = BTreeSet::new();
        seen.insert(base_hash.clone());
        for hint in hints {
            let mut flipped = base_annotations.clone();
            flipped.insert(hint.to_string(), Value::Bool(true));
            let flipped_hash =
                mcp_tool_definition_hash(&build(Value::Object(flipped))).expect("hash");
            assert_ne!(flipped_hash, base_hash, "flipping {hint} must block");
            seen.insert(flipped_hash);

            let mut removed = base_annotations.clone();
            removed.remove(hint);
            let removed_hash =
                mcp_tool_definition_hash(&build(Value::Object(removed))).expect("hash");
            assert_ne!(removed_hash, base_hash, "removing {hint} must block");
            seen.insert(removed_hash);
        }
        assert_eq!(seen.len(), 1 + hints.len() * 2);
    }

    #[test]
    fn a_hint_cannot_be_smuggled_through_a_non_string_annotations_title() {
        let fixture = fixture();
        let case = tool_case(&fixture, "tool_annotations_title_is_not_a_string");
        let tool = parse_tool(&case.tool_json);
        let definition = canonical_json_text(&definition_object(&tool)).expect("canonical");
        assert!(
            definition.contains("\"title\":{\"readOnlyHint\":true}"),
            "a non-string title must stay in the blocking hash: {definition}"
        );
        let base = tool_case(&fixture, "tool_full_definition");
        assert_ne!(
            mcp_tool_definition_hash(&tool).expect("hash"),
            base.expected_definition_sha256
        );
    }

    #[test]
    fn annotations_carrying_only_a_title_collapse_to_an_empty_hint_set() {
        let fixture = fixture();
        let only_title = mcp_tool_hashes(&parse_tool(
            &tool_case(&fixture, "tool_annotations_only_a_title").tool_json,
        ))
        .expect("hashes");
        let empty = mcp_tool_hashes(&parse_tool(
            &tool_case(&fixture, "tool_annotations_empty_object").tool_json,
        ))
        .expect("hashes");
        let minimal = mcp_tool_hashes(&parse_tool(
            &tool_case(&fixture, "tool_minimal_definition").tool_json,
        ))
        .expect("hashes");
        assert_eq!(only_title.definition_hash, empty.definition_hash);
        assert_ne!(only_title.description_hash, empty.description_hash);
        assert_ne!(only_title.definition_hash, minimal.definition_hash);
    }

    #[test]
    fn an_explicitly_null_optional_field_is_treated_as_absent() {
        let fixture = fixture();
        let absent = mcp_tool_hashes(&parse_tool(
            &tool_case(&fixture, "tool_output_schema_absent").tool_json,
        ))
        .expect("hashes");
        let explicit_null = mcp_tool_hashes(&parse_tool(
            &tool_case(&fixture, "tool_output_schema_explicit_null").tool_json,
        ))
        .expect("hashes");
        assert_eq!(absent.definition_hash, explicit_null.definition_hash);
    }

    #[test]
    fn rust_std_float_parsing_matches_javascript_for_every_recorded_divergence() {
        for case in &fixture().known_divergences.cases {
            let via_std: f64 = case
                .literal
                .parse()
                .unwrap_or_else(|_| panic!("std parses {}", case.literal));
            assert_eq!(
                format!("{:016x}", via_std.to_bits()),
                case.correct_ieee754_bits,
                "std str::parse must agree with JavaScript for {}",
                case.literal
            );
        }
    }

    #[test]
    fn serde_json_float_parsing_is_the_known_cross_language_gap() {
        for case in &fixture().known_divergences.cases {
            let via_serde = serde_json::from_str::<Value>(&case.literal)
                .ok()
                .and_then(|value| value.as_f64())
                .unwrap_or_else(|| panic!("serde_json parses {}", case.literal));
            assert_eq!(
                format!("{:016x}", via_serde.to_bits()),
                case.serde_json_bits,
                "recorded serde_json behaviour for {} has changed; if serde_json is now correctly rounded, drop this case from knownDivergences",
                case.literal
            );
            assert_ne!(case.serde_json_bits, case.correct_ieee754_bits);
        }
    }

    #[test]
    fn canonicalisation_itself_agrees_once_the_number_is_parsed_correctly() {
        for case in &fixture().known_divergences.cases {
            let via_std: f64 = case.literal.parse().expect("std parses");
            let number = serde_json::Number::from_f64(via_std).expect("finite");
            assert!(canonical_json_text(&Value::Number(number)).is_ok());
        }
    }

    #[test]
    fn writes_every_fixture_digest_when_ellmgate_hash_dump_is_set() {
        let Ok(target) = std::env::var("ELLMGATE_HASH_DUMP") else {
            return;
        };
        let fixture = fixture();
        let mut lines: Vec<String> = Vec::new();
        for case in &fixture.canonical_json {
            let value: Value = serde_json::from_str(&case.input_json).expect("parses");
            lines.push(format!(
                "canonical\t{}\t{}",
                case.id,
                canonical_json_digest(&value).expect("digests")
            ));
        }
        for case in &fixture.tool_hashes {
            let hashes = mcp_tool_hashes(&parse_tool(&case.tool_json)).expect("hashes");
            lines.push(format!(
                "definition\t{}\t{}",
                case.id, hashes.definition_hash
            ));
            lines.push(format!(
                "description\t{}\t{}",
                case.id, hashes.description_hash
            ));
        }
        std::fs::write(target, format!("{}\n", lines.join("\n"))).expect("dump written");
        assert!(lines.len() > 40);
    }
}
