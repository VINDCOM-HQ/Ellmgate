use super::Capability;
use super::analysis::{Analysis, Dialect, Scope, analyse_simple_redirects};
use super::classes::ExecClass;
use super::native::{self, Call};
use super::words::{Simple, Word};

#[path = "posix_builtins.rs"]
mod builtins;
#[path = "posix_lexer.rs"]
mod lexer;

const KEYWORD_PREFIXES: &[&str] = &[
    "!",
    "{",
    "}",
    "then",
    "do",
    "else",
    "elif",
    "if",
    "while",
    "until",
    "time",
    "coproc",
    "fi",
    "done",
    "esac",
    "nocorrect",
    "noglob",
];
const HEADER_KEYWORDS: &[&str] = &["for", "select", "case", "function", "[[", "]]"];

pub(super) fn analyse(text: &str, scope: &Scope<'_>) -> Analysis {
    let parsed = lexer::lex(text);
    let mut analysis = Analysis::default();
    if parsed.opaque {
        analysis.cannot_understand();
    }
    super::located::grammar::posix_text(text, &mut analysis);
    let mut listing = Vec::new();
    for simple in &parsed.commands {
        analysis.listing_feed = std::mem::take(&mut listing);
        classify(simple, scope, &mut analysis);
        if simple.piped_out {
            listing = super::located::feeds::posix_roots(command_words(&simple.words));
        }
    }
    analysis.listing_feed = Vec::new();
    for body in &parsed.nested {
        analysis.absorb_process(scope.nested(body, Dialect::Posix));
    }
    analysis
}

fn is_assignment(word: &Word) -> bool {
    let Some((name, _)) = word.text.split_once('=') else {
        return false;
    };
    let mut characters = name.chars();
    characters
        .next()
        .is_some_and(|first| first == '_' || first.is_ascii_alphabetic())
        && characters.all(|character| character == '_' || character.is_ascii_alphanumeric())
}

fn command_words(words: &[Word]) -> &[Word] {
    let mut index = 0;
    while index < words.len() {
        let word = &words[index];
        let keyword = !word.quoted && KEYWORD_PREFIXES.contains(&word.text.as_str());
        if keyword || is_assignment(word) {
            index += 1;
            continue;
        }
        break;
    }
    &words[index..]
}

fn nested_payload(words: &[Word], scope: &Scope<'_>, analysis: &mut Analysis) {
    analysis.run_code(&super::words::join_raw(words));
    let mut inner = scope.nested(&super::words::join_raw(words), Dialect::Posix);
    if words.iter().any(|word| word.dynamic) {
        inner.cannot_understand();
    }
    analysis.absorb(inner);
}

fn header_body(words: &[Word]) -> &[Word] {
    match words.first().map(|word| word.text.as_str()) {
        Some("function") => command_words(words.get(2..).unwrap_or_default()),
        Some("case") => words
            .iter()
            .position(|word| !word.quoted && word.text == "in")
            .map(|position| command_words(&words[position + 1..]))
            .unwrap_or_default(),
        _ => &[],
    }
}

fn leading_assignments(simple: &Simple, scope: &Scope<'_>, analysis: &mut Analysis) {
    let prefix: Vec<&Word> = simple
        .words
        .iter()
        .take_while(|word| {
            is_assignment(word) || (!word.quoted && KEYWORD_PREFIXES.contains(&word.text.as_str()))
        })
        .collect();
    if prefix
        .iter()
        .any(|word| !word.quoted && word.text == "coproc")
    {
        analysis.class(ExecClass::Detached);
        analysis.refuse_read_only("background launch");
    }
    analysis.command_env = prefix
        .iter()
        .filter(|word| is_assignment(word))
        .filter_map(|word| {
            word.text
                .split_once('=')
                .map(|(name, value)| (name.to_string(), value.to_string(), word.dynamic))
        })
        .collect();
    prefix
        .into_iter()
        .filter(|word| is_assignment(word))
        .for_each(|word| {
            super::code::assignment_loads_code(word, analysis);
            super::code::transport_assignment(word, Some(scope), analysis);
        });
}

fn defines(words: &[Word], analysis: &mut Analysis) -> bool {
    let Some(first) = words.first() else {
        return false;
    };
    let function = !first.quoted
        && (first.text == "function" || (first.text.ends_with('(') && first.text.len() > 1));
    if function {
        analysis.class(ExecClass::CodeLoading);
        analysis.refuse_read_only("function definition");
    }
    function
}

fn builtin_assignments(words: &[Word], analysis: &mut Analysis) {
    let Some(first) = words.first() else {
        return;
    };
    if !first.quoted
        && matches!(
            first.text.as_str(),
            "export" | "declare" | "typeset" | "local" | "readonly" | "set"
        )
    {
        words[1..]
            .iter()
            .filter(|word| !word.is_flag())
            .for_each(|word| super::code::assignment_loads_code(word, analysis));
    }
}

fn admitted(simple: &Simple, scope: &Scope<'_>, analysis: &mut Analysis) -> bool {
    let spent = scope.spend(analysis);
    if spent {
        super::located::mentions::record(simple, command_words(&simple.words), analysis);
    }
    spent
}

fn classify(simple: &Simple, scope: &Scope<'_>, analysis: &mut Analysis) {
    if !admitted(simple, scope, analysis) {
        return;
    }
    super::located::changes::track_posix_blocks(simple, &mut analysis.blocks);
    super::located::grammar::posix_simple(simple, analysis);
    analyse_simple_redirects(simple, analysis);
    leading_assignments(simple, scope, analysis);
    if simple.background {
        analysis.class(ExecClass::Detached);
        analysis.refuse_read_only("background launch");
    }
    let mut words = command_words(&simple.words);
    if defines(words, analysis) && words.first().is_some_and(|first| first.text == "function") {
        words = header_body(words);
    }
    let Some(first) = words.first() else {
        return;
    };
    builtins::check(words, analysis);
    if !first.quoted && HEADER_KEYWORDS.contains(&first.text.as_str()) {
        words = header_body(words);
    }
    let Some(first) = words.first() else {
        return;
    };
    if first.text.ends_with('(') && !first.quoted {
        return;
    }
    let blocks = analysis.blocks;
    super::located::changes::posix(simple, words, &blocks, analysis);
    super::destinations::hidden_code(words, analysis);
    super::readonly::check(Dialect::Posix, words, analysis);
    builtin_assignments(words, analysis);
    classify_command(simple, words, scope, analysis);
}

fn classify_command(simple: &Simple, words: &[Word], scope: &Scope<'_>, analysis: &mut Analysis) {
    let Some((first, args)) = words.split_first() else {
        return;
    };
    match first.text.as_str() {
        "eval" if !first.dynamic => {
            analysis.add(Capability::ArbitraryCode);
            if args.is_empty() {
                return;
            }
            nested_payload(args, scope, analysis);
        }
        "source" | "." if !first.quoted => match args.first() {
            Some(path) if path.dynamic => analysis.cannot_understand(),
            Some(path) => analysis.absorb(scope.sourced_script(&path.text, None)),
            None => {}
        },
        "alias" if !first.quoted => {
            analysis.class(ExecClass::CodeLoading);
            args.iter()
                .filter_map(|word| word.text.split_once('=').map(|(_, value)| value))
                .for_each(|value| analysis.absorb(scope.nested(value, Dialect::Posix)))
        }
        "trap" if !first.quoted => {
            analysis.class(ExecClass::CodeLoading);
            if let Some(action) = args.first().filter(|word| !word.is_flag()) {
                nested_payload(std::slice::from_ref(action), scope, analysis);
            }
        }
        _ => native::classify(
            &Call {
                words,
                stdin: &simple.stdin,
            },
            scope,
            analysis,
        ),
    }
}
