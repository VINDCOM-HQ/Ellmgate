use std::fmt;
use std::str::FromStr;

use serde::{Deserialize, Serialize};

pub const RULE_ID_MAX_LEN: usize = 128;
pub const RULE_ID_PATTERN: &str = "^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$";

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct RuleId(String);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct InvalidRuleId;

impl fmt::Display for InvalidRuleId {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(
            "a rule id is 1 to 128 ASCII letters, digits, '.', '_', ':' or '-' and starts with a letter or digit",
        )
    }
}

impl std::error::Error for InvalidRuleId {}

fn inner_character(character: char) -> bool {
    character.is_ascii_alphanumeric() || matches!(character, '.' | '_' | ':' | '-')
}

impl RuleId {
    pub fn is_valid(text: &str) -> bool {
        let mut characters = text.chars();
        let leads = characters
            .next()
            .is_some_and(|first| first.is_ascii_alphanumeric());
        leads && text.len() <= RULE_ID_MAX_LEN && characters.all(inner_character)
    }

    pub fn parse(text: &str) -> Result<Self, InvalidRuleId> {
        if Self::is_valid(text) {
            Ok(Self(text.to_string()))
        } else {
            Err(InvalidRuleId)
        }
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl TryFrom<String> for RuleId {
    type Error = InvalidRuleId;

    fn try_from(text: String) -> Result<Self, Self::Error> {
        if Self::is_valid(&text) {
            Ok(Self(text))
        } else {
            Err(InvalidRuleId)
        }
    }
}

impl TryFrom<&str> for RuleId {
    type Error = InvalidRuleId;

    fn try_from(text: &str) -> Result<Self, Self::Error> {
        Self::parse(text)
    }
}

impl FromStr for RuleId {
    type Err = InvalidRuleId;

    fn from_str(text: &str) -> Result<Self, Self::Err> {
        Self::parse(text)
    }
}

impl From<RuleId> for String {
    fn from(id: RuleId) -> Self {
        id.0
    }
}

impl AsRef<str> for RuleId {
    fn as_ref(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for RuleId {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}
