use std::collections::HashSet;

use serde::{Deserialize, Serialize};

use super::wire::{ConsoleUrl, SigningKey, Uuid, WireError, present};
use crate::config_signature::MAX_TRUSTED_KEYS;

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(try_from = "Vec<SigningKey>", into = "Vec<SigningKey>")]
pub(in crate::enrollment) struct PinnedKeys(Vec<SigningKey>);

impl TryFrom<Vec<SigningKey>> for PinnedKeys {
    type Error = WireError;

    fn try_from(keys: Vec<SigningKey>) -> Result<Self, Self::Error> {
        if keys.is_empty() || keys.len() > MAX_TRUSTED_KEYS {
            return Err(WireError::from_static(
                "pinned keys must hold between one and four keys",
            ));
        }
        let unique: HashSet<&str> = keys.iter().map(|key| key.kid.as_ref()).collect();
        if unique.len() != keys.len() {
            return Err(WireError::from_static("pinned key ids must be unique"));
        }
        Ok(Self(keys))
    }
}

impl From<PinnedKeys> for Vec<SigningKey> {
    fn from(value: PinnedKeys) -> Self {
        value.0
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(try_from = "String", into = "String")]
pub(in crate::enrollment) struct ProxyUrl(String);

impl TryFrom<String> for ProxyUrl {
    type Error = WireError;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        crate::network_proxy::canonical_url(&value)
            .map(Self)
            .map_err(|_| WireError::from_static("expected a valid proxy URL"))
    }
}

impl From<ProxyUrl> for String {
    fn from(value: ProxyUrl) -> Self {
        value.0
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(try_from = "Vec<String>", into = "Vec<String>")]
pub(in crate::enrollment) struct ProxyBypass(Vec<String>);

impl TryFrom<Vec<String>> for ProxyBypass {
    type Error = WireError;

    fn try_from(value: Vec<String>) -> Result<Self, Self::Error> {
        crate::network_proxy::canonical_bypass_list(&value)
            .map(Self)
            .map_err(|_| WireError::from_static("expected a valid proxy bypass list"))
    }
}

impl From<ProxyBypass> for Vec<String> {
    fn from(value: ProxyBypass) -> Self {
        value.0
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(try_from = "Vec<String>", into = "Vec<String>")]
pub(in crate::enrollment) struct TrustedCaCertificates(Vec<String>);

impl TryFrom<Vec<String>> for TrustedCaCertificates {
    type Error = WireError;

    fn try_from(value: Vec<String>) -> Result<Self, Self::Error> {
        crate::network_trust::canonical_pem_list(&serde_json::Value::from(value))
            .map(Self)
            .map_err(|_| WireError::from_static("expected one to ten PEM certificates"))
    }
}

impl From<TrustedCaCertificates> for Vec<String> {
    fn from(value: TrustedCaCertificates) -> Self {
        value.0
    }
}

fn allowed_by_default() -> bool {
    true
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(in crate::enrollment) struct EnrollmentPolicy {
    pub(in crate::enrollment) console_url: ConsoleUrl,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub(in crate::enrollment) expected_deployment_id: Option<Uuid>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub(in crate::enrollment) pinned_keys: Option<PinnedKeys>,
    #[serde(default = "allowed_by_default")]
    pub(in crate::enrollment) allow_user_enrollment: bool,
    #[serde(default = "allowed_by_default")]
    pub(in crate::enrollment) allow_user_unenroll: bool,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub(in crate::enrollment) proxy_url: Option<ProxyUrl>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub(in crate::enrollment) proxy_bypass: Option<ProxyBypass>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub(in crate::enrollment) trusted_ca_certificates: Option<TrustedCaCertificates>,
}
