use super::*;

#[test]
fn output_within_the_cap_is_passed_on_unchanged() {
    let output = "a".repeat(MAX_TOOL_OUTPUT_BYTES);
    assert_eq!(cap_tool_output(output.clone()), output);
}

#[test]
fn output_over_the_cap_keeps_its_start_and_end_and_says_what_was_left_out() {
    let head = "h".repeat(MAX_TOOL_OUTPUT_BYTES);
    let tail = "t".repeat(MAX_TOOL_OUTPUT_BYTES);
    let capped = cap_tool_output(format!("{head}{tail}"));
    assert!(
        capped.len() < MAX_TOOL_OUTPUT_BYTES + 512,
        "capped to {} bytes",
        capped.len()
    );
    assert!(capped.starts_with("hhhh"));
    assert!(capped.ends_with("tttt"));
    assert!(capped.contains("left out"));
    assert!(capped.contains(&MAX_TOOL_OUTPUT_BYTES.to_string()));
    assert!(capped.contains(&(2 * MAX_TOOL_OUTPUT_BYTES).to_string()));
}

#[test]
fn a_huge_output_is_capped_to_a_size_the_model_can_take() {
    let huge = "line of shell output\n".repeat(70_000);
    assert!(huge.len() > 1_000_000);
    let capped = cap_tool_output(huge);
    assert!(capped.len() < MAX_TOOL_OUTPUT_BYTES + 512);
}

#[test]
fn the_cut_never_splits_a_character() {
    let output = "é".repeat(MAX_TOOL_OUTPUT_BYTES);
    let capped = cap_tool_output(output);
    assert!(capped.starts_with('é'));
    assert!(capped.ends_with('é'));
}
