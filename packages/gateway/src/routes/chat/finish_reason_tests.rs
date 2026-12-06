use super::*;

#[test]
fn every_provider_finish_reason_maps_once_to_a_closed_code() {
    assert_eq!(turn_finish_reason("stop"), TurnFinishReason::Stop);
    assert_eq!(turn_finish_reason("end_turn"), TurnFinishReason::Stop);
    assert_eq!(turn_finish_reason("length"), TurnFinishReason::Length);
    assert_eq!(turn_finish_reason("max_tokens"), TurnFinishReason::Length);
    assert_eq!(turn_finish_reason("tool_use"), TurnFinishReason::ToolCalls);
    assert_eq!(
        turn_finish_reason("tool_calls"),
        TurnFinishReason::ToolCalls
    );
    assert_eq!(
        turn_finish_reason("content_filter"),
        TurnFinishReason::ContentFilter
    );
}

#[test]
fn the_native_turn_finished_event_carries_the_closed_code() {
    let event = TurnEvent::Done(TurnFinished {
        finish_reason: turn_finish_reason("max_tokens"),
    });
    let json = serde_json::to_value(&event).expect("serialises");
    assert_eq!(json["data"]["finishReason"], "length");
}

#[test]
fn the_openai_wire_uses_the_same_mapping() {
    assert_eq!(openai_finish_reason_static("tool_use"), "tool_calls");
    assert_eq!(openai_finish_reason_static("something_else"), "stop");
}
