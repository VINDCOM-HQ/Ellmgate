use super::*;

fn contents(messages: &[ChatMessage]) -> Vec<(MessageRole, &str)> {
    messages
        .iter()
        .map(|message| (message.role, message.content.as_str()))
        .collect()
}

fn conversation() -> Vec<ChatMessage> {
    vec![
        ChatMessage::text(MessageRole::System, "client system".into()),
        ChatMessage::text(MessageRole::User, "hello".into()),
    ]
}

#[test]
fn the_language_block_is_the_first_system_message() {
    let mut messages = conversation();
    prepend_language_block(&mut messages, Some("LANGUAGE"));
    assert_eq!(
        contents(&messages),
        vec![
            (MessageRole::System, "LANGUAGE"),
            (MessageRole::System, "client system"),
            (MessageRole::User, "hello"),
        ]
    );
}

#[test]
fn no_block_means_no_extra_system_message() {
    let mut without = conversation();
    prepend_language_block(&mut without, None);
    let mut empty = conversation();
    prepend_language_block(&mut empty, Some(""));
    let expected = vec![
        (MessageRole::System, "client system"),
        (MessageRole::User, "hello"),
    ];
    assert_eq!(contents(&without), expected);
    assert_eq!(contents(&empty), expected);
}

fn position(haystack: &str, needle: &str) -> usize {
    haystack
        .find(needle)
        .unwrap_or_else(|| panic!("source is missing {needle}"))
}

#[test]
fn prepare_builds_the_policy_and_language_block_before_the_persona() {
    let prepare = include_str!("prepare.rs");
    let body = prepare
        .split("pub(crate) async fn prepare_start_stream_params(")
        .nth(1)
        .expect("prepare body");
    let helper = include_str!("system_context.rs");
    let helper_body = helper
        .split("pub(crate) async fn assemble_system_context_for(")
        .nth(1)
        .expect("system context body");
    let instructions = position(helper_body, "admin.system_instructions(tenant)");
    let language = position(helper_body, "crate::language_policy::for_turn(");
    let policy = position(helper_body, "policy_block(&instructions)");
    let prepend = position(helper_body, "prepend_language_block(");
    let persona = position(helper_body, "let persona_info =");
    assert!(instructions < language && language < policy);
    assert!(policy < prepend && prepend < persona);
    assert!(body.contains("super::system_context::assemble_system_context_for("));
    assert!(body.contains("system_context.prepend_to(&mut user_messages);"));
    assert!(body.contains("prose_cleanup: language_policy.cleanup,"));
    assert!(body.contains("let organisation_policy = system_context.organisation_policy;"));
}

#[test]
fn every_chat_wire_format_is_prepared_by_the_shared_function() {
    let chat = include_str!("mod.rs");
    let responses = include_str!("../responses.rs");
    assert!(chat.contains("prepare_start_stream_params(PrepareChatInput {"));
    assert!(responses.contains("prepare_start_stream_params(PrepareChatInput {"));
    assert!(responses.contains("wire_mode: WireMode::Responses,"));
    assert!(responses.contains("start_stream(stream_params, Some(permit))"));
    assert!(responses.contains("start_buffered_stream(stream_params).await"));
}

#[test]
fn every_provider_stream_is_wrapped_by_the_prose_cleaner() {
    let streaming = super::streaming::STREAMING_SOURCE;
    let wraps = streaming
        .matches("crate::language_policy::clean_assistant_text(")
        .count();
    assert_eq!(
        wraps, 4,
        "initial streams for start_stream and start_step_stream plus both retry reopen paths"
    );
    let reopen_sites = streaming.matches("ctx.upstream = ").count();
    let wrapped_reopens = streaming
        .matches("ctx.upstream = crate::language_policy::clean_assistant_text(")
        .count();
    assert_eq!(reopen_sites, wrapped_reopens);
}

#[test]
fn regenerate_paths_apply_the_policy_too() {
    let handlers = include_str!("handlers.rs");
    assert_eq!(
        handlers
            .matches("prepare_start_stream_params(PrepareChatInput {")
            .count(),
        1
    );
    assert!(!handlers.contains("prepend_language_block("));
    assert!(!handlers.contains("prose_cleanup:"));
    assert!(!handlers.contains("organisation_policy::policy_block("));
}
