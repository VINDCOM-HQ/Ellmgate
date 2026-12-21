use super::super::Capability::*;
use super::super::analysis::{Analysis, Scope};
use super::super::classes::ExecClass;
use super::super::programs;
use super::super::words::{Stdin, Word};

const STDIN_PATHS: &[&str] = &[
    "-",
    "/dev/stdin",
    "/dev/fd/0",
    "/proc/self/fd/0",
    "con",
    "con:",
];

pub(super) fn module_class(module: &str, following: &str) -> ExecClass {
    match (module, following) {
        ("pip" | "pip3", "install" | "download" | "wheel") | ("ensurepip", _) => {
            ExecClass::PackageManager
        }
        (
            "pytest" | "unittest" | "doctest" | "tox" | "nox" | "mypy" | "pylint" | "flake8"
            | "coverage" | "build" | "setup" | "django" | "flask" | "uvicorn" | "gunicorn",
            _,
        ) => ExecClass::ProjectRunner,
        (
            "http.server" | "SimpleHTTPServer" | "venv" | "virtualenv" | "json.tool" | "pip"
            | "pip3",
            _,
        ) => ExecClass::Interpreter,
        _ => ExecClass::InlineCode,
    }
}

fn value_flags(name: &str) -> &'static [&'static str] {
    match name {
        "python" | "python2" | "python3" | "py" | "pypy" | "pypy3" => {
            &["-W", "-X", "--check-hash-based-pycs"]
        }
        "node" | "nodejs" | "tsx" | "ts-node" => &[
            "--input-type",
            "--title",
            "--conditions",
            "-C",
            "--inspect-port",
            "--stack-size",
            "--max-old-space-size",
        ],
        "ruby" => &["-I", "-C", "-E", "-F"],
        "perl" => &["-I", "-x", "-C"],
        "php" => &["-c", "-z", "-t"],
        _ => &[],
    }
}

fn loads_modules(name: &str, word: &str) -> bool {
    match name {
        "node" | "nodejs" | "tsx" | "ts-node" | "bun" => {
            matches!(
                word,
                "-r" | "--require"
                    | "--import"
                    | "--loader"
                    | "--experimental-loader"
                    | "--preload"
            ) || word.starts_with("--require=")
                || word.starts_with("--import=")
                || word.starts_with("--loader=")
                || word.starts_with("--experimental-loader=")
                || word.starts_with("--env-file")
        }
        "ruby" => word.starts_with("-r"),
        "perl" => word.starts_with("-M") || word.starts_with("-m"),
        "php" => word.starts_with("-d"),
        _ => false,
    }
}

fn script_operand<'a>(name: &str, args: &'a [Word]) -> Option<&'a Word> {
    let values = value_flags(name);
    let mut index = 0;
    while let Some(word) = args.get(index) {
        if word.text == "--" && !word.quoted {
            return args.get(index + 1);
        }
        if !word.is_flag() || word.text == "-" {
            return Some(word);
        }
        index += if values.contains(&word.text.as_str()) {
            2
        } else {
            1
        };
    }
    None
}

fn inline(analysis: &mut Analysis, stdin: &Stdin) {
    analysis.add(ArbitraryCode);
    analysis.class(ExecClass::InlineCode);
    if *stdin == Stdin::Piped {
        analysis.cannot_understand();
    }
}

pub(super) fn script_or_inline(
    name: &str,
    args: &[Word],
    stdin: &Stdin,
    scope: &Scope<'_>,
    analysis: &mut Analysis,
) {
    let texts: Vec<&str> = args.iter().map(|word| word.text.as_str()).collect();
    if super::inline_used(name, &texts) {
        analysis.class(ExecClass::InlineCode);
        return;
    }
    if texts.iter().any(|word| loads_modules(name, word)) {
        analysis.class(ExecClass::InlineCode);
    }
    if texts.contains(&"-m") {
        return;
    }
    match script_operand(name, args) {
        Some(word) if STDIN_PATHS.contains(&word.lower().as_str()) => inline(analysis, stdin),
        Some(word) if word.dynamic => analysis.cannot_understand(),
        Some(word) => analysis.absorb(scope.interpreter_script(&word.text)),
        None => analysis.class(ExecClass::InlineCode),
    }
}

fn has_script_extension(text: &str) -> bool {
    let lower = text.to_lowercase();
    [
        ".js", ".mjs", ".cjs", ".ts", ".mts", ".cts", ".jsx", ".tsx", ".json",
    ]
    .iter()
    .any(|extension| lower.ends_with(extension))
        || super::super::words::is_path_like(text)
}

fn is_remote(text: &str) -> bool {
    let lower = text.to_lowercase();
    lower.starts_with("http:")
        || lower.starts_with("https:")
        || lower.starts_with("npm:")
        || lower.starts_with("jsr:")
}

fn run_file(word: &Word, scope: &Scope<'_>, analysis: &mut Analysis) {
    analysis.class(ExecClass::Interpreter);
    if word.dynamic {
        analysis.cannot_understand();
    } else if is_remote(&word.text) {
        analysis.add(NetworkOutbound);
        analysis.class(ExecClass::InlineCode);
        analysis.cannot_understand();
    } else {
        analysis.absorb(scope.interpreter_script(&word.text));
    }
}

fn operands(args: &[Word]) -> Vec<&Word> {
    args.iter().filter(|word| !word.is_flag()).collect()
}

fn bun(args: &[Word], stdin: &Stdin, scope: &Scope<'_>, analysis: &mut Analysis) {
    let found = operands(args);
    let Some(first) = found.first() else {
        if !args.is_empty()
            && !args.iter().all(|word| {
                matches!(
                    word.text.as_str(),
                    "--version" | "-v" | "--help" | "-h" | "--revision"
                )
            })
        {
            inline(analysis, stdin);
        }
        return;
    };
    analysis.add_all(programs::subcommand_capabilities("bun", &first.text));
    match first.text.as_str() {
        "install" | "i" | "add" | "a" | "remove" | "rm" | "update" | "upgrade" | "link"
        | "unlink" | "pm" | "create" | "c" | "init" | "x" | "publish" | "patch" => {
            analysis.class(ExecClass::PackageManager)
        }
        "run" => match found.get(1) {
            Some(target) if has_script_extension(&target.text) => run_file(target, scope, analysis),
            _ => analysis.class(ExecClass::ProjectRunner),
        },
        "test" | "build" | "dev" => analysis.class(ExecClass::ProjectRunner),
        "repl" => inline(analysis, stdin),
        target if has_script_extension(target) => run_file(first, scope, analysis),
        _ => analysis.class(ExecClass::ProjectRunner),
    }
}

fn deno(args: &[Word], stdin: &Stdin, scope: &Scope<'_>, analysis: &mut Analysis) {
    let found = operands(args);
    let Some(first) = found.first() else {
        if args.is_empty() {
            inline(analysis, stdin);
        }
        return;
    };
    analysis.add_all(programs::subcommand_capabilities("deno", &first.text));
    match first.text.as_str() {
        "run" => match found.get(1) {
            Some(target) => run_file(target, scope, analysis),
            None => inline(analysis, stdin),
        },
        "eval" | "repl" => inline(analysis, stdin),
        "serve" => {
            analysis.add(NetworkListen);
            analysis.class(ExecClass::ProjectRunner);
        }
        "test" | "bench" | "task" | "compile" | "bundle" | "jupyter" => {
            analysis.class(ExecClass::ProjectRunner)
        }
        "install" | "add" | "remove" | "uninstall" | "outdated" | "upgrade" | "cache"
        | "vendor" => analysis.class(ExecClass::PackageManager),
        "fmt" if !args.iter().any(|word| word.text == "--check") => analysis.write_unknown(),
        "fmt" | "lint" | "check" | "info" | "doc" | "types" | "completions" | "help" => {}
        _ => run_file(first, scope, analysis),
    }
}

pub(super) fn javascript_runtime(
    name: &str,
    args: &[Word],
    stdin: &Stdin,
    scope: &Scope<'_>,
    analysis: &mut Analysis,
) {
    analysis.refuse_read_only(format!("{name} runtime"));
    if let Stdin::Document(body) = stdin {
        analysis.run_code(body);
    }
    if args.iter().any(|word| loads_modules(name, &word.text)) {
        analysis.class(ExecClass::InlineCode);
    }
    let inline_flags = programs::inline_code_flags(name);
    if args
        .iter()
        .any(|word| inline_flags.contains(&word.text.as_str()))
    {
        super::code(name, args, stdin, analysis);
        analysis.class(ExecClass::InlineCode);
        return;
    }
    if name == "bun" {
        bun(args, stdin, scope, analysis);
    } else {
        deno(args, stdin, scope, analysis);
    }
}
