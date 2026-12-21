use crate::harness_triggers::StepScope;

use super::events::TriggerEvent;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum ActionOutcome {
    Passed,
    Failed { exit: i32 },
    Refused(String),
    Rejected,
    Delegated { child: String },
    Reminded,
    Skipped(&'static str),
}

impl ActionOutcome {
    pub(crate) fn code(&self) -> &str {
        match self {
            Self::Passed => "passed",
            Self::Failed { .. } => "failed",
            Self::Refused(code) => code,
            Self::Rejected => "rejected",
            Self::Delegated { .. } => "delegated",
            Self::Reminded => "reminded",
            Self::Skipped(code) => code,
        }
    }

    pub(crate) const fn fired(&self) -> bool {
        matches!(
            self,
            Self::Passed | Self::Failed { .. } | Self::Delegated { .. } | Self::Reminded
        )
    }

    pub(crate) const fn needs_attention(&self) -> bool {
        matches!(
            self,
            Self::Failed { .. } | Self::Delegated { .. } | Self::Reminded
        )
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum ActionKind {
    Script,
    Delegate,
    Remind,
}

impl ActionKind {
    pub(crate) const fn name(&self) -> &'static str {
        match self {
            Self::Script => "run_script",
            Self::Delegate => "delegate_check",
            Self::Remind => "remind",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ActionResult {
    pub(crate) id: String,
    pub(crate) event: TriggerEvent,
    pub(crate) kind: ActionKind,
    pub(crate) name: String,
    pub(crate) index: u32,
    pub(crate) outcome: ActionOutcome,
    pub(crate) detail: String,
    pub(crate) finished_ms: u64,
}

impl ActionResult {
    pub(crate) fn subject(&self) -> String {
        format!("{}:{}:{}", self.event.name(), self.kind.name(), self.name)
    }

    pub(crate) fn label(&self) -> String {
        super::label::text(&self.name, self.event.name())
    }
}

pub(crate) struct ActionContext<'s, 'a> {
    pub(crate) scope: &'s StepScope<'a>,
    pub(crate) event: &'s TriggerEvent,
}

impl ActionContext<'_, '_> {
    pub(crate) fn stopped(&self) -> bool {
        crate::abort::stop_requested(self.scope.abort, self.scope.session_id)
    }
}
