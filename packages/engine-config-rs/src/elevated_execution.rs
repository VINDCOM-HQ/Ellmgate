use serde::{Deserialize, Serialize};

pub const DEVICE_KEY_THUMBPRINT_LEN: usize = 43;
pub const BOUND_SUBJECT_MAX_LEN: usize = 512;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ElevatedMode {
    Refuse,
    Approve,
    Allow,
}

impl ElevatedMode {
    pub const ALL: [&'static str; 3] = ["refuse", "approve", "allow"];

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Refuse => "refuse",
            Self::Approve => "approve",
            Self::Allow => "allow",
        }
    }

    const fn strictness(self) -> u8 {
        match self {
            Self::Allow => 0,
            Self::Approve => 1,
            Self::Refuse => 2,
        }
    }

    pub const fn stricter(self, other: Self) -> Self {
        if other.strictness() > self.strictness() {
            other
        } else {
            self
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PrivilegeEscalation {
    Deny,
    Controls,
}

impl PrivilegeEscalation {
    pub const ALL: [&'static str; 2] = ["deny", "controls"];
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ElevatedBinding {
    pub subject: String,
    pub device_key_thumbprint: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ElevatedExecution {
    pub mode: ElevatedMode,
    pub privilege_escalation: PrivilegeEscalation,
    pub bound_to: ElevatedBinding,
}

pub fn is_device_key_thumbprint(value: &str) -> bool {
    value.len() == DEVICE_KEY_THUMBPRINT_LEN
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

pub fn is_bound_subject(value: &str) -> bool {
    !value.is_empty() && value.chars().count() <= BOUND_SUBJECT_MAX_LEN
}

impl ElevatedExecution {
    pub fn grants(&self) -> bool {
        self.mode != ElevatedMode::Refuse
    }

    pub fn bound_to(&self, subject: &str, device_key_thumbprint: &str) -> bool {
        self.bound_to.subject == subject
            && self.bound_to.device_key_thumbprint.as_deref() == Some(device_key_thumbprint)
    }
}

#[cfg(test)]
#[path = "elevated_execution_tests.rs"]
mod tests;
