use super::Capability::*;
use super::analysis::{Analysis, Dialect, Scope, analyse_simple_redirects};
use super::classes::ExecClass;
use super::native::{self, Call};
use super::targets;
use super::words::{Parsed, Redirect, Simple, Stdin, Word, balanced, opens_by_association};

const COMPARISONS: &[&str] = &["equ", "neq", "lss", "leq", "gtr", "geq", "=="];

struct Lexer {
    chars: Vec<char>,
    index: usize,
    parsed: Parsed,
    current: Simple,
    word: Word,
    has_word: bool,
    redirect: Option<bool>,
}

fn lex(text: &str) -> Parsed {
    let mut lexer = Lexer {
        chars: text.chars().collect(),
        index: 0,
        parsed: Parsed::default(),
        current: Simple::default(),
        word: Word::default(),
        has_word: false,
        redirect: None,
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
        match self.redirect.take() {
            Some(writes) => self.current.redirects.push(Redirect {
                writes,
                target: word,
            }),
            None => self.current.words.push(word),
        }
    }

    fn finish_command(&mut self, piped_next: bool) {
        self.finish_word();
        self.redirect = None;
        let finished = std::mem::take(&mut self.current);
        if !finished.words.is_empty() || !finished.redirects.is_empty() {
            self.parsed.commands.push(finished);
        }
        if piped_next {
            self.current.stdin = Stdin::Piped;
        }
    }

    fn read_percent(&mut self) {
        let rest: String = self.chars[self.index + 1..].iter().collect();
        let variable = rest
            .find('%')
            .filter(|end| *end > 0 && !rest[..*end].contains(char::is_whitespace));
        self.has_word = true;
        self.word.dynamic = true;
        match variable {
            Some(end) => {
                self.word.text.push_str(&format!("%{}%", &rest[..end]));
                self.index += end + 2;
            }
            None => {
                self.word.text.push('%');
                self.index += 1;
                while let Some(character) = self.peek(0) {
                    if !(character.is_alphanumeric() || character == '~' || character == '%') {
                        break;
                    }
                    self.word.text.push(character);
                    self.index += 1;
                }
            }
        }
    }

    fn read_bang(&mut self) {
        let rest: String = self.chars[self.index + 1..].iter().collect();
        match rest.find('!').filter(|end| {
            *end > 0
                && rest[..*end]
                    .chars()
                    .all(|character| character.is_alphanumeric() || character == '_')
        }) {
            Some(end) => {
                self.has_word = true;
                self.word.dynamic = true;
                self.word.text.push_str(&format!("!{}!", &rest[..end]));
                self.index += end + 2;
            }
            None => {
                self.push('!');
                self.index += 1;
            }
        }
    }

    fn read_redirect(&mut self, writes: bool) {
        let handle = self.has_word
            && !self.word.quoted
            && self.word.text.len() == 1
            && self
                .word
                .text
                .chars()
                .all(|character| character.is_ascii_digit());
        if handle {
            self.word = Word::default();
            self.has_word = false;
        }
        self.finish_word();
        self.index += 1;
        if writes && self.peek(0) == Some('>') {
            self.index += 1;
        }
        if self.peek(0) == Some('&') {
            self.index += 2;
            return;
        }
        if !writes && self.current.stdin == Stdin::Terminal {
            self.current.stdin = Stdin::Piped;
        }
        self.redirect = Some(writes);
    }

    fn run(&mut self) {
        let mut quoted = false;
        while self.index < self.chars.len() {
            let character = self.chars[self.index];
            if quoted {
                match character {
                    '"' => quoted = false,
                    '%' => {
                        self.read_percent();
                        continue;
                    }
                    '!' => {
                        self.read_bang();
                        continue;
                    }
                    character => self.word.text.push(character),
                }
                self.index += 1;
                continue;
            }
            match character {
                '"' => {
                    quoted = true;
                    self.has_word = true;
                    self.word.quoted = true;
                    self.index += 1;
                }
                '^' => {
                    if let Some(next) = self.peek(1)
                        && next != '\n'
                        && next != '\r'
                    {
                        self.push(next);
                    }
                    self.index += 2;
                }
                '%' => self.read_percent(),
                '!' => self.read_bang(),
                '(' if !self.has_word => {
                    self.index += 1;
                    let (body, next) = balanced(&self.chars, self.index, '(', ')');
                    self.index = next;
                    let after_in = self
                        .current
                        .words
                        .last()
                        .is_some_and(|word| word.lower() == "in");
                    if after_in {
                        self.current.words.push(Word::literal(&format!("({body})")));
                    } else {
                        self.parsed.nested.push(body);
                    }
                }
                '&' => {
                    self.finish_command(false);
                    self.index += if self.peek(1) == Some('&') { 2 } else { 1 };
                }
                '|' => {
                    let doubled = self.peek(1) == Some('|');
                    self.finish_command(!doubled);
                    self.index += if doubled { 2 } else { 1 };
                }
                '\n' | '\r' => {
                    self.finish_command(false);
                    self.index += 1;
                }
                '>' => self.read_redirect(true),
                '<' => self.read_redirect(false),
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
        self.finish_command(false);
    }
}

fn assigned_names(text: &str) -> Vec<String> {
    let lower = text.to_lowercase();
    lower
        .match_indices("set")
        .filter(|(position, _)| {
            lower[..*position]
                .chars()
                .next_back()
                .is_none_or(|before| !before.is_alphanumeric() && before != '_')
        })
        .filter_map(|(position, _)| {
            let rest = lower[position + 3..].trim_start_matches([' ', '\t', '"', '(', '@']);
            let rest = rest
                .strip_prefix("/a")
                .or_else(|| rest.strip_prefix("/p"))
                .unwrap_or(rest)
                .trim_start_matches([' ', '\t', '"']);
            let name: String = rest
                .chars()
                .take_while(|character| *character != '=' && !character.is_whitespace())
                .collect();
            (!name.is_empty() && rest[name.len()..].trim_start().starts_with('=')).then_some(name)
        })
        .collect()
}

fn expands_assigned_variable(text: &str) -> bool {
    let assigned = assigned_names(text);
    if assigned.is_empty() {
        return false;
    }
    let lower = text.to_lowercase();
    assigned
        .iter()
        .any(|name| lower.contains(&format!("%{name}%")) || lower.contains(&format!("%{name}:")))
}

pub(super) fn analyse(text: &str, scope: &Scope<'_>) -> Analysis {
    let parsed = lex(text);
    let mut analysis = Analysis::default();
    if expands_assigned_variable(text) {
        analysis.cannot_understand();
    }
    for simple in &parsed.commands {
        super::located::grammar::cmd_simple(&simple.words, &mut analysis);
        let blocks = analysis.blocks;
        super::located::changes::cmd(&simple.words, &blocks, &mut analysis);
        super::destinations::hidden_code(&simple.words, &mut analysis);
        analyse_simple_redirects(simple, &mut analysis);
        read_only(&simple.words, &mut analysis);
        super::located::mentions::record(simple, &simple.words, &mut analysis);
        classify(&simple.words, &simple.stdin, scope, &mut analysis);
    }
    for body in &parsed.nested {
        analysis.absorb(scope.nested(body, Dialect::Cmd));
    }
    analysis
}

fn read_only(words: &[Word], analysis: &mut Analysis) {
    let Some(first) = words.first() else {
        return;
    };
    let name = first.text.trim_start_matches('@');
    if name.is_empty() || name.starts_with(':') || name.eq_ignore_ascii_case("rem") {
        return;
    }
    let stripped: Vec<Word> = std::iter::once(Word {
        text: name.to_string(),
        ..first.clone()
    })
    .chain(words[1..].iter().cloned())
    .collect();
    super::readonly::check(Dialect::Cmd, &stripped, analysis);
}

fn set_variable(args: &[Word], analysis: &mut Analysis) {
    let assigned = args
        .iter()
        .filter(|word| !word.text.starts_with('/'))
        .find_map(|word| word.text.split_once('=').map(|(name, _)| name.to_string()));
    if let Some(name) = assigned
        && super::known::loads_code(name.trim_matches('"'))
    {
        analysis.class(ExecClass::CodeLoading);
    }
}

fn after_condition(words: &[Word]) -> &[Word] {
    let mut index = 0;
    while words
        .get(index)
        .is_some_and(|word| matches!(word.lower().as_str(), "/i" | "not"))
    {
        index += 1;
    }
    let Some(condition) = words.get(index) else {
        return &[];
    };
    let lower = condition.lower();
    let skip = if matches!(
        lower.as_str(),
        "exist" | "defined" | "errorlevel" | "cmdextversion"
    ) {
        2
    } else if lower.contains("==") {
        1
    } else if words
        .get(index + 1)
        .is_some_and(|word| COMPARISONS.contains(&word.lower().as_str()))
    {
        3
    } else {
        1
    };
    &words[(index + skip).min(words.len())..]
}

fn after_start(words: &[Word]) -> &[Word] {
    let mut index = 0;
    if words.first().is_some_and(|word| word.quoted) {
        index += 1;
    }
    while let Some(word) = words.get(index) {
        let lower = word.lower();
        if !lower.starts_with('/') {
            break;
        }
        index += if matches!(lower.as_str(), "/d" | "/node" | "/affinity") {
            2
        } else {
            1
        };
    }
    &words[index.min(words.len())..]
}

fn classify(words: &[Word], stdin: &Stdin, scope: &Scope<'_>, analysis: &mut Analysis) {
    if !scope.spend(analysis) {
        return;
    }
    let snapshot = analysis.targets_snapshot();
    classify_builtin(words, stdin, scope, analysis);
    analysis.settle_targets(snapshot);
}

fn mklink(args: &[Word], analysis: &mut Analysis) {
    let operands: Vec<&Word> = args
        .iter()
        .filter(|word| !word.text.starts_with('/'))
        .collect();
    match operands.as_slice() {
        [link, target, ..] => {
            analysis.write(link);
            analysis.locate_word(target, super::analysis::located::Reach::Link);
        }
        [link] => analysis.write(link),
        [] => analysis.write_unknown(),
    }
}

fn classify_builtin(words: &[Word], stdin: &Stdin, scope: &Scope<'_>, analysis: &mut Analysis) {
    let Some(first) = words.first() else {
        return;
    };
    if first.dynamic {
        analysis.cannot_understand();
        return;
    }
    let raw = first.text.trim_start_matches('@').trim_matches(['\'', '`']);
    if raw.is_empty() {
        return classify(&words[1..], stdin, scope, analysis);
    }
    if let Some(split) = split_command_name(first, raw) {
        let rejoined: Vec<Word> = split
            .into_iter()
            .chain(words[1..].iter().cloned())
            .collect();
        return classify(&rejoined, stdin, scope, analysis);
    }
    let name = raw.to_lowercase();
    let args = &words[1..];
    match name.as_str() {
        "set" => set_variable(args, analysis),
        "path" | "prompt" if !args.is_empty() => analysis.class(ExecClass::CodeLoading),
        "rem" | "::" | "echo" | "setlocal" | "endlocal" | "cd" | "chdir" | "pushd" | "popd"
        | "cls" | "title" | "color" | "ver" | "vol" | "path" | "prompt" | "goto" | "exit"
        | "pause" | "shift" | "dir" | "type" | "where" => {
            if name == "type" {
                args.iter().for_each(|word| analysis.read(word));
            }
        }
        name if name.starts_with("::") || name.starts_with(':') => {}
        "if" => {
            let rest = after_condition(args);
            classify(rest, stdin, scope, analysis);
        }
        "call" if args.iter().any(|word| word.text.contains('%')) => {
            analysis.cannot_understand();
        }
        "else" | "call" => classify(args, stdin, scope, analysis),
        "for" => {
            if let Some(command) = for_command_set(args) {
                analysis.absorb(scope.nested(&command, Dialect::Cmd));
            }
            if let Some(position) = args.iter().position(|word| word.lower() == "do") {
                classify(&args[position + 1..], stdin, scope, analysis);
            }
        }
        "start" => {
            if !args.iter().any(|word| word.lower() == "/wait") {
                analysis.class(ExecClass::Detached);
            }
            let rest = after_start(args);
            match rest.first() {
                Some(target) if !target.dynamic && opens_by_association(&target.text) => {
                    analysis.cannot_understand();
                    if target.lower().starts_with("http") {
                        analysis.add(NetworkOutbound);
                    }
                }
                _ => native::classify(&Call { words: rest, stdin }, scope, analysis),
            }
        }
        "del" | "erase" | "rd" | "rmdir" => {
            analysis.add(FileDelete);
            targets::record_windows_delete(&delimited(args), analysis);
        }
        "copy" | "move" | "ren" | "rename" => {
            let args = &delimited(args);
            let found: Vec<&Word> = args
                .iter()
                .filter(|word| !word.text.starts_with('/'))
                .collect();
            match found.as_slice() {
                [_, .., last] => analysis.write(last),
                [_] => analysis.write_into_cwd(),
                _ => analysis.write_unknown(),
            }
            super::destinations::windows_copy(&name, args, analysis);
        }
        "md" | "mkdir" => {
            let args = &delimited(args);
            let found: Vec<&Word> = args
                .iter()
                .filter(|word| !word.text.starts_with('/'))
                .collect();
            if found.is_empty() {
                analysis.write_unknown();
            }
            found.into_iter().for_each(|word| analysis.write(word));
        }
        "mklink" => mklink(args, analysis),
        "date" | "time" if !args.is_empty() && !args.iter().any(|word| word.lower() == "/t") => {
            analysis.add(SystemAdmin);
        }
        _ => native::classify(&Call { words, stdin }, scope, analysis),
    }
}

fn delimited(args: &[Word]) -> Vec<Word> {
    args.iter()
        .flat_map(|word| {
            if word.quoted {
                return vec![word.clone()];
            }
            word.text
                .split([',', ';', '='])
                .filter(|part| !part.is_empty())
                .map(|part| Word {
                    text: part.to_string(),
                    ..word.clone()
                })
                .collect()
        })
        .collect()
}

fn split_command_name(first: &Word, raw: &str) -> Option<Vec<Word>> {
    if first.quoted {
        return None;
    }
    let position = raw.find(['/', ',', ';', '='])?;
    let name = &raw[..position];
    if name.is_empty() || name == "." || name == ".." || name.contains([':', '\\']) {
        return None;
    }
    let rest = raw[position..].trim_start_matches([',', ';', '=']);
    let mut split = vec![Word::literal(name)];
    let mut current = String::new();
    for character in rest.chars() {
        if character == '/' && !current.is_empty() {
            split.push(Word::literal(&std::mem::take(&mut current)));
        }
        current.push(character);
    }
    if !current.is_empty() {
        split.push(Word::literal(&current));
    }
    Some(split)
}

fn for_command_set(args: &[Word]) -> Option<String> {
    if !args.iter().any(|word| word.lower() == "/f") {
        return None;
    }
    let set = args.iter().find(|word| word.text.starts_with('('))?;
    let inner = set
        .text
        .trim_start_matches('(')
        .trim_end_matches(')')
        .trim();
    let quote = inner
        .chars()
        .next()
        .filter(|first| ['\'', '`'].contains(first))?;
    Some(inner.trim_matches(quote).to_string())
}
