use super::*;

pub(super) enum GateStep {
    Proceed,
    Stop,
    Compacted,
}

pub(super) struct CompactionContext<'a> {
    pub state: &'a AppState,
    pub target: AutoCompactionTarget<'a>,
    pub assistant_id: &'a str,
    pub step: i64,
}

pub(super) async fn apply_gate(
    gate: crate::compaction::AutoCompactionGate,
    context: CompactionContext<'_>,
    assistant: &mut Value,
) -> anyhow::Result<GateStep> {
    let CompactionContext {
        state,
        target,
        assistant_id,
        step,
    } = context;
    let session_id = target.session_id;
    match gate {
        crate::compaction::AutoCompactionGate::Futile => {
            fail_turn(
                target.directory,
                session_id,
                assistant_id,
                assistant,
                crate::compaction::overflow_error(true, false),
            );
            Ok(GateStep::Stop)
        }
        crate::compaction::AutoCompactionGate::Defer => Ok(GateStep::Proceed),
        crate::compaction::AutoCompactionGate::Allow => {
            let consecutive = crate::compaction::note_auto_compaction(session_id);
            if consecutive > crate::compaction::SAFETY_VALVE_LIMIT {
                tracing::warn!(
                    session_id,
                    step,
                    consecutive,
                    "auto-compaction: safety valve tripped after consecutive compactions"
                );
                fail_turn(
                    target.directory,
                    session_id,
                    assistant_id,
                    assistant,
                    safety_valve_error(),
                );
                return Ok(GateStep::Stop);
            }
            start_auto_compaction(state, target).await?;
            Ok(GateStep::Compacted)
        }
    }
}
