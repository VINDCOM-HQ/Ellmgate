use serde_json::{Map, Value};

use crate::error::Result;
use crate::write::invalid;

pub(super) const MAX_TEXT_CHARS: usize = 32_767;

#[derive(Debug, Clone, PartialEq)]
pub(super) enum Content {
    Blank,
    Number(f64),
    Text(String),
    Bool(bool),
    Formula(String),
}

#[derive(Debug, Clone, PartialEq)]
pub(super) struct Cell {
    pub content: Content,
    pub format: Option<String>,
    pub style: Option<Value>,
    pub link: Option<String>,
    pub note: Option<String>,
    pub literal: bool,
}

impl Cell {
    fn plain(content: Content) -> Self {
        Self {
            content,
            format: None,
            style: None,
            link: None,
            note: None,
            literal: false,
        }
    }
}

const CELL_KEYS: [&str; 10] = [
    "v", "value", "f", "formula", "text", "date", "format", "style", "link", "note",
];

fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = year.div_euclid(400);
    let yoe = year - era * 400;
    let shifted = if month > 2 { month - 3 } else { month + 9 };
    let doy = (153 * shifted + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn days_in_month(year: i64, month: i64) -> i64 {
    match month {
        2 if (year % 4 == 0 && year % 100 != 0) || year % 400 == 0 => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

fn number_in(text: &str, range: std::ops::RangeInclusive<i64>) -> Option<i64> {
    if text.is_empty() || !text.chars().all(|ch| ch.is_ascii_digit()) {
        return None;
    }
    text.parse::<i64>()
        .ok()
        .filter(|value| range.contains(value))
}

pub(super) fn excel_serial(text: &str) -> Option<(f64, bool)> {
    let text = text.trim();
    let (date, time) = match text.split_once(['T', ' ']) {
        Some((date, time)) => (date, Some(time)),
        None => (text, None),
    };
    let mut parts = date.split('-');
    let year = number_in(parts.next()?, 1900..=9999)?;
    let month = number_in(parts.next()?, 1..=12)?;
    let day = number_in(parts.next()?, 1..=31)?;
    if parts.next().is_some() || date.len() != 10 || day > days_in_month(year, month) {
        return None;
    }
    let days = days_from_civil(year, month, day) - days_from_civil(1899, 12, 30);
    let fraction = match time {
        None => 0.0,
        Some(clock) => {
            let clock = clock.trim_end_matches('Z');
            let mut pieces = clock.split(':');
            let hours = number_in(pieces.next()?, 0..=23)?;
            let minutes = number_in(pieces.next()?, 0..=59)?;
            let seconds = match pieces.next() {
                Some(seconds) => number_in(seconds.split('.').next()?, 0..=59)?,
                None => 0,
            };
            (hours * 3600 + minutes * 60 + seconds) as f64 / 86_400.0
        }
    };
    Some((days as f64 + fraction, time.is_some()))
}

pub(super) fn is_date_format(code: &str) -> bool {
    let mut quoted = false;
    let mut bracketed = false;
    for ch in code.chars() {
        match ch {
            '"' => quoted = !quoted,
            '[' if !quoted => bracketed = true,
            ']' if !quoted => bracketed = false,
            'd' | 'y' | 'D' | 'Y' if !quoted && !bracketed => return true,
            _ => {}
        }
    }
    false
}

fn text_content(text: &str, at: &str, date_column: bool) -> Result<Content> {
    if text.chars().count() > MAX_TEXT_CHARS {
        return Err(invalid(format!(
            "{at}: text is longer than the {MAX_TEXT_CHARS} characters a cell can hold"
        )));
    }
    if let Some(formula) = text
        .strip_prefix('=')
        .filter(|rest| !rest.trim().is_empty())
    {
        return Ok(Content::Formula(formula.to_string()));
    }
    if date_column && let Some((serial, _)) = excel_serial(text) {
        return Ok(Content::Number(serial));
    }
    Ok(Content::Text(text.to_string()))
}

fn scalar(value: &Value, at: &str, date_column: bool) -> Result<Content> {
    match value {
        Value::Null => Ok(Content::Blank),
        Value::Bool(flag) => Ok(Content::Bool(*flag)),
        Value::Number(number) => number
            .as_f64()
            .filter(|number| number.is_finite())
            .map(Content::Number)
            .ok_or_else(|| invalid(format!("{at}: the number is out of range"))),
        Value::String(text) => text_content(text, at, date_column),
        Value::Array(_) | Value::Object(_) => Err(invalid(format!(
            "{at}: a cell is a value, a formula string starting with =, or an object such as {{\"v\": 1250, \"format\": \"$#,##0\"}}"
        ))),
    }
}

fn optional_text(object: &Map<String, Value>, key: &str, at: &str) -> Result<Option<String>> {
    match object.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(text)) => Ok(Some(text.clone())),
        Some(_) => Err(invalid(format!("{at}: \"{key}\" must be text"))),
    }
}

fn object_cell(object: &Map<String, Value>, at: &str, date_column: bool) -> Result<Cell> {
    if let Some(unknown) = object.keys().find(|key| !CELL_KEYS.contains(&key.as_str())) {
        return Err(invalid(format!(
            "{at}: unknown cell key \"{unknown}\"; use {}",
            CELL_KEYS.join(", ")
        )));
    }
    let mut format = optional_text(object, "format", at)?;
    let mut literal = false;
    let content = if let Some(formula) =
        optional_text(object, "f", at)?.or(optional_text(object, "formula", at)?)
    {
        Content::Formula(formula.trim_start_matches('=').to_string())
    } else if let Some(text) = optional_text(object, "text", at)? {
        literal = true;
        if text.chars().count() > MAX_TEXT_CHARS {
            return Err(invalid(format!(
                "{at}: text is longer than the {MAX_TEXT_CHARS} characters a cell can hold"
            )));
        }
        Content::Text(text)
    } else if let Some(date) = optional_text(object, "date", at)? {
        let (serial, has_time) = excel_serial(&date).ok_or_else(|| {
            invalid(format!(
                "{at}: \"{date}\" is not a date; use YYYY-MM-DD or YYYY-MM-DDTHH:MM"
            ))
        })?;
        if format.is_none() {
            format = Some(String::from(if has_time {
                "dd/mm/yyyy hh:mm"
            } else {
                "dd/mm/yyyy"
            }));
        }
        Content::Number(serial)
    } else {
        let value = object
            .get("v")
            .or_else(|| object.get("value"))
            .unwrap_or(&Value::Null);
        let effective_date = date_column || format.as_deref().is_some_and(is_date_format);
        scalar(value, at, effective_date)?
    };
    Ok(Cell {
        content,
        format,
        style: object
            .get("style")
            .cloned()
            .filter(|style| !style.is_null()),
        link: optional_text(object, "link", at)?,
        note: optional_text(object, "note", at)?,
        literal,
    })
}

pub(super) fn parse(value: &Value, at: &str, date_column: bool) -> Result<Cell> {
    match value {
        Value::Object(object) => object_cell(object, at, date_column),
        other => scalar(other, at, date_column).map(Cell::plain),
    }
}

pub(super) fn looks_numeric_text(text: &str) -> bool {
    let trimmed = text.trim();
    if !trimmed.chars().any(|ch| ch.is_ascii_digit()) {
        return false;
    }
    let core = trimmed
        .trim_start_matches(['-', '(', '$', '€', '£', 'A', 'U'])
        .trim_end_matches([')', '%']);
    let digits = core.replace(',', "");
    !digits.is_empty()
        && digits.chars().all(|ch| ch.is_ascii_digit() || ch == '.')
        && digits.matches('.').count() <= 1
        && (core.contains(',')
            || trimmed.contains(['$', '%', '€', '£'])
            || trimmed.starts_with('('))
}

#[cfg(test)]
#[path = "cells_tests.rs"]
mod tests;
