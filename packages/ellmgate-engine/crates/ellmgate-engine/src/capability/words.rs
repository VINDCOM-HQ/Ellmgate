#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(super) struct Word {
    pub text: String,
    pub dynamic: bool,
    pub quoted: bool,
    pub split: bool,
}

impl Word {
    pub fn literal(text: &str) -> Word {
        Word {
            text: text.to_string(),
            dynamic: false,
            quoted: false,
            split: false,
        }
    }

    pub fn lower(&self) -> String {
        self.text.to_lowercase()
    }

    pub fn is_flag(&self) -> bool {
        !self.quoted && self.text.starts_with('-') && self.text.len() > 1
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum Stdin {
    Terminal,
    Piped,
    Document(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Redirect {
    pub writes: bool,
    pub target: Word,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Simple {
    pub words: Vec<Word>,
    pub redirects: Vec<Redirect>,
    pub stdin: Stdin,
    pub background: bool,
    pub piped_out: bool,
    pub conditional: bool,
}

impl Simple {
    pub fn scoped(&self) -> bool {
        self.background || self.piped_out || self.stdin == Stdin::Piped
    }
}

impl Default for Simple {
    fn default() -> Self {
        Simple {
            words: Vec::new(),
            redirects: Vec::new(),
            stdin: Stdin::Terminal,
            background: false,
            piped_out: false,
            conditional: false,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(super) struct Parsed {
    pub commands: Vec<Simple>,
    pub nested: Vec<String>,
    pub opaque: bool,
}

pub(super) fn split_plain(text: &str) -> Vec<Word> {
    let mut words = Vec::new();
    let mut current = Word::default();
    let mut started = false;
    let mut in_quotes = false;
    for character in text.chars() {
        match character {
            '"' => {
                in_quotes = !in_quotes;
                current.quoted = true;
                started = true;
            }
            character if character.is_whitespace() && !in_quotes => {
                if started {
                    words.push(std::mem::take(&mut current));
                    started = false;
                }
            }
            character => {
                current.text.push(character);
                started = true;
            }
        }
    }
    if started {
        words.push(current);
    }
    words
}

pub(super) fn join_raw(words: &[Word]) -> String {
    words
        .iter()
        .map(|word| word.text.as_str())
        .collect::<Vec<_>>()
        .join(" ")
}

pub(super) fn any_dynamic(words: &[Word]) -> bool {
    words.iter().any(|word| word.dynamic)
}

pub(super) fn basename(text: &str) -> &str {
    text.rsplit(['/', '\\']).next().unwrap_or(text)
}

pub(super) fn is_path_like(text: &str) -> bool {
    text.contains('/') || text.contains('\\')
}

pub(super) fn program_name(text: &str) -> String {
    let base = basename(text).to_lowercase();
    let trimmed = base.trim_matches(|character| character == '\'' || character == '`');
    ["exe", "com"]
        .iter()
        .find_map(|extension| trimmed.strip_suffix(&format!(".{extension}")))
        .unwrap_or(trimmed)
        .to_string()
}

pub(super) fn balanced(chars: &[char], start: usize, open: char, close: char) -> (String, usize) {
    let mut depth = 1;
    let mut index = start;
    let mut quote: Option<char> = None;
    while index < chars.len() {
        let character = chars[index];
        match quote {
            Some(active) if character == active => quote = None,
            Some(_) => {}
            None if character == '\'' || character == '"' => quote = Some(character),
            None if character == open => depth += 1,
            None if character == close => {
                depth -= 1;
                if depth == 0 {
                    return (chars[start..index].iter().collect(), index + 1);
                }
            }
            None => {}
        }
        index += 1;
    }
    (chars[start..].iter().collect(), chars.len())
}

pub(super) fn opens_by_association(program: &str) -> bool {
    let lower = program.to_lowercase();
    if lower.contains("://") {
        return true;
    }
    match basename(&lower).rsplit_once('.') {
        Some((_, extension)) => !matches!(
            extension,
            "exe" | "com" | "bat" | "cmd" | "ps1" | "sh" | "msc" | "cpl"
        ),
        None => false,
    }
}
