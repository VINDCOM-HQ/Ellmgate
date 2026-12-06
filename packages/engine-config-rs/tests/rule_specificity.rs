use ellmgate_engine_config::rule_resolution::{
    RuleAction, SPECIFICITY_PARITY_FIXTURE, rule_rank, rule_specificity,
};
use serde::Deserialize;

#[derive(Deserialize)]
struct Rule {
    permission: String,
    pattern: String,
}

#[derive(Deserialize)]
struct Ordering {
    description: String,
    more: Rule,
    less: Rule,
}

#[derive(Deserialize)]
struct Tie {
    description: String,
    first: Rule,
    second: Rule,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TieBreak {
    description: String,
    weakest_first: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Fixture {
    ordering: Vec<Ordering>,
    ties: Vec<Tie>,
    tie_break: TieBreak,
}

fn fixture() -> Fixture {
    match serde_json::from_str(SPECIFICITY_PARITY_FIXTURE) {
        Ok(fixture) => fixture,
        Err(error) => panic!("the specificity fixture does not parse: {error}"),
    }
}

#[test]
fn every_fixture_ordering_ranks_the_more_specific_rule_higher() {
    let cases = fixture().ordering;
    assert!(!cases.is_empty());
    for case in cases {
        assert!(
            rule_specificity(&case.more.permission, &case.more.pattern)
                > rule_specificity(&case.less.permission, &case.less.pattern),
            "{}",
            case.description
        );
    }
}

#[test]
fn every_fixture_tie_has_equal_specificity() {
    let cases = fixture().ties;
    assert!(!cases.is_empty());
    for case in cases {
        assert_eq!(
            rule_specificity(&case.first.permission, &case.first.pattern),
            rule_specificity(&case.second.permission, &case.second.pattern),
            "{}",
            case.description
        );
    }
}

#[test]
fn the_fixture_tie_break_ranks_stricter_actions_higher() {
    let tie_break = fixture().tie_break;
    let ranks: Vec<_> = tie_break
        .weakest_first
        .iter()
        .map(|action| rule_rank("bash", "a*", RuleAction::parse(action)))
        .collect();
    assert_eq!(ranks.len(), 4);
    assert!(
        ranks.windows(2).all(|pair| pair[0] < pair[1]),
        "{}",
        tie_break.description
    );
}
