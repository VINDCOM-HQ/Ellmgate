use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::Value;

use crate::web::text::{html_to_plain_text, strip_tags};

pub const THIN_CONTENT_CHARS: usize = 200;
pub const SCRIPT_BUILT_NOTICE: &str = "This page builds its content with JavaScript in the browser, so only its summary could be read.";
const MAX_JSON_LD_DEPTH: usize = 4;
const MAX_JSON_LD_BLOCKS: usize = 16;
const JSON_LD_TEXT_KEYS: [&str; 4] = ["headline", "name", "description", "articleBody"];
const JSON_LD_NESTED_KEYS: [&str; 4] = [
    "@graph",
    "mainEntity",
    "mainEntityOfPage",
    "itemListElement",
];
const META_DESCRIPTION_KEYS: [&str; 3] = ["description", "og:description", "twitter:description"];

static JSON_LD: Lazy<Option<Regex>> = Lazy::new(|| {
    Regex::new(
        r#"(?is)<script\b[^>]*\btype\s*=\s*["']?application/ld\+json["']?[^>]*>(.*?)</script\s*>"#,
    )
    .ok()
});
static META_TAG: Lazy<Option<Regex>> = Lazy::new(|| Regex::new(r"(?is)<meta\b[^>]*>").ok());
static ATTRIBUTE: Lazy<Option<Regex>> =
    Lazy::new(|| Regex::new(r#"(?is)([a-z:_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))"#).ok());
static NOSCRIPT: Lazy<Option<Regex>> =
    Lazy::new(|| Regex::new(r"(?is)<noscript\b[^>]*>(.*?)</noscript\s*>").ok());
static SCRIPT_TAG: Lazy<Option<Regex>> = Lazy::new(|| Regex::new(r"(?is)<script\b[^>]*>").ok());

pub fn meaningful_chars(text: &str) -> usize {
    text.chars()
        .filter(|character| character.is_alphanumeric())
        .count()
}

pub fn is_thin(text: &str) -> bool {
    meaningful_chars(text) < THIN_CONTENT_CHARS
}

fn captures<'a>(pattern: &Lazy<Option<Regex>>, html: &'a str) -> Vec<&'a str> {
    pattern
        .as_ref()
        .map(|regex| {
            regex
                .captures_iter(html)
                .filter_map(|caps| caps.get(1).map(|found| found.as_str()))
                .collect()
        })
        .unwrap_or_default()
}

fn collect_json_ld(value: &Value, depth: usize, found: &mut Vec<String>) {
    if depth > MAX_JSON_LD_DEPTH {
        return;
    }
    match value {
        Value::Array(items) => items
            .iter()
            .for_each(|item| collect_json_ld(item, depth + 1, found)),
        Value::Object(fields) => {
            let title = fields
                .get("headline")
                .or_else(|| fields.get("name"))
                .and_then(Value::as_str);
            let texts = JSON_LD_TEXT_KEYS
                .iter()
                .filter(|key| **key != "headline" && **key != "name")
                .filter_map(|key| fields.get(*key).and_then(Value::as_str));
            title
                .into_iter()
                .chain(texts)
                .map(strip_tags)
                .filter(|text| !text.is_empty())
                .for_each(|text| found.push(text));
            JSON_LD_NESTED_KEYS
                .iter()
                .filter_map(|key| fields.get(*key))
                .for_each(|nested| collect_json_ld(nested, depth + 1, found));
        }
        _ => {}
    }
}

pub fn json_ld_texts(html: &str) -> Vec<String> {
    let mut found = Vec::new();
    captures(&JSON_LD, html)
        .into_iter()
        .take(MAX_JSON_LD_BLOCKS)
        .filter_map(|block| serde_json::from_str::<Value>(block.trim()).ok())
        .for_each(|value| collect_json_ld(&value, 0, &mut found));
    found
}

fn attribute_value(tag: &str, wanted: &str) -> Option<String> {
    let regex = ATTRIBUTE.as_ref()?;
    regex.captures_iter(tag).find_map(|caps| {
        let name = caps.get(1)?.as_str();
        if !name.eq_ignore_ascii_case(wanted) {
            return None;
        }
        caps.get(2)
            .or_else(|| caps.get(3))
            .or_else(|| caps.get(4))
            .map(|value| value.as_str().to_string())
    })
}

pub fn meta_descriptions(html: &str) -> Vec<String> {
    let Some(regex) = META_TAG.as_ref() else {
        return Vec::new();
    };
    regex
        .find_iter(html)
        .filter_map(|tag| {
            let tag = tag.as_str();
            let key = attribute_value(tag, "name").or_else(|| attribute_value(tag, "property"))?;
            let wanted = META_DESCRIPTION_KEYS
                .iter()
                .any(|candidate| key.eq_ignore_ascii_case(candidate));
            wanted
                .then(|| attribute_value(tag, "content"))
                .flatten()
                .map(|content| strip_tags(&content))
                .filter(|content| !content.is_empty())
        })
        .collect()
}

fn is_script_nag(text: &str) -> bool {
    text.to_ascii_lowercase().contains("javascript") && is_thin(text)
}

pub fn noscript_texts(html: &str) -> Vec<String> {
    captures(&NOSCRIPT, html)
        .into_iter()
        .map(html_to_plain_text)
        .filter(|text| !text.is_empty() && !is_script_nag(text))
        .collect()
}

fn is_executable_script(tag: &str) -> bool {
    match attribute_value(tag, "type") {
        None => true,
        Some(kind) => {
            let kind = kind.trim().to_ascii_lowercase();
            kind.is_empty()
                || kind == "module"
                || kind.contains("javascript")
                || kind.contains("ecmascript")
        }
    }
}

pub fn uses_scripts(html: &str) -> bool {
    SCRIPT_TAG.as_ref().is_some_and(|regex| {
        regex
            .find_iter(html)
            .any(|tag| is_executable_script(tag.as_str()))
    })
}

fn comparable(text: &str) -> String {
    text.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

pub fn supplement_thin_content(html: &str, content: &str) -> String {
    if !is_thin(content) {
        return content.to_string();
    }
    let mut seen = vec![comparable(content)];
    let mut sections: Vec<String> = Vec::new();
    if !content.trim().is_empty() {
        sections.push(content.trim().to_string());
    }
    let candidates = json_ld_texts(html)
        .into_iter()
        .chain(meta_descriptions(html))
        .chain(noscript_texts(html));
    for candidate in candidates {
        let key = comparable(&candidate);
        if key.is_empty() || seen.iter().any(|existing| existing.contains(&key)) {
            continue;
        }
        seen.push(key);
        sections.push(candidate);
    }
    let combined = sections.join("\n\n");
    if is_thin(&combined) && uses_scripts(html) {
        return if combined.is_empty() {
            SCRIPT_BUILT_NOTICE.to_string()
        } else {
            format!("{combined}\n\n{SCRIPT_BUILT_NOTICE}")
        };
    }
    combined
}

#[cfg(test)]
#[path = "structured_tests.rs"]
mod tests;
