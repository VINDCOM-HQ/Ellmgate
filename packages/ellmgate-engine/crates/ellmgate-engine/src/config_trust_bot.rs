use crate::config_signature::{PublicKey, TrustAnchor};
use crate::enrollment::policy::PolicyInput;
use crate::enrollment::record::VerifiedRecord;

use super::TrustInputs;

#[derive(Debug)]
pub(crate) struct BotTrustUnpinned(&'static str);

impl std::fmt::Display for BotTrustUnpinned {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "a bot host trusts only a pinned machine enrolment policy, and first-use trust is never allowed: {}",
            self.0
        )
    }
}

impl std::error::Error for BotTrustUnpinned {}

#[cfg(test)]
pub(crate) fn unpinned_for_tests() -> anyhow::Error {
    anyhow::Error::new(BotTrustUnpinned("no pinned policy"))
}

impl TrustInputs {
    pub(super) fn require_bot_pin(&self) -> Result<(), BotTrustUnpinned> {
        if !self.bot_mode.is_bot() {
            return Ok(());
        }
        let policy = match &self.policy {
            PolicyInput::Absent => {
                return Err(BotTrustUnpinned("the machine enrolment policy is missing"));
            }
            PolicyInput::Rejected => {
                return Err(BotTrustUnpinned(
                    "the machine enrolment policy cannot be used",
                ));
            }
            PolicyInput::Usable(policy) => policy,
        };
        if policy.pinned_keys.is_empty() {
            return Err(BotTrustUnpinned(
                "the machine enrolment policy pins no config signing keys",
            ));
        }
        if policy.expected_deployment_id.is_none() {
            return Err(BotTrustUnpinned(
                "the machine enrolment policy names no expected deployment",
            ));
        }
        if policy.allow_user_enrollment {
            return Err(BotTrustUnpinned(
                "the machine enrolment policy allows user enrolment",
            ));
        }
        Ok(())
    }

    fn pins(&self, key: &PublicKey) -> bool {
        self.policy
            .usable()
            .is_some_and(|policy| policy.pinned_keys.contains(key))
    }

    fn expects(&self, deployment: &str) -> bool {
        self.expected_deployment()
            .is_some_and(|expected| expected == deployment)
    }

    pub(super) fn admits_machine_record(&self, record: &VerifiedRecord) -> bool {
        !self.bot_mode.is_bot() || (self.expects(&record.deployment_id) && self.pins(&record.key))
    }

    pub(super) fn admits_reroot_target(&self, anchor: &TrustAnchor) -> bool {
        !self.bot_mode.is_bot()
            || (anchor
                .deployment_id
                .as_deref()
                .is_some_and(|deployment| self.expects(deployment))
                && !anchor.keys.is_empty()
                && anchor.keys.iter().all(|key| self.pins(key)))
    }

    pub(super) fn admits_stored(&self, anchor: &TrustAnchor) -> Result<(), BotTrustUnpinned> {
        let mismatched = self.bot_mode.is_bot()
            && anchor
                .deployment_id
                .as_ref()
                .is_some_and(|bound| Some(bound) != self.expected_deployment().as_ref());
        if mismatched {
            return Err(BotTrustUnpinned(
                "the stored trust anchor is bound to a different deployment",
            ));
        }
        Ok(())
    }
}
