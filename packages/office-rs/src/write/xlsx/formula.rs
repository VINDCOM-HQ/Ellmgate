use crate::error::Result;
use crate::write::invalid;

const DENIED_FUNCTIONS: [&str; 14] = [
    "WEBSERVICE",
    "FILTERXML",
    "RTD",
    "CALL",
    "REGISTER.ID",
    "EXEC",
    "IMAGE",
    "STOCKHISTORY",
    "COPILOT",
    "SQL.REQUEST",
    "DDE",
    "TRANSLATE",
    "DETECTLANGUAGE",
    "PY",
];

const SHEET_NAME_FORBIDDEN: [char; 7] = ['\\', '/', ':', '[', ']', '*', '?'];

fn refuse(at: &str, reason: &str) -> crate::error::OfficeError {
    invalid(format!("{at}: {reason}"))
}

fn is_external_reference(inside: &str) -> bool {
    let lower = inside.to_ascii_lowercase();
    lower.contains(".xl")
        || lower.contains(".csv")
        || inside.contains(['\\', '/', ':'])
        || (!inside.is_empty() && inside.chars().all(|ch| ch.is_ascii_digit()))
}

fn string_literal(chars: &[char], start: usize) -> (String, usize) {
    let mut index = start + 1;
    let mut text = String::new();
    while index < chars.len() {
        if chars[index] == '"' {
            if chars.get(index + 1) == Some(&'"') {
                text.push('"');
                index += 2;
                continue;
            }
            return (text, index + 1);
        }
        text.push(chars[index]);
        index += 1;
    }
    (text, index)
}

fn skip_whitespace(chars: &[char], mut index: usize) -> usize {
    while chars.get(index).is_some_and(|ch| ch.is_whitespace()) {
        index += 1;
    }
    index
}

fn is_safe_link_target(target: &str) -> bool {
    let lower = target.trim().to_ascii_lowercase();
    lower.starts_with("https://") || lower.starts_with("mailto:") || lower.starts_with('#')
}

fn check_hyperlink(chars: &[char], after_paren: usize, at: &str) -> Result<()> {
    let refused = || {
        refuse(
            at,
            "HYPERLINK may only point to https:// or mailto: addresses or to a place in the workbook, written as a plain text first argument",
        )
    };
    let index = skip_whitespace(chars, after_paren);
    if chars.get(index) != Some(&'"') {
        return Err(refused());
    }
    let (target, after) = string_literal(chars, index);
    let next = skip_whitespace(chars, after);
    if !matches!(chars.get(next), Some(',' | ')')) || !is_safe_link_target(&target) {
        return Err(refused());
    }
    Ok(())
}

fn quoted_sheet_name(chars: &[char], start: usize) -> (String, usize) {
    let mut index = start + 1;
    let mut name = String::new();
    while index < chars.len() {
        if chars[index] == '\'' {
            if chars.get(index + 1) == Some(&'\'') {
                name.push('\'');
                index += 2;
                continue;
            }
            return (name, index + 1);
        }
        name.push(chars[index]);
        index += 1;
    }
    (name, index)
}

fn names_a_sheet_of_another_book(chars: &[char], after_bracket: usize) -> bool {
    let mut index = after_bracket;
    if chars.get(index) == Some(&'\'') {
        return true;
    }
    while chars
        .get(index)
        .is_some_and(|ch| ch.is_alphanumeric() || matches!(ch, '_' | '.'))
    {
        index += 1;
    }
    index > after_bracket && chars.get(index) == Some(&'!')
}

pub(super) fn check(formula: &str, at: &str) -> Result<()> {
    let chars: Vec<char> = formula.chars().collect();
    let mut index = 0;
    while index < chars.len() {
        let ch = chars[index];
        match ch {
            '"' => {
                index = string_literal(&chars, index).1;
                continue;
            }
            '|' => {
                return Err(refuse(
                    at,
                    "dynamic data exchange (|) links to other programs are not allowed",
                ));
            }
            '\'' => {
                let (name, after) = quoted_sheet_name(&chars, index);
                if name.contains(SHEET_NAME_FORBIDDEN) {
                    return Err(refuse(
                        at,
                        "references to other workbooks or files are not allowed",
                    ));
                }
                index = after;
                continue;
            }
            '[' => {
                let close = chars[index..]
                    .iter()
                    .position(|candidate| *candidate == ']')
                    .map_or(chars.len(), |offset| index + offset);
                let inside: String = chars[index + 1..close.min(chars.len())].iter().collect();
                if is_external_reference(&inside)
                    || names_a_sheet_of_another_book(&chars, close + 1)
                {
                    return Err(refuse(
                        at,
                        "references to other workbooks or files are not allowed",
                    ));
                }
                index = close + 1;
                continue;
            }
            _ => {}
        }
        if ch.is_ascii_alphabetic() || ch == '_' {
            let start = index;
            while index < chars.len()
                && (chars[index].is_ascii_alphanumeric() || matches!(chars[index], '_' | '.'))
            {
                index += 1;
            }
            if chars.get(index) == Some(&'!') {
                let qualifier: String = chars[start..index].iter().collect();
                if is_external_reference(&qualifier) {
                    return Err(refuse(
                        at,
                        "references to other workbooks or files are not allowed",
                    ));
                }
            }
            if chars.get(index) == Some(&'(') {
                let name: String = chars[start..index]
                    .iter()
                    .collect::<String>()
                    .to_ascii_uppercase();
                let bare = name
                    .trim_start_matches("_XLFN.")
                    .trim_start_matches("_XLWS.");
                if DENIED_FUNCTIONS.contains(&bare) {
                    return Err(refuse(
                        at,
                        &format!(
                            "{bare} is not allowed because it reaches outside the workbook or runs code"
                        ),
                    ));
                }
                if bare == "HYPERLINK" {
                    check_hyperlink(&chars, index + 1, at)?;
                }
            }
            continue;
        }
        index += 1;
    }
    Ok(())
}

const NEWER_FUNCTIONS: [&str; 39] = [
    "XLOOKUP",
    "XMATCH",
    "FILTER",
    "UNIQUE",
    "SORT",
    "SORTBY",
    "SEQUENCE",
    "RANDARRAY",
    "LET",
    "LAMBDA",
    "TEXTSPLIT",
    "TEXTBEFORE",
    "TEXTAFTER",
    "VSTACK",
    "HSTACK",
    "TOCOL",
    "TOROW",
    "WRAPROWS",
    "WRAPCOLS",
    "TAKE",
    "DROP",
    "CHOOSECOLS",
    "CHOOSEROWS",
    "EXPAND",
    "MAP",
    "REDUCE",
    "SCAN",
    "MAKEARRAY",
    "BYROW",
    "BYCOL",
    "ISOMITTED",
    "GROUPBY",
    "PIVOTBY",
    "REGEXTEST",
    "REGEXEXTRACT",
    "REGEXREPLACE",
    "PERCENTOF",
    "TRIMRANGE",
    "IMAGE",
];

pub(super) fn newer_functions(formula: &str) -> Vec<&'static str> {
    let chars: Vec<char> = formula.chars().collect();
    let mut found: Vec<&'static str> = Vec::new();
    let mut index = 0;
    while index < chars.len() {
        let ch = chars[index];
        if ch == '"' {
            index = string_literal(&chars, index).1;
            continue;
        }
        if ch.is_ascii_alphabetic() || ch == '_' {
            let start = index;
            while index < chars.len()
                && (chars[index].is_ascii_alphanumeric() || matches!(chars[index], '_' | '.'))
            {
                index += 1;
            }
            if chars.get(index) == Some(&'(') {
                let name = chars[start..index]
                    .iter()
                    .collect::<String>()
                    .to_ascii_uppercase();
                let bare = name
                    .trim_start_matches("_XLFN.")
                    .trim_start_matches("_XLWS.");
                if let Some(known) = NEWER_FUNCTIONS.iter().find(|known| **known == bare)
                    && !found.contains(known)
                {
                    found.push(known);
                }
            }
            continue;
        }
        index += 1;
    }
    found
}

pub(super) fn uses_structured_reference(formula: &str) -> bool {
    let chars: Vec<char> = formula.chars().collect();
    let mut index = 0;
    while index < chars.len() {
        match chars[index] {
            '"' => index = string_literal(&chars, index).1,
            '[' => return true,
            _ => index += 1,
        }
    }
    false
}

#[cfg(test)]
#[path = "formula_tests.rs"]
mod tests;
