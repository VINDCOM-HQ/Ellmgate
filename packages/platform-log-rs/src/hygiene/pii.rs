use std::sync::OnceLock;

use regex::Regex;

const EMAIL_KIND: &str = "email_address";
const PHONE_KIND: &str = "phone_number";
const PHONE_DIGITS_MIN: usize = 9;
const PHONE_DIGITS_MAX: usize = 15;

const EMAIL_PATTERN: &str =
    r"(?i)\b[a-z0-9._%+-]{1,64}@[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63})*\.[a-z]{2,24}\b";
const PHONE_PATTERN: &str = r"\+?\(?\d[\d ().-]{6,22}\d";
const DATE_PATTERN: &str = r"\d{4}-\d{2}-\d{2}";

struct Patterns {
    email: Regex,
    phone: Regex,
    date: Regex,
}

fn patterns() -> Option<&'static Patterns> {
    static PATTERNS: OnceLock<Option<Patterns>> = OnceLock::new();
    PATTERNS
        .get_or_init(|| {
            Some(Patterns {
                email: Regex::new(EMAIL_PATTERN).ok()?,
                phone: Regex::new(PHONE_PATTERN).ok()?,
                date: Regex::new(DATE_PATTERN).ok()?,
            })
        })
        .as_ref()
}

fn digit_count(candidate: &str) -> usize {
    candidate.chars().filter(char::is_ascii_digit).count()
}

fn has_separator(candidate: &str) -> bool {
    candidate
        .chars()
        .any(|character| matches!(character, ' ' | '(' | ')' | '-' | '.'))
}

fn looks_like_phone(candidate: &str, date: &Regex) -> bool {
    let digits = digit_count(candidate);
    let shaped =
        candidate.starts_with('+') || candidate.starts_with('0') || has_separator(candidate);
    (PHONE_DIGITS_MIN..=PHONE_DIGITS_MAX).contains(&digits)
        && shaped
        && !date.is_match(candidate)
        && !candidate.contains("..")
        && (!candidate.contains('.') || candidate.contains(' '))
}

pub fn personal_data_kinds(text: &str) -> Vec<&'static str> {
    let Some(found) = patterns() else {
        return vec![EMAIL_KIND, PHONE_KIND];
    };
    let mut kinds = Vec::new();
    if found.email.is_match(text) {
        kinds.push(EMAIL_KIND);
    }
    let phone = found
        .phone
        .find_iter(text)
        .any(|candidate| looks_like_phone(candidate.as_str().trim_end(), &found.date));
    if phone {
        kinds.push(PHONE_KIND);
    }
    kinds
}

pub fn contains_personal_data(text: &str) -> bool {
    !personal_data_kinds(text).is_empty()
}

#[cfg(test)]
#[path = "pii_tests.rs"]
mod tests;
