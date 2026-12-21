use super::super::words::{Parsed, Redirect, Simple, Stdin, Word, balanced};

#[derive(Clone, Copy, PartialEq, Eq)]
enum Pending {
    Nothing,
    Redirect(bool),
    HereString,
    Heredoc(bool),
}

struct Heredoc {
    delimiter: String,
    strip_tabs: bool,
    expands: bool,
    command: usize,
}

struct Lexer {
    chars: Vec<char>,
    index: usize,
    parsed: Parsed,
    current: Simple,
    word: Word,
    has_word: bool,
    pending: Pending,
    heredocs: Vec<Heredoc>,
    in_double: bool,
    brace: u8,
}

fn lexer(text: &str) -> Lexer {
    Lexer {
        chars: text.chars().collect(),
        index: 0,
        parsed: Parsed::default(),
        current: Simple::default(),
        word: Word::default(),
        has_word: false,
        pending: Pending::Nothing,
        heredocs: Vec::new(),
        in_double: false,
        brace: 0,
    }
}

pub(super) fn lex(text: &str) -> Parsed {
    let mut lexer = lexer(text);
    lexer.run();
    lexer.parsed
}

fn substitutions(text: &str) -> Parsed {
    let mut lexer = lexer(text);
    lexer.in_double = true;
    while lexer.index < lexer.chars.len() {
        match lexer.chars[lexer.index] {
            '\\' => lexer.index += 2,
            '$' => lexer.read_dollar(),
            '`' => lexer.read_backtick(),
            _ => lexer.index += 1,
        }
    }
    lexer.parsed
}

fn evaluates_names(body: &str) -> bool {
    body.chars()
        .any(|character| character.is_alphabetic() || character == '$' || character == '`')
}

fn parameter_evaluates_code(body: &str) -> bool {
    let trimmed = body.trim_start_matches('#');
    if let Some(indirect) = trimmed.strip_prefix('!') {
        return !indirect.ends_with(['*', '@']) || indirect.contains(['[', ':', '$', '`']);
    }
    let name_end = trimmed
        .find(|character: char| !(character.is_ascii_alphanumeric() || character == '_'))
        .unwrap_or(trimmed.len());
    let rest = &trimmed[name_end..];
    if let Some(subscript) = rest.strip_prefix('[') {
        let inside = subscript.split(']').next().unwrap_or_default();
        let fixed = inside.is_empty()
            || inside == "@"
            || inside == "*"
            || inside.chars().all(|character| character.is_ascii_digit());
        return !fixed;
    }
    match rest.strip_prefix(':') {
        Some(after) if !after.starts_with(['-', '=', '?', '+']) => evaluates_names(after),
        _ => false,
    }
}

fn decode_ansi(body: &str) -> String {
    let chars: Vec<char> = body.chars().collect();
    let mut out = String::new();
    let mut index = 0;
    while index < chars.len() {
        if chars[index] != '\\' || index + 1 >= chars.len() {
            out.push(chars[index]);
            index += 1;
            continue;
        }
        let next = chars[index + 1];
        index += 2;
        let simple = match next {
            'a' => Some('\u{7}'),
            'b' => Some('\u{8}'),
            'e' | 'E' => Some('\u{1b}'),
            'f' => Some('\u{c}'),
            'n' => Some('\n'),
            'r' => Some('\r'),
            't' => Some('\t'),
            'v' => Some('\u{b}'),
            '\\' | '\'' | '"' | '?' => Some(next),
            _ => None,
        };
        if let Some(character) = simple {
            out.push(character);
            continue;
        }
        let (radix, limit, start) = match next {
            'x' => (16, 2, index),
            'u' => (16, 4, index),
            'U' => (16, 8, index),
            '0'..='7' => (8, 3, index - 1),
            _ => {
                out.push('\\');
                out.push(next);
                continue;
            }
        };
        let digits: String = chars[start..]
            .iter()
            .take(limit)
            .take_while(|character| character.is_digit(radix))
            .collect();
        index = start + digits.len();
        if let Some(character) = u32::from_str_radix(&digits, radix)
            .ok()
            .and_then(char::from_u32)
        {
            out.push(character);
        }
    }
    out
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
        self.brace = 0;
        match std::mem::replace(&mut self.pending, Pending::Nothing) {
            Pending::Redirect(writes) => {
                if !writes && self.current.stdin == Stdin::Terminal {
                    self.current.stdin = Stdin::Piped;
                }
                self.current.redirects.push(Redirect {
                    writes,
                    target: word,
                });
            }
            Pending::HereString => self.current.stdin = Stdin::Document(word.text),
            Pending::Heredoc(strip_tabs) => self.heredocs.push(Heredoc {
                expands: !word.quoted,
                delimiter: word.text,
                strip_tabs,
                command: self.parsed.commands.len(),
            }),
            Pending::Nothing => self.current.words.push(word),
        }
    }

    fn finish_conditional(&mut self) {
        self.current.conditional = true;
        self.finish_command(false);
        self.current.conditional = true;
    }

    fn finish_command(&mut self, piped_next: bool) {
        self.finish_word();
        self.pending = Pending::Nothing;
        self.current.piped_out |= piped_next;
        let finished = std::mem::take(&mut self.current);
        if !finished.words.is_empty() || !finished.redirects.is_empty() {
            self.parsed.commands.push(finished);
        }
        if piped_next {
            self.current.stdin = Stdin::Piped;
        }
    }

    fn read_heredocs(&mut self) {
        for heredoc in std::mem::take(&mut self.heredocs) {
            let mut body = String::new();
            while self.index < self.chars.len() {
                let end = self.chars[self.index..]
                    .iter()
                    .position(|character| *character == '\n')
                    .map(|offset| self.index + offset)
                    .unwrap_or(self.chars.len());
                let line: String = self.chars[self.index..end].iter().collect();
                self.index = (end + 1).min(self.chars.len());
                let line = line.trim_end_matches('\r');
                let compared = if heredoc.strip_tabs {
                    line.trim_start_matches('\t')
                } else {
                    line
                };
                if compared == heredoc.delimiter {
                    break;
                }
                body.push_str(line);
                body.push('\n');
            }
            if heredoc.expands {
                self.absorb(substitutions(&body));
            }
            if let Some(command) = self.parsed.commands.get_mut(heredoc.command) {
                command.stdin = Stdin::Document(body);
            }
        }
    }

    fn absorb(&mut self, inner: Parsed) {
        self.parsed.nested.extend(inner.nested);
        self.parsed.opaque |= inner.opaque;
    }

    fn arithmetic(&mut self, body: &str) {
        if evaluates_names(body) {
            self.parsed.opaque = true;
        }
        self.absorb(substitutions(body));
    }

    fn parameter(&mut self, body: &str) {
        if parameter_evaluates_code(body) {
            self.parsed.opaque = true;
        }
        self.absorb(substitutions(body));
    }

    fn track_expansion(&mut self, character: char) {
        let leading = self.word.text.is_empty() && !self.word.quoted;
        match character {
            '*' | '?' | '[' if leading => self.word.split = true,
            '{' if self.brace == 0 => self.brace = 1,
            ',' if self.brace == 1 => self.brace = 2,
            '.' if self.brace == 1 && self.word.text.ends_with('.') => self.brace = 2,
            '}' if self.brace == 2 => {
                self.word.split = true;
                self.brace = 0;
            }
            _ => {}
        }
    }

    fn capture(&mut self, open: char, close: char) -> String {
        let (body, next) = balanced(&self.chars, self.index, open, close);
        self.index = next;
        body
    }

    fn read_dollar(&mut self) {
        let was_dynamic = self.word.dynamic;
        let was_split = self.word.split;
        self.has_word = true;
        self.word.dynamic = true;
        self.word.split |= !self.in_double;
        match self.peek(1) {
            Some('(') if self.peek(2) == Some('(') => {
                self.index += 3;
                let body = self.capture('(', ')');
                if self.peek(0) == Some(')') {
                    self.index += 1;
                }
                self.arithmetic(&body);
                self.word.text.push_str("$(())");
            }
            Some('(') => {
                self.index += 2;
                let body = self.capture('(', ')');
                self.word.text.push_str(&format!("$({body})"));
                self.parsed.nested.push(body);
            }
            Some('[') => {
                self.index += 2;
                let body = self.capture('[', ']');
                self.arithmetic(&body);
                self.word.text.push_str("$[]");
            }
            Some('{') => {
                self.index += 2;
                let body = self.capture('{', '}');
                self.parameter(&body);
                self.word.text.push_str(&format!("${{{body}}}"));
            }
            Some('\'') => {
                self.index += 2;
                let start = self.index;
                while self.index < self.chars.len() {
                    if self.chars[self.index] == '\\' {
                        self.index += 2;
                        continue;
                    }
                    if self.chars[self.index] == '\'' {
                        break;
                    }
                    self.index += 1;
                }
                let end = self.index.min(self.chars.len());
                let body: String = self.chars[start..end].iter().collect();
                self.index = (end + 1).min(self.chars.len());
                self.word.text.push_str(&decode_ansi(&body));
                self.word.dynamic = was_dynamic;
                self.word.split = was_split;
                self.word.quoted = true;
            }
            Some(next) if next.is_ascii_alphanumeric() || "_@*#?$!-".contains(next) => {
                self.word.text.push('$');
                self.index += 1;
                let single = !(next.is_ascii_alphabetic() || next == '_');
                while let Some(character) = self.peek(0) {
                    if !(character.is_ascii_alphanumeric() || character == '_') {
                        break;
                    }
                    self.word.text.push(character);
                    self.index += 1;
                    if single {
                        break;
                    }
                }
                if single && !next.is_ascii_alphanumeric() {
                    self.word.text.push(next);
                    self.index += 1;
                }
            }
            _ => {
                self.word.dynamic = was_dynamic;
                self.word.split = was_split;
                self.push('$');
                self.index += 1;
            }
        }
    }

    fn read_backtick(&mut self) {
        self.index += 1;
        let start = self.index;
        while self.index < self.chars.len() && self.chars[self.index] != '`' {
            if self.chars[self.index] == '\\' {
                self.index += 1;
            }
            self.index += 1;
        }
        let end = self.index.min(self.chars.len());
        let body: String = self.chars[start..end].iter().collect();
        self.index = (end + 1).min(self.chars.len());
        self.has_word = true;
        self.word.dynamic = true;
        self.word.split |= !self.in_double;
        self.word.text.push_str(&format!("`{body}`"));
        self.parsed.nested.push(body);
    }

    fn read_single(&mut self) {
        self.index += 1;
        self.has_word = true;
        self.word.quoted = true;
        while self.index < self.chars.len() {
            let character = self.chars[self.index];
            self.index += 1;
            if character == '\'' {
                return;
            }
            self.word.text.push(character);
        }
    }

    fn read_double(&mut self) {
        let was_double = self.in_double;
        self.in_double = true;
        self.read_double_body();
        self.in_double = was_double;
    }

    fn read_double_body(&mut self) {
        self.index += 1;
        self.has_word = true;
        self.word.quoted = true;
        while self.index < self.chars.len() {
            match self.chars[self.index] {
                '"' => {
                    self.index += 1;
                    return;
                }
                '\\' => {
                    match self.peek(1) {
                        Some(next @ ('$' | '`' | '"' | '\\')) => self.word.text.push(next),
                        Some('\n') => {}
                        Some(next) => {
                            self.word.text.push('\\');
                            self.word.text.push(next);
                        }
                        None => self.word.text.push('\\'),
                    }
                    self.index += 2;
                }
                '$' => self.read_dollar(),
                '`' => self.read_backtick(),
                character => {
                    self.word.text.push(character);
                    self.index += 1;
                }
            }
        }
    }

    fn drop_fd_number(&mut self) {
        if self.has_word
            && !self.word.quoted
            && !self.word.text.is_empty()
            && self
                .word
                .text
                .chars()
                .all(|character| character.is_ascii_digit())
        {
            self.word = Word::default();
            self.has_word = false;
        }
    }

    fn read_greater(&mut self) {
        self.drop_fd_number();
        self.finish_word();
        self.index += 1;
        match self.peek(0) {
            Some('>') | Some('|') => self.index += 1,
            Some('&') => {
                self.index += 1;
                if self
                    .peek(0)
                    .is_some_and(|character| character.is_ascii_digit() || character == '-')
                {
                    self.index += 1;
                    return;
                }
            }
            Some('(') => {
                self.index += 1;
                let body = self.capture('(', ')');
                self.parsed.nested.push(body);
                self.has_word = true;
                self.word.dynamic = true;
                self.finish_word();
                return;
            }
            _ => {}
        }
        self.pending = Pending::Redirect(true);
    }

    fn read_less(&mut self) {
        self.drop_fd_number();
        self.finish_word();
        self.index += 1;
        match self.peek(0) {
            Some('<') if self.peek(1) == Some('<') => {
                self.index += 2;
                self.pending = Pending::HereString;
            }
            Some('<') => {
                self.index += 1;
                let strip_tabs = self.peek(0) == Some('-');
                if strip_tabs {
                    self.index += 1;
                }
                self.pending = Pending::Heredoc(strip_tabs);
            }
            Some('&') => {
                self.index += 2;
            }
            Some('(') => {
                self.index += 1;
                let body = self.capture('(', ')');
                self.parsed.nested.push(body);
                self.has_word = true;
                self.word.dynamic = true;
                self.finish_word();
            }
            Some('>') => {
                self.index += 1;
                self.pending = Pending::Redirect(true);
            }
            _ => self.pending = Pending::Redirect(false),
        }
    }

    fn skip_comment(&mut self) {
        while self.index < self.chars.len() && self.chars[self.index] != '\n' {
            self.index += 1;
        }
    }

    fn read_escape(&mut self) {
        match self.peek(1) {
            Some('\n') => {}
            Some(next) => self.push(next),
            None => {}
        }
        self.index += 2;
    }

    fn read_pipe(&mut self) {
        let doubled = self.peek(1) == Some('|');
        if doubled {
            self.finish_conditional();
        } else {
            self.finish_command(true);
        }
        self.index += if doubled || self.peek(1) == Some('&') {
            2
        } else {
            1
        };
    }

    fn read_ampersand(&mut self) {
        if self.peek(1) == Some('>') {
            self.finish_word();
            self.index += if self.peek(2) == Some('>') { 3 } else { 2 };
            self.pending = Pending::Redirect(true);
            return;
        }
        let doubled = self.peek(1) == Some('&');
        if doubled {
            self.finish_conditional();
        } else {
            self.current.background = true;
            self.finish_command(false);
        }
        self.index += if doubled { 2 } else { 1 };
    }

    fn run(&mut self) {
        while self.index < self.chars.len() {
            let character = self.chars[self.index];
            match character {
                '#' if !self.has_word => self.skip_comment(),
                '\\' => self.read_escape(),
                '\'' => self.read_single(),
                '"' => self.read_double(),
                '$' => self.read_dollar(),
                '`' => self.read_backtick(),
                '(' if !self.has_word => {
                    self.index += 1;
                    let body = self.capture('(', ')');
                    self.parsed.nested.push(body);
                }
                ')' => {
                    self.finish_command(false);
                    self.index += 1;
                }
                ';' => {
                    self.finish_command(false);
                    self.index += if self.peek(1) == Some(';') { 2 } else { 1 };
                }
                '\n' => {
                    self.finish_command(false);
                    self.index += 1;
                    self.read_heredocs();
                }
                '|' => self.read_pipe(),
                '&' => self.read_ampersand(),
                '>' => self.read_greater(),
                '<' => self.read_less(),
                character if character.is_whitespace() => {
                    self.finish_word();
                    self.index += 1;
                }
                character => {
                    self.track_expansion(character);
                    self.push(character);
                    self.index += 1;
                }
            }
        }
        self.finish_command(false);
    }
}
