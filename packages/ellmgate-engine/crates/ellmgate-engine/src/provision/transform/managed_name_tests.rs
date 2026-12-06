use serde_json::{Value, json};

use super::{managed_skills, validate_skill_name};

const NAME_CASES: &str =
    include_str!("../../../../../../platform-core/src/schemas/managed-skill-name-cases.json");

fn cases() -> Value {
    serde_json::from_str(NAME_CASES).expect("shared skill name cases")
}

fn names(cases: &Value, key: &str) -> Vec<String> {
    cases[key]
        .as_array()
        .expect(key)
        .iter()
        .map(|name| name.as_str().expect("string").to_string())
        .collect()
}

fn max_length(cases: &Value) -> usize {
    cases["maxLength"]
        .as_u64()
        .and_then(|length| usize::try_from(length).ok())
        .expect("maxLength")
}

#[test]
fn shared_accepted_skill_names_are_accepted() {
    let cases = cases();
    for name in names(&cases, "accepted") {
        assert_eq!(validate_skill_name(&name), Ok(()), "{name}");
    }
    assert_eq!(validate_skill_name(&"a".repeat(max_length(&cases))), Ok(()));
}

#[test]
fn shared_rejected_skill_names_are_rejected() {
    let cases = cases();
    for name in names(&cases, "rejected") {
        assert!(validate_skill_name(&name).is_err(), "{name:?}");
    }
    assert!(validate_skill_name(&"a".repeat(max_length(&cases) + 1)).is_err());
}

#[test]
fn shared_reserved_device_names_are_rejected_in_any_case() {
    for name in names(&cases(), "reserved") {
        assert!(validate_skill_name(&name).is_err(), "{name}");
    }
}

#[test]
fn a_config_with_valid_skill_names_yields_the_skills() {
    let config = json!({ "managedSkills": [
        { "name": "code-review", "description": "d", "content": "c" },
        { "name": "lint_fix", "description": "d", "content": "c" }
    ]});
    let skills = managed_skills(&config).expect("valid");
    assert_eq!(skills.len(), 2);
}

#[test]
fn a_config_without_managed_skills_yields_none() {
    assert!(managed_skills(&json!({})).expect("empty").is_empty());
}

#[test]
fn a_config_with_any_invalid_or_missing_skill_name_is_rejected() {
    for bad in [
        json!({ "name": "../escape", "content": "c" }),
        json!({ "name": "CON", "content": "c" }),
        json!({ "name": "C:\\Windows", "content": "c" }),
        json!({ "name": "", "content": "c" }),
        json!({ "name": 7, "content": "c" }),
        json!({ "content": "c" }),
        json!("not-an-object"),
    ] {
        let config = json!({ "managedSkills": [
            { "name": "code-review", "description": "d", "content": "c" },
            bad.clone()
        ]});
        let error = managed_skills(&config).expect_err("rejected");
        assert!(error.contains("skill name"), "{bad}: {error}");
    }
}

#[test]
fn skill_names_that_differ_only_by_case_are_rejected_as_duplicates() {
    let config = json!({ "managedSkills": [
        { "name": "Code-Review", "description": "d", "content": "c" },
        { "name": "code-review", "description": "d", "content": "c" }
    ]});
    let error = managed_skills(&config).expect_err("duplicate");
    assert!(error.contains("duplicate"), "{error}");
    let exact = json!({ "managedSkills": [
        { "name": "lint", "description": "d", "content": "c" },
        { "name": "lint", "description": "d", "content": "c" }
    ]});
    assert!(managed_skills(&exact).is_err());
}
