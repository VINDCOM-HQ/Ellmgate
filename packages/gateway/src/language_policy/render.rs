use crate::admin::LanguagePolicyManaged;

const HEADING: &str = "# Language and Output Policy";
const FOOTER: &str = "These rules apply to **every** natural-language response, including code comments, commit messages, PR descriptions, error explanations, and inline conversational text.";

pub fn system_prompt_block(policy: &LanguagePolicyManaged) -> String {
    if !policy.enabled {
        return String::new();
    }
    let mut lines: Vec<String> = vec![HEADING.to_string(), String::new()];
    lines.push(format!(
        "- Respond in **{}** ({}). Use {} spelling and conventions throughout.",
        describe_language(&policy.language),
        policy.language,
        describe_spelling(policy.spelling.as_deref(), &policy.language),
    ));
    lines.push(describe_formality(&policy.formality).to_string());
    if !policy.forbidden_characters.is_empty() {
        let list = policy
            .forbidden_characters
            .iter()
            .map(|c| format!("`{c}` ({})", describe_character(c)))
            .collect::<Vec<_>>()
            .join(", ");
        lines.push(format!(
            "- **Do NOT use these characters in any response:** {list}. If you need a substitute, use a regular hyphen `-`, three dots `...`, or straight quotes `\"` / `'`."
        ));
    }
    if !policy.forbidden_phrases.is_empty() {
        let list = policy
            .forbidden_phrases
            .iter()
            .map(|p| format!("\"{p}\""))
            .collect::<Vec<_>>()
            .join(", ");
        lines.push(format!(
            "- **Do NOT use these words or phrases:** {list}. Rewrite naturally without them \u{2014} do not just substitute synonyms that mean the same thing."
        ));
    }
    let style_guide = js_trim(&policy.style_guide);
    if !style_guide.is_empty() {
        lines.push(String::new());
        lines.push("## Additional style guidance".to_string());
        lines.push(String::new());
        lines.push(style_guide.to_string());
    }
    lines.push(String::new());
    lines.push(FOOTER.to_string());
    lines.join("\n")
}

fn describe_formality(formality: &str) -> &'static str {
    match formality {
        "formal" => "- Tone: **formal**. Avoid contractions, slang, and casual filler.",
        "casual" => "- Tone: **casual**. Plain language, contractions are fine.",
        _ => "- Tone: **neutral and professional**. Direct, no filler, no overformality.",
    }
}

pub fn describe_language(tag: &str) -> &str {
    match tag {
        "en-US" => "US English",
        "en-GB" => "British English",
        "en-AU" => "Australian English",
        "en-CA" => "Canadian English",
        "en-NZ" => "New Zealand English",
        "en-IE" => "Irish English",
        "en-IN" => "Indian English",
        "es" => "Spanish",
        "es-ES" => "Spanish (Spain)",
        "es-MX" => "Spanish (Mexico)",
        "fr" => "French",
        "fr-FR" => "French (France)",
        "fr-CA" => "French (Canada)",
        "de" => "German",
        "de-DE" => "German (Germany)",
        "de-CH" => "German (Switzerland)",
        "it" => "Italian",
        "pt" => "Portuguese",
        "pt-BR" => "Portuguese (Brazil)",
        "pt-PT" => "Portuguese (Portugal)",
        "nl" => "Dutch",
        "ja" => "Japanese",
        "ja-JP" => "Japanese",
        "ko" => "Korean",
        "zh-CN" => "Simplified Chinese",
        "zh-TW" => "Traditional Chinese",
        "ar" => "Arabic",
        "ru" => "Russian",
        "sv" => "Swedish",
        "no" => "Norwegian",
        "da" => "Danish",
        "fi" => "Finnish",
        "pl" => "Polish",
        "tr" => "Turkish",
        "he" => "Hebrew",
        "hi" => "Hindi",
        other => other,
    }
}

pub fn describe_spelling(spelling: Option<&str>, language: &str) -> &'static str {
    match spelling {
        Some("us") => return "US",
        Some("uk") => return "British",
        Some("au") => return "Australian",
        Some("ca") => return "Canadian",
        _ => {}
    }
    if let Some(region) = language.strip_prefix("en-") {
        match region.to_lowercase().as_str() {
            "us" => return "US",
            "gb" => return "British",
            "au" => return "Australian",
            "ca" => return "Canadian",
            "nz" => return "New Zealand",
            "ie" => return "Irish",
            "in" => return "Indian",
            _ => {}
        }
    }
    "the locale's standard"
}

pub fn describe_character(c: &str) -> String {
    match c {
        "\u{2014}" => "em-dash".to_string(),
        "\u{2013}" => "en-dash".to_string(),
        "\u{2026}" => "horizontal ellipsis".to_string(),
        "\u{201C}" => "left smart quote".to_string(),
        "\u{201D}" => "right smart quote".to_string(),
        "\u{2018}" => "left smart apostrophe".to_string(),
        "\u{2019}" => "right smart apostrophe".to_string(),
        other => match other.chars().next() {
            Some(first) => format!("U+{:04X}", u32::from(first)),
            None => "U+?".to_string(),
        },
    }
}

fn is_js_whitespace(c: char) -> bool {
    matches!(
        c,
        '\u{0009}'
            | '\u{000A}'
            | '\u{000B}'
            | '\u{000C}'
            | '\u{000D}'
            | '\u{0020}'
            | '\u{00A0}'
            | '\u{1680}'
            | '\u{2000}'
            ..='\u{200A}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202F}'
                | '\u{205F}'
                | '\u{3000}'
                | '\u{FEFF}'
    )
}

pub fn js_trim(value: &str) -> &str {
    value.trim_matches(is_js_whitespace)
}
