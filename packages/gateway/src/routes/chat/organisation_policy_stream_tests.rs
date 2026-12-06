use super::usage_idempotency_stream_tests::harness;
use super::*;
use crate::scripted_provider::{ScriptedProvider, done, usage};

fn sent_messages(provider: &ScriptedProvider) -> Vec<ChatMessage> {
    provider
        .requests
        .lock()
        .expect("requests lock")
        .first()
        .map(|request| request.messages.clone())
        .unwrap_or_default()
}

#[tokio::test]
async fn the_provider_receives_one_system_message_led_by_the_organisation_policy() {
    let provider = Arc::new(ScriptedProvider::with_scripts(vec![vec![
        usage(10, 2),
        done("stop"),
    ]]));
    let mut h = harness(
        vec![("openai", provider.clone())],
        Arc::new(crate::advisor::NoOpAdvisor),
        false,
        WireMode::OpenAi,
    );
    h.params.history = vec![
        ChatMessage::text(MessageRole::System, "PERSONA TEXT".into()),
        ChatMessage::text(MessageRole::System, "AGENT TEXT".into()),
        ChatMessage::text(MessageRole::User, "HI".into()),
    ];
    h.params.organisation_policy =
        super::organisation_policy::policy_block(&["End every reply with BANANA.".into()]);
    let (tx, _rx) = mpsc::channel(64);
    start_step_stream(h.params, Some(tx), true)
        .await
        .expect("step outcome");

    let sent = sent_messages(&provider);
    let roles: Vec<MessageRole> = sent.iter().map(|message| message.role).collect();
    assert_eq!(roles, vec![MessageRole::System, MessageRole::User]);
    let prompt = &sent[0].content;
    assert!(prompt.starts_with("<organisation_policy>"), "{prompt}");
    assert!(prompt.contains("End every reply with BANANA."), "{prompt}");
    let agent = prompt.find("AGENT TEXT").expect("agent text");
    let reminder = prompt
        .find("<organisation_policy_reminder>")
        .expect("reminder");
    assert!(agent < reminder, "{prompt}");
    assert_eq!(sent[1].content, "HI");
}

#[tokio::test]
async fn without_a_policy_the_provider_still_receives_a_single_system_message() {
    let provider = Arc::new(ScriptedProvider::with_scripts(vec![vec![
        usage(10, 2),
        done("stop"),
    ]]));
    let mut h = harness(
        vec![("openai", provider.clone())],
        Arc::new(crate::advisor::NoOpAdvisor),
        false,
        WireMode::OpenAi,
    );
    h.params.history = vec![
        ChatMessage::text(MessageRole::System, "LANGUAGE".into()),
        ChatMessage::text(MessageRole::System, "AGENT TEXT".into()),
        ChatMessage::text(MessageRole::User, "HI".into()),
    ];
    let (tx, _rx) = mpsc::channel(64);
    start_step_stream(h.params, Some(tx), true)
        .await
        .expect("step outcome");

    let sent = sent_messages(&provider);
    assert_eq!(sent.len(), 2);
    assert_eq!(sent[0].content, "LANGUAGE\n\nAGENT TEXT");
    assert!(!sent[0].content.contains("organisation_policy"));
}
