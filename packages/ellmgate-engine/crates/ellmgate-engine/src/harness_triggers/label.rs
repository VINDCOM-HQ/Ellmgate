use std::future::Future;

use serde_json::{Value, json};

pub(crate) const LABEL_FIELD: &str = "harnessCheck";
pub(crate) const SOURCE_FIELD: &str = "harnessCheckSource";
pub(crate) const IDENTITY_FIELD: &str = "harnessScript";
pub(crate) const APPROVAL_PERMISSION: &str = "harness_check";
pub(crate) const SCRIPT_KIND: &str = "script";
pub(crate) const SUB_AGENT_KIND: &str = "subAgent";
pub(crate) const BACKGROUND_REFUSED: &str = "A sub-agent started by a harness check cannot start background tasks. Do the work in this session instead.";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Started {
    Script,
    SubAgent,
}

#[derive(Clone, Debug)]
struct ActionLabel {
    started: Started,
    name: String,
    event: String,
    identity: Option<String>,
}

impl ActionLabel {
    fn text(&self) -> String {
        match self.started {
            Started::Script => text(&self.name, &self.event),
            Started::SubAgent => delegated_text(&self.name, &self.event),
        }
    }

    fn source(&self) -> Value {
        let kind = match self.started {
            Started::Script => SCRIPT_KIND,
            Started::SubAgent => SUB_AGENT_KIND,
        };
        json!({ "kind": kind, "name": self.name, "event": self.event })
    }
}

tokio::task_local! {
    static ACTIVE: ActionLabel;
}

pub(crate) fn text(name: &str, event: &str) -> String {
    format!("Harness check `{name}` after `{event}`")
}

pub(crate) fn delegated_text(persona: &str, event: &str) -> String {
    format!("Sub-agent `{persona}` started by a harness check after `{event}`")
}

pub(crate) async fn within_sub_agent<F: Future>(persona: &str, event: &str, work: F) -> F::Output {
    let label = ActionLabel {
        started: Started::SubAgent,
        name: persona.to_string(),
        event: event.to_string(),
        identity: None,
    };
    ACTIVE.scope(label, work).await
}

pub(crate) async fn within_script<F: Future>(
    script: (&str, &str),
    identity: String,
    work: F,
) -> F::Output {
    let (name, event) = script;
    let label = ActionLabel {
        started: Started::Script,
        name: name.to_string(),
        event: event.to_string(),
        identity: Some(identity),
    };
    ACTIVE.scope(label, work).await
}

pub(crate) fn active() -> bool {
    ACTIVE.try_with(|_| ()).is_ok()
}

fn current() -> Option<ActionLabel> {
    ACTIVE.try_with(ActionLabel::clone).ok()
}

pub(crate) fn labelled(info: Value) -> Value {
    let Some(label) = current() else {
        return info;
    };
    match info {
        Value::Object(mut fields) => {
            fields.insert(String::from(LABEL_FIELD), Value::String(label.text()));
            fields.insert(String::from(SOURCE_FIELD), label.source());
            if let Some(identity) = label.identity {
                fields.insert(String::from(IDENTITY_FIELD), Value::String(identity));
            }
            Value::Object(fields)
        }
        other => other,
    }
}

fn approval_rule(identity: &str, rule: &str) -> Value {
    json!({
        "permission": APPROVAL_PERMISSION,
        "action": "allow",
        "pattern": identity,
        "exact": true,
        "rule": rule,
    })
}

pub(crate) fn approved_for_session(session_id: &str, asking_rules: &[String]) -> bool {
    let Some(identity) = current().and_then(|label| label.identity) else {
        return false;
    };
    let approved =
        crate::permission::approvals::snapshot(&crate::delegation::approval_session(session_id));
    !asking_rules.is_empty()
        && asking_rules
            .iter()
            .all(|rule| approved.contains(&approval_rule(&identity, rule)))
}

pub(crate) fn remember_approval(session_id: &str, info: &Value, asking_rules: &[String]) {
    let Some(identity) = info.get(IDENTITY_FIELD).and_then(Value::as_str) else {
        return;
    };
    crate::permission::approvals::remember(
        &crate::delegation::approval_session(session_id),
        asking_rules
            .iter()
            .map(|rule| approval_rule(identity, rule))
            .collect(),
    );
}

pub(crate) fn background_refusal(
    directory: &str,
    session_id: &str,
    name: &str,
    input: &Value,
) -> Option<anyhow::Error> {
    let launches_background = crate::tools::task_teammate::is_task_or_teammate(name)
        && input.get("background").and_then(Value::as_bool) == Some(true);
    (active() && launches_background).then(|| {
        crate::delegation::refuse(
            directory,
            session_id,
            name,
            String::from(BACKGROUND_REFUSED),
        )
    })
}
