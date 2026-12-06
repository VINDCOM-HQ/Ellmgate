use ellmgate_engine_api::Timestamp;
use serde::{Deserialize, Serialize};

pub(crate) const EVENTS_PATH: &str = "/api/v1/device/events";
pub(crate) const CONFIG_CHANGED_EVENT: &str = "config.changed";
const MAX_SOURCE_LEN: usize = 64;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ConfigChangedEvent {
    pub source: String,
    pub changed_at: Timestamp,
}

impl ConfigChangedEvent {
    pub(crate) fn decode(raw: &str) -> Option<Self> {
        let event = serde_json::from_str::<Self>(raw).ok()?;
        event.has_valid_source().then_some(event)
    }

    fn has_valid_source(&self) -> bool {
        !self.source.is_empty()
            && self.source.len() <= MAX_SOURCE_LEN
            && self
                .source
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
    }
}
