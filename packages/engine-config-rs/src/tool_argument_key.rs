use serde_json::Value;

use crate::argument_path::{percent_decoded_once, resolved_path_value};
use crate::rule_resolution::RuleAction;

pub const PARITY_FIXTURE: &str = include_str!("../fixtures/tool-argument-key.parity.json");

pub const VOLATILE_ARGUMENT_FIELDS: &[&str] = &[
    "timeout",
    "cursor",
    "page",
    "offset",
    "requestId",
    "request_id",
    "nonce",
];

const FIELD_DELIMITER: char = ';';
const VALUE_DELIMITER: char = '=';
const KEY_OPEN: char = '(';
const KEY_CLOSE: char = ')';
const EVERY_TARGET: &str = "*";
const URL_TARGET_FIELD: &str = "url";
const OPTIONAL_ARGUMENTS_SUFFIX: &str = " *";
const NAME_RESERVED: &[char] = &['%', ';', '=', '(', ')', ':', '*', '?'];
const VALUE_RESERVED: &[char] = &['%', ';', '(', ')', '*', '?'];

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RuleTarget {
    ArgumentKey(String),
    Text(String),
}

impl RuleTarget {
    #[must_use]
    pub fn matches(&self, pattern: &str) -> bool {
        match self {
            Self::ArgumentKey(key) => argument_pattern_matches(key, pattern),
            Self::Text(text) => text_pattern_matches(text, pattern),
        }
    }

    #[must_use]
    pub fn matches_rule(&self, pattern: &str, action: RuleAction) -> bool {
        match self {
            Self::ArgumentKey(key) => argument_rule_matches(key, pattern, action),
            Self::Text(text) => text_pattern_matches(text, pattern),
        }
    }

    #[must_use]
    pub fn matches_url_rule(&self, pattern: &str, action: RuleAction) -> bool {
        crate::url_rule::url_rule_matches(self.text(), pattern, action)
    }

    #[must_use]
    pub fn text(&self) -> &str {
        match self {
            Self::ArgumentKey(text) | Self::Text(text) => text,
        }
    }
}

#[must_use]
pub fn managed_target_field(tool: &str) -> Option<&'static str> {
    match tool {
        "websearch" => Some("query"),
        "webfetch" => Some(URL_TARGET_FIELD),
        "task" => Some("subagent_type"),
        _ => None,
    }
}

#[must_use]
pub fn is_url_target(tool: &str) -> bool {
    managed_target_field(tool) == Some(URL_TARGET_FIELD)
}

#[must_use]
pub fn tool_rule_matches(
    tool: &str,
    target: &RuleTarget,
    pattern: &str,
    action: RuleAction,
) -> bool {
    if is_url_target(tool) {
        target.matches_url_rule(pattern, action)
    } else {
        target.matches_rule(pattern, action)
    }
}

#[must_use]
pub fn rule_target(tool: &str, arguments: &Value) -> RuleTarget {
    match managed_target_field(tool) {
        Some(field) => RuleTarget::Text(
            arguments
                .get(field)
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string(),
        ),
        None => RuleTarget::ArgumentKey(argument_key(tool, arguments)),
    }
}

fn escaped(text: &str, reserved: &[char]) -> String {
    text.chars()
        .map(|symbol| {
            if reserved.contains(&symbol) {
                format!("%{:02X}", u32::from(symbol))
            } else {
                symbol.to_string()
            }
        })
        .collect()
}

fn field_part(name: &str, value: &Value) -> Option<String> {
    let field = escaped(name, NAME_RESERVED);
    match value {
        Value::Null => None,
        Value::String(text) => Some(format!("{field}={}", escaped(text, VALUE_RESERVED))),
        Value::Number(number) => Some(format!("{field}={number}")),
        Value::Bool(flag) => Some(format!("{field}={flag}")),
        Value::Array(_) => Some(format!("{field}:array")),
        Value::Object(_) => Some(format!("{field}:object")),
    }
}

#[must_use]
pub fn argument_key(tool: &str, arguments: &Value) -> String {
    let fields: Vec<String> = arguments
        .as_object()
        .map(|map| {
            let mut names: Vec<&String> = map.keys().collect();
            names.sort();
            names
                .into_iter()
                .filter(|name| !VOLATILE_ARGUMENT_FIELDS.contains(&name.as_str()))
                .filter_map(|name| field_part(name, &map[name]))
                .collect()
        })
        .unwrap_or_default();
    format!(
        "{}({})",
        escaped(tool, NAME_RESERVED),
        fields.join(&FIELD_DELIMITER.to_string())
    )
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Token {
    Literal(char),
    OneInField,
    AnyInField,
    AnyAcrossFields,
}

fn tokens(pattern: &str) -> Vec<Token> {
    let symbols: Vec<char> = pattern.chars().collect();
    symbols
        .iter()
        .enumerate()
        .filter(|(index, symbol)| **symbol != '*' || *index == 0 || symbols[index - 1] != '*')
        .map(|(index, symbol)| match symbol {
            '*' if symbols.get(index + 1) == Some(&'*') => Token::AnyAcrossFields,
            '*' => Token::AnyInField,
            '?' => Token::OneInField,
            other => Token::Literal(*other),
        })
        .collect()
}

fn advance(text: &[char], reach: &[bool], token: Token) -> Vec<bool> {
    let step = |index: usize, accepts: &dyn Fn(char) -> bool| {
        index > 0 && reach[index - 1] && accepts(text[index - 1])
    };
    match token {
        Token::Literal(expected) => (0..=text.len())
            .map(|index| step(index, &|symbol| symbol == expected))
            .collect(),
        Token::OneInField => (0..=text.len())
            .map(|index| step(index, &|symbol| symbol != FIELD_DELIMITER))
            .collect(),
        Token::AnyInField => (0..=text.len())
            .scan(false, |carried, index| {
                let open =
                    reach[index] || (*carried && index > 0 && text[index - 1] != FIELD_DELIMITER);
                *carried = open;
                Some(open)
            })
            .collect(),
        Token::AnyAcrossFields => (0..=text.len())
            .scan(false, |carried, index| {
                *carried = *carried || reach[index];
                Some(*carried)
            })
            .collect(),
    }
}

fn fielded_glob(text: &[char], pattern: &str) -> bool {
    let start: Vec<bool> = (0..=text.len()).map(|index| index == 0).collect();
    tokens(pattern)
        .into_iter()
        .fold(start, |reach, token| advance(text, &reach, token))
        .last()
        .copied()
        .unwrap_or(false)
}

#[must_use]
pub fn argument_pattern_matches(key: &str, pattern: &str) -> bool {
    if pattern == EVERY_TARGET {
        return true;
    }
    let text: Vec<char> = key.chars().collect();
    fielded_glob(&text, pattern)
        || pattern
            .strip_suffix(OPTIONAL_ARGUMENTS_SUFFIX)
            .is_some_and(|command| fielded_glob(&text, command))
}

fn path_resolved_field(field: &str) -> String {
    field
        .split_once(VALUE_DELIMITER)
        .and_then(|(name, value)| {
            resolved_path_value(&percent_decoded_once(value))
                .map(|resolved| format!("{name}={}", escaped(&resolved, VALUE_RESERVED)))
        })
        .unwrap_or_else(|| field.to_string())
}

#[must_use]
pub fn path_resolved_key(key: &str) -> String {
    let parts = key
        .split_once(KEY_OPEN)
        .and_then(|(tool, rest)| Some((tool, rest.strip_suffix(KEY_CLOSE)?)));
    match parts {
        Some((tool, fields)) if !fields.is_empty() => {
            let resolved: Vec<String> = fields
                .split(FIELD_DELIMITER)
                .map(path_resolved_field)
                .collect();
            format!("{tool}({})", resolved.join(&FIELD_DELIMITER.to_string()))
        }
        _ => key.to_string(),
    }
}

#[must_use]
pub fn argument_rule_matches(key: &str, pattern: &str, action: RuleAction) -> bool {
    let as_sent = argument_pattern_matches(key, pattern);
    if action.grants() && key == pattern {
        return true;
    }
    let resolved = argument_pattern_matches(&path_resolved_key(key), pattern);
    if action.grants() {
        as_sent && resolved
    } else {
        as_sent || resolved
    }
}

fn glob_matches(text: &[char], pattern: &[char]) -> bool {
    let mut position = 0;
    let mut cursor = 0;
    let mut resume: Option<(usize, usize)> = None;
    while position < text.len() {
        match pattern.get(cursor) {
            Some('*') => {
                resume = Some((cursor, position));
                cursor += 1;
            }
            Some(expected) if *expected == '?' || *expected == text[position] => {
                position += 1;
                cursor += 1;
            }
            _ => match resume {
                Some((star, consumed)) => {
                    cursor = star + 1;
                    position = consumed + 1;
                    resume = Some((star, consumed + 1));
                }
                None => return false,
            },
        }
    }
    pattern
        .get(cursor..)
        .is_none_or(|rest| rest.iter().all(|symbol| *symbol == '*'))
}

#[must_use]
pub fn text_pattern_matches(text: &str, pattern: &str) -> bool {
    let text: Vec<char> = text.chars().collect();
    let full: Vec<char> = pattern.chars().collect();
    if glob_matches(&text, &full) {
        return true;
    }
    pattern
        .strip_suffix(OPTIONAL_ARGUMENTS_SUFFIX)
        .is_some_and(|command| glob_matches(&text, &command.chars().collect::<Vec<char>>()))
}
