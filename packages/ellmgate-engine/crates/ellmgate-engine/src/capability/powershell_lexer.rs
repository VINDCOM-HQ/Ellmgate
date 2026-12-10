use super::super::words::{Parsed, Redirect, Simple, Stdin, Word, balanced};

fn at_token_start(out: &[char]) -> bool {
    out.last()
        .is_none_or(|previous| previous.is_whitespace() || ";|({}&".contains(*previous))
}

fn skip_here_string(chars: &[char], index: usize, quote: char, out: &mut Vec<char>) -> usize {
    let mut cursor = index + 2;
    out.extend_from_slice(&chars[index..cursor]);
    while cursor < chars.len() {
        let closes = chars[cursor] == quote
            && chars.get(cursor + 1) == Some(&'@')
            && (cursor == 0 || chars[cursor - 1] == '\n');
        out.push(chars[cursor]);
        cursor += 1;
        if closes {
            out.push('@');
            return cursor + 1;
        }
    }
    cursor
}

pub(super) fn strip_comments(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out: Vec<char> = Vec::with_capacity(chars.len());
    let mut index = 0;
    while index < chars.len() {
        let character = chars[index];
        match character {
            '@' if matches!(chars.get(index + 1), Some('\'') | Some('"')) => {
                let quote = chars[index + 1];
                index = skip_here_string(&chars, index, quote, &mut out);
            }
            '\'' | '"' => {
                out.push(character);
                index += 1;
                while index < chars.len() {
                    let inner = chars[index];
                    out.push(inner);
                    index += 1;
                    if inner == '`' && character == '"' && index < chars.len() {
                        out.push(chars[index]);
                        index += 1;
                        continue;
                    }
                    if inner == character {
                        if chars.get(index) == Some(&character) {
                            out.push(character);
                            index += 1;
                            continue;
                        }
                        break;
                    }
                }
            }
            '<' if chars.get(index + 1) == Some(&'#') => {
                index += 2;
                while index < chars.len()
                    && !(chars[index] == '#' && chars.get(index + 1) == Some(&'>'))
                {
                    index += 1;
                }
                index += 2;
                out.push(' ');
            }
            '#' if at_token_start(&out) => {
                while index < chars.len() && chars[index] != '\n' {
                    index += 1;
                }
            }
            '`' => {
                out.push(character);
                if let Some(next) = chars.get(index + 1) {
                    out.push(*next);
                }
                index += 2;
            }
            _ => {
                out.push(character);
                index += 1;
            }
        }
    }
    out.into_iter().collect()
}

struct Lexer {
    chars: Vec<char>,
    index: usize,
    parsed: Parsed,
    current: Simple,
    word: Word,
    has_word: bool,
    redirect_pending: bool,
}

pub(super) fn lex(code: &str) -> Parsed {
    let mut lexer = Lexer {
        chars: code.chars().collect(),
        index: 0,
        parsed: Parsed::default(),
        current: Simple::default(),
        word: Word::default(),
        has_word: false,
        redirect_pending: false,
    };
    lexer.run();
    lexer.parsed
}

impl Lexer {
    fn peek(&self, offset: usize) -> Option<char> {
        self.chars.get(self.index + offset).copied()
    }

    fn push(&mut self, character: char) {
        self.word.text.push(character);
        self.has_word = true;
    }

    fn finish_word(&mut self) {
        if !self.has_word {
            return;
        }
        let word = std::mem::take(&mut self.word);
        self.has_word = false;
        if std::mem::take(&mut self.redirect_pending) {
            self.current.redirects.push(Redirect {
                writes: true,
                target: word,
            });
        } else {
            self.current.words.push(word);
        }
    }

    fn finish_statement(&mut self, piped_next: bool) {
        self.finish_word();
        self.redirect_pending = false;
        let finished = std::mem::take(&mut self.current);
        if !finished.words.is_empty() || !finished.redirects.is_empty() {
            self.parsed.commands.push(finished);
        }
        if piped_next {
            self.current.stdin = Stdin::Piped;
        }
    }

    fn capture(&mut self, open: char, close: char) -> String {
        let (body, next) = balanced(&self.chars, self.index, open, close);
        self.index = next;
        body
    }

    fn group(&mut self, open: char, close: char, prefix: &str) {
        self.index += 1;
        let body = self.capture(open, close);
        self.has_word = true;
        self.word.dynamic = true;
        self.word
            .text
            .push_str(&format!("{prefix}{open}{body}{close}"));
        self.parsed.nested.push(body);
    }

    fn read_variable(&mut self) {
        self.has_word = true;
        self.word.dynamic = true;
        self.word.text.push('$');
        self.index += 1;
        if self.peek(0) == Some('{') {
            let start = self.index;
            self.index += 1;
            self.capture('{', '}');
            let text: String = self.chars[start..self.index].iter().collect();
            self.word.text.push_str(&text);
            return;
        }
        while let Some(character) = self.peek(0) {
            if !(character.is_alphanumeric()
                || character == '_'
                || character == ':'
                || character == '?')
            {
                break;
            }
            self.word.text.push(character);
            self.index += 1;
        }
    }

    fn read_single(&mut self) {
        self.index += 1;
        self.has_word = true;
        self.word.quoted = true;
        while self.index < self.chars.len() {
            let character = self.chars[self.index];
            self.index += 1;
            if character == '\'' {
                if self.peek(0) == Some('\'') {
                    self.word.text.push('\'');
                    self.index += 1;
                    continue;
                }
                return;
            }
            self.word.text.push(character);
        }
    }

    fn read_double(&mut self) {
        self.index += 1;
        self.has_word = true;
        self.word.quoted = true;
        while self.index < self.chars.len() {
            match self.chars[self.index] {
                '"' if self.peek(1) == Some('"') => {
                    self.word.text.push('"');
                    self.index += 2;
                }
                '"' => {
                    self.index += 1;
                    return;
                }
                '`' => {
                    if let Some(next) = self.peek(1) {
                        self.word.text.push(next);
                    }
                    self.index += 2;
                }
                '$' if self.peek(1) == Some('(') => {
                    self.index += 1;
                    self.group('(', ')', "$");
                }
                '$' if self
                    .peek(1)
                    .is_some_and(|next| next.is_alphanumeric() || next == '_' || next == '{') =>
                {
                    self.read_variable();
                }
                character => {
                    self.word.text.push(character);
                    self.index += 1;
                }
            }
        }
    }

    fn read_here_string(&mut self, quote: char) {
        self.index += 2;
        let start = self.index;
        while self.index < self.chars.len() {
            if self.chars[self.index] == quote
                && self.peek(1) == Some('@')
                && self.chars.get(self.index.wrapping_sub(1)) == Some(&'\n')
            {
                break;
            }
            self.index += 1;
        }
        let body: String = self.chars[start..self.index.min(self.chars.len())]
            .iter()
            .collect();
        self.index = (self.index + 2).min(self.chars.len());
        self.has_word = true;
        self.word.quoted = true;
        if quote == '"' && body.contains('$') {
            self.word.dynamic = true;
        }
        self.word.text.push_str(body.trim_matches(['\r', '\n']));
    }

    fn read_redirect(&mut self) {
        let stream = self.has_word
            && !self.word.quoted
            && (self.word.text == "*"
                || self
                    .word
                    .text
                    .chars()
                    .all(|character| character.is_ascii_digit()));
        if stream {
            self.word = Word::default();
            self.has_word = false;
        }
        self.finish_word();
        self.index += 1;
        if self.peek(0) == Some('>') {
            self.index += 1;
        }
        if self.peek(0) == Some('&') {
            self.index += 2;
            return;
        }
        self.redirect_pending = true;
    }

    fn run(&mut self) {
        while self.index < self.chars.len() {
            let character = self.chars[self.index];
            match character {
                '\'' => self.read_single(),
                '"' => self.read_double(),
                '@' if matches!(self.peek(1), Some('\'') | Some('"')) => {
                    let quote = self.chars[self.index + 1];
                    self.read_here_string(quote);
                }
                '@' if self.peek(1) == Some('(') => {
                    self.index += 1;
                    self.group('(', ')', "@");
                }
                '@' if self.peek(1) == Some('{') => {
                    self.index += 1;
                    self.group('{', '}', "@");
                }
                '$' if self.peek(1) == Some('(') => {
                    self.index += 1;
                    self.group('(', ')', "$");
                }
                '$' => self.read_variable(),
                '`' => {
                    match self.peek(1) {
                        Some('\n') | Some('\r') => {}
                        Some(next) => self.push(next),
                        None => {}
                    }
                    self.index += 2;
                    if self.peek(0) == Some('\n') && self.chars.get(self.index - 1) == Some(&'\r') {
                        self.index += 1;
                    }
                }
                '(' => self.group('(', ')', ""),
                '{' => self.group('{', '}', ""),
                ';' | '\n' | '\r' => {
                    self.finish_statement(false);
                    self.index += 1;
                }
                '|' => {
                    let doubled = self.peek(1) == Some('|');
                    self.finish_statement(!doubled);
                    self.index += if doubled { 2 } else { 1 };
                }
                '&' if self.peek(1) == Some('&') => {
                    self.finish_statement(false);
                    self.index += 2;
                }
                '&' if !self.has_word && self.current.words.is_empty() => {
                    self.push('&');
                    self.finish_word();
                    self.index += 1;
                }
                '&' => {
                    self.current.background = true;
                    self.finish_statement(false);
                    self.index += 1;
                }
                '>' => self.read_redirect(),
                character if character.is_whitespace() => {
                    self.finish_word();
                    self.index += 1;
                }
                character => {
                    self.push(character);
                    self.index += 1;
                }
            }
        }
        self.finish_statement(false);
    }
}
