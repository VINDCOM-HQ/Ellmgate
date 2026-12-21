use ellmgate_engine_api::sub_agent::SubAgentStatus;
use serde_json::{Value, json};

use super::{Ending, Facts, ending_of, status};

fn facts() -> Facts {
    Facts {
        admitted: false,
        busy: false,
        asking: false,
        ending: Ending::Completed,
        parent_busy: false,
    }
}

#[test]
fn a_live_sub_agent_is_queued_running_or_waiting() {
    let queued = Facts {
        admitted: true,
        ending: Ending::NoReply,
        parent_busy: true,
        ..facts()
    };
    assert_eq!(status(&queued), SubAgentStatus::Queued);
    let running = Facts {
        busy: true,
        ..queued
    };
    assert_eq!(status(&running), SubAgentStatus::Running);
    let waiting = Facts {
        asking: true,
        ..running
    };
    assert_eq!(status(&waiting), SubAgentStatus::Waiting);
    let admitted_and_asking = Facts {
        busy: false,
        ..waiting
    };
    assert_eq!(status(&admitted_and_asking), SubAgentStatus::Waiting);
}

#[test]
fn an_ended_sub_agent_is_finished_failed_or_stopped() {
    assert_eq!(status(&facts()), SubAgentStatus::Finished);
    let failed = Facts {
        ending: Ending::Failed,
        ..facts()
    };
    assert_eq!(status(&failed), SubAgentStatus::Failed);
    let cancelled = Facts {
        ending: Ending::Cancelled,
        ..facts()
    };
    assert_eq!(status(&cancelled), SubAgentStatus::Stopped);
}

#[test]
fn a_sub_agent_that_never_replied_waits_only_while_its_parent_runs() {
    let starting = Facts {
        ending: Ending::NoReply,
        parent_busy: true,
        ..facts()
    };
    assert_eq!(status(&starting), SubAgentStatus::Queued);
    let abandoned = Facts {
        parent_busy: false,
        ..starting
    };
    assert_eq!(status(&abandoned), SubAgentStatus::Stopped);
    let interrupted = Facts {
        ending: Ending::Unfinished,
        ..abandoned
    };
    assert_eq!(status(&interrupted), SubAgentStatus::Stopped);
}

fn reply(extra: Value) -> Value {
    let mut info =
        json!({ "id": "mg_2", "role": "assistant", "agent": "explore", "time": { "created": 1 } });
    if let (Value::Object(map), Value::Object(more)) = (&mut info, extra) {
        map.extend(more);
    }
    json!({ "info": info, "parts": [] })
}

fn prompt() -> Value {
    json!({ "info": { "id": "mg_1", "role": "user", "agent": "explore", "time": { "created": 0 } }, "parts": [] })
}

#[test]
fn the_last_reply_decides_how_a_sub_agent_ended() {
    assert_eq!(ending_of(&[]), Ending::NoReply);
    assert_eq!(ending_of(&[prompt()]), Ending::NoReply);
    let completed = reply(json!({ "time": { "created": 1, "completed": 2 } }));
    assert_eq!(ending_of(&[prompt(), completed]), Ending::Completed);
    let cancelled = reply(json!({
        "time": { "created": 1, "completed": 2 },
        "error": { "name": crate::turn_gate::TURN_CANCELLED_ERROR_NAME, "data": {} },
    }));
    assert_eq!(ending_of(&[prompt(), cancelled]), Ending::Cancelled);
    let failed = reply(json!({
        "time": { "created": 1, "completed": 2 },
        "error": { "name": "TurnFailed", "data": { "message": "boom" } },
    }));
    assert_eq!(ending_of(&[prompt(), failed]), Ending::Failed);
    assert_eq!(ending_of(&[prompt(), reply(json!({}))]), Ending::Unfinished);
}
