use super::words::Word;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(super) enum Style {
    #[default]
    Gnu,
    Posix,
    Words,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Matching {
    Exact,
    Prefix,
}

#[derive(Debug, Clone, Copy, Default)]
pub(super) struct Spec<'a> {
    pub style: Style,
    pub short: &'a str,
    pub short_value: &'a str,
    pub short_optional: &'a str,
    pub long: &'a [&'a str],
    pub long_value: &'a [&'a str],
    pub long_optional: &'a [&'a str],
    pub long_two_values: &'a [&'a str],
    pub numeric: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum Token {
    Flag {
        names: Vec<String>,
        value: Option<Word>,
    },
    Unknown(String),
    Operand(Word),
    Dynamic(Word),
}

impl Token {
    pub fn names(&self) -> &[String] {
        match self {
            Token::Flag { names, .. } => names,
            _ => &[],
        }
    }

    pub fn is(&self, name: &str) -> bool {
        self.names().iter().any(|candidate| candidate == name)
    }

    pub fn value(&self) -> Option<&Word> {
        match self {
            Token::Flag { value, .. } => value.as_ref(),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Arity {
    None,
    Required,
    Optional,
    Two,
}

impl Spec<'_> {
    fn long_names(&self) -> impl Iterator<Item = (&str, Arity)> {
        self.long
            .iter()
            .map(|name| (*name, Arity::None))
            .chain(self.long_value.iter().map(|name| (*name, Arity::Required)))
            .chain(
                self.long_optional
                    .iter()
                    .map(|name| (*name, Arity::Optional)),
            )
            .chain(self.long_two_values.iter().map(|name| (*name, Arity::Two)))
    }

    fn resolve(&self, name: &str, matching: Matching) -> Vec<(String, Arity)> {
        if let Some((exact, arity)) = self.long_names().find(|(candidate, _)| *candidate == name) {
            return vec![(exact.to_string(), arity)];
        }
        if matching == Matching::Exact || name.len() < 3 {
            return Vec::new();
        }
        self.long_names()
            .filter(|(candidate, _)| candidate.starts_with(name))
            .map(|(candidate, arity)| (candidate.to_string(), arity))
            .collect()
    }

    fn short_arity(&self, letter: char) -> Option<Arity> {
        if self.short_value.contains(letter) {
            Some(Arity::Required)
        } else if self.short_optional.contains(letter) {
            Some(Arity::Optional)
        } else if self.short.contains(letter) {
            Some(Arity::None)
        } else {
            None
        }
    }
}

fn piece(word: &Word, text: &str) -> Word {
    Word {
        text: text.to_string(),
        ..word.clone()
    }
}

fn is_numeric(text: &str) -> bool {
    text.len() > 1
        && text[1..]
            .chars()
            .all(|character| character.is_ascii_digit())
}

pub(super) fn looks_like_option(word: &Word) -> bool {
    word.text.starts_with('-') && word.text.len() > 1
}

pub(super) fn may_expand_to_option(word: &Word) -> bool {
    if word.split {
        return true;
    }
    if !word.dynamic {
        return false;
    }
    let marker = word.text.find(['$', '`']).unwrap_or(word.text.len());
    let head = &word.text[..marker];
    head.is_empty() || (head.starts_with('-') && !head.contains('='))
}

struct Parser<'a, 'w> {
    spec: &'a Spec<'a>,
    matching: Matching,
    args: &'w [Word],
    index: usize,
    tokens: Vec<Token>,
    stop_at_operand: bool,
}

impl Parser<'_, '_> {
    fn next_value(&mut self) -> Option<Word> {
        let value = self.args.get(self.index + 1).cloned();
        if let Some(word) = &value {
            self.index += 1;
            if word.split {
                self.tokens.push(Token::Dynamic(word.clone()));
            }
        }
        value
    }

    fn long(&mut self, word: &Word) {
        let (name, attached) = match word.text.split_once('=') {
            Some((name, value)) => (name, Some(piece(word, value))),
            None => (word.text.as_str(), None),
        };
        let candidates = self.spec.resolve(name, self.matching);
        if candidates.is_empty() {
            self.tokens.push(Token::Unknown(name.to_string()));
            return;
        }
        let arity = if candidates.len() == 1 {
            candidates[0].1
        } else {
            Arity::None
        };
        if self.matching == Matching::Exact && arity == Arity::None && attached.is_some() {
            self.tokens.push(Token::Unknown(word.text.clone()));
            return;
        }
        let value = match (arity, attached) {
            (_, Some(value)) => {
                if arity == Arity::Two {
                    self.next_value();
                }
                Some(value)
            }
            (Arity::Required, None) => self.next_value(),
            (Arity::Two, None) => {
                let first = self.next_value();
                self.next_value();
                first
            }
            _ => None,
        };
        let names = candidates.into_iter().map(|(name, _)| name).collect();
        self.tokens.push(Token::Flag { names, value });
    }

    fn cluster(&mut self, word: &Word) {
        let letters: Vec<(usize, char)> = word.text.char_indices().skip(1).collect();
        for (offset, letter) in letters {
            let rest = &word.text[offset + letter.len_utf8()..];
            let name = format!("-{letter}");
            match self.spec.short_arity(letter) {
                Some(Arity::Required) => {
                    let value = if rest.is_empty() {
                        self.next_value()
                    } else {
                        Some(piece(word, rest))
                    };
                    self.tokens.push(Token::Flag {
                        names: vec![name],
                        value,
                    });
                    return;
                }
                Some(Arity::Optional) => {
                    let value = (!rest.is_empty()).then(|| piece(word, rest));
                    self.tokens.push(Token::Flag {
                        names: vec![name],
                        value,
                    });
                    return;
                }
                Some(_) => self.tokens.push(Token::Flag {
                    names: vec![name],
                    value: None,
                }),
                None => self.tokens.push(Token::Unknown(name)),
            }
        }
    }

    fn whole_word(&mut self, word: &Word) {
        let candidates = self.spec.resolve(&word.text, Matching::Exact);
        match candidates.first() {
            Some((name, arity)) => {
                let value = match arity {
                    Arity::Required => self.next_value(),
                    _ => None,
                };
                self.tokens.push(Token::Flag {
                    names: vec![name.clone()],
                    value,
                });
            }
            None => self.tokens.push(Token::Unknown(word.text.clone())),
        }
    }

    fn run(mut self) -> (Vec<Token>, Option<usize>) {
        let mut options_over = false;
        while let Some(word) = self.args.get(self.index).cloned() {
            if options_over {
                self.tokens.push(Token::Operand(word));
            } else if may_expand_to_option(&word) {
                self.tokens.push(Token::Dynamic(word));
            } else if word.text == "--" && self.spec.style != Style::Words {
                options_over = true;
            } else if !looks_like_option(&word) {
                if self.stop_at_operand {
                    return (self.tokens, Some(self.index));
                }
                options_over = self.spec.style == Style::Posix;
                self.tokens.push(Token::Operand(word));
            } else if self.spec.numeric && is_numeric(&word.text) {
                self.tokens.push(Token::Flag {
                    names: vec![String::from("-#")],
                    value: Some(piece(&word, &word.text[1..])),
                });
            } else if self.spec.style == Style::Words {
                self.whole_word(&word);
            } else if word.text.starts_with("--") {
                self.long(&word);
            } else {
                self.cluster(&word);
            }
            self.index += 1;
        }
        (self.tokens, None)
    }
}

pub(super) fn parse(args: &[Word], spec: &Spec<'_>, matching: Matching) -> Vec<Token> {
    Parser {
        spec,
        matching,
        args,
        index: 0,
        tokens: Vec::new(),
        stop_at_operand: false,
    }
    .run()
    .0
}

pub(super) fn leading(
    args: &[Word],
    spec: &Spec<'_>,
    matching: Matching,
) -> (Vec<Token>, Option<usize>) {
    Parser {
        spec,
        matching,
        args,
        index: 0,
        tokens: Vec::new(),
        stop_at_operand: true,
    }
    .run()
}

pub(super) fn operands(tokens: &[Token]) -> Vec<&Word> {
    tokens
        .iter()
        .filter_map(|token| match token {
            Token::Operand(word) => Some(word),
            _ => None,
        })
        .collect()
}

pub(super) fn has(tokens: &[Token], name: &str) -> bool {
    tokens.iter().any(|token| token.is(name))
}

pub(super) fn values<'t>(tokens: &'t [Token], names: &[&str]) -> Vec<&'t Word> {
    tokens
        .iter()
        .filter(|token| names.iter().any(|name| token.is(name)))
        .filter_map(Token::value)
        .collect()
}
