use serde_json::{Map, Value, json};

use crate::storage::Storage;

pub(crate) const MAX_TEXT_CHARS: usize = 2000;
pub(crate) const MAX_HALL_CHARS: usize = 64;
const DAY_MS: u64 = 24 * 60 * 60 * 1000;
const FALLBACK_HALL: &str = "general";
pub(crate) const DEFAULT_DIGEST_TOKENS: u64 = 200;
pub(crate) const MAX_DIGEST_TOKENS: u64 = 2000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum WriteRejection {
    Disabled,
    PolicyInvalid,
    EmptyText,
    TextTooLong,
    HallTooLong,
    ControlCharacters,
    HallDisallowed(String),
    CapReached(u64),
    SecretDetected(String),
    StorageUnavailable,
}

impl WriteRejection {
    pub(crate) fn code(&self) -> &'static str {
        match self {
            Self::Disabled => "disabled",
            Self::PolicyInvalid => "policy_invalid",
            Self::EmptyText => "empty_text",
            Self::TextTooLong => "text_too_long",
            Self::HallTooLong => "hall_too_long",
            Self::ControlCharacters => "control_characters",
            Self::HallDisallowed(_) => "hall_disallowed",
            Self::CapReached(_) => "cap_reached",
            Self::SecretDetected(_) => "secret_detected",
            Self::StorageUnavailable => "storage_unavailable",
        }
    }
}

impl std::fmt::Display for WriteRejection {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Disabled => {
                formatter.write_str("Long-term memory is not enabled in this workspace")
            }
            Self::PolicyInvalid => formatter
                .write_str("The memory policy could not be read, so memory writes are refused"),
            Self::EmptyText => formatter.write_str("The fact is empty"),
            Self::TextTooLong => write!(
                formatter,
                "The fact is longer than {MAX_TEXT_CHARS} characters"
            ),
            Self::HallTooLong => write!(
                formatter,
                "The hall name is longer than {MAX_HALL_CHARS} characters"
            ),
            Self::ControlCharacters => {
                formatter.write_str("The fact or hall contains control characters")
            }
            Self::HallDisallowed(hall) => {
                write!(formatter, "Memory hall \"{hall}\" is disallowed by policy")
            }
            Self::CapReached(limit) => write!(
                formatter,
                "Memory cap reached: policy allows at most {limit} facts per workspace"
            ),
            Self::SecretDetected(summary) => write!(
                formatter,
                "Facts that look like secrets are never stored. {summary}"
            ),
            Self::StorageUnavailable => formatter.write_str("Memory storage is unavailable"),
        }
    }
}

pub(crate) struct NewFact<'a> {
    pub hall: &'a str,
    pub text: &'a str,
    pub source_session: Option<&'a str>,
    pub source_message: Option<&'a str>,
}

#[derive(Debug)]
pub(crate) struct MemoryPolicy {
    retention_days: u64,
    max_facts: u64,
    disallowed_halls: Vec<String>,
    digest_tokens: u64,
}

impl Default for MemoryPolicy {
    fn default() -> Self {
        Self {
            retention_days: 0,
            max_facts: 0,
            disallowed_halls: Vec::new(),
            digest_tokens: DEFAULT_DIGEST_TOKENS,
        }
    }
}

fn digest_budget(policy: &Map<String, Value>) -> Result<u64, WriteRejection> {
    match policy.get("digestTokens") {
        None | Some(Value::Null) => Ok(DEFAULT_DIGEST_TOKENS),
        Some(value) => value
            .as_u64()
            .filter(|tokens| *tokens <= MAX_DIGEST_TOKENS)
            .ok_or(WriteRejection::PolicyInvalid),
    }
}

fn whole_number(policy: &Map<String, Value>, key: &str) -> Result<u64, WriteRejection> {
    match policy.get(key) {
        None | Some(Value::Null) => Ok(0),
        Some(value) => value.as_u64().ok_or(WriteRejection::PolicyInvalid),
    }
}

fn hall_list(policy: &Map<String, Value>) -> Result<Vec<String>, WriteRejection> {
    match policy.get("disallowedHalls") {
        None | Some(Value::Null) => Ok(Vec::new()),
        Some(Value::Array(entries)) => entries
            .iter()
            .map(|entry| {
                entry
                    .as_str()
                    .map(normalize_hall)
                    .ok_or(WriteRejection::PolicyInvalid)
            })
            .collect(),
        Some(_) => Err(WriteRejection::PolicyInvalid),
    }
}

impl MemoryPolicy {
    pub(crate) fn from_config(config: &Value) -> Result<Self, WriteRejection> {
        let policy = match config.get("memoryPolicy") {
            None | Some(Value::Null) => None,
            Some(Value::Object(policy)) => Some(policy),
            Some(_) => return Err(WriteRejection::PolicyInvalid),
        };
        if !super::is_enabled(config) {
            return Err(WriteRejection::Disabled);
        }
        let Some(policy) = policy else {
            return Ok(Self::default());
        };
        Ok(Self {
            retention_days: whole_number(policy, "retentionDays")?,
            max_facts: whole_number(policy, "maxFactsPerWorkspace")?,
            disallowed_halls: hall_list(policy)?,
            digest_tokens: digest_budget(policy)?,
        })
    }

    pub(crate) fn disallowed_halls(&self) -> &[String] {
        &self.disallowed_halls
    }

    pub(crate) fn digest_tokens(&self) -> u64 {
        self.digest_tokens
    }

    pub(crate) fn ttl_from(&self, now: u64) -> Option<u64> {
        (self.retention_days > 0)
            .then(|| now.saturating_add(self.retention_days.saturating_mul(DAY_MS)))
    }

    fn check_hall(&self, hall: &str) -> Result<(), WriteRejection> {
        if self.disallowed_halls.iter().any(|entry| entry == hall) {
            return Err(WriteRejection::HallDisallowed(hall.to_string()));
        }
        Ok(())
    }

    fn check_capacity(&self, storage: &Storage, workspace: &str) -> Result<(), WriteRejection> {
        if self.max_facts == 0 {
            return Ok(());
        }
        super::prune_expired(storage, workspace);
        let count = storage
            .repository()
            .and_then(|repository| repository.memory_fact_count(workspace))
            .map_err(|_| WriteRejection::StorageUnavailable)?;
        if count >= self.max_facts {
            return Err(WriteRejection::CapReached(self.max_facts));
        }
        Ok(())
    }
}

pub(crate) fn normalize_hall(hall: &str) -> String {
    let mapped: String = hall
        .trim()
        .to_lowercase()
        .chars()
        .map(|character| {
            if character.is_ascii_lowercase() || character.is_ascii_digit() || character == '_' {
                character
            } else {
                '_'
            }
        })
        .collect();
    if mapped.is_empty() {
        String::from(FALLBACK_HALL)
    } else {
        mapped
    }
}

fn has_forbidden_control(text: &str) -> bool {
    text.chars()
        .any(|character| character.is_control() && character != '\n' && character != '\t')
}

fn validated_text(raw: &str) -> Result<&str, WriteRejection> {
    let text = raw.trim();
    if text.is_empty() {
        return Err(WriteRejection::EmptyText);
    }
    if text.chars().count() > MAX_TEXT_CHARS {
        return Err(WriteRejection::TextTooLong);
    }
    if has_forbidden_control(text) {
        return Err(WriteRejection::ControlCharacters);
    }
    Ok(text)
}

fn validated_hall(raw: &str) -> Result<String, WriteRejection> {
    let hall = raw.trim();
    if hall.chars().count() > MAX_HALL_CHARS {
        return Err(WriteRejection::HallTooLong);
    }
    if hall.chars().any(char::is_control) {
        return Err(WriteRejection::ControlCharacters);
    }
    Ok(normalize_hall(hall))
}

fn credential_rejection(text: &str, config: &Value) -> Option<WriteRejection> {
    crate::security_seam::memory_rejection(text, config).map(WriteRejection::SecretDetected)
}

fn build_fact(
    id: &str,
    workspace: &str,
    hall: String,
    text: &str,
    fact: &NewFact<'_>,
    ttl: Option<u64>,
) -> Value {
    let now = crate::clock::now_ms();
    let mut record = Map::new();
    record.insert(String::from("id"), Value::String(id.to_string()));
    record.insert(
        String::from("workspace"),
        Value::String(workspace.to_string()),
    );
    record.insert(String::from("hall"), Value::String(hall));
    record.insert(String::from("text"), Value::String(text.to_string()));
    if let Some(session) = fact.source_session {
        record.insert(
            String::from("sourceSessionId"),
            Value::String(session.to_string()),
        );
    }
    if let Some(message) = fact.source_message {
        record.insert(
            String::from("sourceMessageId"),
            Value::String(message.to_string()),
        );
    }
    record.insert(String::from("createdAt"), json!(now));
    record.insert(String::from("updatedAt"), json!(now));
    if let Some(ttl) = ttl {
        record.insert(String::from("ttlAt"), json!(ttl));
    }
    Value::Object(record)
}

fn new_fact_id() -> String {
    let uuid = crate::id_mint::uuid_v4().replace('-', "");
    format!("mem_{}", uuid.chars().take(16).collect::<String>())
}

pub(crate) fn remember(
    storage: &Storage,
    config: &Value,
    workspace: &str,
    fact: &NewFact<'_>,
) -> Result<Value, WriteRejection> {
    let policy = MemoryPolicy::from_config(config)?;
    let text = validated_text(fact.text)?;
    let hall = validated_hall(fact.hall)?;
    if let Some(rejection) = credential_rejection(text, config)
        .or_else(|| credential_rejection(fact.hall.trim(), config))
    {
        return Err(rejection);
    }
    policy.check_hall(&hall)?;
    policy.check_capacity(storage, workspace)?;
    let id = new_fact_id();
    let record = build_fact(
        &id,
        workspace,
        hall,
        text,
        fact,
        policy.ttl_from(crate::clock::now_ms()),
    );
    storage
        .repository()
        .and_then(|repository| repository.put_memory_fact(workspace, &record))
        .map_err(|_| WriteRejection::StorageUnavailable)?;
    Ok(record)
}

#[cfg(test)]
#[path = "write_tests.rs"]
mod tests;
