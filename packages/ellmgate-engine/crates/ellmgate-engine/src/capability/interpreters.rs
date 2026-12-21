use base64::Engine;

use super::Capability::{self, *};
use super::analysis::{Analysis, Dialect, Scope};
use super::classes::ExecClass;
use super::native::Call;
use super::programs;
use super::words::{Stdin, Word, join_raw};

#[path = "interpreter_modes.rs"]
mod modes;

const POSIX_SHELLS: &[&str] = &[
    "bash", "sh", "zsh", "dash", "ash", "ksh", "mksh", "fish", "csh", "tcsh", "yash", "rbash",
];

pub(super) fn run(
    name: &str,
    args: &[Word],
    call: &Call<'_>,
    scope: &Scope<'_>,
    analysis: &mut Analysis,
) -> bool {
    if POSIX_SHELLS.contains(&name) {
        analysis.refuse_read_only("nested shell");
        posix_shell(args, call.stdin, scope, analysis);
        return true;
    }
    if matches!(name, "powershell" | "pwsh" | "cmd" | "wsl") {
        analysis.refuse_read_only("nested shell");
    }
    match name {
        "powershell" | "pwsh" => powershell(args, call.stdin, scope, analysis),
        "cmd" => cmd(args, call.stdin, scope, analysis),
        "wsl" => wsl(args, call.stdin, scope, analysis),
        "bun" | "deno" => {
            let words: Vec<&str> = args.iter().map(|word| word.text.as_str()).collect();
            if inline_used(name, &words) {
                analysis.run_code(&payload_text(args));
            }
            modes::javascript_runtime(name, args, call.stdin, scope, analysis)
        }
        _ if programs::is_code_interpreter(name) => {
            code(name, args, call.stdin, analysis);
            modes::script_or_inline(name, args, call.stdin, scope, analysis);
        }
        _ => return false,
    }
    true
}

fn payload_text(words: &[Word]) -> String {
    join_raw(words)
}

fn nested_payload(words: &[Word], dialect: Dialect, scope: &Scope<'_>, analysis: &mut Analysis) {
    analysis.run_code(&payload_text(words));
    let mut inner = scope.nested(&payload_text(words), dialect);
    if words.iter().any(|word| word.dynamic) {
        inner.cannot_understand();
    }
    analysis.absorb_process(inner);
}

fn from_stdin(stdin: &Stdin, dialect: Dialect, scope: &Scope<'_>, analysis: &mut Analysis) {
    match stdin {
        Stdin::Document(body) => {
            analysis.run_code(body);
            analysis.absorb_process(scope.nested(body, dialect));
        }
        Stdin::Piped => analysis.cannot_understand(),
        Stdin::Terminal => {}
    }
}

fn posix_shell(args: &[Word], stdin: &Stdin, scope: &Scope<'_>, analysis: &mut Analysis) {
    let mut command_mode = false;
    let mut index = 0;
    while index < args.len() {
        let text = args[index].text.as_str();
        if !(text.starts_with('-') || text.starts_with('+')) {
            break;
        }
        if text == "--" || text == "-" {
            index += 1;
            break;
        }
        if matches!(text, "-o" | "+o" | "-O" | "+O" | "--rcfile" | "--init-file") {
            index += 2;
            continue;
        }
        if !text.starts_with("--") && text[1..].contains('c') {
            command_mode = true;
        }
        index += 1;
    }
    let rest = &args[index.min(args.len())..];
    match rest.first() {
        Some(command) if command_mode => {
            analysis.add(ArbitraryCode);
            nested_payload(
                std::slice::from_ref(command),
                Dialect::Posix,
                scope,
                analysis,
            );
        }
        Some(script) if script.dynamic => analysis.cannot_understand(),
        Some(script) => analysis.absorb_process(scope.script(&script.text, Some(Dialect::Posix))),
        None => from_stdin(stdin, Dialect::Posix, scope, analysis),
    }
}

enum PowerShellParameter {
    Command,
    Encoded,
    File,
    Value,
    Switch,
}

const DASHES: &[char] = &['-', '/', '\u{2013}', '\u{2014}', '\u{2015}'];

fn powershell_parameter(token: &str) -> Option<PowerShellParameter> {
    let name = token.strip_prefix(DASHES)?;
    let name = name.split(':').next().unwrap_or(name).to_lowercase();
    if name.is_empty() {
        return None;
    }
    let prefixes = |full: &str, minimum: usize| name.len() >= minimum && full.starts_with(&name);
    Some(
        if name == "e" || name == "ec" || prefixes("encodedcommand", 2) && name.starts_with("en") {
            PowerShellParameter::Encoded
        } else if prefixes("command", 1) && name != "co"
            || name == "commandwithargs"
            || name == "cwa"
        {
            PowerShellParameter::Command
        } else if prefixes("file", 1) {
            PowerShellParameter::File
        } else if prefixes("executionpolicy", 2) && name.starts_with("ex")
            || name == "ep"
            || prefixes("windowstyle", 1)
            || prefixes("inputformat", 2)
            || prefixes("outputformat", 1)
            || prefixes("configurationname", 4)
            || prefixes("version", 1)
            || prefixes("workingdirectory", 2)
            || name == "wd"
            || prefixes("settingsfile", 2)
            || prefixes("custompipename", 2)
            || prefixes("encodedarguments", 8)
        {
            PowerShellParameter::Value
        } else {
            PowerShellParameter::Switch
        },
    )
}

fn decode_powershell(encoded: &str) -> Option<String> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encoded.trim())
        .ok()?;
    if bytes.len() % 2 != 0 {
        return None;
    }
    let units: Vec<u16> = bytes
        .chunks_exact(2)
        .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
        .collect();
    String::from_utf16(&units).ok()
}

fn powershell(args: &[Word], stdin: &Stdin, scope: &Scope<'_>, analysis: &mut Analysis) {
    let mut index = 0;
    while index < args.len() {
        let word = &args[index];
        let parameter = powershell_parameter(&word.text);
        match parameter {
            Some(PowerShellParameter::Command) => {
                analysis.add(ArbitraryCode);
                let rest = &args[index + 1..];
                if rest.first().is_some_and(|word| word.text == "-") {
                    from_stdin(stdin, Dialect::PowerShell, scope, analysis);
                } else if !rest.is_empty() {
                    nested_payload(rest, Dialect::PowerShell, scope, analysis);
                }
                return;
            }
            Some(PowerShellParameter::Encoded) => {
                analysis.add(ArbitraryCode);
                match args.get(index + 1) {
                    Some(encoded) if !encoded.dynamic => match decode_powershell(&encoded.text) {
                        Some(script) => {
                            analysis.absorb_process(scope.nested(&script, Dialect::PowerShell))
                        }
                        None => analysis.cannot_understand(),
                    },
                    _ => analysis.cannot_understand(),
                }
                return;
            }
            Some(PowerShellParameter::File) => {
                match args.get(index + 1) {
                    Some(path) if path.dynamic => analysis.cannot_understand(),
                    Some(path) if path.text == "-" => {
                        from_stdin(stdin, Dialect::PowerShell, scope, analysis)
                    }
                    Some(path) => {
                        analysis.absorb_process(scope.script(&path.text, Some(Dialect::PowerShell)))
                    }
                    None => {}
                }
                return;
            }
            Some(PowerShellParameter::Value) => index += 2,
            Some(PowerShellParameter::Switch) => index += 1,
            None => break,
        }
    }
    let rest = &args[index.min(args.len())..];
    match rest.first() {
        None => from_stdin(stdin, Dialect::PowerShell, scope, analysis),
        Some(first) if Dialect::of_script(&first.text) == Some(Dialect::PowerShell) => {
            analysis.absorb_process(scope.script(&first.text, Some(Dialect::PowerShell)));
        }
        Some(_) => {
            analysis.add(ArbitraryCode);
            nested_payload(rest, Dialect::PowerShell, scope, analysis);
        }
    }
}

fn cmd_switch_payload(word: &Word) -> Option<String> {
    let lower = word.lower();
    if !lower.starts_with('/') {
        return None;
    }
    let start = ["/c", "/k", "/r"]
        .into_iter()
        .filter_map(|switch| lower.find(switch).map(|position| position + switch.len()))
        .min()?;
    Some(word.text.get(start..).unwrap_or_default().to_string())
}

fn cmd(args: &[Word], stdin: &Stdin, scope: &Scope<'_>, analysis: &mut Analysis) {
    let Some(position) = args
        .iter()
        .position(|word| cmd_switch_payload(word).is_some())
    else {
        from_stdin(stdin, Dialect::Cmd, scope, analysis);
        return;
    };
    analysis.add(ArbitraryCode);
    let attached = cmd_switch_payload(&args[position]).unwrap_or_default();
    let rest = &args[position + 1..];
    let payload: Vec<Word> = std::iter::once(Word {
        text: attached,
        dynamic: args[position].dynamic,
        quoted: false,
        split: args[position].split,
    })
    .filter(|word| !word.text.is_empty())
    .chain(rest.iter().cloned())
    .collect();
    if !payload.is_empty() {
        nested_payload(&payload, Dialect::Cmd, scope, analysis);
    }
}

fn wsl(args: &[Word], stdin: &Stdin, scope: &Scope<'_>, analysis: &mut Analysis) {
    let mut index = 0;
    while index < args.len() {
        let text = args[index].text.as_str();
        match text {
            "-d" | "--distribution" | "-u" | "--user" | "--cd" | "--shell-type" => index += 2,
            "-e" | "--exec" | "--" => {
                index += 1;
                break;
            }
            "--install"
            | "--shutdown"
            | "--unregister"
            | "--import"
            | "--export"
            | "--set-default"
            | "-s"
            | "--set-version"
            | "--set-default-version"
            | "--update"
            | "--mount"
            | "--unmount"
            | "-t"
            | "--terminate"
            | "--manage" => {
                analysis.add(SystemAdmin);
                return;
            }
            text if text.starts_with('-') => index += 1,
            _ => break,
        }
    }
    let rest = &args[index.min(args.len())..];
    if rest.is_empty() {
        from_stdin(stdin, Dialect::Posix, scope, analysis);
        return;
    }
    let mut inner = scope.nested(&join_raw(rest), Dialect::Posix);
    if rest.iter().any(|word| word.dynamic) {
        inner.cannot_understand();
    }
    analysis.absorb_process(inner);
}

fn uses_flag(word: &str, flag: &str) -> bool {
    if word == flag {
        return true;
    }
    if flag.starts_with("--") {
        return word.starts_with(&format!("{flag}="));
    }
    match flag.strip_prefix('-') {
        Some(letter) => {
            word.starts_with('-') && !word.starts_with("--") && word[1..].contains(letter)
        }
        None => false,
    }
}

pub(super) fn inline_used(name: &str, words: &[&str]) -> bool {
    let flags = programs::inline_code_flags(name);
    words
        .iter()
        .any(|word| flags.iter().any(|flag| uses_flag(word, flag)))
}

pub(super) fn code(name: &str, args: &[Word], stdin: &Stdin, analysis: &mut Analysis) {
    analysis.class(ExecClass::Interpreter);
    analysis.refuse_read_only(format!("interpreter {name}"));
    let words: Vec<&str> = args.iter().map(|word| word.text.as_str()).collect();
    let inline = inline_used(name, &words);
    if inline {
        analysis.add(ArbitraryCode);
        analysis.run_code(&payload_text(args));
    }
    let reads_stdin = !inline && words.iter().all(|word| word.starts_with('-'));
    match stdin {
        Stdin::Document(body) if reads_stdin => {
            analysis.add(ArbitraryCode);
            analysis.run_code(body);
        }
        Stdin::Piped if reads_stdin => {
            analysis.add(ArbitraryCode);
            analysis.cannot_understand();
        }
        _ => {}
    }
    let module = words
        .iter()
        .position(|word| *word == "-m")
        .and_then(|position| words.get(position + 1).map(|module| (position, *module)));
    if let Some((position, module)) = module {
        let following = words.get(position + 2).copied().unwrap_or_default();
        let found: &[Capability] = match (module, following) {
            ("http.server" | "SimpleHTTPServer", _) => &[NetworkListen],
            ("pip" | "pip3", "install") => &[PackageInstall],
            ("venv" | "virtualenv", _) => &[FileWrite],
            _ => &[],
        };
        analysis.add_all(found);
        analysis.class(modes::module_class(module, following));
    }
    if name == "php" && words.contains(&"-S") {
        analysis.add(NetworkListen);
    }
    if matches!(name, "perl" | "ruby")
        && words
            .iter()
            .any(|word| word.starts_with('-') && !word.starts_with("--") && word.contains('i'))
    {
        analysis.add(FileWrite);
    }
    super::targets::record(name, args, analysis);
}
