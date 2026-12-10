#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(super) struct Findings {
    pub executes: bool,
    pub writes: Vec<String>,
    pub reads_special: bool,
    pub unparsed: bool,
}

impl Findings {
    pub fn read_only(&self) -> bool {
        !self.executes && self.writes.is_empty() && !self.reads_special && !self.unparsed
    }
}

const STANDARD_STREAMS: &[&str] = &["/dev/stdout", "/dev/stderr"];
const HARMLESS_READS: &[&str] = &["/dev/null", "/dev/stdin"];

struct Parser {
    chars: Vec<char>,
    index: usize,
    findings: Findings,
}

impl Parser {
    fn peek(&self) -> Option<char> {
        self.chars.get(self.index).copied()
    }

    fn skip_blanks(&mut self) {
        while self
            .peek()
            .is_some_and(|character| character == ' ' || character == '\t')
        {
            self.index += 1;
        }
    }

    fn rest_of_line(&mut self) -> String {
        let mut text = String::new();
        while let Some(character) = self.peek() {
            if character == '\n' {
                break;
            }
            text.push(character);
            self.index += 1;
        }
        text
    }

    fn text_argument(&mut self) {
        while let Some(character) = self.peek() {
            self.index += 1;
            match character {
                '\\' => self.index += 1,
                '\n' => return,
                _ => {}
            }
        }
    }

    fn delimited(&mut self, delimiter: char) -> bool {
        while let Some(character) = self.peek() {
            self.index += 1;
            if character == delimiter {
                return true;
            }
            match character {
                '\\' if self.peek().is_some() => self.index += 1,
                '\n' => return false,
                _ => {}
            }
        }
        false
    }

    fn fail(&mut self) {
        self.findings.unparsed = true;
        self.index = self.chars.len();
    }

    fn regex_address(&mut self, delimiter: char) -> bool {
        if !self.delimited(delimiter) {
            self.fail();
            return false;
        }
        while self.peek().is_some_and(|flag| flag == 'I' || flag == 'M') {
            self.index += 1;
        }
        true
    }

    fn digits(&mut self) {
        while self
            .peek()
            .is_some_and(|character| character.is_ascii_digit())
        {
            self.index += 1;
        }
    }

    fn address(&mut self, second: bool) -> bool {
        match self.peek() {
            Some(character) if character.is_ascii_digit() => {
                self.digits();
                if self.peek() == Some('~') {
                    self.index += 1;
                    self.digits();
                }
                true
            }
            Some('+' | '~') if second => {
                self.index += 1;
                self.digits();
                true
            }
            Some('$') => {
                self.index += 1;
                true
            }
            Some('/') => {
                self.index += 1;
                self.regex_address('/')
            }
            Some('\\') => {
                self.index += 1;
                match self.peek() {
                    Some(delimiter) if delimiter != '\n' && delimiter != '\\' => {
                        self.index += 1;
                        self.regex_address(delimiter)
                    }
                    _ => {
                        self.fail();
                        false
                    }
                }
            }
            _ => true,
        }
    }

    fn addresses(&mut self) {
        if !self.address(false) {
            return;
        }
        self.skip_blanks();
        if self.peek() == Some(',') {
            self.index += 1;
            self.skip_blanks();
            if !self.address(true) {
                return;
            }
        }
        self.skip_blanks();
        while self.peek() == Some('!') {
            self.index += 1;
            self.skip_blanks();
        }
    }

    fn file_argument(&mut self) -> Option<String> {
        self.skip_blanks();
        let name = self.rest_of_line();
        if name.is_empty() {
            self.fail();
            return None;
        }
        Some(name)
    }

    fn writes(&mut self) {
        if let Some(name) = self.file_argument()
            && !STANDARD_STREAMS.contains(&name.as_str())
        {
            self.findings.writes.push(name);
        }
    }

    fn reads(&mut self) {
        if let Some(name) = self.file_argument() {
            let special = name.starts_with("/dev/") || name.starts_with("/proc/");
            if special && !HARMLESS_READS.contains(&name.as_str()) {
                self.findings.reads_special = true;
            }
        }
    }

    fn label(&mut self) {
        while let Some(character) = self.peek() {
            if matches!(character, '\n' | ';') {
                return;
            }
            self.index += 1;
        }
    }

    fn substitute(&mut self) {
        let delimiter = match self.peek() {
            Some(delimiter) if delimiter != '\n' && delimiter != '\\' => delimiter,
            _ => return self.fail(),
        };
        self.index += 1;
        if !self.delimited(delimiter) || !self.delimited(delimiter) {
            return self.fail();
        }
        while let Some(flag) = self.peek() {
            match flag {
                'g' | 'p' | 'i' | 'I' | 'm' | 'M' => self.index += 1,
                character if character.is_ascii_digit() => self.index += 1,
                'e' => {
                    self.findings.executes = true;
                    self.index += 1;
                }
                'w' => {
                    self.index += 1;
                    self.writes();
                    return;
                }
                _ => return,
            }
        }
    }

    fn transliterate(&mut self) {
        let delimiter = match self.peek() {
            Some(delimiter) if delimiter != '\n' && delimiter != '\\' => delimiter,
            _ => return self.fail(),
        };
        self.index += 1;
        if !self.delimited(delimiter) || !self.delimited(delimiter) {
            self.fail();
        }
    }

    fn command(&mut self, command: char) {
        match command {
            '{' | '}' | '=' | 'd' | 'D' | 'g' | 'G' | 'h' | 'H' | 'n' | 'N' | 'p' | 'P' | 'x'
            | 'z' | 'F' => {}
            'l' | 'L' | 'q' | 'Q' => {
                self.skip_blanks();
                self.digits();
            }
            ':' | 'b' | 't' | 'T' | 'v' => self.label(),
            'a' | 'i' | 'c' => self.text_argument(),
            'r' | 'R' => self.reads(),
            'w' | 'W' => self.writes(),
            'e' => {
                self.findings.executes = true;
                self.rest_of_line();
            }
            's' => self.substitute(),
            'y' => self.transliterate(),
            _ => self.fail(),
        }
    }

    fn separator(&mut self) {
        self.skip_blanks();
        match self.peek() {
            None | Some(';' | '\n' | '}' | '#') => {}
            Some(_) => self.fail(),
        }
    }

    fn run(mut self) -> Findings {
        while self.index < self.chars.len() {
            match self.peek() {
                Some(' ' | '\t' | '\n' | ';') => {
                    self.index += 1;
                    continue;
                }
                Some('#') => {
                    self.rest_of_line();
                    continue;
                }
                _ => {}
            }
            self.addresses();
            self.skip_blanks();
            let Some(command) = self.peek() else {
                self.fail();
                break;
            };
            self.index += 1;
            self.command(command);
            if !matches!(
                command,
                '{' | '}' | 'a' | 'i' | 'c' | 'e' | 'r' | 'R' | 'w' | 'W'
            ) {
                self.separator();
            }
        }
        self.findings
    }
}

pub(super) fn analyse(script: &str) -> Findings {
    Parser {
        chars: script.chars().collect(),
        index: 0,
        findings: Findings::default(),
    }
    .run()
}
