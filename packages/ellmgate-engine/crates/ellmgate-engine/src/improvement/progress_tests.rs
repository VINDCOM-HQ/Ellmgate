use ellmgate_engine_api::EngineEvent;

use super::*;

#[test]
fn progress_events_reach_clients_as_the_public_event() {
    let mut board = Board::new("/ws", "sn_root", "lp_1", 2.0);
    board.probe(0, "sn_p0", ProbeStatus::Finished, 0.25);
    board.probe(1, "sn_p1", ProbeStatus::Running, 0.0);
    board.probe(1, "sn_p1", ProbeStatus::Stopped, 0.5);
    let event = board.event(ImprovementPhase::Selecting, 0.8);
    assert_eq!(event.probes.len(), 2);
    assert_eq!(event.probes[1].status, ProbeStatus::Stopped);
    let properties = serde_json::to_value(&event).unwrap_or(Value::Null);
    let public = crate::api_v1::events::engine_event(EventKind::ImprovementProgress, &properties);
    assert_eq!(public, Some(EngineEvent::ImprovementProgress(event)));
    assert_eq!(from_properties(&serde_json::json!({ "phase": 1 })), None);
}
