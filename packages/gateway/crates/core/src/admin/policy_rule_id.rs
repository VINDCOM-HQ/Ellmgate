use serde::{Deserialize, Deserializer};

pub const POLICY_RULE_ID_MAX_LEN: usize = 128;

fn inner_character(character: char) -> bool {
    character.is_ascii_alphanumeric() || matches!(character, '.' | '_' | ':' | '-')
}

#[must_use]
pub fn is_policy_rule_id(text: &str) -> bool {
    let mut characters = text.chars();
    let leads = characters
        .next()
        .is_some_and(|first| first.is_ascii_alphanumeric());
    leads && text.len() <= POLICY_RULE_ID_MAX_LEN && characters.all(inner_character)
}

pub(crate) fn optional_policy_rule_id<'de, D>(deserializer: D) -> Result<Option<String>, D::Error>
where
    D: Deserializer<'de>,
{
    match Option::<String>::deserialize(deserializer)? {
        Some(text) if !is_policy_rule_id(&text) => Err(serde::de::Error::custom(
            "a rule id is 1 to 128 ASCII letters, digits, '.', '_', ':' or '-' and starts with a letter or digit",
        )),
        other => Ok(other),
    }
}
