use ellmgate_engine_api::block::RefusalClass;
use ellmgate_engine_api::settings::{ElevatedExecutionMode, ExecutionStatus};

use super::*;

pub const ELEVATED_BANNER_TITLE: &str = "Running with administrator rights";
pub const ELEVATED_REFUSE_TEXT: &str = "Ellmgate is running with administrator rights, so your organisation has turned off commands and local files. Close Ellmgate and start it as a normal user. If this machine must run elevated, ask your administrator to allow it for this device.";
pub const ELEVATED_APPROVE_TEXT: &str = "Ellmgate is running with administrator rights. Your organisation allows commands and local files with approval, so every tool call asks you first.";
pub const ELEVATED_ALLOW_TEXT: &str = "Ellmgate is running with administrator rights. Your organisation allows commands and local files to run with those rights.";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BannerTone {
    Warning,
    Calm,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ElevatedBanner {
    pub title: &'static str,
    pub body: &'static str,
    pub tone: BannerTone,
}

pub fn elevated_banner_for(execution: &ExecutionStatus) -> Option<ElevatedBanner> {
    if !execution.elevated {
        return None;
    }
    let (body, tone) = match execution.effective {
        ElevatedExecutionMode::Refuse => (ELEVATED_REFUSE_TEXT, BannerTone::Warning),
        ElevatedExecutionMode::Approve => (ELEVATED_APPROVE_TEXT, BannerTone::Calm),
        ElevatedExecutionMode::Allow => (ELEVATED_ALLOW_TEXT, BannerTone::Calm),
    };
    Some(ElevatedBanner {
        title: ELEVATED_BANNER_TITLE,
        body,
        tone,
    })
}

impl AppState {
    pub fn elevated_banner(&self) -> Option<ElevatedBanner> {
        self.execution.as_ref().and_then(elevated_banner_for)
    }

    pub(crate) fn engine_refuses_elevated(&self) -> bool {
        self.execution.as_ref().is_none_or(|execution| {
            execution.elevated && execution.effective == ElevatedExecutionMode::Refuse
        })
    }

    pub(crate) fn retry_offered(&self, class: Option<RefusalClass>) -> bool {
        class != Some(RefusalClass::ElevatedExecution) || !self.engine_refuses_elevated()
    }
}

#[cfg(test)]
#[path = "elevated_banner_tests.rs"]
mod tests;
