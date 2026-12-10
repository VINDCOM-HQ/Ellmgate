use std::sync::OnceLock;

use ellmgate_engine_api::block::RefusalClass;
use serde::Deserialize;

const CONTRACT_TEXT: &str =
    include_str!("../../../../platform-core/src/schemas/policy-refusal-classes.json");
const FALLBACK_CLASS: &str = "tool";
const UNREADABLE_CONTRACT_TEXT: &str = "Blocked by your organisation's policy.";
const UNREADABLE_CONTRACT_LABEL: &str = "this action";

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Entry {
    pub id: String,
    pub label: String,
    pub sentence: String,
    pub directive: bool,
    pub person_text: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Contract {
    pub version: u32,
    pub person_text: String,
    pub directive: String,
    pub classes: Vec<Entry>,
}

pub(crate) fn parse(text: &str) -> Option<Contract> {
    serde_json::from_str(text).ok()
}

pub(crate) fn contract() -> Option<&'static Contract> {
    static CONTRACT: OnceLock<Option<Contract>> = OnceLock::new();
    CONTRACT
        .get_or_init(|| parse(CONTRACT_TEXT).filter(|contract| contract.version >= 1))
        .as_ref()
}

pub(crate) fn entry_of(id: &str) -> Option<&'static Entry> {
    let contract = contract()?;
    contract
        .classes
        .iter()
        .find(|entry| entry.id == id)
        .or_else(|| {
            contract
                .classes
                .iter()
                .find(|entry| entry.id == FALLBACK_CLASS)
        })
}

pub(crate) fn person_text() -> &'static str {
    contract().map_or(UNREADABLE_CONTRACT_TEXT, |contract| {
        contract.person_text.as_str()
    })
}

pub(crate) fn class_person_text(class: RefusalClass) -> &'static str {
    entry_of(class.as_str())
        .and_then(|entry| entry.person_text.as_deref())
        .unwrap_or_else(person_text)
}

pub(crate) fn label(id: &str) -> &'static str {
    entry_of(id).map_or(UNREADABLE_CONTRACT_LABEL, |entry| entry.label.as_str())
}

pub(crate) fn model_text(class: RefusalClass) -> String {
    match (entry_of(class.as_str()), contract()) {
        (Some(entry), Some(contract)) if entry.directive => {
            format!("{} {}", entry.sentence, contract.directive)
        }
        (Some(entry), _) => entry.sentence.clone(),
        (None, _) => String::from(UNREADABLE_CONTRACT_TEXT),
    }
}

#[cfg(test)]
#[path = "refusal_classes_tests.rs"]
mod tests;
