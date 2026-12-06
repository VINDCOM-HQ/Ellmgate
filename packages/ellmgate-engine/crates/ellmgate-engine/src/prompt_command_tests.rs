use super::*;

#[test]
fn invocation_formats_slash_command() {
    assert_eq!(command_invocation("review", ""), "/review");
    assert_eq!(command_invocation("review", "  pr  "), "/review pr");
}

#[test]
fn cost_charges_uncached_input_and_never_double_counts_cache_or_reasoning() {
    let cost = json!({ "input": 3.0, "output": 15.0, "cache_read": 0.3, "cache_write": 3.75 });
    let tokens = json!({
        "input": 1000, "output": 500, "reasoning": 100,
        "cache": { "read": 200, "write": 40 }
    });
    let value = compute_cost(&cost, &tokens);
    let expected = (800.0 * 3.0 + 500.0 * 15.0 + 200.0 * 0.3 + 40.0 * 3.75) / 1_000_000.0;
    assert!((value - expected).abs() < 1e-12);
}

#[test]
fn cost_never_charges_negative_input_when_cache_read_exceeds_input() {
    let cost = json!({ "input": 3.0, "output": 0.0, "cache_read": 0.3, "cache_write": 0.0 });
    let tokens = json!({ "input": 100, "output": 0, "cache": { "read": 200, "write": 0 } });
    let value = compute_cost(&cost, &tokens);
    let expected = (200.0 * 0.3) / 1_000_000.0;
    assert!((value - expected).abs() < 1e-12);
}

#[test]
fn normalised_shell_command_for_is_none_for_non_bash_permissions() {
    assert!(normalised_shell_command_for("read", &json!({ "command": "rm -rf /" }), "").is_none());
    assert!(
        normalised_shell_command_for("bash:file_delete", &json!({ "command": "rm -rf /" }), "")
            .is_none()
    );
}

#[test]
fn normalised_shell_command_for_is_none_without_a_command_field() {
    assert!(normalised_shell_command_for("bash", &json!({}), "").is_none());
}

#[test]
fn normalised_shell_command_for_extracts_the_delete_intent_for_plain_bash() {
    let normalised =
        normalised_shell_command_for("bash", &json!({ "command": "rm -rf /tmp/x" }), "")
            .expect("bash permission with a command field must normalise");
    assert!(
        normalised
            .intents
            .iter()
            .any(|intent| matches!(intent, crate::shell_parser::Intent::Delete { path, .. } if path == "/tmp/x")),
        "expected a delete intent for /tmp/x, got {:?}",
        normalised.intents
    );
}
