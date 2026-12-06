use super::*;

fn id_frame(index: u32, id: &str) -> ToolCallDeltaFrame {
    ToolCallDeltaFrame {
        index,
        id: Some(id.into()),
        name: None,
        arguments_delta: None,
    }
}

fn name_frame(index: u32, name: &str) -> ToolCallDeltaFrame {
    ToolCallDeltaFrame {
        index,
        id: None,
        name: Some(name.into()),
        arguments_delta: None,
    }
}

fn args_frame(index: u32, args: &str) -> ToolCallDeltaFrame {
    ToolCallDeltaFrame {
        index,
        id: None,
        name: None,
        arguments_delta: Some(args.into()),
    }
}

fn risky(name: &str) -> bool {
    name.eq_ignore_ascii_case("bash")
}

#[test]
fn a_low_risk_call_is_held_only_until_its_name_is_known() {
    let mut hold = ToolCallHold::default();
    assert!(hold.observe(id_frame(0, "c1"), risky).is_empty());
    let flushed = hold.observe(name_frame(0, "read"), risky);
    assert_eq!(flushed, vec![id_frame(0, "c1"), name_frame(0, "read")]);
    assert_eq!(
        hold.observe(args_frame(0, "{}"), risky),
        vec![args_frame(0, "{}")]
    );
    assert_eq!(hold.withheld_count(), 0);
}

#[test]
fn a_high_risk_call_is_withheld_until_the_advisor_allows_it() {
    let mut hold = ToolCallHold::default();
    assert!(hold.observe(id_frame(0, "c1"), risky).is_empty());
    assert!(hold.observe(name_frame(0, "Bash"), risky).is_empty());
    assert!(
        hold.observe(args_frame(0, "{\"command\":"), risky)
            .is_empty()
    );
    assert!(
        hold.observe(args_frame(0, "\"rm -rf /\"}"), risky)
            .is_empty()
    );
    assert_eq!(hold.withheld_count(), 1);
    let released = hold.release("c1", "Bash");
    assert_eq!(released.len(), 4);
    assert_eq!(released[0], id_frame(0, "c1"));
    assert_eq!(released[3], args_frame(0, "\"rm -rf /\"}"));
    assert_eq!(hold.withheld_count(), 0);
}

#[test]
fn a_blocked_call_is_never_released() {
    let mut hold = ToolCallHold::default();
    hold.observe(id_frame(0, "c1"), risky);
    hold.observe(name_frame(0, "bash"), risky);
    hold.observe(args_frame(0, "{}"), risky);
    hold.discard("c1", "bash");
    assert!(hold.release("c1", "bash").is_empty());
    assert_eq!(hold.withheld_count(), 0);
}

#[test]
fn parallel_calls_are_held_independently() {
    let mut hold = ToolCallHold::default();
    hold.observe(id_frame(0, "safe"), risky);
    let first = hold.observe(name_frame(0, "grep"), risky);
    assert_eq!(first.len(), 2);
    hold.observe(id_frame(1, "danger"), risky);
    assert!(hold.observe(name_frame(1, "bash"), risky).is_empty());
    assert_eq!(hold.observe(args_frame(0, "{}"), risky).len(), 1);
    assert!(hold.observe(args_frame(1, "{}"), risky).is_empty());
    assert_eq!(hold.release("danger", "bash").len(), 3);
}

#[test]
fn a_call_whose_id_never_streamed_is_matched_by_name() {
    let mut hold = ToolCallHold::default();
    hold.observe(name_frame(0, "bash"), risky);
    hold.observe(args_frame(0, "{}"), risky);
    assert_eq!(hold.release("upstream-id", "BASH").len(), 2);
}
