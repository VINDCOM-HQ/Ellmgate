use unicode_normalization::UnicodeNormalization;

use super::record::LessonRejection;

pub(crate) const SUBJECT_MAX_CHARS: usize = 200;

const HIDDEN_RANGES: [(u32, u32); 24] = [
    (0x00AD, 0x00AD),
    (0x0300, 0x036F),
    (0x0600, 0x0605),
    (0x061C, 0x061C),
    (0x06DD, 0x06DD),
    (0x070F, 0x070F),
    (0x08E2, 0x08E2),
    (0x180B, 0x180F),
    (0x1AB0, 0x1AFF),
    (0x1DC0, 0x1DFF),
    (0x200B, 0x200F),
    (0x2028, 0x202E),
    (0x2060, 0x206F),
    (0x20D0, 0x20FF),
    (0xE000, 0xF8FF),
    (0xFE00, 0xFE0F),
    (0xFE20, 0xFE2F),
    (0xFEFF, 0xFEFF),
    (0xFFF9, 0xFFFB),
    (0x110BD, 0x110CD),
    (0x1BCA0, 0x1BCA3),
    (0x1D173, 0x1D17A),
    (0xE0000, 0xE0FFF),
    (0xF0000, 0x10FFFF),
];

const CONFUSABLES: [(char, char); 30] = [
    ('\u{0430}', 'a'),
    ('\u{0435}', 'e'),
    ('\u{043E}', 'o'),
    ('\u{0440}', 'p'),
    ('\u{0441}', 'c'),
    ('\u{0443}', 'y'),
    ('\u{0445}', 'x'),
    ('\u{0456}', 'i'),
    ('\u{0458}', 'j'),
    ('\u{0455}', 's'),
    ('\u{0501}', 'd'),
    ('\u{04BB}', 'h'),
    ('\u{0261}', 'g'),
    ('\u{03BF}', 'o'),
    ('\u{03B1}', 'a'),
    ('\u{03B5}', 'e'),
    ('\u{03B9}', 'i'),
    ('\u{03BA}', 'k'),
    ('\u{03BD}', 'v'),
    ('\u{03C1}', 'p'),
    ('\u{03C4}', 't'),
    ('\u{03C5}', 'u'),
    ('\u{03C7}', 'x'),
    ('\u{0410}', 'a'),
    ('\u{0415}', 'e'),
    ('\u{041E}', 'o'),
    ('\u{0420}', 'p'),
    ('\u{0421}', 'c'),
    ('\u{0425}', 'x'),
    ('\u{0406}', 'i'),
];

pub(crate) fn hidden(character: char) -> bool {
    let code = u32::from(character);
    (character.is_control() && !matches!(character, '\n' | '\t'))
        || HIDDEN_RANGES
            .iter()
            .any(|(low, high)| (*low..=*high).contains(&code))
}

pub(crate) fn has_hidden(text: &str) -> bool {
    text.chars().any(hidden)
}

fn folded_char(character: char) -> char {
    CONFUSABLES
        .iter()
        .find(|(from, _)| *from == character)
        .map_or(character, |(_, to)| *to)
}

pub(crate) fn folded(text: &str) -> String {
    let normalised: String = text.nfkc().map(folded_char).collect();
    normalised
        .split_whitespace()
        .collect::<Vec<&str>>()
        .join(" ")
        .to_lowercase()
}

pub(crate) fn looks_alike(text: &str) -> bool {
    let normalised: String = text.nfkc().collect();
    normalised != text
        || text
            .chars()
            .any(|character| CONFUSABLES.iter().any(|(from, _)| *from == character))
}

const INSTRUCTION_FILES: [&str; 9] = [
    "agents.md",
    "claude.md",
    "gemini.md",
    ".cursorrules",
    ".windsurfrules",
    ".clinerules",
    "copilot-instructions.md",
    "ellmgate.md",
    "readme.agents.md",
];

const INSTRUCTION_FOLDERS: [&str; 7] = [
    ".github",
    ".cursor",
    ".claude",
    ".ellmgate",
    ".windsurf",
    ".vscode",
    ".git",
];

fn subject_character(character: char) -> bool {
    character.is_ascii_alphanumeric() || matches!(character, '.' | '_' | '-' | '/')
}

fn instruction_file(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    let components: Vec<&str> = lower.split('/').collect();
    components
        .iter()
        .any(|component| INSTRUCTION_FOLDERS.contains(component))
        || components.last().is_some_and(|name| {
            INSTRUCTION_FILES.contains(name) || name.ends_with(".instructions.md")
        })
}

pub(crate) fn subject_path(raw: &str) -> Result<(), LessonRejection> {
    if raw.is_empty() || raw.chars().count() > SUBJECT_MAX_CHARS {
        return Err(LessonRejection::Subject);
    }
    if has_hidden(raw) {
        return Err(LessonRejection::HiddenCharacter);
    }
    if !raw.is_ascii() || looks_alike(raw) {
        return Err(LessonRejection::NonAscii);
    }
    if !raw.chars().all(subject_character) {
        return Err(LessonRejection::Subject);
    }
    let unsafe_component = raw
        .split('/')
        .any(|component| component.is_empty() || component == "." || component == "..");
    if unsafe_component {
        return Err(LessonRejection::Subject);
    }
    if instruction_file(raw) {
        return Err(LessonRejection::InstructionFile);
    }
    Ok(())
}

#[cfg(test)]
#[path = "text_tests.rs"]
mod tests;
