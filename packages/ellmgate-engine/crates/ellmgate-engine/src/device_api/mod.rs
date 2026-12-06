pub(crate) mod audit_batch;
pub(crate) mod bootstrap;
pub(crate) mod config_event;
pub(crate) mod heartbeat;

#[cfg(test)]
mod fixture_tests;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct DataBody<T> {
    pub data: T,
}

impl<T: serde::de::DeserializeOwned> DataBody<T> {
    pub(crate) fn decode(raw: &str) -> Option<T> {
        serde_json::from_str::<Self>(raw).ok().map(|body| body.data)
    }
}
