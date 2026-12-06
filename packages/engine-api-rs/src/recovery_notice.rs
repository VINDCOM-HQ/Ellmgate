use serde::{Deserialize, Serialize};

use crate::common::List;
use crate::timestamp::Timestamp;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RecoveredStore {
    Sessions,
    ConfigTrust,
    DeviceCredential,
    ManagedSecrets,
    NetworkProxy,
    SignIn,
    Other,
}

impl RecoveredStore {
    pub fn from_store_name(name: &str) -> Self {
        match name {
            "local" => Self::Sessions,
            "config-trust" => Self::ConfigTrust,
            "device-credential" | "gateway-device-proof" => Self::DeviceCredential,
            "managed-secrets" => Self::ManagedSecrets,
            "network-proxy" => Self::NetworkProxy,
            "identity-cache" => Self::SignIn,
            _ => Self::Other,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RecoveryNoticeReason {
    KeyMalformed,
    KeyMissing,
    KeyRejected,
    IncompatibleData,
}

impl RecoveryNoticeReason {
    pub fn from_code(code: &str) -> Option<Self> {
        match code {
            "key_malformed" => Some(Self::KeyMalformed),
            "key_missing" => Some(Self::KeyMissing),
            "key_rejected" => Some(Self::KeyRejected),
            "incompatible_data" => Some(Self::IncompatibleData),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryNotice {
    pub store: RecoveredStore,
    pub reason: RecoveryNoticeReason,
    pub recovered_at: Timestamp,
    pub message: String,
}

pub type RecoveryNoticeList = List<RecoveryNotice>;
