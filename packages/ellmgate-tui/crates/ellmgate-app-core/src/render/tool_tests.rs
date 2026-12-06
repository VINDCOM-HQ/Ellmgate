use ellmgate_engine_api::block::MessageBlock;

use super::*;
use crate::theme::Theme;

fn part(json: &str) -> MessageBlock {
    MessageBlock::from_value(serde_json::from_str(json).unwrap()).unwrap()
}

#[test]
fn assistant_header_shows_the_agent_name_titlecased_with_the_agent_suffix() {
    let theme = Theme::dusk();
    assert_eq!(
        header_line("assistant", Some("plan"), &theme).to_string(),
        "▎ Plan Agent"
    );
    assert_eq!(
        header_line("assistant", Some("build"), &theme).to_string(),
        "▎ Build Agent"
    );
}

#[test]
fn assistant_header_defaults_to_build_agent_when_no_agent_is_recorded() {
    let theme = Theme::dusk();
    assert_eq!(
        header_line("assistant", None, &theme).to_string(),
        "▎ Build Agent"
    );
}

#[test]
fn user_and_other_role_headers_are_unaffected_by_the_agent_param() {
    let theme = Theme::dusk();
    assert_eq!(
        header_line("user", Some("build"), &theme).to_string(),
        "▎ you"
    );
    assert_eq!(
        header_line("system", Some("build"), &theme).to_string(),
        "▎ system"
    );
}

#[test]
fn awaiting_response_line_carries_the_live_spinner_char_and_a_thinking_caption() {
    let theme = Theme::dusk();
    let line = awaiting_response_line("⠹", &theme);
    assert_eq!(line.to_string(), "  ⠹ thinking…");
}

#[test]
fn collapsing_details_hides_a_completed_tool_body() {
    let theme = Theme::dusk();
    let tool = part(
        r#"{"id":"p","sessionId":"s","messageId":"m","order":1,"type":"tool_call","callId":"c","toolName":"bash","executor":"engine","progress":{"status":"succeeded","input":{"command":"ls"},"output":"","title":"","metadata":{"kind":"shell","output":"a\nb\nc","exitCode":0,"description":"","cwd":""},"startedAt":"1970-01-01T00:00:00.000Z","endedAt":"1970-01-01T00:00:00.000Z"}}"#,
    );
    assert!(
        block_lines(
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
            }
        )
        .len()
            > 1
    );
    assert_eq!(
        block_lines(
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
            }
        )
        .len(),
        1
    );
}

#[test]
fn a_running_tool_shows_the_spinner_icon_and_running_caption() {
    let theme = Theme::dusk();
    let tool = part(
        r#"{"id":"p","sessionId":"s","messageId":"m","order":1,"type":"tool_call","callId":"c","toolName":"bash","executor":"engine","progress":{"status":"running","input":{"command":"ls"},"startedAt":"1970-01-01T00:00:00.000Z"}}"#,
    );
    let lines = block_lines(
        &tool,
        &theme,
        60,
        &PartRender {
            details: true,
            spinner: "⠙",
            pending: false,
            diff_wrap: false,
            conceal: false,
            show_thinking: true,
            child_summary: None,
        },
    );
    let header = lines
        .iter()
        .map(|l| l.to_string())
        .find(|l| !l.trim().is_empty())
        .unwrap();
    assert!(header.contains('⠙'));
    assert!(header.contains("running…"));
}

#[test]
fn a_permission_pending_tool_shows_awaiting_approval() {
    let theme = Theme::dusk();
    let tool = part(
        r#"{"id":"p","sessionId":"s","messageId":"m","order":1,"type":"tool_call","callId":"c1","toolName":"bash","executor":"engine","progress":{"status":"running","input":{"command":"rm -rf /"},"startedAt":"1970-01-01T00:00:00.000Z"}}"#,
    );
    let lines = block_lines(
        &tool,
        &theme,
        60,
        &PartRender {
            details: true,
            spinner: "⠙",
            pending: true,
            diff_wrap: false,
            conceal: false,
            show_thinking: true,
            child_summary: None,
        },
    );
    let header = lines
        .iter()
        .map(|l| l.to_string())
        .find(|l| !l.trim().is_empty())
        .unwrap();
    assert!(header.contains("awaiting approval"));
}

#[test]
fn bash_tool_shows_shell_verb_command_and_output() {
    let theme = Theme::dusk();
    let tool = part(
        r#"{"id":"p","sessionId":"s","messageId":"m","order":1,"type":"tool_call","callId":"c","toolName":"bash","executor":"engine","progress":{"status":"succeeded","input":{"command":"ls -la","description":"List files"},"output":"","title":"","metadata":{"kind":"shell","output":"a\nb\nc","exitCode":0,"description":"","cwd":""},"startedAt":"1970-01-01T00:00:00.000Z","endedAt":"1970-01-01T00:00:00.000Z"}}"#,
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
    assert_eq!(text[0], "  ✔ Shell List files   3 ln");
    assert!(text.iter().any(|l| l.contains("$ ls -la")));
    assert!(text.iter().any(|l| l.trim() == "a"));
}

#[test]
fn bash_output_is_capped_at_ten_lines_with_a_more_notice() {
    let theme = Theme::dusk();
    let output: String = (0..25)
        .map(|n| format!("line{n}"))
        .collect::<Vec<_>>()
        .join("\\n");
    let tool = part(&format!(
        r#"{{"id":"p","sessionId":"s","messageId":"m","order":1,"type":"tool_call","callId":"c","toolName":"bash","executor":"engine","progress":{{"status":"succeeded","input":{{"command":"seq 25"}},"output":"","title":"","metadata":{{"kind":"shell","output":"{output}","exitCode":0,"description":"","cwd":""}},"startedAt":"1970-01-01T00:00:00.000Z","endedAt":"1970-01-01T00:00:00.000Z"}}}}"#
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
    let text: Vec<String> = lines
        .iter()
        .map(|l| l.to_string())
        .skip_while(|l| l.is_empty())
        .collect();
    assert!(text.iter().any(|l| l.contains("more lines")));
    assert!(!text.iter().any(|l| l.contains("line11")));
}

#[test]
fn write_tool_shows_line_numbered_content() {
    let theme = Theme::dusk();
    let tool = part(
        r#"{"id":"p","sessionId":"s","messageId":"m","order":1,"type":"tool_call","callId":"c","toolName":"write","executor":"engine","progress":{"status":"succeeded","input":{"filePath":"src/x.rs","content":"one\ntwo"},"output":"","title":"","startedAt":"1970-01-01T00:00:00.000Z","endedAt":"1970-01-01T00:00:00.000Z"}}"#,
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
    assert_eq!(text[0], "  ✔ Wrote src/x.rs   2 ln");
    assert!(text.iter().any(|l| l.contains("1 │ one")));
    assert!(text.iter().any(|l| l.contains("2 │ two")));
}

#[test]
fn grep_tool_shows_pattern_and_hit_count() {
    let theme = Theme::dusk();
    let tool = part(
        r#"{"id":"p","sessionId":"s","messageId":"m","order":1,"type":"tool_call","callId":"c","toolName":"grep","executor":"engine","progress":{"status":"succeeded","input":{"pattern":"fn ","path":"src"},"output":"","title":"","metadata":{"kind":"grep","matches":1,"truncated":false},"startedAt":"1970-01-01T00:00:00.000Z","endedAt":"1970-01-01T00:00:00.000Z"}}"#,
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
        lines
            .iter()
            .map(|l| l.to_string())
            .find(|l| !l.trim().is_empty())
            .unwrap(),
        "  ✔ Grep \"fn \" in src   1 hit"
    );
}

#[test]
fn a_multi_line_tool_gets_a_leading_blank_but_a_collapsed_one_does_not() {
    let theme = Theme::dusk();
    let tool = part(
        r#"{"id":"p","sessionId":"s","messageId":"m","order":1,"type":"tool_call","callId":"c","toolName":"bash","executor":"engine","progress":{"status":"succeeded","input":{"command":"ls"},"output":"","title":"","metadata":{"kind":"shell","output":"a\nb","exitCode":0,"description":"","cwd":""},"startedAt":"1970-01-01T00:00:00.000Z","endedAt":"1970-01-01T00:00:00.000Z"}}"#,
    );
    let expanded = PartRender {
        details: true,
        spinner: "•",
        pending: false,
        diff_wrap: false,
        conceal: false,
        show_thinking: true,
        child_summary: None,
    };
    let lines = block_lines(&tool, &theme, 60, &expanded);
    assert_eq!(lines[0].to_string(), "");
    let collapsed = PartRender {
        details: false,
        ..expanded
    };
    let lines = block_lines(&tool, &theme, 60, &collapsed);
    assert_ne!(lines[0].to_string(), "");
}

#[test]
fn edit_tool_shows_stats_and_a_diff() {
    let theme = Theme::dusk();
    let tool = part(
        r#"{"id":"p","sessionId":"s","messageId":"m","order":1,"type":"tool_call","callId":"c","toolName":"edit","executor":"engine","progress":{"status":"succeeded","input":{"filePath":"a.rs"},"output":"","title":"","metadata":{"kind":"edit","filePath":"a.rs","diff":"@@ -1 +1,2 @@\n-old\n+new1\n+new2","diffStats":{"additions":2,"deletions":1}},"startedAt":"1970-01-01T00:00:00.000Z","endedAt":"1970-01-01T00:00:00.000Z"}}"#,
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
    assert_eq!(text[0], "  ✔ Edit a.rs   +2 -1");
    assert!(text.iter().any(|l| l.contains("+new1")));
    assert!(text.iter().any(|l| l.contains("-old")));
}

#[test]
fn write_tool_shows_stats_and_a_diff_when_the_engine_provides_one() {
    let theme = Theme::dusk();
    let tool = part(
        r#"{"id":"p","sessionId":"s","messageId":"m","order":1,"type":"tool_call","callId":"c","toolName":"write","executor":"engine","progress":{"status":"succeeded","input":{"filePath":"a.rs"},"output":"","title":"","metadata":{"kind":"write","filePath":"a.rs","existed":false,"diff":"@@ -0,0 +1,2 @@\n+one\n+two","diffStats":{"additions":2,"deletions":0}},"startedAt":"1970-01-01T00:00:00.000Z","endedAt":"1970-01-01T00:00:00.000Z"}}"#,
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
    assert_eq!(text[0], "  ✔ Wrote a.rs   +2 -0");
    assert!(text.iter().any(|l| l.contains("+one")));
}

#[test]
fn write_tool_falls_back_to_a_line_count_without_filediff_metadata() {
    let theme = Theme::dusk();
    let tool = part(
        r#"{"id":"p","sessionId":"s","messageId":"m","order":1,"type":"tool_call","callId":"c","toolName":"write","executor":"engine","progress":{"status":"succeeded","input":{"filePath":"a.rs","content":"one\ntwo\nthree"},"output":"","title":"","startedAt":"1970-01-01T00:00:00.000Z","endedAt":"1970-01-01T00:00:00.000Z"}}"#,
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
    assert_eq!(text[0], "  ✔ Wrote a.rs   3 ln");
}
