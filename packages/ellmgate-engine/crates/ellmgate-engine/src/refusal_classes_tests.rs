use ellmgate_engine_api::block::RefusalClass;

use super::{CONTRACT_TEXT, contract, label, model_text, parse, person_text};
use crate::capability::Capability;

fn exact_entry(id: &str) -> Option<&'static super::Entry> {
    contract()?.classes.iter().find(|entry| entry.id == id)
}

#[test]
fn the_shared_contract_parses() {
    assert!(parse(CONTRACT_TEXT).is_some());
    assert!(contract().is_some());
}

#[test]
fn every_refusal_class_has_its_own_entry() {
    for class in RefusalClass::ALL {
        let entry = exact_entry(class.as_str());
        assert!(entry.is_some(), "{} has no entry", class.as_str());
    }
}

#[test]
fn every_entry_names_a_refusal_class_the_engine_knows() {
    let known: Vec<&str> = RefusalClass::ALL
        .iter()
        .map(|class| class.as_str())
        .collect();
    for entry in contract()
        .map(|contract| contract.classes.iter())
        .into_iter()
        .flatten()
    {
        assert!(known.contains(&entry.id.as_str()), "{}", entry.id);
    }
}

#[test]
fn every_capability_refuses_under_a_class_with_an_entry() {
    for capability in Capability::ALL {
        let class = crate::tool_refusal::capability_class(capability);
        assert!(
            exact_entry(class.as_str()).is_some(),
            "{}",
            capability.name()
        );
        if class.as_str() == capability.name() {
            assert_eq!(capability.activity(), label(capability.name()));
        }
    }
}

#[test]
fn location_policy_targets_refuse_as_the_file_change_they_are() {
    assert_eq!(
        crate::tool_refusal::capability_class(Capability::PersistenceWrite),
        RefusalClass::FileWrite
    );
    assert_eq!(
        crate::tool_refusal::capability_class(Capability::RootDelete),
        RefusalClass::FileDelete
    );
}

#[test]
fn the_model_text_adds_the_shared_directive_only_where_the_contract_says() {
    let Some(contract) = contract() else {
        panic!("the shared contract does not parse");
    };
    for entry in &contract.classes {
        let Some(class) = RefusalClass::ALL
            .into_iter()
            .find(|class| class.as_str() == entry.id)
        else {
            continue;
        };
        let expected = if entry.directive {
            format!("{} {}", entry.sentence, contract.directive)
        } else {
            entry.sentence.clone()
        };
        assert_eq!(model_text(class), expected, "{}", entry.id);
        assert_eq!(crate::tool_refusal::blocked_sentence(class), expected);
        assert_eq!(crate::tool_refusal::class_label(class), entry.label);
    }
}

#[test]
fn the_person_text_comes_from_the_shared_contract() {
    let Some(contract) = contract() else {
        panic!("the shared contract does not parse");
    };
    assert_eq!(person_text(), contract.person_text);
    assert_eq!(
        crate::tool_refusal::organisation_refusal_text(),
        contract.person_text
    );
    assert_eq!(
        crate::tool_refusal::elevated_person_text(),
        exact_entry("elevated_execution")
            .and_then(|entry| entry.person_text.clone())
            .unwrap_or_default()
    );
}

#[test]
fn an_unknown_class_reads_as_the_tool_class() {
    assert_eq!(label("not_a_class"), label("tool"));
}
