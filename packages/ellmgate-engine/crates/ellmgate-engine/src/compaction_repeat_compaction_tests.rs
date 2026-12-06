use super::*;

fn tokens(total: i64) -> Value {
    json!({ "input": total, "output": 0, "cache": { "read": 0 } })
}

fn limit() -> Value {
    json!({ "context": 100_000, "input": 100_000 })
}

fn unique(label: &str) -> String {
    format!(
        "ses_repeat_{label}_{}",
        crate::id_mint::mint_string(crate::id_mint::EidKind::Session)
    )
}

#[test]
fn without_a_previous_compaction_the_gate_always_allows() {
    assert_eq!(
        auto_compaction_gate(None, 60_000, 100_000, 0.5),
        AutoCompactionGate::Allow
    );
}

#[test]
fn a_summary_below_the_threshold_keeps_the_configured_trigger() {
    assert_eq!(
        auto_compaction_gate(Some(20_000), 50_000, 100_000, 0.5),
        AutoCompactionGate::Defer
    );
    assert_eq!(
        auto_compaction_gate(Some(20_000), 50_001, 100_000, 0.5),
        AutoCompactionGate::Allow
    );
}

#[test]
fn a_summary_already_over_the_threshold_needs_real_growth_before_compacting_again() {
    assert_eq!(
        auto_compaction_gate(Some(60_000), 61_000, 100_000, 0.5),
        AutoCompactionGate::Defer
    );
    assert_eq!(
        auto_compaction_gate(Some(60_000), 80_000, 100_000, 0.5),
        AutoCompactionGate::Defer
    );
    assert_eq!(
        auto_compaction_gate(Some(60_000), 80_001, 100_000, 0.5),
        AutoCompactionGate::Allow
    );
    assert_eq!(
        auto_compaction_gate(Some(60_000), 100_001, 100_000, 0.5),
        AutoCompactionGate::Allow
    );
}

#[test]
fn a_summary_that_fills_the_window_on_its_own_is_futile() {
    assert_eq!(
        auto_compaction_gate(Some(100_000), 120_000, 100_000, 0.5),
        AutoCompactionGate::Futile
    );
}

#[test]
fn the_first_step_after_a_compaction_sets_the_baseline_for_that_session() {
    let session_id = unique("baseline");
    let threshold = Some(0.5);
    record_step_usage(&session_id, &tokens(55_000), &limit(), threshold);
    assert_eq!(
        session_auto_compaction_gate(
            &session_id,
            Some(&tokens(55_000)),
            &limit(),
            ContextCheck::Real,
            threshold
        ),
        AutoCompactionGate::Allow
    );
    mark_compacted(&session_id);
    record_step_usage(&session_id, &tokens(60_000), &limit(), threshold);
    record_step_usage(&session_id, &tokens(65_000), &limit(), threshold);
    assert_eq!(
        session_auto_compaction_gate(
            &session_id,
            Some(&tokens(65_000)),
            &limit(),
            ContextCheck::Real,
            threshold
        ),
        AutoCompactionGate::Defer
    );
    assert_eq!(
        session_auto_compaction_gate(
            &session_id,
            Some(&tokens(90_000)),
            &limit(),
            ContextCheck::Real,
            threshold
        ),
        AutoCompactionGate::Allow
    );
    let other = unique("other");
    assert_eq!(
        session_auto_compaction_gate(
            &other,
            Some(&tokens(65_000)),
            &limit(),
            ContextCheck::Real,
            threshold
        ),
        AutoCompactionGate::Allow
    );
}

#[test]
fn consecutive_compactions_carry_across_turns_until_a_step_fits_under_the_threshold() {
    let session_id = unique("valve");
    let threshold = Some(0.5);
    assert_eq!(note_auto_compaction(&session_id), 1);
    mark_compacted(&session_id);
    record_step_usage(&session_id, &tokens(70_000), &limit(), threshold);
    assert_eq!(note_auto_compaction(&session_id), 2);
    mark_compacted(&session_id);
    record_step_usage(&session_id, &tokens(70_000), &limit(), threshold);
    let third = note_auto_compaction(&session_id);
    assert!(third > SAFETY_VALVE_LIMIT);
    record_step_usage(&session_id, &tokens(30_000), &limit(), threshold);
    assert_eq!(note_auto_compaction(&session_id), 1);
}

#[test]
fn a_step_with_no_reported_usage_changes_nothing() {
    let session_id = unique("empty");
    mark_compacted(&session_id);
    record_step_usage(&session_id, &tokens(0), &limit(), Some(0.5));
    record_step_usage(&session_id, &tokens(70_000), &limit(), Some(0.5));
    assert_eq!(
        session_auto_compaction_gate(
            &session_id,
            Some(&tokens(71_000)),
            &limit(),
            ContextCheck::Real,
            Some(0.5)
        ),
        AutoCompactionGate::Defer
    );
}
