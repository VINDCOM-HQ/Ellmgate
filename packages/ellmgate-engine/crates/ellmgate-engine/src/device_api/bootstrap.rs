use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct BootstrapRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fresh_sign_in: Option<bool>,
}

impl BootstrapRequest {
    pub(crate) fn new(fresh_sign_in: bool) -> Self {
        Self {
            fresh_sign_in: fresh_sign_in.then_some(true),
        }
    }

    pub(crate) fn body(&self) -> Vec<u8> {
        serde_json::to_vec(self).unwrap_or_else(|_| b"{}".to_vec())
    }
}
