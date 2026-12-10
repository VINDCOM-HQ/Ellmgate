use ellmgate_engine_api::settings::{
    ElevatedExecutionMode, ExecutionStatus, PrivilegeKind as ApiKind,
};
use ellmgate_engine_config::{ElevatedExecution, ElevatedMode, PrivilegeEscalation};
use ellmgate_local_storage::privilege::{Privilege, PrivilegeKind};
use serde_json::{Value, json};

#[path = "elevated_execution_grant.rs"]
pub(crate) mod grant;

pub(crate) const MANAGED_KEY: &str = "elevatedExecution";
pub(crate) const APPROVAL_PERMISSION: &str = "elevated_execution";
pub(crate) const APPROVAL_LABEL: &str = "runs with administrator rights";

const KEPT_WHEN_REFUSED: [&str; 8] = [
    "question",
    "todowrite",
    "todoread",
    "websearch",
    "webfetch",
    "session_search",
    "recall",
    "invalid",
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Source {
    Default,
    Policy,
}

impl Source {
    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            Self::Default => "default",
            Self::Policy => "policy",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum GrantCheck {
    Verified(ElevatedExecution),
    Missing,
    Invalid,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Assessment {
    pub(crate) privilege: Privilege,
    pub(crate) effective: ElevatedMode,
    pub(crate) source: Source,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Floor {
    Pass,
    Approve,
    Refuse,
}

pub(crate) struct Inputs<'a> {
    pub(crate) elevated: bool,
    pub(crate) config_ready: bool,
    pub(crate) section: Option<&'a ElevatedExecution>,
    pub(crate) grant: &'a GrantCheck,
}

pub(crate) fn effective(inputs: &Inputs<'_>) -> (ElevatedMode, Source) {
    let Some(section) = inputs.section else {
        return (ElevatedMode::Refuse, Source::Default);
    };
    if section.mode == ElevatedMode::Refuse || !inputs.elevated {
        return (section.mode, Source::Policy);
    }
    if !inputs.config_ready {
        return (ElevatedMode::Refuse, Source::Default);
    }
    match inputs.grant {
        GrantCheck::Verified(granted) if granted == section => (section.mode, Source::Policy),
        GrantCheck::Verified(_) | GrantCheck::Missing | GrantCheck::Invalid => {
            (ElevatedMode::Refuse, Source::Default)
        }
    }
}

pub(crate) fn section_from(config: &Value) -> Option<ElevatedExecution> {
    serde_json::from_value(config.get(MANAGED_KEY)?.clone()).ok()
}

pub(crate) fn kept_when_refused(tool: &str) -> bool {
    kept_when_refused_with(crate::tool_seam::hooks(), tool)
}

pub(crate) fn kept_when_refused_with(
    hooks: &dyn crate::tool_seam::ExtensionToolHooks,
    tool: &str,
) -> bool {
    KEPT_WHEN_REFUSED.contains(&tool)
        || crate::mode_switch::is_mode_switch(tool)
        || crate::tool_seam::kept_when_elevation_refused_with(hooks, tool)
}

pub(crate) fn floor_for(assessment: &Assessment, tool: &str, gateway_tool: bool) -> Floor {
    if !assessment.privilege.elevated || gateway_tool || kept_when_refused(tool) {
        return Floor::Pass;
    }
    match assessment.effective {
        ElevatedMode::Allow => Floor::Pass,
        ElevatedMode::Approve => Floor::Approve,
        ElevatedMode::Refuse => Floor::Refuse,
    }
}

pub(crate) fn escalation_denied_by(section: Option<&ElevatedExecution>) -> bool {
    section.is_none_or(|section| {
        section.mode == ElevatedMode::Refuse
            || section.privilege_escalation == PrivilegeEscalation::Deny
    })
}

pub(crate) fn escalation_denied() -> bool {
    escalation_denied_by(section_from(&crate::config_get::managed_runtime_config()).as_ref())
}

#[cfg(test)]
fn detected() -> Privilege {
    test_state::privilege().unwrap_or(Privilege {
        elevated: false,
        kinds: Vec::new(),
    })
}

#[cfg(not(test))]
fn detected() -> Privilege {
    development_privilege().unwrap_or_else(ellmgate_local_storage::privilege::inspect)
}

#[cfg(not(test))]
fn development_privilege() -> Option<Privilege> {
    match crate::config::development_env("ELLMGATE_TEST_ASSUME_PRIVILEGE")?.as_str() {
        "standard" => Some(Privilege {
            elevated: false,
            kinds: Vec::new(),
        }),
        "elevated" => Some(Privilege {
            elevated: true,
            kinds: vec![PrivilegeKind::Root],
        }),
        _ => None,
    }
}

pub(crate) fn privilege() -> Privilege {
    detected()
}

fn config_ready() -> bool {
    matches!(
        crate::turn_gate::readiness_of(&crate::managed_overlay::managed_state()),
        crate::turn_gate::Readiness::Ready
    )
}

pub(crate) fn assess() -> Assessment {
    #[cfg(test)]
    if let Some(assessment) = test_state::assessment() {
        return assessment;
    }
    let privilege = privilege();
    let section = section_from(&crate::config_get::managed_runtime_config());
    let grant = if privilege.elevated && section.as_ref().is_some_and(ElevatedExecution::grants) {
        grant::check(section.as_ref())
    } else {
        GrantCheck::Missing
    };
    let (effective, source) = effective(&Inputs {
        elevated: privilege.elevated,
        config_ready: privilege.elevated && config_ready(),
        section: section.as_ref(),
        grant: &grant,
    });
    Assessment {
        privilege,
        effective,
        source,
    }
}

pub(crate) fn refuses_now() -> bool {
    let assessment = assess();
    assessment.privilege.elevated && assessment.effective == ElevatedMode::Refuse
}

fn api_kind(kind: PrivilegeKind) -> ApiKind {
    match kind {
        PrivilegeKind::SystemAccount => ApiKind::SystemAccount,
        PrivilegeKind::ServiceAccount => ApiKind::ServiceAccount,
        PrivilegeKind::Administrators => ApiKind::Administrators,
        PrivilegeKind::FullToken => ApiKind::FullToken,
        PrivilegeKind::HighIntegrity => ApiKind::HighIntegrity,
        PrivilegeKind::PrivilegedGroup => ApiKind::PrivilegedGroup,
        PrivilegeKind::PrivilegedRight => ApiKind::PrivilegedRight,
        PrivilegeKind::Root => ApiKind::Root,
        PrivilegeKind::Capabilities => ApiKind::Capabilities,
        PrivilegeKind::UsernsRoot => ApiKind::UsernsRoot,
        PrivilegeKind::Undetermined => ApiKind::Undetermined,
        PrivilegeKind::UnsupportedOs => ApiKind::UnsupportedOs,
        PrivilegeKind::Elevatable => ApiKind::Elevatable,
        PrivilegeKind::SilentElevation => ApiKind::SilentElevation,
        PrivilegeKind::RootEquivalentGroup => ApiKind::RootEquivalentGroup,
    }
}

const fn api_mode(mode: ElevatedMode) -> ElevatedExecutionMode {
    match mode {
        ElevatedMode::Refuse => ElevatedExecutionMode::Refuse,
        ElevatedMode::Approve => ElevatedExecutionMode::Approve,
        ElevatedMode::Allow => ElevatedExecutionMode::Allow,
    }
}

pub(crate) fn status_of(assessment: &Assessment) -> ExecutionStatus {
    ExecutionStatus {
        elevated: assessment.privilege.elevated,
        kinds: assessment
            .privilege
            .kinds
            .iter()
            .copied()
            .map(api_kind)
            .collect(),
        effective: api_mode(assessment.effective),
    }
}

pub(crate) fn status() -> ExecutionStatus {
    status_of(&assess())
}

pub(crate) fn report_kinds(privilege: &Privilege) -> Vec<String> {
    privilege
        .kinds
        .iter()
        .map(|kind| kind.as_str().to_string())
        .collect()
}

fn publish_refused(directory: &str, session_id: &str, tool: &str, source: Source) {
    tracing::warn!(
        event = "elevated_execution",
        outcome = "refused",
        session_id,
        source = source.as_str(),
        "a local tool was refused because the engine runs with administrator rights"
    );
    crate::event_hub::publish(
        directory,
        crate::event_kind::EventKind::ElevatedExecutionRefused,
        json!({
            "sessionId": session_id,
            "toolName": tool,
            "class": "elevated_execution",
            "source": source.as_str(),
        }),
    );
}

fn announced_sessions() -> &'static std::sync::Mutex<std::collections::HashSet<String>> {
    static SESSIONS: std::sync::OnceLock<std::sync::Mutex<std::collections::HashSet<String>>> =
        std::sync::OnceLock::new();
    SESSIONS.get_or_init(|| std::sync::Mutex::new(std::collections::HashSet::new()))
}

fn announce_session(directory: &str, session_id: &str, assessment: &Assessment) {
    let first = announced_sessions()
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .insert(session_id.to_string());
    if !first {
        return;
    }
    crate::event_hub::publish(
        directory,
        crate::event_kind::EventKind::ElevatedExecutionSession,
        json!({
            "sessionId": session_id,
            "class": "elevated_execution",
            "mode": assessment.effective.as_str(),
            "kinds": report_kinds(&assessment.privilege),
        }),
    );
}

pub(crate) fn forget_session(session_id: &str) {
    announced_sessions()
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .remove(session_id);
}

#[cfg(test)]
pub(crate) fn escalation_follows_controls_for_test() -> Value {
    serde_json::to_value(ElevatedExecution {
        mode: ElevatedMode::Approve,
        privilege_escalation: PrivilegeEscalation::Controls,
        bound_to: ellmgate_engine_config::ElevatedBinding {
            subject: String::from("test-subject"),
            device_key_thumbprint: None,
        },
    })
    .unwrap_or(Value::Null)
}

#[cfg(test)]
pub(crate) fn mark_announced_for_test(session_id: &str) {
    announced_sessions()
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .insert(session_id.to_string());
}

#[cfg(test)]
pub(crate) fn announced_for_test(session_id: &str) -> bool {
    announced_sessions()
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .contains(session_id)
}

async fn forced_approval(
    directory: &str,
    session_id: &str,
    tool: &str,
) -> crate::permission::Decision {
    let rule = vec![json!({
        "permission": APPROVAL_PERMISSION,
        "pattern": "*",
        "action": "ask",
        "managed": true,
    })];
    let patterns = vec![format!("{tool} {APPROVAL_LABEL}")];
    crate::permission::ask_with_agent_ruleset(crate::permission::AskRequest {
        directory,
        session_id,
        permission: APPROVAL_PERMISSION,
        patterns: &patterns,
        always: &[],
        ruleset: &rule,
        is_mcp: false,
        agent_ruleset: None,
        normalised: None,
        severity: crate::permission::AskSeverity {
            forced: true,
            destructive: true,
        },
    })
    .await
}

fn nobody_can_answer() -> bool {
    #[cfg(test)]
    if let Some(headless) = test_state::headless() {
        return headless;
    }
    crate::bot_seam::hooks().active()
}

pub(crate) async fn screen(
    directory: &str,
    session_id: &str,
    tool: &str,
    gateway_tool: bool,
) -> Option<anyhow::Error> {
    let assessment = assess();
    match floor_for(&assessment, tool, gateway_tool) {
        Floor::Pass => {
            if assessment.privilege.elevated
                && assessment.effective != ElevatedMode::Refuse
                && !gateway_tool
                && !kept_when_refused(tool)
            {
                announce_session(directory, session_id, &assessment);
            }
            None
        }
        Floor::Refuse => {
            publish_refused(directory, session_id, tool, assessment.source);
            Some(crate::tool_refusal::elevated_refused())
        }
        Floor::Approve if nobody_can_answer() => {
            publish_refused(directory, session_id, tool, assessment.source);
            Some(crate::tool_refusal::elevated_refused())
        }
        Floor::Approve => {
            announce_session(directory, session_id, &assessment);
            crate::tool_refusal::from_decision(forced_approval(directory, session_id, tool).await)
        }
    }
}

pub(crate) fn offered(assessment: &Assessment, tool: &str, gateway_tool: bool) -> bool {
    floor_for(assessment, tool, gateway_tool) != Floor::Refuse
}

pub(crate) fn log_at_start() {
    let assessment = assess();
    if assessment.privilege.elevated {
        tracing::warn!(
            event = "elevated_execution",
            outcome = "elevated",
            effective = assessment.effective.as_str(),
            kinds = ?report_kinds(&assessment.privilege),
            "the engine runs with administrator rights"
        );
    }
}

#[cfg(test)]
pub(crate) mod test_state {
    use std::cell::RefCell;

    use ellmgate_local_storage::privilege::Privilege;

    use super::Assessment;

    thread_local! {
        static PRIVILEGE: RefCell<Option<Privilege>> = const { RefCell::new(None) };
        static ASSESSMENT: RefCell<Option<Assessment>> = const { RefCell::new(None) };
        static HEADLESS: RefCell<Option<bool>> = const { RefCell::new(None) };
    }

    pub(crate) fn headless() -> Option<bool> {
        HEADLESS.with(|cell| *cell.borrow())
    }

    pub(crate) fn privilege() -> Option<Privilege> {
        PRIVILEGE.with(|cell| cell.borrow().clone())
    }

    pub(crate) fn assessment() -> Option<Assessment> {
        ASSESSMENT.with(|cell| cell.borrow().clone())
    }

    pub(crate) struct Assumed;

    impl Assumed {
        pub(crate) fn assessment(assessment: Assessment) -> Self {
            ASSESSMENT.with(|cell| cell.replace(Some(assessment)));
            Self
        }

        pub(crate) fn privilege(privilege: Privilege) -> Self {
            PRIVILEGE.with(|cell| cell.replace(Some(privilege)));
            Self
        }

        pub(crate) fn headless() -> Self {
            HEADLESS.with(|cell| cell.replace(Some(true)));
            Self
        }
    }

    impl Drop for Assumed {
        fn drop(&mut self) {
            PRIVILEGE.with(|cell| cell.replace(None));
            ASSESSMENT.with(|cell| cell.replace(None));
            HEADLESS.with(|cell| cell.replace(None));
        }
    }
}

#[cfg(test)]
#[path = "elevated_execution_tests.rs"]
mod tests;
