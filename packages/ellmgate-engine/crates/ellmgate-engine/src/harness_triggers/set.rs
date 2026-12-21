use ellmgate_engine_config::{CheckScript, HarnessDefinition};

use crate::harness_triggers::TriggerSet;

pub(crate) fn for_agent(agent: &str) -> Option<TriggerSet> {
    let harness = crate::harness::for_agent(agent)?;
    from_definition(&harness.definition)
}

pub(crate) fn from_definition(definition: &HarnessDefinition) -> Option<TriggerSet> {
    let triggers = definition
        .triggers
        .clone()
        .filter(|triggers| !triggers.is_empty())?;
    let (scripts, refused): (Vec<CheckScript>, Vec<CheckScript>) = definition
        .check_scripts
        .clone()
        .unwrap_or_default()
        .into_iter()
        .partition(CheckScript::digest_matches);
    Some(TriggerSet {
        triggers,
        scripts,
        refused_scripts: refused.into_iter().map(|script| script.name).collect(),
        max_retries: definition.limits.and_then(|limits| limits.max_retries),
        version: definition.version,
    })
}

pub(crate) enum ScriptLookup<'a> {
    Found(&'a CheckScript),
    DigestMismatch,
    Unknown,
}

pub(crate) fn script<'a>(set: &'a TriggerSet, name: &str) -> ScriptLookup<'a> {
    if let Some(found) = set.scripts.iter().find(|script| script.name == name) {
        return ScriptLookup::Found(found);
    }
    if set.refused_scripts.iter().any(|refused| refused == name) {
        ScriptLookup::DigestMismatch
    } else {
        ScriptLookup::Unknown
    }
}

pub(crate) fn identity(agent: &str, set: &TriggerSet, script: &CheckScript) -> String {
    format!("{agent}@{}:{}:{}", set.version, script.name, script.digest)
}
