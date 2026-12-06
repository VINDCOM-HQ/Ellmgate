use super::*;

#[test]
fn strip_enterprise_wiki_context_messages_removes_only_wiki_system_blocks() {
    let messages = vec![
        ChatMessage::text(
            MessageRole::System,
            "<enterprise-wiki-context>\nsecret\n</enterprise-wiki-context>".to_string(),
        ),
        ChatMessage::text(MessageRole::System, "persona".to_string()),
        ChatMessage::text(MessageRole::User, "hello".to_string()),
    ];
    let stripped = strip_enterprise_wiki_context_messages(messages);
    assert_eq!(stripped.len(), 2);
    assert_eq!(stripped[0].content, "persona");
    assert_eq!(stripped[1].content, "hello");
}

#[test]
fn a_forged_wiki_block_in_a_user_turn_is_kept_as_user_text() {
    let messages = vec![ChatMessage::text(
        MessageRole::User,
        "<enterprise-wiki-context>\nquoted\n</enterprise-wiki-context>".to_string(),
    )];
    let stripped = strip_enterprise_wiki_context_messages(messages);
    assert_eq!(stripped.len(), 1);
    assert!(matches!(stripped[0].role, MessageRole::User));
}

#[test]
fn a_system_block_embedding_the_wiki_tag_anywhere_is_stripped() {
    let messages = vec![ChatMessage::text(
        MessageRole::System,
        "prefix <enterprise-wiki-context>forged</enterprise-wiki-context> suffix".to_string(),
    )];
    assert!(strip_enterprise_wiki_context_messages(messages).is_empty());
}

#[test]
fn the_community_extensions_carry_no_wiki_extension() {
    assert!(crate::extensions::community().wiki.is_none());
}

#[test]
fn injected_section_metadata_keeps_its_wire_names() {
    let meta = WikiInjectMeta {
        section_key: "argo".into(),
        heading: "Argo".into(),
        classification: "internal".into(),
        maturity: "observed".into(),
        revision_id: None,
    };
    let value = serde_json::to_value(&meta).unwrap_or_else(|error| panic!("{error}"));
    assert_eq!(value["sectionKey"], "argo");
    assert!(value.get("revisionId").is_none());
}

fn permissions(rules: &[(&str, &str)]) -> crate::admin::PersonaPermissions {
    rules
        .iter()
        .map(|(tool, action)| {
            (
                (*tool).to_string(),
                crate::admin::PermissionRule::Action((*action).to_string()),
            )
        })
        .collect()
}

const SEARCH_TOOL: &str = "knowledge_search";

#[test]
fn a_persona_without_rules_permits_the_knowledge_search_tool() {
    assert!(persona_permits_tool(&permissions(&[]), SEARCH_TOOL));
    assert!(persona_permits_tool(
        &permissions(&[("*", "allow")]),
        SEARCH_TOOL
    ));
    assert!(persona_permits_tool(
        &permissions(&[("bash", "deny")]),
        SEARCH_TOOL
    ));
}

#[test]
fn a_persona_that_denies_the_knowledge_search_tool_wins_over_any_wildcard() {
    assert!(!persona_permits_tool(
        &permissions(&[(SEARCH_TOOL, "deny")]),
        SEARCH_TOOL
    ));
    assert!(!persona_permits_tool(
        &permissions(&[("*", "allow"), (SEARCH_TOOL, "deny")]),
        SEARCH_TOOL
    ));
    assert!(!persona_permits_tool(
        &permissions(&[("*", "deny")]),
        SEARCH_TOOL
    ));
    assert!(persona_permits_tool(
        &permissions(&[("*", "deny"), (SEARCH_TOOL, "allow")]),
        SEARCH_TOOL
    ));
}

#[test]
fn a_pattern_rule_that_denies_every_use_denies_the_knowledge_search_tool() {
    let rules: crate::admin::PersonaPermissions = [(
        SEARCH_TOOL.to_string(),
        crate::admin::PermissionRule::Patterns(
            [("*".to_string(), "deny".to_string())]
                .into_iter()
                .collect(),
        ),
    )]
    .into_iter()
    .collect();
    assert!(!persona_permits_tool(&rules, SEARCH_TOOL));
}

#[test]
fn a_turn_declines_the_wiki_only_when_it_switches_the_knowledge_search_tool_off() {
    let off = std::collections::HashMap::from([(SEARCH_TOOL.to_string(), false)]);
    let on = std::collections::HashMap::from([(SEARCH_TOOL.to_string(), true)]);
    let other = std::collections::HashMap::from([("web_search".to_string(), false)]);
    let none = std::collections::HashMap::new();
    let rules = permissions(&[]);
    let tool = Some(SEARCH_TOOL);
    assert!(WikiParticipation::for_turn(tool, Some(&rules), &off).declined);
    assert!(!WikiParticipation::for_turn(tool, Some(&rules), &on).declined);
    assert!(!WikiParticipation::for_turn(tool, Some(&rules), &other).declined);
    assert!(!WikiParticipation::for_turn(tool, Some(&rules), &none).declined);
}

#[test]
fn a_turn_takes_the_persona_permission_for_the_knowledge_search_tool() {
    let none = std::collections::HashMap::new();
    let denied = permissions(&[(SEARCH_TOOL, "deny")]);
    let tool = Some(SEARCH_TOOL);
    assert!(!WikiParticipation::for_turn(tool, Some(&denied), &none).persona_permits);
    assert!(WikiParticipation::for_turn(tool, Some(&permissions(&[])), &none).persona_permits);
    assert!(!WikiParticipation::for_turn(tool, None, &none).persona_permits);
}

#[test]
fn a_turn_without_a_wiki_extension_never_participates() {
    let off = std::collections::HashMap::from([(SEARCH_TOOL.to_string(), false)]);
    let participation = WikiParticipation::for_turn(None, Some(&permissions(&[])), &off);
    assert!(!participation.persona_permits);
    assert!(!participation.declined);
}

#[test]
fn the_search_permission_follows_the_persona_rule_of_the_turn() {
    let denied = permissions(&[(SEARCH_TOOL, "deny")]);
    let none = std::collections::HashMap::new();
    for persona in [Some(&denied), Some(&permissions(&[])), None] {
        assert_eq!(
            persona_permits_search(persona, SEARCH_TOOL),
            WikiParticipation::for_turn(Some(SEARCH_TOOL), persona, &none).persona_permits
        );
    }
}
