use serde::{Deserialize, Serialize};

use super::record::VerifiedRecord;
use crate::config_signature::{
    MAX_TRUSTED_KEYS, PublicKey, derive_kid, kid_well_formed, public_key_well_formed,
};

pub(crate) const ANCHOR_VERSION: u8 = 2;
pub(crate) const MAX_RETIRED_ENROLLMENTS: usize = 16;
const MAX_DEPLOYMENT_ID_LEN: usize = 128;
const MAX_USER_ID_LEN: usize = 256;

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct PinnedFrom {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) enrollment_id: Option<String>,
    pub(crate) kid: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) enrolled_at: Option<u64>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TrustAnchor {
    pub(crate) v: u8,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) deployment_id: Option<String>,
    pub(crate) keys: Vec<PublicKey>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) user_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) pinned_from: Option<PinnedFrom>,
    #[serde(default)]
    pub(crate) issued_at: u64,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) retired_enrollments: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) recovery: Option<PublicKey>,
}

#[derive(Debug, Eq, PartialEq)]
pub(crate) enum Commit {
    Write(TrustAnchor),
    Keep(TrustAnchor),
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum CommitRefused {
    DeploymentChanged,
    Superseded,
}

impl std::fmt::Display for CommitRefused {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::DeploymentChanged => {
                f.write_str("the trust anchor is bound to a different deployment")
            }
            Self::Superseded => f.write_str(
                "the trust anchor changed while the response was being verified; retry the request",
            ),
        }
    }
}

impl std::error::Error for CommitRefused {}

pub(crate) fn is_enrollment_id(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 36
        && bytes.iter().enumerate().all(|(index, byte)| match index {
            8 | 13 | 18 | 23 => *byte == b'-',
            _ => byte.is_ascii_digit() || (b'a'..=b'f').contains(byte),
        })
}

fn bounded_text(value: Option<&str>, max: usize) -> bool {
    value.is_none_or(|text| !text.is_empty() && text.chars().count() <= max)
}

fn pinned_from_valid(pinned: &PinnedFrom) -> bool {
    pinned.enrollment_id.as_deref().is_none_or(is_enrollment_id) && kid_well_formed(&pinned.kid)
}

fn recovery_valid(key: &PublicKey) -> bool {
    public_key_well_formed(key) && derive_kid(&key.public_key).as_deref() == Some(key.kid.as_str())
}

fn committed_recovery(
    stored: Option<&TrustAnchor>,
    basis: Option<&TrustAnchor>,
    verified: Option<PublicKey>,
) -> Option<PublicKey> {
    let Some(pinned) = stored.and_then(|anchor| anchor.recovery.clone()) else {
        return verified;
    };
    let verified_against_pinned =
        basis.and_then(|anchor| anchor.recovery.as_ref()) == Some(&pinned);
    match verified {
        Some(next) if verified_against_pinned => Some(next),
        _ => Some(pinned),
    }
}

fn retire(previous: Option<&TrustAnchor>) -> Vec<String> {
    let Some(previous) = previous else {
        return Vec::new();
    };
    let mut retired = previous.retired_enrollments.clone();
    if let Some(id) = previous
        .pinned_from
        .as_ref()
        .and_then(|pinned| pinned.enrollment_id.clone())
        && !retired.contains(&id)
    {
        retired.push(id);
    }
    let excess = retired.len().saturating_sub(MAX_RETIRED_ENROLLMENTS);
    retired.split_off(excess)
}

impl TrustAnchor {
    pub(crate) fn from_key(key: PublicKey) -> Self {
        Self {
            v: ANCHOR_VERSION,
            deployment_id: None,
            pinned_from: Some(PinnedFrom {
                enrollment_id: None,
                kid: key.kid.clone(),
                enrolled_at: None,
            }),
            keys: vec![key],
            user_id: None,
            issued_at: 0,
            retired_enrollments: Vec::new(),
            recovery: None,
        }
    }

    pub(crate) fn from_record(record: &VerifiedRecord, previous: Option<&TrustAnchor>) -> Self {
        let same_deployment = previous
            .filter(|anchor| anchor.deployment_id.as_deref() == Some(&record.deployment_id));
        Self {
            v: ANCHOR_VERSION,
            deployment_id: Some(record.deployment_id.clone()),
            keys: vec![record.key.clone()],
            user_id: None,
            pinned_from: Some(PinnedFrom {
                enrollment_id: Some(record.enrollment_id.clone()),
                kid: record.key.kid.clone(),
                enrolled_at: Some(record.enrolled_at),
            }),
            issued_at: same_deployment.map_or(0, |anchor| anchor.issued_at),
            retired_enrollments: retire(previous),
            recovery: same_deployment.and_then(|anchor| anchor.recovery.clone()),
        }
    }

    pub(crate) fn is_valid(&self) -> bool {
        self.v == ANCHOR_VERSION
            && !self.keys.is_empty()
            && self.keys.len() <= MAX_TRUSTED_KEYS
            && self.keys.iter().all(public_key_well_formed)
            && bounded_text(self.deployment_id.as_deref(), MAX_DEPLOYMENT_ID_LEN)
            && bounded_text(self.user_id.as_deref(), MAX_USER_ID_LEN)
            && self.pinned_from.as_ref().is_none_or(pinned_from_valid)
            && self.retired_enrollments.len() <= MAX_RETIRED_ENROLLMENTS
            && self
                .retired_enrollments
                .iter()
                .all(|id| is_enrollment_id(id))
            && self.recovery.as_ref().is_none_or(recovery_valid)
    }

    pub(crate) fn enrollment_id(&self) -> Option<&str> {
        self.pinned_from
            .as_ref()
            .and_then(|pinned| pinned.enrollment_id.as_deref())
    }

    pub(crate) fn accepts_reroot_to(&self, record: &VerifiedRecord) -> bool {
        if self.enrollment_id() == Some(record.enrollment_id.as_str())
            || self.retired_enrollments.contains(&record.enrollment_id)
        {
            return false;
        }
        self.pinned_from
            .as_ref()
            .and_then(|pinned| pinned.enrolled_at)
            .is_none_or(|enrolled_at| record.enrolled_at > enrolled_at)
    }
}

pub(crate) fn commit(
    stored: Option<&TrustAnchor>,
    basis: Option<&TrustAnchor>,
    verified: TrustAnchor,
) -> Result<Commit, CommitRefused> {
    if let Some(stored) = stored {
        if stored.enrollment_id() != basis.and_then(TrustAnchor::enrollment_id) {
            return Err(CommitRefused::Superseded);
        }
        if stored
            .deployment_id
            .as_deref()
            .is_some_and(|bound| verified.deployment_id.as_deref() != Some(bound))
        {
            return Err(CommitRefused::DeploymentChanged);
        }
        if stored.deployment_id.is_some() && verified.issued_at < stored.issued_at {
            return Ok(Commit::Keep(stored.clone()));
        }
    }
    let origin = stored.or(basis);
    let pinned_from = origin
        .and_then(|anchor| anchor.pinned_from.clone())
        .or_else(|| verified.pinned_from.clone())
        .or_else(|| {
            verified.keys.first().map(|key| PinnedFrom {
                enrollment_id: None,
                kid: key.kid.clone(),
                enrolled_at: None,
            })
        });
    let retired_enrollments = origin
        .map(|anchor| anchor.retired_enrollments.clone())
        .unwrap_or_default();
    let recovery = committed_recovery(stored, basis, verified.recovery.clone());
    Ok(Commit::Write(TrustAnchor {
        v: ANCHOR_VERSION,
        pinned_from,
        retired_enrollments,
        recovery,
        ..verified
    }))
}

#[cfg(test)]
#[path = "anchor_tests.rs"]
mod tests;
