use ellmgate_engine_api::block::MessageBlock;

use super::*;
use crate::theme::Theme;

fn part(json: &str) -> MessageBlock {
    MessageBlock::from_value(serde_json::from_str(json).unwrap()).unwrap()
}

#[test]
fn task_tool_shows_the_latest_child_call_when_known() {
    let theme = Theme::dusk();
    let tool = part(
        r#"{"id":"p","sessionId":"s","messageId":"m","order":1,"type":"tool_call","callId":"c","toolName":"task","executor":"engine","progress":{"status":"succeeded","input":{"subagent_type":"backend","description":"Refactor"},"output":"","title":"","metadata":{"kind":"task","sessionId":"ses_child","model":{"providerId":"p","modelId":"m"}},"startedAt":"1970-01-01T00:00:00.000Z","endedAt":"1970-01-01T00:00:00.000Z"}}"#,
    );
    let lines = block_lines(
        &tool,
        &theme,
        60,
        &PartRender {
            details: true,
            spinner: "•",
            pending: false,
            diff_wrap: false,
            conceal: false,
            show_thinking: true,
            child_summary: Some("edit auth.rs"),
        },
    );
    let text: Vec<String> = lines
        .iter()
        .map(|l| l.to_string())
        .skip_while(|l| l.is_empty())
        .collect();
    assert!(text.iter().any(|l| l.contains("└ edit auth.rs")));
    assert!(text.iter().any(|l| l.contains("view subagents")));
}

#[test]
fn task_tool_shows_a_view_subagents_hint_when_it_has_a_child_session() {
    let theme = Theme::dusk();
    let tool = part(
        r#"{"id":"p","sessionId":"s","messageId":"m","order":1,"type":"tool_call","callId":"c","toolName":"task","executor":"engine","progress":{"status":"succeeded","input":{"subagent_type":"backend","description":"Refactor auth"},"output":"","title":"","metadata":{"kind":"task","sessionId":"ses_child","model":{"providerId":"p","modelId":"m"}},"startedAt":"1970-01-01T00:00:00.000Z","endedAt":"1970-01-01T00:00:00.000Z"}}"#,
    );
    let lines = block_lines(
        &tool,
        &theme,
        60,
        &PartRender {
            details: true,
            spinner: "•",
            pending: false,
            diff_wrap: false,
            conceal: false,
            show_thinking: true,
            child_summary: None,
        },
    );
    let text: Vec<String> = lines
        .iter()
        .map(|l| l.to_string())
        .skip_while(|l| l.is_empty())
        .collect();
    assert_eq!(text[0], "  ✔ Backend Task Refactor auth");
    assert!(text.iter().any(|l| l.contains("view subagents")));
}

#[test]
fn apply_patch_shows_one_block_per_file() {
    let theme = Theme::dusk();
    let tool = part(
        r#"{"id":"p","sessionId":"s","messageId":"m","order":1,"type":"tool_call","callId":"c","toolName":"apply_patch","executor":"engine","progress":{"status":"succeeded","input":{},"output":"","title":"","metadata":{"kind":"apply_patch","diff":"","files":[{"filePath":"new.rs","relativePath":"new.rs","change":"add","diff":"+hello","before":"","after":"","diffStats":{"additions":0,"deletions":0},"movePath":null},{"filePath":"old.rs","relativePath":"old.rs","change":"delete","diff":"","before":"","after":"","diffStats":{"additions":0,"deletions":0},"movePath":null}]},"startedAt":"1970-01-01T00:00:00.000Z","endedAt":"1970-01-01T00:00:00.000Z"}}"#,
    );
    let lines = block_lines(
        &tool,
        &theme,
        60,
        &PartRender {
            details: true,
            spinner: "•",
            pending: false,
            diff_wrap: false,
            conceal: false,
            show_thinking: true,
            child_summary: None,
        },
    );
    let text: Vec<String> = lines
        .iter()
        .map(|l| l.to_string())
        .skip_while(|l| l.is_empty())
        .collect();
    assert_eq!(text[0], "  ✔ apply_patch 2 files");
    assert!(text.iter().any(|l| l.contains("# Created new.rs")));
    assert!(text.iter().any(|l| l.contains("# Deleted old.rs")));
}

#[test]
fn tool_error_replaces_the_body() {
    let theme = Theme::dusk();
    let tool = part(
        r#"{"id":"p","sessionId":"s","messageId":"m","order":1,"type":"tool_call","callId":"c","toolName":"bash","executor":"engine","progress":{"status":"failed","input":{"command":"nope"},"errorMessage":"command not found","failure":"error","startedAt":"1970-01-01T00:00:00.000Z","endedAt":"1970-01-01T00:00:00.000Z"}}"#,
    );
    let lines = block_lines(
        &tool,
        &theme,
        60,
        &PartRender {
            details: true,
            spinner: "•",
            pending: false,
            diff_wrap: false,
            conceal: false,
            show_thinking: true,
            child_summary: None,
        },
    );
    let text: Vec<String> = lines
        .iter()
        .map(|l| l.to_string())
        .skip_while(|l| l.is_empty())
        .collect();
    assert_eq!(text[0], "  ✖ Shell nope");
    assert!(text.iter().any(|l| l.contains("command not found")));
    assert!(!text.iter().any(|l| l.contains("$ nope")));
}

#[test]
fn patch_part_summarises_changed_files() {
    let theme = Theme::dusk();
    let patch = part(
        r#"{"id":"p","sessionId":"s","messageId":"m","order":1,"type":"file_changes","snapshotRef":"abc","paths":["src/a.rs","src/b.rs"]}"#,
    );
    let lines = block_lines(
        &patch,
        &theme,
        60,
        &PartRender {
            details: true,
            spinner: "•",
            pending: false,
            diff_wrap: false,
            conceal: false,
            show_thinking: true,
            child_summary: None,
        },
    );
    assert!(
        lines
            .first()
            .unwrap()
            .to_string()
            .contains("± 2 files changed")
    );
    assert!(lines.iter().any(|l| l.to_string().contains("src/a.rs")));
}

#[test]
fn file_part_shows_name_and_mime() {
    let theme = Theme::dusk();
    let file = part(
        r#"{"id":"p","sessionId":"s","messageId":"m","order":1,"type":"attachment","mediaType":"image/png","url":"x","fileName":"diagram.png"}"#,
    );
    let lines = block_lines(
        &file,
        &theme,
        60,
        &PartRender {
            details: true,
            spinner: "•",
            pending: false,
            diff_wrap: false,
            conceal: false,
            show_thinking: true,
            child_summary: None,
        },
    );
    let text = lines
        .iter()
        .map(|l| l.to_string())
        .find(|l| !l.trim().is_empty())
        .unwrap();
    assert!(text.contains("diagram.png"));
    assert!(text.contains("image/png"));
}

#[test]
fn bash_tool_shows_the_command_as_subtitle() {
    let theme = Theme::dusk();
    let tool = part(
        r#"{"id":"p","sessionId":"s","messageId":"m","order":1,"type":"tool_call","callId":"c","toolName":"bash","executor":"engine","progress":{"status":"succeeded","input":{"command":"ls -la"},"output":"","title":"","startedAt":"1970-01-01T00:00:00.000Z","endedAt":"1970-01-01T00:00:00.000Z"}}"#,
    );
    let lines = block_lines(
        &tool,
        &theme,
        60,
        &PartRender {
            details: true,
            spinner: "•",
            pending: false,
            diff_wrap: false,
            conceal: false,
            show_thinking: true,
            child_summary: None,
        },
    );
    assert!(
        lines
            .iter()
            .map(|l| l.to_string())
            .find(|l| !l.trim().is_empty())
            .unwrap()
            .contains("ls -la")
    );
}

#[test]
fn todowrite_renders_a_status_marked_checklist() {
    let theme = Theme::dusk();
    let tool = part(
        r#"{"id":"p","sessionId":"s","messageId":"m","order":1,"type":"tool_call","callId":"c","toolName":"todowrite","executor":"engine","progress":{"status":"succeeded","input":{"todos":[{"content":"do a","status":"completed"},{"content":"do b","status":"in_progress"}]},"output":"","title":"","startedAt":"1970-01-01T00:00:00.000Z","endedAt":"1970-01-01T00:00:00.000Z"}}"#,
    );
    let lines = block_lines(
        &tool,
        &theme,
        60,
        &PartRender {
            details: true,
            spinner: "•",
            pending: false,
            diff_wrap: false,
            conceal: false,
            show_thinking: true,
            child_summary: None,
        },
    );
    let text: Vec<String> = lines
        .iter()
        .map(|l| l.to_string())
        .skip_while(|l| l.is_empty())
        .collect();
    assert!(text.iter().any(|l| l.contains("☑ do a")));
    assert!(text.iter().any(|l| l.contains("◐ do b")));
}

#[test]
fn edit_tool_renders_a_coloured_diff_from_metadata() {
    let theme = Theme::dusk();
    let tool = part(
        r#"{"id":"p","sessionId":"s","messageId":"m","order":1,"type":"tool_call","callId":"c","toolName":"edit","executor":"engine","progress":{"status":"succeeded","input":{},"output":"","title":"edit a.rs","metadata":{"kind":"edit","filePath":"a.rs","diff":"@@ -1 +1 @@\n-old line\n+new line","diffStats":{"additions":1,"deletions":1}},"startedAt":"1970-01-01T00:00:00.000Z","endedAt":"1970-01-01T00:00:00.000Z"}}"#,
    );
    let lines = block_lines(
        &tool,
        &theme,
        60,
        &PartRender {
            details: true,
            spinner: "•",
            pending: false,
            diff_wrap: false,
            conceal: false,
            show_thinking: true,
            child_summary: None,
        },
    );
    let text: Vec<String> = lines
        .iter()
        .map(|l| l.to_string())
        .skip_while(|l| l.is_empty())
        .collect();
    assert!(text.iter().any(|l| l.contains("-old line")));
    assert!(text.iter().any(|l| l.contains("+new line")));
}

#[test]
fn assistant_error_renders_a_red_block_but_aborts_are_suppressed() {
    let theme = Theme::dusk();
    let failed = Entry::new(
        crate::test_support::reply("m", "s", 1)
            .error("provider_auth_failed", "quota exceeded")
            .build(),
    );
    let lines = error_lines(&failed, &theme, 60);
    let text: Vec<String> = lines
        .iter()
        .map(|l| l.to_string())
        .skip_while(|l| l.is_empty())
        .collect();
    assert!(text.iter().any(|l| l.contains("✖ error")));
    assert!(text.iter().any(|l| l.contains("quota exceeded")));

    let aborted = Entry::new(
        crate::test_support::reply("m", "s", 1)
            .error("cancelled", "stopped")
            .build(),
    );
    assert!(error_lines(&aborted, &theme, 60).is_empty());
}

#[test]
fn a_bare_rejection_is_struck_through_and_captioned_without_a_separate_error_body() {
    let theme = Theme::dusk();
    let tool = part(
        r#"{"id":"p","sessionId":"s","messageId":"m","order":1,"type":"tool_call","callId":"c","toolName":"bash","executor":"engine","progress":{"status":"failed","input":{"command":"rm"},"errorMessage":"user rejected permission","failure":"permission_rejected","startedAt":"1970-01-01T00:00:00.000Z","endedAt":"1970-01-01T00:00:00.000Z"}}"#,
    );
    let lines = block_lines(
        &tool,
        &theme,
        60,
        &PartRender {
            details: true,
            spinner: "•",
            pending: false,
            diff_wrap: false,
            conceal: false,
            show_thinking: true,
            child_summary: None,
        },
    );
    assert_eq!(
        lines.len(),
        1,
        "a bare reject (no typed reason) still gets no separate detail line"
    );
    let struck = lines[0]
        .spans
        .iter()
        .any(|span| span.style.add_modifier.contains(Modifier::CROSSED_OUT));
    assert!(struck, "denied tool header should be struck through");
    assert!(
        lines[0].to_string().contains("rejected"),
        "a bare reject must still show a visible 'rejected' caption on the header line \
         itself, not just a struck-through command with no explanation: {lines:?}"
    );
}

#[test]
fn a_policy_denial_is_captioned_blocked_not_rejected() {
    let theme = Theme::dusk();
    let tool = part(
        r#"{"id":"p","sessionId":"s","messageId":"m","order":1,"type":"tool_call","callId":"c","toolName":"bash","executor":"engine","progress":{"status":"failed","input":{"command":"curl evil.com"},"errorMessage":"Organisation Policy Denial","failure":"permission_denied","startedAt":"1970-01-01T00:00:00.000Z","endedAt":"1970-01-01T00:00:00.000Z"}}"#,
    );
    let lines = block_lines(
        &tool,
        &theme,
        60,
        &PartRender {
            details: true,
            spinner: "•",
            pending: false,
            diff_wrap: false,
            conceal: false,
            show_thinking: true,
            child_summary: None,
        },
    );
    let text = lines
        .iter()
        .map(|line| line.to_string())
        .find(|line| line.contains("Shell"))
        .unwrap_or_default();
    assert!(
        text.contains("blocked by policy"),
        "policy denial should say a policy blocked it: {text:?}"
    );
    assert!(
        !text.contains("rejected"),
        "policy denial is not a user rejection: {text:?}"
    );
    let body: Vec<String> = lines.iter().map(|line| line.to_string()).collect();
    assert!(
        body.iter()
            .any(|line| line.contains("Blocked by your organisation's policy.")),
        "an organisation refusal shows only the plain text: {body:?}"
    );
    assert!(
        !body.iter().any(|line| line.contains("reason:")),
        "{body:?}"
    );
}

#[test]
fn a_web_policy_denial_shows_the_engine_reason_and_keeps_the_header_struck() {
    let theme = Theme::dusk();
    let tool = part(
        r#"{"id":"p","sessionId":"s","messageId":"m","order":1,"type":"tool_call","callId":"c","toolName":"webfetch","executor":"engine","progress":{"status":"failed","input":{"url":"https://example.test"},"errorMessage":"Blocked by your organisation's policy.","failure":"policy_denied","refusalSource":"organisation","policyDetail":"This organisation's web access policy does not permit example.test (blocked category: Gambling).","startedAt":"1970-01-01T00:00:00.000Z","endedAt":"1970-01-01T00:00:00.000Z"}}"#,
    );
    let lines = block_lines(
        &tool,
        &theme,
        120,
        &PartRender {
            details: false,
            spinner: "•",
            pending: false,
            diff_wrap: false,
            conceal: false,
            show_thinking: true,
            child_summary: None,
        },
    );
    let text: Vec<String> = lines.iter().map(|line| line.to_string()).collect();
    assert!(
        text.iter()
            .any(|line| line.contains("WebFetch") && line.contains("blocked by policy")),
        "{text:?}"
    );
    assert!(
        text.iter()
            .any(|line| line.trim() == "Blocked by your organisation's policy."),
        "{text:?}"
    );
    assert!(
        !text
            .iter()
            .any(|line| line.contains("does not permit") || line.contains("Gambling")),
        "the matched rule never reaches the transcript: {text:?}"
    );
    let reason = lines
        .iter()
        .find(|line| line.to_string().contains("Blocked by your organisation"))
        .expect("refusal line");
    assert!(
        reason.spans.iter().all(|span| span.style == theme.tool_err),
        "the refusal uses the error tone: {reason:?}"
    );
}

#[test]
fn an_agent_permission_denial_still_names_its_rule() {
    let theme = Theme::dusk();
    let tool = part(
        r#"{"id":"p","sessionId":"s","messageId":"m","order":1,"type":"tool_call","callId":"c","toolName":"edit","executor":"engine","progress":{"status":"failed","input":{"filePath":"a.rs"},"errorMessage":"Blocked by this agent's permissions: edit is not allowed.","failure":"permission_denied","refusalSource":"agent","startedAt":"1970-01-01T00:00:00.000Z","endedAt":"1970-01-01T00:00:00.000Z"}}"#,
    );
    let lines = block_lines(
        &tool,
        &theme,
        120,
        &PartRender {
            details: false,
            spinner: "•",
            pending: false,
            diff_wrap: false,
            conceal: false,
            show_thinking: true,
            child_summary: None,
        },
    );
    let text: Vec<String> = lines.iter().map(|line| line.to_string()).collect();
    assert!(
        text.iter().any(|line| line
            .contains("reason: Blocked by this agent's permissions: edit is not allowed.")),
        "{text:?}"
    );
    assert!(
        !text
            .iter()
            .any(|line| line.contains("Blocked by your organisation")),
        "{text:?}"
    );
}

#[test]
fn a_failed_shell_command_is_flagged_even_when_collapsed() {
    let theme = Theme::dusk();
    let tool = part(
        r#"{"id":"p","sessionId":"s","messageId":"m","order":1,"type":"tool_call","callId":"c","toolName":"bash","executor":"engine","progress":{"status":"succeeded","input":{"command":"echo ok > ~/outside-workspace.txt"},"output":"","title":"","metadata":{"kind":"shell","output":"","exitCode":1,"description":"","cwd":""},"startedAt":"1970-01-01T00:00:00.000Z","endedAt":"1970-01-01T00:00:00.000Z"}}"#,
    );
    let lines = block_lines(
        &tool,
        &theme,
        60,
        &PartRender {
            details: false,
            spinner: "•",
            pending: false,
            diff_wrap: false,
            conceal: false,
            show_thinking: true,
            child_summary: None,
        },
    );
    let text = lines[0].to_string();
    assert!(
        text.contains("failed") && text.contains('1'),
        "a nonzero exit must be visible on the header line even when the transcript isn't \
         expanded, not just in the collapsed-away output body: {text:?}"
    );
}

#[test]
fn a_successful_shell_command_is_not_flagged_as_failed() {
    let theme = Theme::dusk();
    let tool = part(
        r#"{"id":"p","sessionId":"s","messageId":"m","order":1,"type":"tool_call","callId":"c","toolName":"bash","executor":"engine","progress":{"status":"succeeded","input":{"command":"echo ok"},"output":"","title":"","metadata":{"kind":"shell","output":"","exitCode":0,"description":"","cwd":""},"startedAt":"1970-01-01T00:00:00.000Z","endedAt":"1970-01-01T00:00:00.000Z"}}"#,
    );
    let lines = block_lines(
        &tool,
        &theme,
        60,
        &PartRender {
            details: false,
            spinner: "•",
            pending: false,
            diff_wrap: false,
            conceal: false,
            show_thinking: true,
            child_summary: None,
        },
    );
    let text = lines[0].to_string();
    assert!(
        !text.contains("failed"),
        "a successful command must not be flagged as failed: {text:?}"
    );
}

#[test]
fn a_rejection_with_a_typed_reason_shows_the_feedback_text() {
    let theme = Theme::dusk();
    let tool = part(
        r#"{"id":"p","sessionId":"s","messageId":"m","order":1,"type":"tool_call","callId":"c","toolName":"bash","executor":"engine","progress":{"status":"failed","input":{"command":"rm"},"errorMessage":"The user rejected permission to use this specific tool call with the following feedback: use approach B instead","failure":"permission_rejected","feedback":"use approach B instead","startedAt":"1970-01-01T00:00:00.000Z","endedAt":"1970-01-01T00:00:00.000Z"}}"#,
    );
    let lines = block_lines(
        &tool,
        &theme,
        60,
        &PartRender {
            details: true,
            spinner: "•",
            pending: false,
            diff_wrap: false,
            conceal: false,
            show_thinking: true,
            child_summary: None,
        },
    );
    let text: Vec<String> = lines.iter().map(|l| l.to_string()).collect();
    assert!(
        text.iter()
            .any(|l| l.contains("your reason: use approach B instead")),
        "the user's typed rejection reason should be visible in the transcript, not just sent to the model: {text:?}"
    );
    assert!(
        text.iter()
            .any(|l| l.contains("Shell rm") && l.contains("rejected by you")),
        "{text:?}"
    );
    assert!(
        !text.iter().any(|l| l.contains("following feedback")),
        "the text written for the model is not shown: {text:?}"
    );
    let header = lines
        .iter()
        .find(|line| line.to_string().contains("Shell rm"))
        .expect("expected the struck-through tool header line");
    let struck = header
        .spans
        .iter()
        .any(|span| span.style.add_modifier.contains(Modifier::CROSSED_OUT));
    assert!(
        struck,
        "rejected tool header should still be struck through"
    );
}

#[test]
fn errored_tool_shows_a_cross_and_the_error() {
    let theme = Theme::dusk();
    let tool = part(
        r#"{"id":"p","sessionId":"s","messageId":"m","order":1,"type":"tool_call","callId":"c","toolName":"bash","executor":"engine","progress":{"status":"failed","input":{},"errorMessage":"boom","failure":"error","startedAt":"1970-01-01T00:00:00.000Z","endedAt":"1970-01-01T00:00:00.000Z"}}"#,
    );
    let lines = block_lines(
        &tool,
        &theme,
        40,
        &PartRender {
            details: true,
            spinner: "•",
            pending: false,
            diff_wrap: false,
            conceal: false,
            show_thinking: true,
            child_summary: None,
        },
    );
    assert_eq!(
        lines
            .iter()
            .map(|l| l.to_string())
            .find(|l| !l.trim().is_empty())
            .unwrap(),
        "  ✖ Shell"
    );
    assert!(lines.iter().any(|l| l.to_string().contains("boom")));
}

fn header_for(progress: &str) -> String {
    let theme = Theme::dusk();
    let tool = part(&format!(
        r#"{{"id":"p","sessionId":"s","messageId":"m","order":1,"type":"tool_call","callId":"c","toolName":"bash","executor":"engine","progress":{progress}}}"#
    ));
    let lines = block_lines(
        &tool,
        &theme,
        60,
        &PartRender {
            details: true,
            spinner: "•",
            pending: false,
            diff_wrap: false,
            conceal: false,
            show_thinking: true,
            child_summary: None,
        },
    );
    lines[0].to_string()
}

#[test]
fn a_failure_is_classified_by_its_code_not_its_text() {
    let looks_denied = header_for(
        r#"{"status":"failed","input":{"command":"cat x"},"errorMessage":"permission denied (os error 13)","failure":"error","startedAt":"1970-01-01T00:00:00.000Z","endedAt":"1970-01-01T00:00:00.000Z"}"#,
    );
    assert!(
        !looks_denied.contains("blocked") && !looks_denied.contains("rejected"),
        "{looks_denied:?}"
    );
    let dismissed = header_for(
        r#"{"status":"failed","input":{"command":"ask"},"errorMessage":"x","failure":"question_dismissed","startedAt":"1970-01-01T00:00:00.000Z","endedAt":"1970-01-01T00:00:00.000Z"}"#,
    );
    assert!(dismissed.contains("dismissed"), "{dismissed:?}");
    assert!(
        !dismissed.contains("blocked") && !dismissed.contains("rejected"),
        "a dismissed question is neither a policy block nor a rejection: {dismissed:?}"
    );
}

#[test]
fn a_compaction_request_marker_does_not_claim_the_summary_has_finished() {
    let lines = super::compaction_lines(&crate::theme::Theme::dusk(), 60);
    assert!(
        lines
            .iter()
            .any(|line| line.to_string().contains("context compaction requested"))
    );
    assert!(
        !lines
            .iter()
            .any(|line| line.to_string().contains("context compacted"))
    );
}
