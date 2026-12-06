use serde_json::Value;

use super::*;

pub(crate) const SAFETY_VALVE_LIMIT: u32 = 2;

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct SessionCompactionState {
    awaiting_baseline: bool,
    baseline: Option<i64>,
    consecutive: u32,
}

pub(crate) fn session_compaction_registry()
-> &'static std::sync::Mutex<std::collections::HashMap<String, SessionCompactionState>> {
    static REGISTRY: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<String, SessionCompactionState>>,
    > = std::sync::OnceLock::new();
    REGISTRY.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

pub(crate) fn session_compaction_state(session_id: &str) -> SessionCompactionState {
    session_compaction_registry()
        .lock()
        .ok()
        .and_then(|registry| registry.get(session_id).copied())
        .unwrap_or_default()
}

pub(crate) fn update_session_compaction_state(
    session_id: &str,
    change: impl FnOnce(SessionCompactionState) -> SessionCompactionState,
) -> SessionCompactionState {
    let Ok(mut registry) = session_compaction_registry().lock() else {
        return SessionCompactionState::default();
    };
    let next = change(registry.get(session_id).copied().unwrap_or_default());
    registry.insert(session_id.to_string(), next);
    next
}

pub(crate) fn note_auto_compaction(session_id: &str) -> u32 {
    update_session_compaction_state(session_id, |state| SessionCompactionState {
        consecutive: state.consecutive.saturating_add(1),
        ..state
    })
    .consecutive
}

pub(crate) fn mark_compacted(session_id: &str) {
    update_session_compaction_state(session_id, |state| SessionCompactionState {
        awaiting_baseline: true,
        baseline: None,
        ..state
    });
}

pub(crate) fn record_step_usage(
    session_id: &str,
    tokens: &Value,
    limit: &Value,
    threshold: Option<f64>,
) {
    let used = next_prompt_tokens(tokens);
    if used <= 0 {
        return;
    }
    let healthy = usable_input(limit).is_some_and(|usable| {
        below_window(used, usable, trigger_ratio(ContextCheck::Real, threshold))
    });
    update_session_compaction_state(session_id, |state| SessionCompactionState {
        awaiting_baseline: false,
        baseline: if state.awaiting_baseline {
            Some(used)
        } else {
            state.baseline
        },
        consecutive: if healthy { 0 } else { state.consecutive },
    });
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum AutoCompactionGate {
    Allow,
    Defer,
    Futile,
}

pub(crate) fn auto_compaction_gate(
    baseline: Option<i64>,
    prompt_tokens: i64,
    usable: i64,
    ratio: f64,
) -> AutoCompactionGate {
    let Some(baseline) = baseline.filter(|_| usable > 0) else {
        return AutoCompactionGate::Allow;
    };
    if baseline >= usable {
        return AutoCompactionGate::Futile;
    }
    let threshold = ((usable as f64) * ratio).floor() as i64;
    let trigger = if baseline >= threshold {
        baseline + (usable - baseline) / 2
    } else {
        threshold
    };
    if prompt_tokens > trigger {
        AutoCompactionGate::Allow
    } else {
        AutoCompactionGate::Defer
    }
}

pub(crate) fn session_auto_compaction_gate(
    session_id: &str,
    last_tokens: Option<&Value>,
    limit: &Value,
    check: ContextCheck,
    threshold: Option<f64>,
) -> AutoCompactionGate {
    let (Some(tokens), Some(usable)) = (last_tokens, usable_input(limit)) else {
        return AutoCompactionGate::Allow;
    };
    auto_compaction_gate(
        session_compaction_state(session_id).baseline,
        next_prompt_tokens(tokens),
        usable,
        trigger_ratio(check, threshold),
    )
}
