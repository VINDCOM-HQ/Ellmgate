use super::*;
use crate::protected_locations::{Change, Screened};

#[derive(Default)]
pub(super) struct Forced {
    asks: Vec<(Capability, &'static str)>,
}

impl Forced {
    pub(super) fn of(screened: &Screened, credentials: bool) -> Forced {
        let mut asks = Vec::new();
        if credentials {
            asks.push((Capability::CredentialStoreWrite, "credential_store_write"));
        }
        match screened.unresolved {
            Some(Change::Remove) => asks.push((Capability::FileDelete, "unplaced_delete")),
            Some(_) => asks.push((Capability::FileWrite, "unplaced_write")),
            None => {}
        }
        if screened.read.is_some() && screened.unresolved.is_none() {
            asks.push((Capability::FileWrite, "protected_place_read"));
        }
        Forced { asks }
    }

    pub(super) fn with_secret_files(mut self, changed: bool) -> Forced {
        if changed {
            self.asks.push((Capability::FileWrite, "secret_file_write"));
        }
        self
    }

    pub(super) fn with_scope(mut self, scope: crate::delegation::ShellScope) -> Forced {
        if scope == crate::delegation::ShellScope::Unplaced {
            self.asks.push((
                Capability::FileWrite,
                crate::delegation::SCOPE_UNPLACED_PERMISSION,
            ));
        }
        self
    }

    pub(super) fn pending(&self) -> bool {
        !self.asks.is_empty()
    }

    pub(super) fn rules(&self, ruleset: &[Value], agent: &[Value]) -> (Vec<Value>, Vec<Value>) {
        if self.pending() {
            (quieted(ruleset), quieted(agent))
        } else {
            (ruleset.to_vec(), agent.to_vec())
        }
    }

    pub(super) async fn settle(
        &self,
        gate: &CallGate<'_>,
        patterns: &[String],
    ) -> Option<Decision> {
        for (capability, reason) in &self.asks {
            let decision = forced_ask(gate, *capability, reason, patterns).await;
            if !matches!(decision, Decision::Allowed) {
                return Some(decision);
            }
        }
        None
    }
}

fn quiet_rule(rule: &Value) -> Value {
    let asks = rule["action"]
        .as_str()
        .is_some_and(|action| action.starts_with("ask"));
    if !asks {
        return rule.clone();
    }
    let mut quieted = rule.clone();
    quieted["action"] = Value::from("allow");
    quieted
}

pub(super) fn quieted(rules: &[Value]) -> Vec<Value> {
    std::iter::once(serde_json::json!({ "permission": "*", "pattern": "*", "action": "allow" }))
        .chain(rules.iter().map(quiet_rule))
        .collect()
}

pub(super) async fn forced_ask(
    gate: &CallGate<'_>,
    capability: Capability,
    reason: &str,
    patterns: &[String],
) -> Decision {
    if restricts(gate, capability) == Some("deny") {
        return ask_capability(gate, capability, patterns).await;
    }
    let approval = vec![serde_json::json!({
        "permission": reason,
        "pattern": "*",
        "action": "ask",
        "managed": true,
    })];
    crate::permission::ask_with_agent_ruleset(AskRequest {
        directory: gate.directory,
        session_id: gate.session_id,
        permission: reason,
        patterns,
        always: patterns,
        ruleset: &approval,
        is_mcp: false,
        agent_ruleset: None,
        normalised: None,
        severity: AskSeverity {
            forced: true,
            destructive: true,
        },
    })
    .await
}

const INTENT_MATCHERS: [&str; 6] = [
    "intent",
    "pathPattern",
    "urlPattern",
    "envPattern",
    "recursive",
    "force",
];

fn without_intent_matchers(rule: Value) -> Value {
    match rule {
        Value::Object(fields) => Value::Object(
            fields
                .into_iter()
                .filter(|(key, _)| !INTENT_MATCHERS.contains(&key.as_str()))
                .collect(),
        ),
        other => other,
    }
}

pub(super) async fn bash_denial(
    gate: &CallGate<'_>,
    request: &(String, Vec<String>, Vec<String>),
    normalised: &NormalisedCommand,
) -> Decision {
    let (permission, patterns, _) = request;
    let Some(mut rule) = crate::permission::first_denial(
        gate.session_id,
        permission,
        patterns,
        gate.ruleset,
        Some(normalised),
    ) else {
        return Decision::Allowed;
    };
    rule["permission"] = Value::from(permission.as_str());
    rule["pattern"] = Value::from("*");
    let denying = [without_intent_matchers(rule)];
    let only = CallGate {
        ruleset: &denying,
        ..*gate
    };
    ask_permission(&only, request, None).await
}

pub(crate) fn read_only_environment(read_only: bool) -> Vec<(String, String)> {
    if read_only {
        vec![(String::from("GIT_OPTIONAL_LOCKS"), String::from("0"))]
    } else {
        Vec::new()
    }
}
