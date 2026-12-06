use super::*;
use crate::admin::LanguagePolicyManaged;

fn policy(enabled: bool) -> LanguagePolicyManaged {
    serde_json::from_value(serde_json::json!({
        "enabled": enabled,
        "language": "en-AU",
        "spelling": "au",
        "formality": "neutral",
        "forbiddenCharacters": ["\u{2014}", "\u{2013}", "\u{201c}", "\u{201d}", "\u{2026}"],
        "forbiddenPhrases": ["delve into"],
        "styleGuide": ""
    }))
    .expect("policy fixture parses")
}

#[test]
fn title_request_carries_the_language_block_after_the_title_prompt() {
    let language = TurnLanguagePolicy::from_policy(&policy(true));
    let block = language
        .prompt_block
        .clone()
        .expect("enabled policy renders a block");
    let messages = title_messages(&language, "Fix the login page");
    let roles: Vec<MessageRole> = messages.iter().map(|message| message.role).collect();
    assert_eq!(
        roles,
        vec![
            MessageRole::System,
            MessageRole::System,
            MessageRole::User,
            MessageRole::User
        ]
    );
    assert_eq!(messages[0].content, TITLE_PROMPT);
    assert_eq!(messages[1].content, block);
    assert_eq!(messages[3].content, "Fix the login page");
}

#[test]
fn title_request_without_a_policy_is_unchanged() {
    let messages = title_messages(&TurnLanguagePolicy::default(), "Fix the login page");
    assert_eq!(messages.len(), 3);
    assert_eq!(messages[0].content, TITLE_PROMPT);
    assert!(
        messages
            .iter()
            .skip(1)
            .all(|message| message.role == MessageRole::User)
    );
}

#[test]
fn disabled_policy_adds_nothing_to_the_title_request() {
    let language = TurnLanguagePolicy::from_policy(&policy(false));
    assert_eq!(title_messages(&language, "hello").len(), 3);
    assert_eq!(
        apply_title_cleanup(&language, "Login \u{2014} fix\u{2026}"),
        "Login \u{2014} fix\u{2026}"
    );
}

#[test]
fn generated_title_is_cleaned_with_the_policy_rules() {
    let language = TurnLanguagePolicy::from_policy(&policy(true));
    assert_eq!(
        apply_title_cleanup(
            &language,
            "Login\u{2014}fix for \u{201c}SSO\u{201d} 1\u{2013}2\u{2026}"
        ),
        "Login - fix for \"SSO\" 1-2..."
    );
}

#[test]
fn title_cleanup_never_leaves_edge_whitespace() {
    let language = TurnLanguagePolicy::from_policy(&policy(true));
    assert_eq!(
        apply_title_cleanup(&language, "\u{2014} Login fix"),
        "- Login fix"
    );
}
