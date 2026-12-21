use serde_json::Value;

use crate::event_hub::Notice;
use crate::event_kind::EventKind;

const CHECK_ACTION: &str = "run_script";
const PASSED: &str = "passed";
const FAILED: &str = "failed";

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct CheckCounts {
    pub passed: u32,
    pub failed: u32,
    pub last_failed: bool,
}

impl CheckCounts {
    pub(crate) fn record(&mut self, passed: bool) {
        if passed {
            self.passed = self.passed.saturating_add(1);
        } else {
            self.failed = self.failed.saturating_add(1);
        }
        self.last_failed = !passed;
    }
}

pub(crate) fn check_result(notice: &Notice) -> Option<(String, bool)> {
    if notice.kind != Some(EventKind::HarnessTriggerRan) {
        return None;
    }
    let properties = notice.payload.get("properties")?;
    if properties.get("action").and_then(Value::as_str) != Some(CHECK_ACTION) {
        return None;
    }
    let passed = match properties.get("outcome").and_then(Value::as_str)? {
        PASSED => true,
        FAILED => false,
        _ => return None,
    };
    let session_id = properties.get("sessionId")?.as_str()?.to_string();
    Some((session_id, passed))
}

#[cfg(test)]
#[path = "checks_tests.rs"]
mod tests;
