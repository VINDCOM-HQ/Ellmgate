use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::Value;

use super::policy::EnrollmentPolicy;
use super::record::EnrollmentRecordV2;
use super::status::EnrollmentStatus;
use crate::credential_fixtures::materialise_credential_urls;

const RECORD_FIXTURE: &str = include_str!(
    "../../../../../../platform-core/test/fixtures/enrollment/enrollment-record-v2.json"
);
const POLICY_FIXTURE: &str =
    include_str!("../../../../../../platform-core/test/fixtures/enrollment/enrollment-policy.json");
const STATUS_FIXTURE: &str =
    include_str!("../../../../../../platform-core/test/fixtures/enrollment/enrollment-status.json");

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct ValidCase {
    name: String,
    value: Value,
    expected: Option<Value>,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct InvalidCase {
    name: String,
    value: Value,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct FixtureFile {
    valid: Vec<ValidCase>,
    invalid: Vec<InvalidCase>,
}

fn assert_golden<T: DeserializeOwned + Serialize>(raw: &str) {
    let fixtures: FixtureFile = serde_json::from_str(raw).expect("fixture file parses");
    assert!(!fixtures.valid.is_empty() && !fixtures.invalid.is_empty());
    for case in fixtures.valid {
        let value = materialise_credential_urls(case.value);
        let parsed: T = serde_json::from_value(value.clone())
            .unwrap_or_else(|error| panic!("{} should parse: {error}", case.name));
        let round_trip = serde_json::to_value(&parsed).expect("serialises");
        assert_eq!(round_trip, case.expected.unwrap_or(value), "{}", case.name);
    }
    for case in fixtures.invalid {
        assert!(
            serde_json::from_value::<T>(materialise_credential_urls(case.value)).is_err(),
            "{} should be rejected",
            case.name
        );
    }
}

#[test]
fn enrollment_record_v2_matches_the_platform_core_golden_fixtures() {
    assert_golden::<EnrollmentRecordV2>(RECORD_FIXTURE);
}

#[test]
fn enrollment_policy_matches_the_platform_core_golden_fixtures() {
    assert_golden::<EnrollmentPolicy>(POLICY_FIXTURE);
}

#[test]
fn enrollment_status_matches_the_platform_core_golden_fixtures() {
    assert_golden::<EnrollmentStatus>(STATUS_FIXTURE);
}

#[test]
fn a_policy_carrying_a_token_is_rejected() {
    let policy = serde_json::json!({
        "consoleUrl": "https://console.example.com",
        "token": "egt_abc.def"
    });
    assert!(serde_json::from_value::<EnrollmentPolicy>(policy).is_err());
}

#[test]
fn rfc3339_timestamps_reject_impossible_dates_and_offsets() {
    use super::wire::Rfc3339Timestamp;
    let parse = |value: &str| Rfc3339Timestamp::try_from(value.to_string()).is_ok();
    assert!(parse("2028-02-29T00:00:00Z"));
    assert!(!parse("2026-02-29T00:00:00Z"));
    assert!(!parse("2026-13-01T00:00:00Z"));
    assert!(!parse("2026-01-01T24:00:00Z"));
    assert!(!parse("2026-01-01T00:00:00+24:00"));
    assert!(!parse("2026-01-01T10:00:00+10:00"));
    assert!(!parse("2026-01-01T00:00:00+00:00"));
    assert!(parse("2026-01-01T00:00:00.123456789Z"));
    assert!(!parse("2026-01-01T00:00:00.1234567891Z"));
}

const DOCUMENT_FIXTURE: &str = include_str!(
    "../../../../../../platform-core/test/fixtures/enrollment/enrollment-documents.json"
);
const MAX_DOCUMENT_BYTES: usize = 64 * 1024;

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct DocumentCase {
    name: String,
    schema: String,
    text: String,
    valid: bool,
}

fn parses<T: DeserializeOwned>(text: &str) -> bool {
    text.len() <= MAX_DOCUMENT_BYTES && serde_json::from_str::<T>(text).is_ok()
}

#[test]
fn raw_documents_are_accepted_or_rejected_exactly_like_platform_core() {
    let cases: Vec<DocumentCase> = serde_json::from_str(DOCUMENT_FIXTURE).expect("documents");
    assert!(!cases.is_empty());
    for case in cases {
        let accepted = match case.schema.as_str() {
            "record" => parses::<EnrollmentRecordV2>(&case.text),
            "policy" => parses::<EnrollmentPolicy>(&case.text),
            "status" => parses::<EnrollmentStatus>(&case.text),
            other => panic!("unknown schema {other}"),
        };
        assert_eq!(accepted, case.valid, "{}", case.name);
    }
}
