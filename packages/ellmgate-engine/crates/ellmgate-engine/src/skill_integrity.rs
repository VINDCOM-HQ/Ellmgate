use std::path::Path;

use serde_json::{Map, Value};
use sha2::{Digest, Sha256};

pub(crate) const DIGESTS_FIELD: &str = "digests";

pub(crate) fn digest(content: &[u8]) -> String {
    hex::encode(Sha256::digest(content))
}

pub(crate) fn manifest<'a>(skills: impl IntoIterator<Item = (&'a str, &'a str)>) -> Value {
    Value::Object(
        skills
            .into_iter()
            .map(|(name, markdown)| (name.to_string(), Value::String(digest(markdown.as_bytes()))))
            .collect::<Map<String, Value>>(),
    )
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Manifest {
    Unlisted,
    Listed(Map<String, Value>),
}

impl Manifest {
    pub(crate) fn from_skills_config(skills: Option<&Value>) -> Self {
        match skills
            .and_then(|skills| skills.get(DIGESTS_FIELD))
            .and_then(Value::as_object)
        {
            Some(digests) => Self::Listed(digests.clone()),
            None => Self::Unlisted,
        }
    }
}

fn expected_digest<'a>(digests: &'a Map<String, Value>, name: &str) -> Option<&'a str> {
    digests
        .iter()
        .find(|(listed, _)| listed.eq_ignore_ascii_case(name))
        .and_then(|(_, value)| value.as_str())
}

pub(crate) fn constant_time_eq(left: &str, right: &str) -> bool {
    left.len() == right.len()
        && left
            .bytes()
            .zip(right.bytes())
            .fold(0u8, |diff, (a, b)| diff | (a ^ b))
            == 0
}

pub(crate) fn skill_is_trusted(
    skill_file: &Path,
    manifest: &Manifest,
    requires_manifest: bool,
) -> bool {
    let digests = match manifest {
        Manifest::Listed(digests) => digests,
        Manifest::Unlisted => return !requires_manifest,
    };
    let Some(name) = skill_file
        .parent()
        .and_then(Path::file_name)
        .and_then(|name| name.to_str())
    else {
        return false;
    };
    let Some(expected) = expected_digest(digests, name) else {
        return false;
    };
    std::fs::read(skill_file)
        .map(|bytes| constant_time_eq(&digest(&bytes), expected))
        .unwrap_or(false)
}

#[cfg(test)]
#[path = "skill_integrity_tests.rs"]
mod tests;
