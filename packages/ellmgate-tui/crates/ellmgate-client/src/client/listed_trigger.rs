use ellmgate_engine_api::Timestamp;
use ellmgate_engine_api::harness::HarnessTriggerRanEvent;
use serde::{Deserialize, Deserializer};

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListedTriggerResult {
    #[serde(flatten)]
    pub ran: HarnessTriggerRanEvent,
    #[serde(default, deserialize_with = "readable_time")]
    pub created_at: Option<Timestamp>,
    #[serde(default)]
    pub message_id: Option<String>,
}

fn readable_time<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<Timestamp>, D::Error> {
    let raw = serde_json::Value::deserialize(deserializer)?;
    Ok(raw.as_str().and_then(|text| Timestamp::parse(text).ok()))
}
