use serde::Deserialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum QuotaRefusalCode {
    QuotaExceeded,
    AccountSuspended,
    EvalBudgetExhausted,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct QuotaCheck {
    pub allowed: bool,
    pub remaining_tokens: Option<i64>,
    pub code: Option<QuotaRefusalCode>,
    pub limit: Option<crate::quota::QuotaLimitWire>,
}

impl QuotaCheck {
    #[must_use]
    pub fn allowing() -> Self {
        Self {
            allowed: true,
            ..Self::default()
        }
    }

    #[must_use]
    pub fn is_account_suspended(&self) -> bool {
        self.code == Some(QuotaRefusalCode::AccountSuspended)
    }

    #[must_use]
    pub fn refusal(&self) -> crate::error::ForbiddenReason {
        if self.is_account_suspended() {
            return crate::error::ForbiddenReason::AccountSuspended;
        }
        crate::error::ForbiddenReason::Quota(self.denial())
    }

    #[must_use]
    pub fn denial(&self) -> crate::quota::QuotaDenial {
        let Some(limit) = self.limit.clone() else {
            return crate::quota::QuotaDenial::default();
        };
        let name = limit
            .name
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty());
        let blocked_until = crate::quota::normalise_blocked_until(limit.blocked_until.as_deref());
        crate::quota::QuotaDenial {
            name,
            kind: limit.kind,
            blocked_until,
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PolicyDecision {
    pub allow: bool,
}
