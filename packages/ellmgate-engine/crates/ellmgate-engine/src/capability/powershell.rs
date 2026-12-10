use std::sync::OnceLock;

use regex::Regex;

use super::Capability::{self, *};
use super::analysis::{Analysis, Dialect, Scope, analyse_simple_redirects};
use super::classes::ExecClass;
use super::words::{Simple, Word};

#[path = "powershell_lexer.rs"]
mod lexer;

#[path = "powershell_cmdlets.rs"]
mod cmdlets;

const ASSIGNMENT_OPERATORS: &[&str] = &["=", "+=", "-=", "*=", "/=", "%=", "??="];
const KEYWORDS: &[&str] = &[
    "if",
    "elseif",
    "else",
    "while",
    "for",
    "foreach",
    "do",
    "until",
    "switch",
    "try",
    "catch",
    "finally",
    "trap",
    "function",
    "filter",
    "param",
    "begin",
    "process",
    "end",
    "return",
    "throw",
    "exit",
    "break",
    "continue",
    "class",
    "enum",
    "using",
    "data",
    "workflow",
    "parallel",
    "sequence",
    "inlinescript",
    "}",
];

struct Pattern {
    expression: &'static str,
    capabilities: &'static [Capability],
    opaque: bool,
}

const DOTNET_PATTERNS: &[Pattern] = &[
    Pattern {
        expression: r"(?i)\[(?:system\.)?io\.(?:file|directory|fileinfo|directoryinfo)\]::delete\b",
        capabilities: &[FileDelete],
        opaque: false,
    },
    Pattern {
        expression: r"(?i)\[(?:system\.)?io\.(?:file|directory)\]::(?:write\w*|append\w*|create\w*|copy|move|replace|open\w*|setattributes|encrypt|decrypt)\b",
        capabilities: &[FileWrite],
        opaque: false,
    },
    Pattern {
        expression: r"(?i)\[(?:system\.)?io\.(?:file|directory)\]::setaccesscontrol\b",
        capabilities: &[FilePermission],
        opaque: false,
    },
    Pattern {
        expression: r"(?i)\.delete\s*\(",
        capabilities: &[FileDelete],
        opaque: false,
    },
    Pattern {
        expression: r"(?i)\.(?:moveto|copyto|createtext|appendtext|openwrite|createsubdirectory|downloadfile)\s*\(",
        capabilities: &[FileWrite],
        opaque: false,
    },
    Pattern {
        expression: r"(?i)net\.webclient|net\.http\.httpclient|net\.sockets\.(?:tcpclient|udpclient)|net\.(?:http)?webrequest|net\.dns\]",
        capabilities: &[NetworkOutbound],
        opaque: false,
    },
    Pattern {
        expression: r"(?i)net\.httplistener|net\.sockets\.tcplistener",
        capabilities: &[NetworkListen],
        opaque: false,
    },
    Pattern {
        expression: r"(?i)microsoft\.win32\.registry",
        capabilities: &[SystemAdmin],
        opaque: false,
    },
    Pattern {
        expression: r"(?i)\$[\w:]+\s*::|::\s*\$|\.invoke\s*\(|\[type\]",
        capabilities: &[],
        opaque: true,
    },
    Pattern {
        expression: r"(?i)\[scriptblock\]::create|\.invokescript\s*\(|executioncontext\.invokecommand|reflection\.assembly\]::load|diagnostics\.process\]::start|diagnostics\.processstartinfo|wscript\.shell|shell\.application|schedule\.service|mmc20\.application",
        capabilities: &[ArbitraryCode],
        opaque: true,
    },
];

fn compiled() -> &'static [(Regex, &'static Pattern)] {
    static COMPILED: OnceLock<Vec<(Regex, &'static Pattern)>> = OnceLock::new();
    COMPILED.get_or_init(|| {
        DOTNET_PATTERNS
            .iter()
            .filter_map(|pattern| {
                Regex::new(pattern.expression)
                    .ok()
                    .map(|regex| (regex, pattern))
            })
            .collect()
    })
}

fn scan_dotnet(code: &str, analysis: &mut Analysis) {
    for (regex, pattern) in compiled() {
        if regex.is_match(code) {
            analysis.add_all(pattern.capabilities);
            if pattern.opaque {
                analysis.cannot_understand();
            }
        }
    }
}

fn normalised(text: &str) -> String {
    text.chars()
        .map(|character| match character {
            '\u{2013}' | '\u{2014}' | '\u{2015}' => '-',
            '\u{2018}' | '\u{2019}' | '\u{201A}' | '\u{201B}' => '\'',
            '\u{201C}' | '\u{201D}' | '\u{201E}' => '"',
            other => other,
        })
        .collect()
}

pub(super) fn analyse(text: &str, scope: &Scope<'_>) -> Analysis {
    let code = lexer::strip_comments(&normalised(text));
    let mut analysis = Analysis::default();
    if compiled().len() != DOTNET_PATTERNS.len() {
        analysis.cannot_understand();
    }
    scan_dotnet(&code, &mut analysis);
    super::readonly::powershell_code(&code, &mut analysis);
    let parsed = lexer::lex(&code);
    for simple in &parsed.commands {
        classify(simple, scope, &mut analysis);
    }
    for body in &parsed.nested {
        analysis.absorb(scope.nested(body, Dialect::PowerShell));
    }
    analysis
}

fn is_value(word: &Word) -> bool {
    word.quoted
        || word.text.starts_with('$')
        || word.text.starts_with('(')
        || word.text.starts_with('[')
        || word.text.starts_with('@')
        || word.text.starts_with('{')
        || word
            .text
            .starts_with(|character: char| character.is_ascii_digit())
}

fn without_assignment(words: &[Word]) -> &[Word] {
    let assigns = words.len() >= 2
        && words[0].text.starts_with('$')
        && ASSIGNMENT_OPERATORS.contains(&words[1].text.as_str());
    if assigns { &words[2..] } else { words }
}

const DEFINITIONS: &[&str] = &[
    "function",
    "filter",
    "class",
    "trap",
    "workflow",
    "inlinescript",
    "parallel",
    "sequence",
];

fn environment_assignment(words: &[Word], analysis: &mut Analysis) {
    let assigns = words.len() >= 2 && ASSIGNMENT_OPERATORS.contains(&words[1].text.as_str());
    let Some(name) = words
        .first()
        .filter(|_| assigns)
        .and_then(|first| first.lower().strip_prefix("$env:").map(str::to_string))
    else {
        return;
    };
    if super::known::loads_code(&name) {
        analysis.class(ExecClass::CodeLoading);
        analysis.refuse_read_only(format!("code-loading assignment {name}"));
    }
}

fn keyword(words: &[Word], analysis: &mut Analysis) {
    let lower = words.first().map(Word::lower).unwrap_or_default();
    let loads_module = lower == "using"
        && words
            .get(1)
            .is_some_and(|next| matches!(next.lower().as_str(), "module" | "assembly"));
    if DEFINITIONS.contains(&lower.as_str()) || loads_module {
        analysis.class(ExecClass::CodeLoading);
        analysis.refuse_read_only(format!("{lower} definition"));
    }
}

fn classify(simple: &Simple, scope: &Scope<'_>, analysis: &mut Analysis) {
    analyse_simple_redirects(simple, analysis);
    if simple.background {
        analysis.class(ExecClass::Detached);
        analysis.refuse_read_only("background launch");
    }
    environment_assignment(&simple.words, analysis);
    let words = without_assignment(&simple.words);
    let Some(first) = words.first() else {
        return;
    };
    if !first.quoted && (first.text == "&" || first.text == ".") {
        analysis.refuse_read_only("call operator");
        let Some(target) = words.get(1) else {
            return;
        };
        if target.text.starts_with('{') {
            return;
        }
        if target.dynamic {
            analysis.cannot_understand();
            return;
        }
        cmdlets::classify(&words[1..], &simple.stdin, scope, analysis);
        return;
    }
    if KEYWORDS.contains(&first.lower().as_str()) {
        keyword(words, analysis);
        return;
    }
    if is_value(first) {
        return;
    }
    super::readonly::check(Dialect::PowerShell, words, analysis);
    cmdlets::classify(words, &simple.stdin, scope, analysis);
}
