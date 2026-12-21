use std::sync::OnceLock;

use regex::Regex;

use super::super::Capability::*;
use super::super::analysis::{Analysis, Dialect, Scope};
use super::super::classes::ExecClass;
use super::super::words::{Stdin, Word};
use super::{Call, option_value, skip_options};

fn detached(analysis: &mut Analysis) {
    analysis.class(ExecClass::Detached);
    analysis.refuse_read_only("background launch");
}

fn nested(words: &[Word], scope: &Scope<'_>, analysis: &mut Analysis) {
    if words.is_empty() {
        return;
    }
    analysis.absorb(scope.nested_words(words, Dialect::Posix));
}

fn from_stdin(stdin: &Stdin, scope: &Scope<'_>, analysis: &mut Analysis) {
    match stdin {
        Stdin::Document(body) => analysis.absorb(scope.nested(body, Dialect::Posix)),
        Stdin::Piped => analysis.cannot_understand(),
        Stdin::Terminal => {}
    }
}

pub(super) fn run_program_word(word: &Word, scope: &Scope<'_>, analysis: &mut Analysis) {
    if word.dynamic {
        analysis.cannot_understand();
        return;
    }
    let stdin = Stdin::Terminal;
    super::classify(
        &Call {
            words: std::slice::from_ref(word),
            stdin: &stdin,
        },
        scope,
        analysis,
    );
}

const TMUX_OPAQUE: &[&str] = &[
    "send-keys",
    "send",
    "pipe-pane",
    "pipep",
    "source-file",
    "source",
    "if-shell",
    "if",
    "run-shell",
    "run",
    "display-popup",
    "popup",
    "respawn-pane",
    "respawnp",
    "respawn-window",
    "respawnw",
    "set-hook",
    "bind-key",
    "bind",
];

const TMUX_VALUE_FLAGS: &[&str] = &[
    "-s", "-n", "-c", "-t", "-x", "-y", "-e", "-F", "-f", "-l", "-L", "-S",
];

fn tmux(args: &[Word], scope: &Scope<'_>, analysis: &mut Analysis) {
    detached(analysis);
    let start = skip_options(args, &["-L", "-S", "-f", "-T"]);
    let Some(subcommand) = args.get(start) else {
        return;
    };
    if subcommand.dynamic || TMUX_OPAQUE.contains(&subcommand.text.as_str()) {
        analysis.cannot_understand();
        return;
    }
    let rest = &args[start + 1..];
    let command = skip_options(rest, TMUX_VALUE_FLAGS);
    nested(&rest[command..], scope, analysis);
}

fn screen(args: &[Word], scope: &Scope<'_>, analysis: &mut Analysis) {
    detached(analysis);
    if args.iter().any(|word| word.text == "-X") {
        analysis.cannot_understand();
        return;
    }
    let mut index = 0;
    while let Some(word) = args.get(index) {
        if !word.is_flag() {
            break;
        }
        let takes_value = matches!(
            word.text.as_str(),
            "-c" | "-Logfile" | "-p" | "-T" | "-h" | "-e" | "-t"
        ) || (!word.text.starts_with("--") && word.text.ends_with('S'));
        index += if takes_value { 2 } else { 1 };
    }
    nested(&args[index.min(args.len())..], scope, analysis);
}

fn systemd_run_escalates(args: &[Word]) -> bool {
    let user_manager = args.iter().any(|word| word.text == "--user");
    let elsewhere = args.iter().any(|word| {
        let text = word.text.as_str();
        ["--uid", "--gid", "--machine", "--host", "-M", "-H"]
            .iter()
            .any(|flag| text == *flag || text.starts_with(&format!("{flag}=")))
            || (text.starts_with("-M") || text.starts_with("-H")) && text.len() > 2
            || text.to_lowercase().contains("user=")
            || text.to_lowercase().contains("group=")
            || text.contains('@')
            || word.dynamic
    });
    !user_manager || elsewhere
}

fn systemd_run(args: &[Word], scope: &Scope<'_>, analysis: &mut Analysis) {
    detached(analysis);
    analysis.add(SystemAdmin);
    if systemd_run_escalates(args) {
        analysis.add(PrivilegeEscalation);
    }
    if args
        .iter()
        .any(|word| word.text.starts_with("-E") || word.text.starts_with("--setenv"))
    {
        analysis.class(ExecClass::CodeLoading);
    }
    let start = skip_options(
        args,
        &[
            "-u",
            "--unit",
            "-p",
            "--property",
            "-E",
            "--setenv",
            "--uid",
            "--gid",
            "-M",
            "--machine",
            "-H",
            "--host",
            "--description",
            "--slice",
            "--working-directory",
            "--on-active",
            "--on-boot",
            "--on-startup",
            "--on-unit-active",
            "--on-unit-inactive",
            "--on-calendar",
            "--timer-property",
            "--path-property",
            "--socket-property",
            "--nice",
            "--service-type",
        ],
    );
    nested(&args[start..], scope, analysis);
}

fn machinectl(args: &[Word], scope: &Scope<'_>, analysis: &mut Analysis) {
    analysis.add(SystemAdmin);
    let start = skip_options(
        args,
        &[
            "-M",
            "--machine",
            "-H",
            "--host",
            "--uid",
            "-E",
            "--setenv",
            "-p",
            "--property",
            "-n",
            "--lines",
            "-o",
            "--output",
        ],
    );
    let Some(verb) = args.get(start) else {
        return;
    };
    if matches!(verb.text.as_str(), "shell" | "login") || verb.dynamic {
        analysis.add(PrivilegeEscalation);
        let command = args.get(start + 2..).unwrap_or_default();
        if command.is_empty() {
            analysis.cannot_understand();
        } else {
            nested(command, scope, analysis);
        }
    }
}

fn at(args: &[Word], stdin: &Stdin, scope: &Scope<'_>, analysis: &mut Analysis) {
    detached(analysis);
    analysis.add(SystemAdmin);
    match option_value(args, &["-f"]) {
        Some(file) if file.dynamic => analysis.cannot_understand(),
        Some(file) => analysis.absorb(scope.script(&file.text, Some(Dialect::Posix))),
        None => from_stdin(stdin, scope, analysis),
    }
}

fn opens(args: &[Word], analysis: &mut Analysis) {
    analysis.cannot_understand();
    analysis.refuse_read_only("file association");
    if args.iter().any(|word| is_url(&word.text)) {
        analysis.add(NetworkOutbound);
    }
}

fn is_url(text: &str) -> bool {
    let lower = text.to_lowercase();
    [
        "http:",
        "https:",
        "ftp:",
        "\\\\",
        "//",
        "file:",
        "vbscript:",
        "javascript:",
    ]
    .iter()
    .any(|scheme| lower.contains(scheme))
}

fn windows_host(name: &str, args: &[Word], scope: &Scope<'_>, analysis: &mut Analysis) {
    analysis.add(ArbitraryCode);
    if args.iter().any(|word| is_url(&word.text)) {
        analysis.add(NetworkOutbound);
    }
    match name {
        "wscript" | "cscript" => {
            analysis.class(ExecClass::Interpreter);
            match args
                .iter()
                .find(|word| !word.text.starts_with('/') && !word.text.starts_with("//"))
            {
                Some(script) if !script.dynamic => {
                    analysis.absorb(scope.interpreter_script(&script.text))
                }
                Some(_) => analysis.cannot_understand(),
                None => analysis.class(ExecClass::InlineCode),
            }
        }
        _ => {
            analysis.class(ExecClass::Interpreter);
            analysis.cannot_understand();
        }
    }
}

fn code_loading(analysis: &mut Analysis, reason: &str) {
    analysis.class(ExecClass::CodeLoading);
    analysis.refuse_read_only(reason.to_string());
}

pub(super) fn classify(
    name: &str,
    args: &[Word],
    call: &Call<'_>,
    scope: &Scope<'_>,
    analysis: &mut Analysis,
) -> bool {
    let has = |flag: &str| args.iter().any(|word| word.text == flag);
    match name {
        "tmux" => tmux(args, scope, analysis),
        "screen" => screen(args, scope, analysis),
        "systemd-run" => systemd_run(args, scope, analysis),
        "at" | "batch" => at(args, call.stdin, scope, analysis),
        "disown" => detached(analysis),
        "machinectl" => machinectl(args, scope, analysis),
        "start-stop-daemon" => {
            detached(analysis);
            analysis.add(SystemAdmin);
            analysis.cannot_understand();
        }
        "xdg-open" | "open" | "gio"
            if name != "gio" || args.first().is_some_and(|word| word.text == "open") =>
        {
            opens(args, analysis)
        }
        "explorer" | "wslview" | "kde-open" | "kde-open5" | "gnome-open" | "invoke-item" | "ii" => {
            opens(args, analysis)
        }
        "mshta" | "regsvr32" | "rundll32" | "wscript" | "cscript" => {
            windows_host(name, args, scope, analysis)
        }
        "hash" if has("-p") => code_loading(analysis, "hash -p"),
        "enable" if has("-f") => code_loading(analysis, "enable -f"),
        "bind" if args.iter().any(|word| word.text.starts_with("-x")) => {
            code_loading(analysis, "bind -x")
        }
        "complete" | "compgen" if has("-C") || has("-F") => {
            code_loading(analysis, "completion command")
        }
        "fc" if !has("-l") => analysis.cannot_understand(),
        "doskey" => code_loading(analysis, "doskey"),
        _ => return false,
    }
    true
}

pub(super) fn tar_programs(args: &[Word], scope: &Scope<'_>, analysis: &mut Analysis) {
    for flag in ["--to-command", "--rsh-command"] {
        if let Some(command) = option_value(args, &[flag]) {
            analysis.add(ArbitraryCode);
            if command.dynamic {
                analysis.cannot_understand();
            } else {
                analysis.absorb(scope.nested(&command.text, Dialect::Posix));
            }
        }
    }
    if let Some(program) = option_value(args, &["--use-compress-program", "-I"]) {
        run_program_word(&program, scope, analysis);
    }
    for flag in ["--info-script", "--new-volume-script", "-F"] {
        if let Some(script) = option_value(args, &[flag]) {
            run_program_word(&script, scope, analysis);
        }
    }
    let actions: Vec<&Word> = args
        .iter()
        .filter(|word| word.text.starts_with("--checkpoint-action"))
        .collect();
    for action in actions {
        match action.text.split_once("exec=") {
            Some((_, command)) if !action.dynamic => {
                analysis.add(ArbitraryCode);
                analysis.absorb(scope.nested(command, Dialect::Posix));
            }
            Some(_) => analysis.cannot_understand(),
            None => {}
        }
    }
}

struct AwkPatterns {
    writes: Regex,
    runs: Regex,
}

fn awk_patterns() -> Option<&'static AwkPatterns> {
    static PATTERNS: OnceLock<Option<AwkPatterns>> = OnceLock::new();
    PATTERNS
        .get_or_init(|| {
            Some(AwkPatterns {
                writes: Regex::new(r#"\bprintf?\b[^;}\n]*?>"#).ok()?,
                runs: Regex::new(r#"\bsystem\s*\(|\|\s*getline|\bprintf?\b[^;}\n]*?\||\|&|@load"#)
                    .ok()?,
            })
        })
        .as_ref()
}

fn awk_program(program: &str, analysis: &mut Analysis) -> bool {
    analysis.run_code(program);
    let Some(patterns) = awk_patterns() else {
        analysis.cannot_understand();
        return false;
    };
    let runs = patterns.runs.is_match(program);
    if runs {
        analysis.add(ArbitraryCode);
        analysis.cannot_understand();
    }
    let writes = patterns.writes.is_match(program);
    if writes {
        analysis.write_unknown();
    }
    !runs && !writes
}

pub(super) fn awk(args: &[Word], scope: &Scope<'_>, analysis: &mut Analysis) {
    if !awk_filter(args, scope, analysis) {
        analysis.class(ExecClass::Interpreter);
    }
}

fn awk_filter(args: &[Word], scope: &Scope<'_>, analysis: &mut Analysis) -> bool {
    let mut plain = true;
    let mut index = 0;
    let mut program_given = false;
    while let Some(word) = args.get(index) {
        match word.text.as_str() {
            "-f" | "--file" | "-i" | "--include" => {
                plain = false;
                program_given |= word.text == "-f" || word.text == "--file";
                match args.get(index + 1) {
                    Some(file) if file.text == "inplace" => analysis.write_unknown(),
                    Some(file) if !file.dynamic => {
                        analysis.absorb(scope.interpreter_script(&file.text))
                    }
                    _ => analysis.cannot_understand(),
                }
                index += 2;
            }
            "-e" | "--source" => {
                program_given = true;
                plain = false;
                match args.get(index + 1) {
                    Some(source) if !source.dynamic => {
                        awk_program(&source.text, analysis);
                    }
                    _ => analysis.cannot_understand(),
                }
                index += 2;
            }
            "-l" | "--load" | "-E" | "--exec" => {
                plain = false;
                analysis.cannot_understand();
                index += 2;
            }
            "-v" | "-F" => index += 2,
            text if text.starts_with('-') && !word.quoted && text.len() > 1 => index += 1,
            _ if program_given => return false,
            _ if word.dynamic => {
                analysis.cannot_understand();
                return false;
            }
            _ => return awk_program(&word.text, analysis) && plain,
        }
    }
    false
}
