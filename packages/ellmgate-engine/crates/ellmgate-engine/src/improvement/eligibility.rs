use ellmgate_engine_config::ImprovementMode;
use serde_json::Value;

use super::view::View;
use crate::AppState;
use crate::permission::Decision;

pub(crate) const PERMISSION: &str = "improvement_loop";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Unavailable {
    NotTargeted,
    Off,
    NoCeiling,
    NotRoot,
    NotRequested,
    Busy,
    UnknownCost,
}

impl Unavailable {
    pub(crate) fn message(self) -> &'static str {
        match self {
            Self::NotTargeted => "The improvement loop is not switched on for this agent.",
            Self::Off => "This agent's harness has the improvement loop switched off.",
            Self::NoCeiling => {
                "This agent's harness sets no spend ceiling, so the improvement loop is unavailable."
            }
            Self::NotRoot => "The improvement loop runs only in a top-level session.",
            Self::NotRequested => {
                "This agent offers the improvement loop only when it is asked for."
            }
            Self::Busy => "An improvement loop is already running in this session.",
            Self::UnknownCost => {
                "The price of this model is not known, so the spend ceiling cannot be kept and the improvement loop does not run."
            }
        }
    }
}

pub(crate) fn cost_known(table: &Value) -> bool {
    ["input", "output"].iter().all(|rate| {
        table
            .get(*rate)
            .and_then(Value::as_f64)
            .is_some_and(|value| value.is_finite() && value >= 0.0)
    })
}

pub(crate) fn ceiling(view: &View) -> Option<f64> {
    view.ceiling_usd
        .filter(|ceiling| ceiling.is_finite() && *ceiling > 0.0)
}

fn persona_ceiling(view: &View) -> Result<f64, Unavailable> {
    if !view.targeted {
        return Err(Unavailable::NotTargeted);
    }
    if view.mode == ImprovementMode::Off {
        return Err(Unavailable::Off);
    }
    ceiling(view).ok_or(Unavailable::NoCeiling)
}

pub(crate) fn offered(view: &View) -> bool {
    persona_ceiling(view).is_ok()
}

pub(crate) fn available(view: &View, root: bool, requested: bool) -> Result<f64, Unavailable> {
    let ceiling = persona_ceiling(view)?;
    if !root {
        return Err(Unavailable::NotRoot);
    }
    if view.mode == ImprovementMode::Offer && !requested {
        return Err(Unavailable::NotRequested);
    }
    Ok(ceiling)
}

pub(crate) fn is_root(state: &AppState, directory: &str, session_id: &str) -> bool {
    if super::registry::probe(session_id).is_some() {
        return false;
    }
    crate::session::session_record(state, directory, session_id).is_some_and(|record| {
        record
            .get("parentId")
            .and_then(Value::as_str)
            .is_none_or(str::is_empty)
            && record.get("delegation").is_none_or(Value::is_null)
    })
}

pub(crate) async fn permitted(
    state: &AppState,
    directory: &str,
    session_id: &str,
    agent: &str,
) -> Decision {
    let rules = crate::delegation::govern(state, directory, session_id, agent);
    let patterns = [agent.to_string()];
    crate::permission::ask_with_agent_ruleset(crate::permission::AskRequest {
        directory,
        session_id,
        permission: PERMISSION,
        patterns: &patterns,
        always: &patterns,
        ruleset: &rules.ruleset,
        is_mcp: false,
        agent_ruleset: Some(&rules.agent_ruleset),
        normalised: None,
        severity: crate::permission::AskSeverity::default(),
    })
    .await
}

#[cfg(test)]
#[path = "eligibility_tests.rs"]
mod tests;
