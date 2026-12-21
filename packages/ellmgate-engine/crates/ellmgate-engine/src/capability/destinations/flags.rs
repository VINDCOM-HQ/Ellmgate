use crate::capability::words::Word;

pub(in crate::capability) struct Options {
    pub(super) operands: Vec<Word>,
    pub(super) values: Vec<(String, Word)>,
    pub(super) flags: Vec<String>,
}

impl Options {
    pub(super) fn has(&self, short: &[char], long: &[&str]) -> bool {
        let named = |name: &str| {
            short.iter().any(|c| name == format!("-{c}"))
                || long.iter().any(|long| name == format!("--{long}"))
        };
        self.flags.iter().any(|flag| named(flag)) || self.values.iter().any(|(name, _)| named(name))
    }

    pub(super) fn value(&self, short: &[char], long: &[&str]) -> Option<&Word> {
        self.values
            .iter()
            .rev()
            .find(|(name, _)| {
                short.iter().any(|c| name == &format!("-{c}"))
                    || long.iter().any(|long| name == &format!("--{long}"))
            })
            .map(|(_, word)| word)
    }
}

pub(super) fn with_text(word: &Word, text: &str) -> Word {
    Word {
        text: text.to_string(),
        ..word.clone()
    }
}

pub(super) fn long_option(
    long: &str,
    word: &Word,
    next: Option<&Word>,
    values: &[&str],
    options: &mut Options,
) -> bool {
    if let Some((name, value)) = long.split_once('=') {
        options
            .values
            .push((format!("--{name}"), with_text(word, value)));
        return false;
    }
    if values.contains(&long)
        && let Some(next) = next
    {
        options.values.push((format!("--{long}"), next.clone()));
        return true;
    }
    options.flags.push(format!("--{long}"));
    false
}

pub(super) fn short_options(
    word: &Word,
    next: Option<&Word>,
    values: &str,
    options: &mut Options,
) -> bool {
    let letters: Vec<char> = word.text[1..].chars().collect();
    for (at, letter) in letters.iter().enumerate() {
        if values.contains(*letter) {
            let rest: String = letters[at + 1..].iter().collect();
            if !rest.is_empty() {
                options
                    .values
                    .push((format!("-{letter}"), with_text(word, &rest)));
                return false;
            }
            if let Some(next) = next {
                options.values.push((format!("-{letter}"), next.clone()));
                return true;
            }
            return false;
        }
        options.flags.push(format!("-{letter}"));
    }
    false
}

pub(in crate::capability) fn options(
    args: &[Word],
    short_values: &str,
    long_values: &[&str],
) -> Options {
    let mut found = Options {
        operands: Vec::new(),
        values: Vec::new(),
        flags: Vec::new(),
    };
    let mut index = 0;
    let mut ended = false;
    while index < args.len() {
        let word = &args[index];
        let next = args.get(index + 1);
        index += 1;
        if ended || word.text == "-" || !word.text.starts_with('-') {
            found.operands.push(word.clone());
        } else if word.text == "--" {
            ended = true;
        } else if let Some(long) = word.text.strip_prefix("--") {
            index += usize::from(long_option(long, word, next, long_values, &mut found));
        } else {
            index += usize::from(short_options(word, next, short_values, &mut found));
        }
    }
    found
}
