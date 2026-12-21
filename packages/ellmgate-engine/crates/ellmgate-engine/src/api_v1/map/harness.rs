use ellmgate_eid::is_eid;
use ellmgate_engine_api::harness::{
    HarnessCheckLabel, HarnessCheckSubAgentLabel, HarnessTriggerAction, HarnessTriggerEvent,
    HarnessTriggerOutcome, HarnessTriggerRanEvent,
};
use serde_json::Value;

use super::fields::{opt_text, typed};
use crate::harness_triggers::label;
use crate::id_mint::EidKind;

#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct CheckLabels {
    pub script: Option<HarnessCheckLabel>,
    pub sub_agent: Option<HarnessCheckSubAgentLabel>,
}

fn started(source: &Value) -> Option<(&str, &str, HarnessTriggerEvent)> {
    let kind = source.get("kind")?.as_str()?;
    let name = source
        .get("name")?
        .as_str()
        .filter(|name| !name.is_empty())?;
    let event = HarnessTriggerEvent::from_name(source.get("event")?.as_str()?)?;
    Some((kind, name, event))
}

pub(crate) fn check_labels(info: &Value) -> CheckLabels {
    let Some((kind, name, event)) = info.get(label::SOURCE_FIELD).and_then(started) else {
        return CheckLabels::default();
    };
    CheckLabels {
        script: (kind == label::SCRIPT_KIND).then(|| HarnessCheckLabel {
            script: name.to_string(),
            event,
        }),
        sub_agent: (kind == label::SUB_AGENT_KIND).then(|| HarnessCheckSubAgentLabel {
            persona: name.to_string(),
            event,
        }),
    }
}

fn present(properties: &Value, key: &str) -> Option<String> {
    opt_text(properties, key).filter(|value| !value.is_empty())
}

fn exit_code(properties: &Value) -> Option<i32> {
    properties
        .get("exitCode")
        .and_then(Value::as_i64)
        .and_then(|code| i32::try_from(code).ok())
}

pub(crate) fn trigger_ran(properties: &Value) -> Option<HarnessTriggerRanEvent> {
    ran_in(properties, |session_id| {
        crate::delegation::label(session_id).map(|found| found.root_session_id)
    })
}

pub(crate) fn ran_in(
    properties: &Value,
    root_of: impl FnOnce(&str) -> Option<String>,
) -> Option<HarnessTriggerRanEvent> {
    let result_id =
        present(properties, "resultId").filter(|id| is_eid(id, EidKind::TriggerResult))?;
    let session_id = present(properties, "sessionId")?;
    let event = HarnessTriggerEvent::from_name(properties.get("event")?.as_str()?)?;
    let action: HarnessTriggerAction = typed(properties, "action")?;
    let name = present(properties, "name")?;
    let outcome = typed(properties, "outcome").unwrap_or(HarnessTriggerOutcome::NotRun);
    Some(HarnessTriggerRanEvent {
        result_id,
        root_session_id: root_of(&session_id),
        session_id,
        event,
        action,
        name,
        outcome,
        exit_code: (outcome == HarnessTriggerOutcome::Failed)
            .then(|| exit_code(properties))
            .flatten(),
        child_session_id: (outcome == HarnessTriggerOutcome::Delegated)
            .then(|| present(properties, "childSessionId"))
            .flatten(),
    })
}
