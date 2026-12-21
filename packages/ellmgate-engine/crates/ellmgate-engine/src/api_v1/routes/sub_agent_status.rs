use ellmgate_engine_api::sub_agent::SubAgentStatus;
use ellmgate_engine_api::turn_error::TurnErrorCode;
use serde_json::Value;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Ending {
    NoReply,
    Unfinished,
    Completed,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Facts {
    pub admitted: bool,
    pub busy: bool,
    pub asking: bool,
    pub ending: Ending,
    pub parent_busy: bool,
}

fn live(facts: &Facts) -> SubAgentStatus {
    if facts.asking {
        SubAgentStatus::Waiting
    } else if facts.busy {
        SubAgentStatus::Running
    } else {
        SubAgentStatus::Queued
    }
}

pub(crate) fn status(facts: &Facts) -> SubAgentStatus {
    if facts.admitted || facts.busy {
        return live(facts);
    }
    match facts.ending {
        Ending::Completed => SubAgentStatus::Finished,
        Ending::Failed => SubAgentStatus::Failed,
        Ending::NoReply if facts.parent_busy => SubAgentStatus::Queued,
        Ending::Cancelled | Ending::NoReply | Ending::Unfinished => SubAgentStatus::Stopped,
    }
}

fn info(entry: &Value) -> &Value {
    entry.get("info").unwrap_or(entry)
}

fn reply_ending(reply: &Value) -> Ending {
    match reply.get("error").filter(|error| error.is_object()) {
        Some(error)
            if crate::api_v1::turn_error::from_internal(error).code == TurnErrorCode::Cancelled =>
        {
            Ending::Cancelled
        }
        Some(_) => Ending::Failed,
        None if reply
            .get("time")
            .and_then(|time| time.get("completed"))
            .is_some_and(|completed| !completed.is_null()) =>
        {
            Ending::Completed
        }
        None => Ending::Unfinished,
    }
}

pub(crate) fn ending_of(transcript: &[Value]) -> Ending {
    transcript
        .iter()
        .rev()
        .map(info)
        .find(|reply| reply.get("role").and_then(Value::as_str) == Some("assistant"))
        .map_or(Ending::NoReply, reply_ending)
}

pub(crate) fn agent_of(transcript: &[Value]) -> Option<String> {
    transcript
        .iter()
        .rev()
        .map(info)
        .filter_map(|message| message.get("agent").and_then(Value::as_str))
        .find(|agent| !agent.is_empty())
        .map(str::to_string)
}

#[cfg(test)]
#[path = "sub_agent_status_tests.rs"]
mod tests;
