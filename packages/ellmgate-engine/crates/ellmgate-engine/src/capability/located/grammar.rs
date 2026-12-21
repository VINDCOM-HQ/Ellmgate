use super::Hop;
use crate::capability::analysis::Analysis;
use crate::capability::words::{Simple, Word};

const POSIX_KEYWORDS: [&str; 25] = [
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
    "for",
    "select",
    "case",
    "function",
    "[[",
    "]]",
    "in",
    "((",
];
const SETS_VARIABLES: [&str; 14] = [
    "export",
    "declare",
    "typeset",
    "local",
    "readonly",
    "set",
    "read",
    "unset",
    "let",
    "printf",
    "mapfile",
    "readarray",
    "getopts",
    "alias",
];
const RUNS_HIDDEN_CODE: [&str; 21] = [
    "bash",
    "sh",
    "zsh",
    "dash",
    "ksh",
    "fish",
    "busybox",
    "pwsh",
    "powershell",
    "cmd",
    "wsl",
    "eval",
    "source",
    ".",
    "iex",
    "invoke-expression",
    "trap",
    "invoke-command",
    "start-process",
    "call",
    "start",
];
const NESTS_ANALYSED: [&str; 14] = [
    "bash",
    "sh",
    "zsh",
    "dash",
    "ksh",
    "pwsh",
    "powershell",
    "cmd",
    "eval",
    "source",
    ".",
    "iex",
    "invoke-expression",
    "wsl",
];
const GUARDED: [&str; 13] = [
    "home",
    "userprofile",
    "pwd",
    "oldpwd",
    "cdpath",
    "tmp",
    "temp",
    "tmpdir",
    "appdata",
    "localappdata",
    "homedrive",
    "homepath",
    "ifs",
];
const DEFINES: [&str; 11] = [
    "function",
    "filter",
    "trap",
    "workflow",
    "alias",
    "set-alias",
    "new-alias",
    "sal",
    "nal",
    "import-alias",
    "doskey",
];
const REMAPS_DRIVES: [&str; 5] = ["subst", "new-psdrive", "ndr", "mount", "mount.cifs"];
const POWERSHELL_BLOCKS: [&str; 18] = [
    "if", "elseif", "else", "for", "foreach", "while", "do", "until", "switch", "try", "catch",
    "finally", "function", "filter", "trap", "begin", "process", "end",
];
const CMD_BLOCKS: [&str; 5] = ["if", "for", "goto", "call", "else"];

pub(super) fn program(word: &Word) -> String {
    let lower = word.text.to_ascii_lowercase();
    let base = lower
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(&lower)
        .to_string();
    base.strip_suffix(".exe").unwrap_or(&base).to_string()
}

fn heredoc_expands(text: &str) -> bool {
    text.match_indices("<<").any(|(at, _)| {
        let rest = &text[at + 2..];
        let rest = rest.trim_start();
        !rest.starts_with(['<', '\'', '"']) && rest.contains(['$', '`'])
    })
}

pub(in crate::capability) fn posix_text(text: &str, analysis: &mut Analysis) {
    let substitutes = ["<(", ">(", "\\\n"]
        .iter()
        .any(|marker| text.contains(marker));
    if substitutes || heredoc_expands(text) {
        analysis.hides_writes();
    }
}

fn variable_name(text: &str) -> String {
    let name = text.split_once('=').map_or(text, |(name, _)| name);
    let name = name.trim_start_matches('$').to_ascii_lowercase();
    let name = name.strip_prefix("env:").unwrap_or(&name);
    name.trim_matches(['{', '}', '+', ':']).to_string()
}

fn guarded(text: &str) -> bool {
    let name = variable_name(text);
    GUARDED.contains(&name.as_str())
}

fn names_guarded(words: &[Word]) -> bool {
    words.iter().any(|word| !word.quoted && guarded(&word.text))
}

fn config_variable(word: &Word) -> bool {
    let name = word
        .text
        .split_once('=')
        .map_or(word.text.as_str(), |(name, _)| name);
    crate::capability::code::changes_config(name)
}

fn defines(word: &Word) -> bool {
    !word.quoted && (DEFINES.contains(&program(word).as_str()) || word.text.ends_with("()"))
}

fn is_assignment(word: &Word) -> bool {
    word.text.split_once('=').is_some_and(|(name, _)| {
        !name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
    })
}

pub(in crate::capability) fn posix_simple(simple: &Simple, analysis: &mut Analysis) {
    let keyword = simple.words.first().is_some_and(|word| {
        !word.quoted && (POSIX_KEYWORDS.contains(&word.text.as_str()) || word.text.ends_with('('))
    });
    let assignments: Vec<Word> = simple
        .words
        .iter()
        .take_while(|word| is_assignment(word))
        .cloned()
        .collect();
    let loops_over = simple
        .words
        .first()
        .is_some_and(|word| !word.quoted && matches!(word.text.as_str(), "for" | "select"))
        && simple.words.get(1).is_some_and(|word| guarded(&word.text));
    let defined = simple.words.first().is_some_and(defines)
        || simple
            .words
            .iter()
            .any(|word| !word.quoted && word.text.ends_with("()"));
    if keyword || !assignments.is_empty() {
        analysis.outside_grammar();
    }
    if names_guarded(&assignments) || loops_over || defined {
        analysis.hides_writes();
    }
    let bare = assignments.len() == simple.words.len();
    let exported = simple
        .words
        .first()
        .is_some_and(|word| !word.quoted && SETS_VARIABLES.contains(&program(word).as_str()));
    if (bare || exported) && simple.words.iter().any(config_variable) {
        analysis.config_changed();
    }
    shared(&simple.words, analysis);
}

fn shell_options(name: &str, args: &[Word]) -> bool {
    match name {
        "set" => {
            !args.is_empty()
                && args.iter().all(|word| {
                    word.text.starts_with(['-', '+'])
                        || word.text.chars().all(|c| c.is_ascii_lowercase())
                })
        }
        "printf" => !args.iter().any(|word| word.text.starts_with("-v")),
        _ => false,
    }
}

fn environment_setup(name: &str, args: &[Word]) -> bool {
    matches!(name, "." | "source")
        && args.len() == 1
        && args.iter().all(|word| {
            !word.dynamic
                && !word.text.contains("..")
                && (super::script_folder::in_environment_folder(word.text.trim_start_matches("./"))
                    || super::script_folder::environment_setup(&word.text))
        })
}

fn block_word(word: &Word) -> bool {
    !word.quoted
        && (word.text.starts_with(['(', '{', '}', ')'])
            || word.text.contains("$(")
            || word.text.contains("@("))
}

fn shared(words: &[Word], analysis: &mut Analysis) {
    let Some(first) = words.first() else {
        return;
    };
    let name = program(first);
    let args = &words[1..];
    let sets = SETS_VARIABLES.contains(&name.as_str()) && !shell_options(&name, args);
    let hidden = RUNS_HIDDEN_CODE.contains(&name.as_str()) && !environment_setup(&name, args);
    if first.dynamic {
        analysis.opaque_arguments(args);
    }
    let staged = hidden
        && crate::harness_triggers::stage::launches_running(
            args.iter().map(|word| word.text.as_str()),
        );
    if staged {
        analysis.launches_staged_check();
    }
    if first.dynamic || sets || (hidden && !staged) {
        analysis.outside_grammar();
    }
    let unmodelled = hidden && !NESTS_ANALYSED.contains(&name.as_str());
    if first.dynamic || (sets && names_guarded(args)) || unmodelled || name == "alias" {
        analysis.hides_writes();
    }
    let net_use = name == "net" && words.get(1).is_some_and(|word| word.lower() == "use");
    if REMAPS_DRIVES.contains(&name.as_str()) || net_use {
        analysis.move_to(Hop::Unknown);
    }
}

fn plain_group(word: &Word) -> bool {
    !word.quoted && word.text.starts_with('(')
}

fn powershell_assigns(simple: &Simple) -> bool {
    simple
        .words
        .iter()
        .any(|word| !word.quoted && word.text == "=")
        || simple.words.first().is_some_and(|word| {
            word.text.starts_with('$')
                || matches!(
                    program(word).as_str(),
                    "set-variable" | "sv" | "new-variable" | "nv"
                )
        })
}

fn powershell_block(simple: &Simple) -> bool {
    simple
        .words
        .first()
        .is_some_and(|word| !word.quoted && POWERSHELL_BLOCKS.contains(&program(word).as_str()))
        || simple
            .words
            .iter()
            .any(|word| block_word(word) && !plain_group(word))
}

fn powershell_hides(simple: &Simple, assigns: bool) -> bool {
    let invoked_block = simple
        .words
        .first()
        .is_some_and(|word| !word.quoted && matches!(word.text.as_str(), "&" | "."))
        && simple
            .words
            .get(1)
            .is_some_and(|word| word.text.starts_with('{'));
    let defined = simple.words.first().is_some_and(defines);
    (assigns && names_guarded(&simple.words)) || invoked_block || defined
}

fn powershell_sets_environment(simple: &Simple) -> bool {
    simple.words.first().is_some_and(|word| {
        word.lower().starts_with("$env:")
            || matches!(
                program(word).as_str(),
                "set-item" | "si" | "new-item" | "ni"
            ) && simple
                .words
                .iter()
                .any(|arg| arg.lower().starts_with("env:"))
    })
}

pub(in crate::capability) fn powershell_simple(simple: &Simple, analysis: &mut Analysis) {
    let assigns = powershell_assigns(simple);
    let block = powershell_block(simple);
    if block {
        analysis.blocks.structured = true;
    }
    if assigns || block {
        analysis.outside_grammar();
    }
    if powershell_hides(simple, assigns) {
        analysis.hides_writes();
    }
    if (assigns || powershell_sets_environment(simple)) && simple.words.iter().any(config_variable)
    {
        analysis.config_changed();
    }
    let expression = simple.words.first().is_some_and(plain_group);
    if !expression && !environment_assignment(&simple.words) {
        shared(&simple.words, analysis);
    }
}

fn environment_assignment(words: &[Word]) -> bool {
    let Some(first) = words.first().filter(|word| word.dynamic || !word.quoted) else {
        return false;
    };
    let lower = first.lower();
    let Some(rest) = lower.strip_prefix("$env:") else {
        return false;
    };
    let glued = rest
        .split_once('=')
        .is_some_and(|(name, _)| !name.is_empty());
    let spaced = words
        .get(1)
        .is_some_and(|word| !word.quoted && word.text == "=");
    let literal = rest
        .split('=')
        .next()
        .is_some_and(|name| name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_'));
    literal && (glued || spaced)
}

pub(in crate::capability) fn cmd_simple(words: &[Word], analysis: &mut Analysis) {
    let block = words
        .first()
        .is_some_and(|word| CMD_BLOCKS.contains(&program(word).as_str()))
        || words
            .iter()
            .any(|word| block_word(word) || (!word.quoted && word.text.contains('!')));
    if block {
        analysis.blocks.structured = true;
        analysis.outside_grammar();
    }
    if words
        .first()
        .is_some_and(|word| matches!(program(word).as_str(), "set" | "setx"))
    {
        analysis.outside_grammar();
        if names_guarded(&words[1..]) {
            analysis.hides_writes();
        }
        if words[1..].iter().any(config_variable) {
            analysis.config_changed();
        }
    }
    shared(words, analysis);
}
