use once_cell::sync::Lazy;
use regex::{Captures, Regex};

static TAG: Lazy<Option<Regex>> = Lazy::new(|| Regex::new(r"(?s)<[^>]*>").ok());
static WHITESPACE: Lazy<Option<Regex>> = Lazy::new(|| Regex::new(r"\s+").ok());
static ENTITY: Lazy<Option<Regex>> =
    Lazy::new(|| Regex::new(r"&(#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[a-zA-Z]{2,8});").ok());
static INVISIBLE_BLOCKS: Lazy<Option<Regex>> = Lazy::new(|| {
    Regex::new(r"(?is)<(script|style|noscript|template|svg|head)\b[^>]*>.*?</(script|style|noscript|template|svg|head)\s*>").ok()
});
static COMMENTS: Lazy<Option<Regex>> = Lazy::new(|| Regex::new(r"(?s)<!--.*?-->").ok());
static BLOCK_BREAKS: Lazy<Option<Regex>> = Lazy::new(|| {
    Regex::new(r"(?i)<(br|/p|/div|/li|/h[1-6]|/tr|/section|/article|/header|/footer|/blockquote|/pre)\b[^>]*>").ok()
});
static BLANK_RUNS: Lazy<Option<Regex>> = Lazy::new(|| Regex::new(r"\n\s*\n+").ok());
static INLINE_SPACE: Lazy<Option<Regex>> = Lazy::new(|| Regex::new(r"[ \t\u{a0}]+").ok());

fn replace_all(pattern: &Lazy<Option<Regex>>, text: &str, replacement: &str) -> String {
    match pattern.as_ref() {
        Some(regex) => regex.replace_all(text, replacement).into_owned(),
        None => text.to_string(),
    }
}

fn named_entity(name: &str) -> Option<&'static str> {
    match name {
        "amp" => Some("&"),
        "lt" => Some("<"),
        "gt" => Some(">"),
        "quot" => Some("\""),
        "apos" => Some("'"),
        "nbsp" => Some(" "),
        "ndash" => Some("-"),
        "mdash" => Some("-"),
        "hellip" => Some("…"),
        "lsquo" | "rsquo" => Some("'"),
        "ldquo" | "rdquo" => Some("\""),
        "copy" => Some("©"),
        "reg" => Some("®"),
        "trade" => Some("™"),
        "middot" => Some("·"),
        "bull" => Some("•"),
        _ => None,
    }
}

pub fn decode_entities(text: &str) -> String {
    let Some(regex) = ENTITY.as_ref() else {
        return text.to_string();
    };
    regex
        .replace_all(text, |caps: &Captures| {
            let body = &caps[1];
            let decoded =
                if let Some(hex) = body.strip_prefix("#x").or_else(|| body.strip_prefix("#X")) {
                    u32::from_str_radix(hex, 16)
                        .ok()
                        .and_then(char::from_u32)
                        .map(String::from)
                } else if let Some(decimal) = body.strip_prefix('#') {
                    decimal
                        .parse::<u32>()
                        .ok()
                        .and_then(char::from_u32)
                        .map(String::from)
                } else {
                    named_entity(body).map(String::from)
                };
            decoded.unwrap_or_else(|| caps[0].to_string())
        })
        .into_owned()
}

pub fn collapse_whitespace(text: &str) -> String {
    replace_all(&WHITESPACE, text, " ").trim().to_string()
}

pub fn strip_tags(fragment: &str) -> String {
    let without_tags = replace_all(&TAG, fragment, " ");
    collapse_whitespace(&decode_entities(&without_tags))
}

pub fn truncate_chars(text: &str, limit: usize) -> String {
    if text.chars().count() <= limit {
        return text.to_string();
    }
    let kept: String = text.chars().take(limit.saturating_sub(1)).collect();
    format!("{}…", kept.trim_end())
}

pub fn html_to_plain_text(html: &str) -> String {
    let without_comments = replace_all(&COMMENTS, html, " ");
    let visible = replace_all(&INVISIBLE_BLOCKS, &without_comments, " ");
    let with_breaks = replace_all(&BLOCK_BREAKS, &visible, "\n");
    let without_tags = replace_all(&TAG, &with_breaks, " ");
    let decoded = decode_entities(&without_tags);
    tidy_lines(&decoded)
}

pub fn tidy_lines(text: &str) -> String {
    let spaced = replace_all(&INLINE_SPACE, text, " ");
    let lines: Vec<&str> = spaced.lines().map(str::trim).collect();
    let joined = lines.join("\n");
    replace_all(&BLANK_RUNS, &joined, "\n\n").trim().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strip_tags_removes_markup_and_decodes_entities() {
        assert_eq!(
            strip_tags("<b>Rust</b> &amp; <i>Axum</i>&nbsp;&#8212; &#x27;docs&#x27;"),
            "Rust & Axum — 'docs'"
        );
    }

    #[test]
    fn unknown_entities_are_left_alone() {
        assert_eq!(decode_entities("a &bogus; b"), "a &bogus; b");
    }

    #[test]
    fn truncate_chars_adds_an_ellipsis_only_when_needed() {
        assert_eq!(truncate_chars("short", 10), "short");
        let truncated = truncate_chars(&"x".repeat(600), 500);
        assert_eq!(truncated.chars().count(), 500);
        assert!(truncated.ends_with('…'));
    }

    #[test]
    fn plain_text_drops_scripts_and_keeps_paragraph_breaks() {
        let html = "<html><head><title>T</title></head><body><p>One</p><script>var x = 1;</script><p>Two &amp; three</p></body></html>";
        assert_eq!(html_to_plain_text(html), "One\nTwo & three");
    }
}
