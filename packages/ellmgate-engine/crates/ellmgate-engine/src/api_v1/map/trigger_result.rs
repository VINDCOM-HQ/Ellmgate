use ellmgate_engine_api::Timestamp;
use ellmgate_engine_api::harness::TriggerResult;

use super::harness::ran_in;
use crate::harness_triggers::history::Stored;

pub(crate) fn trigger_result(found: &Stored, conversation: &str) -> Option<TriggerResult> {
    let ran = ran_in(&found.properties, |session_id| {
        (session_id != conversation).then(|| conversation.to_string())
    })?;
    Some(TriggerResult {
        ran,
        created_at: Timestamp::from_millis(found.created_ms),
        message_id: found.after.clone(),
    })
}
