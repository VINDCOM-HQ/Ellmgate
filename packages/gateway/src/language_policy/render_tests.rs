use super::render::{
    describe_character, describe_language, describe_spelling, js_trim, system_prompt_block,
};
use crate::admin::LanguagePolicyManaged;

fn enabled() -> LanguagePolicyManaged {
    LanguagePolicyManaged {
        enabled: true,
        ..LanguagePolicyManaged::default()
    }
}

const FOOTER: &str = "These rules apply to **every** natural-language response, including code comments, commit messages, PR descriptions, error explanations, and inline conversational text.";

#[test]
fn a_disabled_policy_renders_nothing() {
    assert_eq!(system_prompt_block(&LanguagePolicyManaged::default()), "");
    let disabled = LanguagePolicyManaged {
        forbidden_characters: vec!["\u{2014}".into()],
        style_guide: "Be brief.".into(),
        ..LanguagePolicyManaged::default()
    };
    assert_eq!(system_prompt_block(&disabled), "");
}

#[test]
fn the_minimal_enabled_policy_renders_the_exact_block() {
    let expected = [
        "# Language and Output Policy",
        "",
        "- Respond in **US English** (en-US). Use US spelling and conventions throughout.",
        "- Tone: **neutral and professional**. Direct, no filler, no overformality.",
        "",
        FOOTER,
    ]
    .join("\n");
    assert_eq!(system_prompt_block(&enabled()), expected);
}

#[test]
fn the_full_policy_renders_every_section_in_order() {
    let policy = LanguagePolicyManaged {
        language: "en-AU".into(),
        spelling: Some("uk".into()),
        formality: "formal".into(),
        forbidden_characters: vec!["\u{2014}".into(), "\u{2605}".into()],
        forbidden_phrases: vec!["delve".into(), "as an AI".into()],
        style_guide: "  \nKeep it short.\n\n".into(),
        enabled: true,
    };
    let expected = [
        "# Language and Output Policy",
        "",
        "- Respond in **Australian English** (en-AU). Use British spelling and conventions throughout.",
        "- Tone: **formal**. Avoid contractions, slang, and casual filler.",
        "- **Do NOT use these characters in any response:** `\u{2014}` (em-dash), `\u{2605}` (U+2605). If you need a substitute, use a regular hyphen `-`, three dots `...`, or straight quotes `\"` / `'`.",
        "- **Do NOT use these words or phrases:** \"delve\", \"as an AI\". Rewrite naturally without them \u{2014} do not just substitute synonyms that mean the same thing.",
        "",
        "## Additional style guidance",
        "",
        "Keep it short.",
        "",
        FOOTER,
    ]
    .join("\n");
    assert_eq!(system_prompt_block(&policy), expected);
}

#[test]
fn casual_and_unknown_formality_follow_the_typescript_branches() {
    let casual = LanguagePolicyManaged {
        formality: "casual".into(),
        ..enabled()
    };
    assert!(
        system_prompt_block(&casual)
            .contains("- Tone: **casual**. Plain language, contractions are fine.")
    );
    let unknown = LanguagePolicyManaged {
        formality: "shouty".into(),
        ..enabled()
    };
    assert!(system_prompt_block(&unknown).contains("- Tone: **neutral and professional**."));
}

#[test]
fn language_names_fall_back_to_the_tag() {
    assert_eq!(describe_language("ja-JP"), "Japanese");
    assert_eq!(describe_language("en-us"), "en-us");
    assert_eq!(describe_language("mi-NZ"), "mi-NZ");
}

#[test]
fn spelling_prefers_the_override_then_the_english_region() {
    assert_eq!(describe_spelling(Some("au"), "en-US"), "Australian");
    assert_eq!(describe_spelling(None, "en-NZ"), "New Zealand");
    assert_eq!(describe_spelling(None, "en-gb"), "British");
    assert_eq!(describe_spelling(None, "en-IN"), "Indian");
    assert_eq!(describe_spelling(None, "en-ZA"), "the locale's standard");
    assert_eq!(describe_spelling(None, "fr-FR"), "the locale's standard");
    assert_eq!(describe_spelling(Some(""), "en-CA"), "Canadian");
    assert_eq!(describe_spelling(Some("nz"), "en-IE"), "Irish");
}

#[test]
fn unknown_characters_are_named_by_their_first_code_point() {
    assert_eq!(describe_character("\u{2026}"), "horizontal ellipsis");
    assert_eq!(describe_character("\u{2019}"), "right smart apostrophe");
    assert_eq!(describe_character("a"), "U+0061");
    assert_eq!(describe_character("\u{1F600}"), "U+1F600");
    assert_eq!(describe_character("\u{2714}\u{FE0F}"), "U+2714");
    assert_eq!(describe_character(""), "U+?");
}

#[test]
fn style_guide_trimming_matches_javascript_trim() {
    assert_eq!(js_trim("\u{FEFF}\u{3000} body \u{2028}"), "body");
    assert_eq!(js_trim("\u{0085}body\u{0085}"), "\u{0085}body\u{0085}");
    let only_whitespace = LanguagePolicyManaged {
        style_guide: " \n\t\u{FEFF} ".into(),
        ..enabled()
    };
    assert!(!system_prompt_block(&only_whitespace).contains("## Additional style guidance"));
}

#[test]
fn the_managed_shape_tolerates_missing_and_null_fields() {
    let parsed: LanguagePolicyManaged = serde_json::from_str(
        r#"{"enabled":true,"language":null,"formality":null,"forbiddenCharacters":null,"styleGuide":null,"spelling":null}"#,
    )
    .expect("tolerant parse");
    assert!(
        serde_json::from_str::<LanguagePolicyManaged>(r#"{"enabled":true,"extra":1}"#).is_err(),
        "a field outside the contract is refused"
    );
    assert_eq!(
        parsed,
        LanguagePolicyManaged {
            enabled: true,
            ..LanguagePolicyManaged::default()
        }
    );
    let empty: LanguagePolicyManaged = serde_json::from_str("{}").expect("empty parse");
    assert!(!empty.enabled);
    assert_eq!(system_prompt_block(&empty), "");
}
