use std::sync::Arc;

use futures::StreamExt;
use futures::stream;

use super::clean::CleanupRules;
use super::stream::{ProviderEventStream, clean_assistant_text};
use crate::admin::LanguagePolicyManaged;
use crate::providers::{ChatEvent, ProviderError};

fn rules() -> Option<Arc<CleanupRules>> {
    CleanupRules::from_policy(&LanguagePolicyManaged {
        forbidden_characters: vec!["\u{2014}".into(), "\u{2019}".into(), "\u{2605}".into()],
        enabled: true,
        ..LanguagePolicyManaged::default()
    })
}

fn upstream(events: Vec<Result<ChatEvent, ProviderError>>) -> ProviderEventStream {
    stream::iter(events).boxed()
}

fn delta(text: &str) -> Result<ChatEvent, ProviderError> {
    Ok(ChatEvent::Delta(text.to_string()))
}

fn done() -> Result<ChatEvent, ProviderError> {
    Ok(ChatEvent::Done {
        finish_reason: "stop".into(),
    })
}

#[derive(Debug, PartialEq, Eq)]
enum Seen {
    Delta(String),
    ToolCall(String, String),
    ToolCallDelta(Option<String>, Option<String>),
    Reasoning(String),
    Done,
    Error,
    Other,
}

async fn collect(stream: ProviderEventStream) -> Vec<Seen> {
    stream
        .map(|event| match event {
            Ok(ChatEvent::Delta(text)) => Seen::Delta(text),
            Ok(ChatEvent::ToolCall {
                name, arguments, ..
            }) => Seen::ToolCall(name, arguments),
            Ok(ChatEvent::ToolCallDelta {
                name,
                arguments_delta,
                ..
            }) => Seen::ToolCallDelta(name, arguments_delta),
            Ok(ChatEvent::Reasoning { thinking }) => Seen::Reasoning(thinking),
            Ok(ChatEvent::Done { .. }) => Seen::Done,
            Ok(_) => Seen::Other,
            Err(_) => Seen::Error,
        })
        .collect()
        .await
}

fn text_of(seen: &[Seen]) -> String {
    seen.iter()
        .filter_map(|event| match event {
            Seen::Delta(text) => Some(text.as_str()),
            _ => None,
        })
        .collect()
}

#[tokio::test]
async fn deltas_are_cleaned_and_the_held_tail_lands_before_done() {
    let seen = collect(clean_assistant_text(
        upstream(vec![
            delta("It"),
            delta("\u{2019}s fine "),
            delta("\u{2014}"),
            delta(" really \u{2014}"),
            done(),
        ]),
        rules(),
    ))
    .await;
    assert_eq!(text_of(&seen), "It's fine - really -");
    assert_eq!(seen.last(), Some(&Seen::Done));
    assert_eq!(
        seen[seen.len() - 2],
        Seen::Delta(" -".into()),
        "the held run is flushed immediately before Done"
    );
}

#[tokio::test]
async fn the_tail_is_flushed_when_the_provider_ends_without_done() {
    let seen = collect(clean_assistant_text(
        upstream(vec![delta("trailing \u{2605}"), delta(" ")]),
        rules(),
    ))
    .await;
    assert_eq!(seen, vec![Seen::Delta("trailing".into())]);
    let seen = collect(clean_assistant_text(
        upstream(vec![delta("end \u{2014}")]),
        rules(),
    ))
    .await;
    assert_eq!(text_of(&seen), "end -");
}

#[tokio::test]
async fn tool_calls_and_reasoning_pass_through_untouched() {
    let arguments = r#"{"text":"a—b","raw":"don’t — ★"}"#;
    let seen = collect(clean_assistant_text(
        upstream(vec![
            Ok(ChatEvent::Reasoning {
                thinking: "think \u{2014} don\u{2019}t".into(),
            }),
            delta("Calling\u{2014}now"),
            Ok(ChatEvent::ToolCallDelta {
                index: 0,
                id: Some("call_1".into()),
                name: Some("search\u{2014}tool".into()),
                arguments_delta: Some("{\"q\":\"\u{2014}\"".into()),
            }),
            Ok(ChatEvent::ToolCall {
                id: "call_1".into(),
                name: "search\u{2014}tool".into(),
                arguments: arguments.into(),
            }),
            done(),
        ]),
        rules(),
    ))
    .await;
    assert_eq!(
        seen,
        vec![
            Seen::Reasoning("think \u{2014} don\u{2019}t".into()),
            Seen::Delta("Calling - now".into()),
            Seen::ToolCallDelta(
                Some("search\u{2014}tool".into()),
                Some("{\"q\":\"\u{2014}\"".into())
            ),
            Seen::ToolCall("search\u{2014}tool".into(), arguments.into()),
            Seen::Done,
        ]
    );
}

#[tokio::test]
async fn without_rules_the_stream_is_returned_unchanged() {
    let seen = collect(clean_assistant_text(
        upstream(vec![delta("a\u{2014}b "), delta("\u{2019}"), done()]),
        None,
    ))
    .await;
    assert_eq!(
        seen,
        vec![
            Seen::Delta("a\u{2014}b ".into()),
            Seen::Delta("\u{2019}".into()),
            Seen::Done
        ]
    );
}

#[tokio::test]
async fn provider_errors_pass_through_in_order() {
    let seen = collect(clean_assistant_text(
        upstream(vec![delta("partial\u{2014}x"), Err(ProviderError::Timeout)]),
        rules(),
    ))
    .await;
    assert_eq!(seen, vec![Seen::Delta("partial - x".into()), Seen::Error]);
}

#[tokio::test]
async fn fenced_code_streamed_in_fragments_is_untouched() {
    let seen = collect(clean_assistant_text(
        upstream(vec![
            delta("See\u{2014}this:\n`"),
            delta("``js\nconst s = '\u{2014}'\n`"),
            delta("``\ndone\u{2014}"),
            done(),
        ]),
        rules(),
    ))
    .await;
    assert_eq!(
        text_of(&seen),
        "See - this:\n```js\nconst s = '\u{2014}'\n```\ndone -"
    );
}
