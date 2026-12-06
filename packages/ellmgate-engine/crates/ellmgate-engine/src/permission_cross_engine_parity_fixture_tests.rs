use super::*;

const FIXTURES_JSON: &str = include_str!("../assets/fixtures/permission/parity-fixtures.json");

#[derive(serde::Deserialize)]
struct FixtureCase {
    description: String,
    ruleset: Vec<Value>,
    permission: String,
    pattern: String,
    #[serde(rename = "expectedAction")]
    expected_action: String,
}

#[derive(serde::Deserialize)]
struct FixtureFile {
    cases: Vec<FixtureCase>,
}

#[test]
fn every_fixture_case_matches_the_rust_engine() {
    let fixtures: FixtureFile =
        serde_json::from_str(FIXTURES_JSON).expect("parity-fixtures.json must parse");
    assert!(
        !fixtures.cases.is_empty(),
        "the fixture file must not be empty"
    );
    for case in &fixtures.cases {
        let action = evaluate(&case.permission, &case.pattern, &[&case.ruleset]);
        assert_eq!(
            action, case.expected_action,
            "fixture case {:?} diverged: permission={:?} pattern={:?}",
            case.description, case.permission, case.pattern
        );
    }
}
