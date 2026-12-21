use super::Spelled;
use crate::capability::words::Word;

const FIND_FOLLOWS: [&str; 2] = ["-L", "-follow"];
const FIND_LEADING: [&str; 3] = ["-H", "-P", "-L"];
const LS_VALUES: [&str; 4] = ["-I", "-T", "-w", "--block-size"];
const CHILD_ITEM_NAMES: [&str; 4] = ["get-childitem", "gci", "ls", "dir"];
const CHILD_ITEM_PATHS: [&str; 4] = ["path", "literalpath", "lp", "pspath"];
const CHILD_ITEM_VALUES: [&str; 5] = ["filter", "include", "exclude", "depth", "attributes"];
const CHILD_ITEM_SWITCHES: [&str; 8] = [
    "recurse",
    "force",
    "file",
    "directory",
    "hidden",
    "readonly",
    "system",
    "name",
];

fn literal(roots: Vec<&Word>) -> Vec<Spelled> {
    if roots.iter().any(|root| root.dynamic) {
        return Vec::new();
    }
    if roots.is_empty() {
        return vec![Spelled::plain(".")];
    }
    roots.into_iter().map(Spelled::of).collect()
}

fn tracked_files(words: &[Word]) -> bool {
    words.iter().any(|word| word.text == "ls-files")
        && !words.iter().any(|word| {
            word.dynamic
                || word.text.starts_with("--git-dir")
                || word.text.starts_with("--work-tree")
        })
}

fn find_roots(args: &[Word]) -> Vec<Spelled> {
    if args
        .iter()
        .any(|word| FIND_FOLLOWS.contains(&word.text.as_str()))
    {
        return Vec::new();
    }
    let roots = args
        .iter()
        .skip_while(|word| FIND_LEADING.contains(&word.text.as_str()))
        .take_while(|word| !word.text.starts_with(['-', '(', '!']))
        .collect();
    literal(roots)
}

fn ls_roots(args: &[Word]) -> Vec<Spelled> {
    let mut roots = Vec::new();
    let mut index = 0;
    while let Some(word) = args.get(index) {
        index += 1;
        if LS_VALUES.contains(&word.text.as_str()) {
            index += 1;
        } else if !word.text.starts_with('-') || word.quoted {
            roots.push(word);
        }
    }
    literal(roots)
}

pub(in crate::capability) fn posix_roots(words: &[Word]) -> Vec<Spelled> {
    let Some(first) = words.first().filter(|first| !first.dynamic) else {
        return Vec::new();
    };
    let args = &words[1..];
    match first.text.as_str() {
        "git" if tracked_files(args) => vec![Spelled::plain(".")],
        "find" => find_roots(args),
        "ls" => ls_roots(args),
        _ => Vec::new(),
    }
}

fn one_of<'a>(given: &str, names: &[&'a str]) -> Option<&'a str> {
    let found: Vec<&str> = names
        .iter()
        .copied()
        .filter(|name| name.starts_with(given))
        .collect();
    (found.len() == 1).then(|| found[0])
}

fn split_list(word: &Word) -> Vec<Word> {
    word.text
        .split(',')
        .filter(|part| !part.is_empty())
        .map(|part| Word {
            text: part.to_string(),
            ..word.clone()
        })
        .collect()
}

fn child_item_name(given: &str) -> Option<&'static str> {
    let all: Vec<&'static str> = CHILD_ITEM_PATHS
        .iter()
        .chain(CHILD_ITEM_VALUES.iter())
        .chain(CHILD_ITEM_SWITCHES.iter())
        .copied()
        .collect();
    one_of(given, &all)
}

fn child_item_roots(args: &[Word]) -> Option<Vec<Word>> {
    let mut roots = Vec::new();
    let mut positional = false;
    let mut index = 0;
    while let Some(word) = args.get(index) {
        index += 1;
        let parameter = !word.quoted && word.text.len() > 1 && word.text.starts_with('-');
        if !parameter {
            if !positional {
                roots.extend(split_list(word));
            }
            positional = true;
            continue;
        }
        let body = &word.text[1..];
        let (given, attached) = match body.split_once(':') {
            Some((given, value)) => (given, Some(value)),
            None => (body, None),
        };
        let name = child_item_name(&given.to_lowercase())?;
        if CHILD_ITEM_SWITCHES.contains(&name) {
            continue;
        }
        let value = match attached {
            Some(text) => Word {
                text: text.to_string(),
                ..word.clone()
            },
            None => {
                index += 1;
                args.get(index - 1)?.clone()
            }
        };
        if CHILD_ITEM_PATHS.contains(&name) {
            roots.extend(split_list(&value));
        }
    }
    Some(roots)
}

pub(in crate::capability) fn powershell_roots(words: &[Word]) -> Vec<Spelled> {
    let Some(first) = words
        .first()
        .filter(|first| !first.dynamic && !first.quoted)
    else {
        return Vec::new();
    };
    if !CHILD_ITEM_NAMES.contains(&first.lower().as_str()) {
        return Vec::new();
    }
    match child_item_roots(&words[1..]) {
        Some(roots) => literal(roots.iter().collect()),
        None => Vec::new(),
    }
}
