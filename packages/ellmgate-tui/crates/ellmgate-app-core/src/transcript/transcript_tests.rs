use ellmgate_engine_api::message::SessionMessage;

use super::*;
use crate::theme::Theme;

#[test]
fn scroll_to_message_lands_on_the_rendered_offset() {
    let theme = Theme::dusk();
    let mut transcript = transcript_with(&["one", "two", "three", "four", "five", "six"]);
    transcript.viewport_lines(40, 6, &theme, &ctx());
    transcript.scroll_to_message("m1");
    let lines = transcript.viewport_lines(40, 6, &theme, &ctx());
    let text: Vec<String> = lines.iter().map(|line| line.to_string()).collect();
    assert!(text.iter().any(|line| line.contains("two")));
}

#[test]
fn context_used_source_trusts_real_timestamps_over_id_sort_order() {
    let messages: Vec<SessionMessage> = serde_json::from_str(
        r#"[{"id":"msg_0096aaa","role":"assistant","sessionId":"s","order":1,"createdAt":"2026-08-16T07:09:43.205Z","parentId":"","providerId":"","modelId":"","mode":"","agent":"","workingDirectory":{"cwd":"","root":""},"cost":0,"usage":{"inputTokens":101142,"outputTokens":207,"reasoningTokens":65,"cacheReadTokens":0,"cacheWriteTokens":0},"blocks":[]},{"id":"msg_fffaaaa","role":"assistant","sessionId":"s","order":2,"createdAt":"2026-08-14T09:35:16.894Z","parentId":"","providerId":"","modelId":"","mode":"","agent":"","workingDirectory":{"cwd":"","root":""},"cost":0,"usage":{"inputTokens":1127032,"outputTokens":3746,"reasoningTokens":576,"cacheReadTokens":0,"cacheWriteTokens":0},"blocks":[]}]"#,
    )
    .unwrap();
    let transcript = Transcript::new("s".into(), messages);
    let (id, used) = transcript
        .context_used_source()
        .expect("should find a message with real tokens");
    assert_eq!(id, "msg_0096aaa");
    assert_eq!(used, 101142 + 207 + 65);
}

#[test]
fn current_cwd_reads_the_path_cwd_off_the_most_recent_message() {
    let messages: Vec<SessionMessage> = serde_json::from_str(
        r#"[{"id":"a0","role":"assistant","sessionId":"s","order":1,"createdAt":"1970-01-01T00:00:00.001Z","parentId":"","providerId":"","modelId":"","mode":"","agent":"","workingDirectory":{"cwd":"/work","root":"/work"},"cost":0,"usage":{"inputTokens":0,"outputTokens":0,"reasoningTokens":0,"cacheReadTokens":0,"cacheWriteTokens":0},"blocks":[]},{"id":"a1","role":"assistant","sessionId":"s","order":2,"createdAt":"1970-01-01T00:00:00.002Z","parentId":"","providerId":"","modelId":"","mode":"","agent":"","workingDirectory":{"cwd":"/work/sub","root":"/work"},"cost":0,"usage":{"inputTokens":0,"outputTokens":0,"reasoningTokens":0,"cacheReadTokens":0,"cacheWriteTokens":0},"blocks":[]}]"#,
    )
    .unwrap();
    let transcript = Transcript::new("s".into(), messages);
    assert_eq!(transcript.current_cwd(), Some("/work/sub"));
}

#[test]
fn current_cwd_trusts_real_timestamps_over_id_sort_order_like_context_used_source() {
    let messages: Vec<SessionMessage> = serde_json::from_str(
        r#"[{"id":"msg_0096aaa","role":"assistant","sessionId":"s","order":1,"createdAt":"2026-08-16T07:09:43.205Z","parentId":"","providerId":"","modelId":"","mode":"","agent":"","workingDirectory":{"cwd":"/newer","root":"/work"},"cost":0,"usage":{"inputTokens":0,"outputTokens":0,"reasoningTokens":0,"cacheReadTokens":0,"cacheWriteTokens":0},"blocks":[]},{"id":"msg_fffaaaa","role":"assistant","sessionId":"s","order":2,"createdAt":"2026-08-14T09:35:16.894Z","parentId":"","providerId":"","modelId":"","mode":"","agent":"","workingDirectory":{"cwd":"/older","root":"/work"},"cost":0,"usage":{"inputTokens":0,"outputTokens":0,"reasoningTokens":0,"cacheReadTokens":0,"cacheWriteTokens":0},"blocks":[]}]"#,
    )
    .unwrap();
    let transcript = Transcript::new("s".into(), messages);
    assert_eq!(transcript.current_cwd(), Some("/newer"));
}

#[test]
fn current_cwd_follows_a_mid_turn_cd_via_the_bash_parts_own_cwd() {
    let messages: Vec<SessionMessage> = serde_json::from_str(
        r#"[{"id":"a0","role":"assistant","sessionId":"s","order":1,"createdAt":"1970-01-01T00:00:00.001Z","parentId":"","providerId":"","modelId":"","mode":"","agent":"","workingDirectory":{"cwd":"/work","root":"/work"},"cost":0,"usage":{"inputTokens":0,"outputTokens":0,"reasoningTokens":0,"cacheReadTokens":0,"cacheWriteTokens":0},"blocks":[{"id":"p0","sessionId":"s","messageId":"a0","order":1,"type":"tool_call","callId":"c","toolName":"bash","executor":"engine","progress":{"status":"succeeded","input":{},"output":"","title":"","metadata":{"kind":"shell","output":"","exitCode":0,"description":"","cwd":"/work"},"startedAt":"1970-01-01T00:00:00.001Z","endedAt":"1970-01-01T00:00:00.002Z"}},{"id":"p1","sessionId":"s","messageId":"a0","order":2,"type":"tool_call","callId":"c","toolName":"bash","executor":"engine","progress":{"status":"succeeded","input":{},"output":"","title":"","metadata":{"kind":"shell","output":"","exitCode":0,"description":"","cwd":"/work/sub"},"startedAt":"1970-01-01T00:00:00.003Z","endedAt":"1970-01-01T00:00:00.004Z"}}]}]"#,
    )
    .unwrap();
    let transcript = Transcript::new("s".into(), messages);
    assert_eq!(
        transcript.current_cwd(),
        Some("/work/sub"),
        "a cd partway through a still-open turn must show up immediately, not only on the next turn"
    );
}

#[test]
fn current_cwd_ignores_a_non_bash_tool_parts_metadata() {
    let messages: Vec<SessionMessage> = serde_json::from_str(
        r#"[{"id":"a0","role":"assistant","sessionId":"s","order":1,"createdAt":"1970-01-01T00:00:00.001Z","parentId":"","providerId":"","modelId":"","mode":"","agent":"","workingDirectory":{"cwd":"/work","root":"/work"},"cost":0,"usage":{"inputTokens":0,"outputTokens":0,"reasoningTokens":0,"cacheReadTokens":0,"cacheWriteTokens":0},"blocks":[{"id":"p0","sessionId":"s","messageId":"a0","order":1,"type":"tool_call","callId":"c","toolName":"read","executor":"engine","progress":{"status":"succeeded","input":{},"output":"","title":"","metadata":{"kind":"shell","output":"","exitCode":0,"description":"","cwd":"/not/a/real/cwd/change"},"startedAt":"1970-01-01T00:00:00.001Z","endedAt":"1970-01-01T00:00:00.002Z"}}]}]"#,
    )
    .unwrap();
    let transcript = Transcript::new("s".into(), messages);
    assert_eq!(transcript.current_cwd(), Some("/work"));
}

#[test]
fn current_cwd_is_none_when_no_message_carries_a_path() {
    let messages: Vec<SessionMessage> = serde_json::from_str(
        r#"[{"id":"u0","role":"user","sessionId":"s","order":1,"createdAt":"1970-01-01T00:00:00.000Z","agent":"","model":{"providerId":"","modelId":""},"blocks":[]}]"#,
    )
    .unwrap();
    let transcript = Transcript::new("s".into(), messages);
    assert_eq!(transcript.current_cwd(), None);
}

#[test]
fn jump_to_last_user_message_finds_the_user_row() {
    let messages: Vec<SessionMessage> = serde_json::from_str(
        r#"[{"id":"u0","role":"user","sessionId":"s","order":1,"createdAt":"1970-01-01T00:00:00.000Z","agent":"","model":{"providerId":"","modelId":""},"blocks":[]},{"id":"a0","role":"assistant","sessionId":"s","order":2,"createdAt":"1970-01-01T00:00:00.000Z","parentId":"","providerId":"","modelId":"","mode":"","agent":"","workingDirectory":{"cwd":"","root":""},"cost":0,"usage":{"inputTokens":0,"outputTokens":0,"reasoningTokens":0,"cacheReadTokens":0,"cacheWriteTokens":0},"blocks":[]}]"#,
    )
    .unwrap();
    let mut transcript = Transcript::new("s".into(), messages);
    assert!(transcript.jump_to_last_user_message());
    transcript.step_message(1);
    transcript.step_message(-1);

    let mut empty = Transcript::new("s".into(), Vec::new());
    assert!(!empty.jump_to_last_user_message());
}

#[test]
fn recent_tools_lists_the_latest_calls_newest_first() {
    let messages: Vec<SessionMessage> = serde_json::from_str(
        r#"[{"id":"m0","role":"assistant","sessionId":"s","order":1,"createdAt":"1970-01-01T00:00:00.000Z","parentId":"","providerId":"","modelId":"","mode":"","agent":"","workingDirectory":{"cwd":"","root":""},"cost":0,"usage":{"inputTokens":0,"outputTokens":0,"reasoningTokens":0,"cacheReadTokens":0,"cacheWriteTokens":0},"blocks":[{"id":"t0","sessionId":"s","messageId":"m0","order":1,"type":"tool_call","callId":"c","toolName":"read","executor":"engine","progress":{"status":"succeeded","input":{},"output":"","title":"","startedAt":"1970-01-01T00:00:00.000Z","endedAt":"1970-01-01T00:00:00.000Z"}},{"id":"t1","sessionId":"s","messageId":"m0","order":2,"type":"tool_call","callId":"c","toolName":"bash","executor":"engine","progress":{"status":"running","input":{},"startedAt":"1970-01-01T00:00:00.000Z"}}]}]"#,
    )
    .unwrap();
    let transcript = Transcript::new("s".into(), messages);
    let tools = transcript.recent_tools(5);
    assert_eq!(tools[0], ("bash".to_string(), "running".to_string()));
    assert_eq!(tools[1], ("read".to_string(), "succeeded".to_string()));
}

#[test]
fn latest_todos_feed_the_sidebar() {
    let messages: Vec<SessionMessage> = serde_json::from_str(
        r#"[{"id":"m0","role":"assistant","sessionId":"s","order":1,"createdAt":"1970-01-01T00:00:00.000Z","parentId":"","providerId":"","modelId":"","mode":"","agent":"","workingDirectory":{"cwd":"","root":""},"cost":0,"usage":{"inputTokens":0,"outputTokens":0,"reasoningTokens":0,"cacheReadTokens":0,"cacheWriteTokens":0},"blocks":[{"id":"t0","sessionId":"s","messageId":"m0","order":1,"type":"tool_call","callId":"c","toolName":"todowrite","executor":"engine","progress":{"status":"succeeded","input":{"todos":[{"content":"a","status":"completed"},{"content":"b","status":"pending"}]},"output":"","title":"","startedAt":"1970-01-01T00:00:00.000Z","endedAt":"1970-01-01T00:00:00.000Z"}}]}]"#,
    )
    .unwrap();
    let transcript = Transcript::new("s".into(), messages);
    let todos = transcript.latest_todos();
    assert_eq!(todos.len(), 2);
    let mut app = crate::state::AppState::new();
    app.transcript = Some(transcript);
    app.dispatch_command("todos");
    let Some(crate::dialog::Overlay::Todos(picker)) = app.overlay else {
        panic!("expected to-do picker");
    };
    assert_eq!(picker.title, "To-do list · 1/2 done");
    assert_eq!(picker.items[0].detail, "Done");
    assert_eq!(picker.items[1].detail, "Pending");
    assert_eq!(
        todos
            .iter()
            .filter(|(_, status)| status == "completed")
            .count(),
        1
    );
}

#[test]
fn loaded_turns_keep_their_own_persona_and_leave_missing_identity_unattributed() {
    let messages = ["plan", "API Reviewer", "  ", "bad\nname"]
        .into_iter()
        .enumerate()
        .map(|(order, agent)| {
            serde_json::from_value(serde_json::json!({
                "id": format!("m{order}"), "role": "assistant", "sessionId": "s", "order": order,
                "createdAt": "1970-01-01T00:00:01.000Z", "completedAt": "1970-01-01T00:00:02.000Z",
                "parentId": "", "providerId": "gateway", "modelId": "test-model", "mode": "",
                "agent": agent, "workingDirectory": { "cwd": "", "root": "" }, "cost": 0,
                "usage": { "inputTokens": 0, "outputTokens": 0, "reasoningTokens": 0, "cacheReadTokens": 0, "cacheWriteTokens": 0 },
                "blocks": []
            })).unwrap()
        })
        .collect();
    let mut transcript = Transcript::new("s".into(), messages);
    let text: Vec<String> = transcript
        .viewport_lines(80, 80, &Theme::dusk(), &ctx())
        .iter()
        .map(|line| line.to_string())
        .collect();
    let headers: Vec<_> = text
        .iter()
        .filter(|line| line.starts_with("▎ "))
        .map(String::as_str)
        .collect();
    assert_eq!(
        headers,
        [
            "▎ Plan Agent",
            "▎ API Reviewer",
            "▎ Assistant",
            "▎ Assistant"
        ]
    );
    assert!(
        text.iter()
            .any(|line| line.contains("◆ API Reviewer · ⌘ test-model"))
    );
    assert!(
        text.iter()
            .any(|line| line.trim_start().starts_with("⌘ test-model"))
    );
    assert!(
        !text
            .iter()
            .any(|line| line.to_ascii_lowercase().contains("build"))
    );
}

#[test]
fn the_last_assistant_turn_shows_a_model_signature_with_duration() {
    let theme = Theme::dusk();
    let messages: Vec<SessionMessage> = serde_json::from_str(
        r#"[{"id":"m0","role":"assistant","sessionId":"s","order":1,"createdAt":"1970-01-01T00:00:01.000Z","parentId":"","providerId":"","modelId":"claude","mode":"","agent":"plan","workingDirectory":{"cwd":"","root":""},"cost":0,"usage":{"inputTokens":0,"outputTokens":0,"reasoningTokens":0,"cacheReadTokens":0,"cacheWriteTokens":0},"completedAt":"1970-01-01T00:00:04.500Z","blocks":[{"id":"p0","sessionId":"s","messageId":"m0","order":1,"type":"text","text":"hi"}]}]"#,
    )
    .unwrap();
    let mut transcript = Transcript::new("s".into(), messages);
    let lines = transcript.viewport_lines(60, 20, &theme, &ctx());
    let text: Vec<String> = lines.iter().map(|line| line.to_string()).collect();
    assert!(
        text.iter().any(|line| line.contains("◆ plan")
            && line.contains("⌘ claude")
            && line.contains("3.5s"))
    );
}

#[test]
fn the_signature_sits_under_the_assistant_turn_not_a_trailing_user_message() {
    let theme = Theme::dusk();
    let messages: Vec<SessionMessage> = serde_json::from_str(
        r#"[{"id":"m0","role":"assistant","sessionId":"s","order":1,"createdAt":"1970-01-01T00:00:01.000Z","parentId":"","providerId":"","modelId":"claude","mode":"","agent":"","workingDirectory":{"cwd":"","root":""},"cost":0,"usage":{"inputTokens":0,"outputTokens":0,"reasoningTokens":0,"cacheReadTokens":0,"cacheWriteTokens":0},"completedAt":"1970-01-01T00:00:02.000Z","blocks":[{"id":"p0","sessionId":"s","messageId":"m0","order":1,"type":"text","text":"answer"}]},{"id":"m1","role":"user","sessionId":"s","order":2,"createdAt":"1970-01-01T00:00:00.000Z","agent":"","model":{"providerId":"","modelId":""},"blocks":[{"id":"p1","sessionId":"s","messageId":"m1","order":1,"type":"text","text":"nextquestion"}]}]"#,
    )
    .unwrap();
    let mut transcript = Transcript::new("s".into(), messages);
    let lines = transcript.viewport_lines(60, 20, &theme, &ctx());
    let text: Vec<String> = lines.iter().map(|line| line.to_string()).collect();
    let signature = text
        .iter()
        .position(|line| line.contains("⌘ claude"))
        .unwrap();
    let user = text
        .iter()
        .position(|line| line.contains("nextquestion"))
        .unwrap();
    assert!(signature < user);
}

#[test]
fn revert_hides_the_tail_and_shows_a_marker() {
    let theme = Theme::dusk();
    let mut transcript = transcript_with(&["first", "second", "third"]);
    let lines = transcript.viewport_lines(40, 20, &theme, &ctx_revert("m1"));
    let text: Vec<String> = lines.iter().map(|line| line.to_string()).collect();
    assert!(text.iter().any(|line| line.contains("first")));
    assert!(!text.iter().any(|line| line.contains("second")));
    assert!(!text.iter().any(|line| line.contains("third")));
    assert!(text.iter().any(|line| line.contains("2 messages reverted")));
}

fn ctx() -> RenderContext<'static> {
    RenderContext {
        details: true,
        spinner: "•",
        pending_call_id: None,
        revert_message_id: None,
        diff_wrap: false,
        conceal: false,
        show_thinking: true,
        show_timestamps: false,
    }
}

fn ctx_revert(id: &str) -> RenderContext<'_> {
    RenderContext {
        details: true,
        spinner: "•",
        pending_call_id: None,
        revert_message_id: Some(id),
        diff_wrap: false,
        conceal: false,
        show_thinking: true,
        show_timestamps: false,
    }
}

fn transcript_with(texts: &[&str]) -> Transcript {
    let messages = texts
        .iter()
        .enumerate()
        .map(|(i, text)| {
            crate::test_support::reply(&format!("m{i}"), "s", i as u64 + 1)
                .text(&format!("p{i}"), text)
                .build()
        })
        .collect();
    Transcript::new("s".into(), messages)
}

#[test]
fn stats_sum_cost_and_output_and_find_agent() {
    let messages: Vec<SessionMessage> = serde_json::from_str(
        r#"[{"id":"m1","role":"assistant","sessionId":"s","order":1,"createdAt":"1970-01-01T00:00:00.000Z","parentId":"","providerId":"","modelId":"","mode":"","agent":"build","workingDirectory":{"cwd":"","root":""},"cost":0.01,"usage":{"inputTokens":0,"outputTokens":100,"reasoningTokens":0,"cacheReadTokens":0,"cacheWriteTokens":0},"blocks":[]},{"id":"m2","role":"assistant","sessionId":"s","order":2,"createdAt":"1970-01-01T00:00:00.000Z","parentId":"","providerId":"","modelId":"","mode":"","agent":"plan","workingDirectory":{"cwd":"","root":""},"cost":0.02,"usage":{"inputTokens":0,"outputTokens":250,"reasoningTokens":0,"cacheReadTokens":0,"cacheWriteTokens":0},"blocks":[]}]"#,
    )
    .unwrap();
    let transcript = Transcript::new("s".into(), messages);
    assert!((transcript.total_cost() - 0.03).abs() < 1e-9);
    assert_eq!(transcript.total_output_tokens(), 350);
    assert_eq!(transcript.agent(), Some("plan"));
}

#[test]
fn a_freshly_announced_assistant_turn_with_no_parts_yet_shows_the_agent_header_and_a_thinking_line()
{
    let theme = Theme::dusk();
    let messages: Vec<SessionMessage> = serde_json::from_str(
        r#"[{"id":"m1","role":"user","sessionId":"s","order":1,"createdAt":"1970-01-01T00:00:00.000Z","agent":"","model":{"providerId":"","modelId":""},"blocks":[{"id":"p1","sessionId":"s","messageId":"m1","order":1,"type":"text","text":"hi"}]},{"id":"m2","role":"assistant","sessionId":"s","order":2,"createdAt":"1970-01-01T00:00:00.000Z","parentId":"","providerId":"","modelId":"","mode":"","agent":"plan","workingDirectory":{"cwd":"","root":""},"cost":0,"usage":{"inputTokens":0,"outputTokens":0,"reasoningTokens":0,"cacheReadTokens":0,"cacheWriteTokens":0},"blocks":[]}]"#,
    )
    .unwrap();
    let mut transcript = Transcript::new("s".into(), messages);
    let lines = transcript.viewport_lines(60, 20, &theme, &ctx());
    let text: Vec<String> = lines.iter().map(|line| line.to_string()).collect();
    assert!(text.iter().any(|line| line == "▎ Plan Agent"), "{text:?}");
    assert!(
        text.iter().any(|line| line.contains("thinking…")),
        "{text:?}"
    );
}

#[test]
fn a_completed_turn_with_no_parts_does_not_show_a_stale_thinking_line() {
    let theme = Theme::dusk();
    let messages: Vec<SessionMessage> = serde_json::from_str(
        r#"[{"id":"m1","role":"assistant","sessionId":"s","order":1,"createdAt":"1970-01-01T00:00:00.001Z","parentId":"","providerId":"","modelId":"","mode":"","agent":"build","workingDirectory":{"cwd":"","root":""},"cost":0,"usage":{"inputTokens":0,"outputTokens":0,"reasoningTokens":0,"cacheReadTokens":0,"cacheWriteTokens":0},"completedAt":"1970-01-01T00:00:00.002Z","blocks":[]}]"#,
    )
    .unwrap();
    let mut transcript = Transcript::new("s".into(), messages);
    let lines = transcript.viewport_lines(60, 20, &theme, &ctx());
    let text: Vec<String> = lines.iter().map(|line| line.to_string()).collect();
    assert!(
        !text.iter().any(|line| line.contains("thinking…")),
        "{text:?}"
    );
}

#[test]
fn only_the_last_message_can_show_the_thinking_line_not_an_earlier_empty_one() {
    let theme = Theme::dusk();
    let messages: Vec<SessionMessage> = serde_json::from_str(
        r#"[{"id":"m1","role":"assistant","sessionId":"s","order":1,"createdAt":"1970-01-01T00:00:00.000Z","parentId":"","providerId":"","modelId":"","mode":"","agent":"build","workingDirectory":{"cwd":"","root":""},"cost":0,"usage":{"inputTokens":0,"outputTokens":0,"reasoningTokens":0,"cacheReadTokens":0,"cacheWriteTokens":0},"blocks":[]},{"id":"m2","role":"user","sessionId":"s","order":2,"createdAt":"1970-01-01T00:00:00.000Z","agent":"","model":{"providerId":"","modelId":""},"blocks":[{"id":"p2","sessionId":"s","messageId":"m2","order":1,"type":"text","text":"go on"}]}]"#,
    )
    .unwrap();
    let mut transcript = Transcript::new("s".into(), messages);
    let lines = transcript.viewport_lines(60, 20, &theme, &ctx());
    let text: Vec<String> = lines.iter().map(|line| line.to_string()).collect();
    assert!(
        !text.iter().any(|line| line.contains("thinking…")),
        "{text:?}"
    );
}

#[test]
fn viewport_returns_at_most_inner_height() {
    let theme = Theme::dusk();
    let mut transcript = transcript_with(&["one", "two", "three"]);
    let lines = transcript.viewport_lines(20, 5, &theme, &ctx());
    assert!(lines.len() <= 3);
}

#[test]
fn scroll_moves_the_window_and_clamps() {
    let theme = Theme::dusk();
    let mut transcript = transcript_with(&["a", "b", "c", "d", "e", "f"]);
    transcript.viewport_lines(20, 4, &theme, &ctx());
    transcript.scroll_up(1000);
    transcript.viewport_lines(20, 4, &theme, &ctx());
    assert_eq!(transcript.scroll, 6 * 2 + 5 - 2);
    transcript.scroll_to_bottom();
    assert_eq!(transcript.scroll, 0);

    transcript.scroll_up(3);
    transcript.viewport_lines(20, 0, &theme, &ctx());
    assert_eq!(transcript.scroll, 3);
}

fn stream_text(transcript: &mut Transcript, id: &str, text: &str) {
    transcript.upsert_block(crate::test_support::text_block(
        id,
        &format!("m{id}"),
        "s",
        text,
    ));
}

#[test]
fn scrolled_up_view_holds_its_position_while_output_streams_in() {
    let theme = Theme::dusk();
    let mut transcript = transcript_with(&["a", "b", "c", "d", "e", "f", "g", "h"]);
    transcript.viewport_lines(20, 6, &theme, &ctx());
    transcript.scroll_up(4);
    transcript.viewport_lines(20, 6, &theme, &ctx());
    let top = transcript.top_offset();
    assert!(!transcript.has_unseen_below());

    stream_text(&mut transcript, "x1", "streamed");
    transcript.viewport_lines(20, 6, &theme, &ctx());
    stream_text(&mut transcript, "x2", "more");
    transcript.viewport_lines(20, 6, &theme, &ctx());

    assert_eq!(transcript.top_offset(), top);
    assert!(transcript.is_scrolled_up());
    assert!(transcript.has_unseen_below());

    transcript.scroll_to_bottom();
    transcript.viewport_lines(20, 6, &theme, &ctx());
    assert!(!transcript.is_scrolled_up());
    assert!(!transcript.has_unseen_below());
}

#[test]
fn following_view_keeps_tracking_the_newest_output() {
    let theme = Theme::dusk();
    let mut transcript = transcript_with(&["a", "b", "c", "d", "e", "f", "g", "h"]);
    transcript.viewport_lines(20, 6, &theme, &ctx());
    stream_text(&mut transcript, "x1", "streamed");
    transcript.viewport_lines(20, 6, &theme, &ctx());
    assert_eq!(transcript.scroll, 0);
    assert_eq!(
        transcript.top_offset() + transcript.viewport_height(),
        transcript.content_total()
    );
    assert!(!transcript.has_unseen_below());
}

#[test]
fn scrolling_back_down_to_the_bottom_resumes_following() {
    let theme = Theme::dusk();
    let mut transcript = transcript_with(&["a", "b", "c", "d", "e", "f", "g", "h"]);
    transcript.viewport_lines(20, 6, &theme, &ctx());
    transcript.scroll_up(3);
    transcript.viewport_lines(20, 6, &theme, &ctx());
    stream_text(&mut transcript, "x1", "streamed");
    transcript.viewport_lines(20, 6, &theme, &ctx());
    transcript.scroll_down(usize::MAX);
    transcript.viewport_lines(20, 6, &theme, &ctx());
    assert!(!transcript.has_unseen_below());
    stream_text(&mut transcript, "x2", "more");
    transcript.viewport_lines(20, 6, &theme, &ctx());
    assert_eq!(transcript.scroll, 0);
}

#[test]
fn streaming_upsert_marks_only_the_changed_part_dirty() {
    let theme = Theme::dusk();
    let mut transcript = transcript_with(&["hello"]);
    transcript.viewport_lines(20, 10, &theme, &ctx());
    assert!(transcript.cache.dirty.is_empty());
    let part = crate::test_support::block_json(
        r#"{"id":"p0","sessionId":"s","messageId":"m0","order":1,"type":"text","text":"hello world"}"#,
    )
    .unwrap();
    transcript.upsert_block(part);
    assert!(transcript.cache.dirty.contains("p0"));
    transcript.viewport_lines(20, 10, &theme, &ctx());
    assert!(transcript.cache.dirty.is_empty());
}
