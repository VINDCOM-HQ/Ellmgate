use std::collections::HashSet;
use std::sync::OnceLock;

use regex::{Regex, RegexBuilder};
use serde_json::Value;

use crate::agents::{
    RoutingCondition, RoutingConditionType, RoutingOperator, RoutingRule, RoutingValue,
};
use crate::models::ModelRef;

const SUBAGENT: &str = "subagent";
const KEYWORD_SIZE_LIMIT: usize = 1 << 20;
const FILE_REFERENCE: &str = r"(?-u:\b)[A-Za-z0-9_-]+\.(?:ts|js|tsx|jsx|py|go|rs|java|svelte|vue|css|html|sql|yaml|yml|json|toml|md)(?-u:\b)";
const COMPLEX_WORDS: &str = r"(?i-u)\b(?:architect|design|refactor|migrate|scale|performance|optimize|debug|investigate|analyze|implement|system|infrastructure|pipeline)\b";
const MULTI_STEP_WORDS: &str =
    r"(?i-u)\b(?:first|then|next|finally|step|phase|stage|additionally)\b";
const CODE_FENCE: &str = "```";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RunMode {
    Primary,
    Subagent,
}

#[derive(Debug, Clone, Copy)]
pub struct RoutingInput<'a> {
    pub text: &'a str,
    pub mode: RunMode,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Signals {
    pub message_length: usize,
    pub file_count: usize,
    pub complexity_score: usize,
}

fn compiled(cell: &'static OnceLock<Option<Regex>>, pattern: &str) -> Option<&'static Regex> {
    cell.get_or_init(|| Regex::new(pattern).ok()).as_ref()
}

fn file_reference() -> Option<&'static Regex> {
    static CELL: OnceLock<Option<Regex>> = OnceLock::new();
    compiled(&CELL, FILE_REFERENCE)
}

fn complex_words() -> Option<&'static Regex> {
    static CELL: OnceLock<Option<Regex>> = OnceLock::new();
    compiled(&CELL, COMPLEX_WORDS)
}

fn multi_step_words() -> Option<&'static Regex> {
    static CELL: OnceLock<Option<Regex>> = OnceLock::new();
    compiled(&CELL, MULTI_STEP_WORDS)
}

fn js_length(text: &str) -> usize {
    text.encode_utf16().count()
}

pub fn file_count(text: &str) -> usize {
    file_reference().map_or(0, |pattern| {
        pattern
            .find_iter(text)
            .map(|found| found.as_str())
            .collect::<HashSet<_>>()
            .len()
    })
}

fn length_points(length: usize) -> usize {
    match length {
        2001.. => 3,
        501..=2000 => 2,
        201..=500 => 1,
        _ => 0,
    }
}

fn found(pattern: Option<&Regex>, text: &str) -> bool {
    pattern.is_some_and(|pattern| pattern.is_match(text))
}

pub fn complexity_score(text: &str, files: usize) -> usize {
    let code_blocks = (text.matches(CODE_FENCE).count() / 2).min(3);
    let complex = if found(complex_words(), text) { 2 } else { 0 };
    let multi_step = usize::from(found(multi_step_words(), text));
    length_points(js_length(text)) + code_blocks + files.min(3) + complex + multi_step
}

pub fn signals(text: &str) -> Signals {
    let files = file_count(text);
    Signals {
        message_length: js_length(text),
        file_count: files,
        complexity_score: complexity_score(text, files),
    }
}

fn is_js_whitespace(character: char) -> bool {
    matches!(
        character,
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

fn decimal_literal() -> Option<&'static Regex> {
    static CELL: OnceLock<Option<Regex>> = OnceLock::new();
    compiled(
        &CELL,
        r"^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$",
    )
}

fn radix_literal(text: &str) -> Option<f64> {
    let radix = match text.get(..2)? {
        "0x" | "0X" => 16,
        "0o" | "0O" => 8,
        "0b" | "0B" => 2,
        _ => return None,
    };
    let digits = text.get(2..)?;
    if digits.is_empty() {
        return Some(f64::NAN);
    }
    digits.chars().try_fold(0.0_f64, |total, digit| {
        digit
            .to_digit(radix)
            .map(|value| total * f64::from(radix) + f64::from(value))
    })
}

fn text_number(text: &str) -> f64 {
    let trimmed = text.trim_matches(is_js_whitespace);
    match trimmed {
        "" => 0.0,
        "Infinity" | "+Infinity" => f64::INFINITY,
        "-Infinity" => f64::NEG_INFINITY,
        _ => radix_literal(trimmed).unwrap_or_else(|| {
            if found(decimal_literal(), trimmed) {
                trimmed.parse::<f64>().unwrap_or(f64::NAN)
            } else {
                f64::NAN
            }
        }),
    }
}

pub fn js_number(value: &RoutingValue) -> f64 {
    match value {
        RoutingValue::Number(number) => number.as_f64().unwrap_or(f64::NAN),
        RoutingValue::Text(text) => text_number(text),
    }
}

fn exponent_text(number: f64) -> String {
    let formatted = format!("{number:e}");
    match formatted.split_once('e') {
        Some((mantissa, exponent)) if !exponent.starts_with('-') => {
            format!("{mantissa}e+{exponent}")
        }
        _ => formatted,
    }
}

fn float_text(number: f64) -> String {
    let magnitude = number.abs();
    if magnitude != 0.0 && !(1e-6..1e21).contains(&magnitude) {
        return exponent_text(number);
    }
    format!("{number}")
}

pub fn js_string(value: &RoutingValue) -> String {
    match value {
        RoutingValue::Text(text) => text.clone(),
        RoutingValue::Number(number) if number.is_i64() || number.is_u64() => number.to_string(),
        RoutingValue::Number(number) => number.as_f64().map_or_else(String::new, float_text),
    }
}

fn compare(actual: f64, operator: RoutingOperator, expected: f64) -> bool {
    match operator {
        RoutingOperator::Lt => actual < expected,
        RoutingOperator::Lte => actual <= expected,
        RoutingOperator::Gt => actual > expected,
        RoutingOperator::Gte => actual >= expected,
        RoutingOperator::Eq => actual == expected,
        RoutingOperator::Matches => false,
    }
}

fn measured(actual: usize) -> f64 {
    u32::try_from(actual).map_or(f64::INFINITY, f64::from)
}

fn keyword_matches(condition: &RoutingCondition, text: &str) -> bool {
    let Ok(pattern) = RegexBuilder::new(&js_string(&condition.value))
        .case_insensitive(true)
        .size_limit(KEYWORD_SIZE_LIMIT)
        .build()
    else {
        return false;
    };
    let present = pattern.is_match(text);
    if condition.operator == RoutingOperator::Matches {
        present
    } else {
        !present
    }
}

fn agent_mode_matches(condition: &RoutingCondition, mode: RunMode) -> bool {
    let names_subagent = js_string(&condition.value) == SUBAGENT;
    let runs_as_subagent = mode == RunMode::Subagent;
    if condition.operator == RoutingOperator::Eq {
        names_subagent == runs_as_subagent
    } else {
        names_subagent != runs_as_subagent
    }
}

fn condition_matches(
    condition: &RoutingCondition,
    input: &RoutingInput<'_>,
    measured_signals: Signals,
) -> bool {
    let numeric = |actual: usize| {
        compare(
            measured(actual),
            condition.operator,
            js_number(&condition.value),
        )
    };
    match condition.kind {
        RoutingConditionType::MessageLength => numeric(measured_signals.message_length),
        RoutingConditionType::FileCount => numeric(measured_signals.file_count),
        RoutingConditionType::ComplexityScore => numeric(measured_signals.complexity_score),
        RoutingConditionType::KeywordMatch => keyword_matches(condition, input.text),
        RoutingConditionType::AgentMode => agent_mode_matches(condition, input.mode),
    }
}

pub fn route<'a>(rules: &'a [RoutingRule], input: &RoutingInput<'_>) -> Option<&'a ModelRef> {
    let measured_signals = signals(input.text);
    let mut ordered: Vec<&RoutingRule> = rules.iter().collect();
    ordered.sort_by_key(|rule| rule.priority);
    ordered
        .into_iter()
        .find(|rule| {
            rule.conditions
                .iter()
                .all(|condition| condition_matches(condition, input, measured_signals))
        })
        .map(|rule| &rule.model)
}

pub fn readable_rules(values: &[Value]) -> Vec<RoutingRule> {
    values
        .iter()
        .filter_map(|rule| serde_json::from_value(rule.clone()).ok())
        .collect()
}

#[cfg(test)]
#[path = "routing_tests.rs"]
mod tests;
