pub const REFUSAL_TEXT_LIMIT: usize = 400;

const SCANNED_CHARS: usize = 65_536;
const ESC: char = '\u{1b}';
const BEL: char = '\u{7}';
const STRING_TERMINATOR: char = '\u{9c}';
const C1_CSI: char = '\u{9b}';
const C1_STRING_STARTS: [char; 5] = ['\u{90}', '\u{98}', '\u{9d}', '\u{9e}', '\u{9f}'];
const STRING_OPENS: [char; 5] = ['P', 'X', ']', '^', '_'];
const ELLIPSIS: char = '…';

fn is_direction_control(ch: char) -> bool {
    matches!(
        ch,
        '\u{61c}' | '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'
    )
}

fn starts_escape(ch: char) -> bool {
    ch == ESC || ch == C1_CSI || C1_STRING_STARTS.contains(&ch)
}

fn skip_csi(chars: &mut impl Iterator<Item = char>) {
    for ch in chars.by_ref() {
        if ('\u{40}'..='\u{7e}').contains(&ch) {
            break;
        }
    }
}

fn skip_string(chars: &mut impl Iterator<Item = char>) {
    while let Some(ch) = chars.next() {
        if ch == BEL || ch == STRING_TERMINATOR {
            break;
        }
        if ch == ESC {
            chars.next();
            break;
        }
    }
}

fn skip_escape(lead: char, chars: &mut impl Iterator<Item = char>) {
    if lead == C1_CSI {
        skip_csi(chars);
        return;
    }
    if C1_STRING_STARTS.contains(&lead) {
        skip_string(chars);
        return;
    }
    match chars.next() {
        Some('[') => skip_csi(chars),
        Some(next) if STRING_OPENS.contains(&next) => skip_string(chars),
        _ => {}
    }
}

fn visible(raw: &str) -> String {
    let mut out = String::new();
    let mut chars = raw.chars().take(SCANNED_CHARS);
    while let Some(ch) = chars.next() {
        if starts_escape(ch) {
            skip_escape(ch, &mut chars);
        } else if !is_direction_control(ch) {
            out.push(if ch.is_control() { ' ' } else { ch });
        }
    }
    out
}

pub fn plain_text(raw: &str, limit: usize) -> Option<String> {
    let collapsed = visible(raw)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if collapsed.is_empty() {
        return None;
    }
    if collapsed.chars().count() <= limit {
        return Some(collapsed);
    }
    let head: String = collapsed.chars().take(limit).collect();
    Some(format!("{}{ELLIPSIS}", head.trim_end()))
}

#[cfg(test)]
#[path = "untrusted_text_tests.rs"]
mod tests;
