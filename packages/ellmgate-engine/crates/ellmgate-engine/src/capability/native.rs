use super::Capability::{self, *};
use super::analysis::{Analysis, Dialect, Scope};
use super::classes::{ExecClass, RepositoryCode, Resolution};
use super::words::{Stdin, Word, is_path_like, program_name};
use super::{interpreters, known, programs, targets};

#[path = "native_launchers.rs"]
mod launchers;
#[path = "native_options.rs"]
mod option_programs;

const OPTION_SENSITIVE: &[&str] = &[
    "rg", "tar", "find", "git", "file", "tree", "env", "date", "hostname", "xargs", "curl", "wget",
    "uniq", "awk", "gawk", "mawk", "nawk", "zip", "rsync", "ssh", "scp",
];

#[derive(Clone, Copy)]
pub(super) struct Call<'a> {
    pub words: &'a [Word],
    pub stdin: &'a Stdin,
}

struct Wrapper {
    value_flags: &'static [&'static str],
    positionals: usize,
    adds: &'static [Capability],
    assignments: bool,
}

const fn wrapper(
    value_flags: &'static [&'static str],
    positionals: usize,
    adds: &'static [Capability],
) -> Wrapper {
    Wrapper {
        value_flags,
        positionals,
        adds,
        assignments: false,
    }
}

fn wrapper_for(name: &str) -> Option<Wrapper> {
    Some(match name {
        "sudo" => wrapper(
            &[
                "-u",
                "-g",
                "-C",
                "-D",
                "-h",
                "-p",
                "-r",
                "-t",
                "-U",
                "-T",
                "--user",
                "--group",
                "--chdir",
                "--prompt",
                "--role",
                "--type",
                "--other-user",
                "--host",
            ],
            0,
            &[PrivilegeEscalation],
        ),
        "doas" => wrapper(&["-u", "-C"], 0, &[PrivilegeEscalation]),
        "dzdo" | "pbrun" => wrapper(
            &[
                "-u", "-g", "-C", "-D", "-h", "-p", "-r", "-t", "-U", "-T", "--user", "--group",
                "--chdir", "--prompt", "--role", "--type",
            ],
            0,
            &[PrivilegeEscalation],
        ),
        "run0" => wrapper(
            &[
                "-u",
                "--user",
                "-g",
                "--group",
                "-D",
                "--chdir",
                "--nice",
                "--setenv",
                "--unit",
                "--property",
                "--description",
                "--slice",
                "--machine",
                "--shell-prompt-prefix",
                "--background",
            ],
            0,
            &[PrivilegeEscalation],
        ),
        "setpriv" => wrapper(
            &[
                "--reuid",
                "--regid",
                "--ruid",
                "--euid",
                "--rgid",
                "--egid",
                "--groups",
                "--inh-caps",
                "--ambient-caps",
                "--bounding-set",
                "--securebits",
                "--pdeathsig",
                "--selinux-label",
                "--apparmor-profile",
                "--landlock-access",
                "--landlock-rule",
                "--seccomp-filter",
                "--reset-env",
            ],
            0,
            &[PrivilegeEscalation],
        ),
        "pkexec" => wrapper(&["--user"], 0, &[PrivilegeEscalation]),
        "gsudo" => wrapper(
            &["-u", "--user", "-d", "--direct"],
            0,
            &[PrivilegeEscalation],
        ),
        "env" => Wrapper {
            assignments: true,
            ..wrapper(&["-u", "--unset", "-C", "--chdir", "-P"], 0, &[])
        },
        "nice" => wrapper(&["-n", "--adjustment"], 0, &[]),
        "time" => wrapper(&["-f", "--format", "-o", "--output"], 0, &[]),
        "timeout" => wrapper(&["-s", "--signal", "-k", "--kill-after"], 1, &[]),
        "stdbuf" => wrapper(
            &["-i", "-o", "-e", "--input", "--output", "--error"],
            0,
            &[],
        ),
        "ionice" => wrapper(&["-c", "-n", "--class", "--classdata"], 0, &[]),
        "chrt" | "taskset" => wrapper(&[], 1, &[]),
        "caffeinate" => wrapper(&["-t", "-w"], 0, &[]),
        "arch" => wrapper(&["-e"], 0, &[]),
        "exec" => wrapper(&["-a"], 0, &[ArbitraryCode]),
        "nohup" | "setsid" | "builtin" | "nocorrect" | "noglob" | "chronic" | "unbuffer"
        | "tini" | "dumb-init" | "firejail" | "busybox" | "daemonize" => wrapper(&[], 0, &[]),
        "torsocks" | "proxychains" | "proxychains4" => wrapper(&["-f"], 0, &[NetworkOutbound]),
        "flock" => wrapper(&["-w", "--timeout", "-E", "--conflict-exit-code"], 1, &[]),
        "xargs" => wrapper(
            &[
                "-I",
                "-n",
                "-P",
                "-L",
                "-d",
                "-E",
                "-s",
                "-a",
                "--arg-file",
                "--delimiter",
                "--max-args",
                "--max-procs",
                "--max-lines",
            ],
            0,
            &[],
        ),
        "command" => wrapper(&[], 0, &[]),
        _ => return None,
    })
}

pub(super) fn skip_options(args: &[Word], value_flags: &[&str]) -> usize {
    let mut index = 0;
    while index < args.len() {
        let word = &args[index];
        if word.text == "--" && !word.quoted {
            return index + 1;
        }
        if !word.is_flag() {
            break;
        }
        index += if consumes_next(&word.text, value_flags) {
            2
        } else {
            1
        };
    }
    index.min(args.len())
}

fn consumes_next(word: &str, value_flags: &[&str]) -> bool {
    if value_flags.contains(&word) {
        return true;
    }
    if let Some(name) = word.strip_prefix("--") {
        return !name.is_empty()
            && !name.contains('=')
            && value_flags
                .iter()
                .any(|flag| flag.starts_with("--") && flag.starts_with(word));
    }
    let letters: Vec<char> = word.chars().skip(1).collect();
    letters
        .iter()
        .position(|letter| value_flags.contains(&format!("-{letter}").as_str()))
        .is_some_and(|position| position + 1 == letters.len())
}

fn attached_value(word: &Word, flag: &str) -> Option<Word> {
    let rest = if flag.starts_with("--") {
        word.text.strip_prefix(flag)?.strip_prefix('=')?
    } else {
        word.text
            .strip_prefix(flag)
            .filter(|rest| !rest.is_empty())?
    };
    Some(Word {
        text: rest.to_string(),
        ..word.clone()
    })
}

pub(super) fn option_value(args: &[Word], flags: &[&str]) -> Option<Word> {
    args.iter().enumerate().find_map(|(position, word)| {
        if flags.contains(&word.text.as_str()) {
            return args.get(position + 1).cloned();
        }
        flags.iter().find_map(|flag| attached_value(word, flag))
    })
}

fn special_wrapper(name: &str, args: &[Word], scope: &Scope<'_>, analysis: &mut Analysis) -> bool {
    let nested = |word: &Word, analysis: &mut Analysis| {
        let mut inner = scope.nested(&word.text, Dialect::Posix);
        if word.dynamic {
            inner.cannot_understand();
        }
        analysis.absorb(inner);
    };
    match name {
        "sudoedit" => {
            analysis.add(PrivilegeEscalation);
            let start = skip_options(
                args,
                &["-u", "-g", "-C", "-D", "-h", "-p", "-r", "-t", "-U"],
            );
            args[start..].iter().for_each(|file| analysis.write(file));
            if args[start..].is_empty() {
                analysis.write_unknown();
            }
            true
        }
        "ksu" => {
            analysis.add(PrivilegeEscalation);
            let start = args
                .iter()
                .position(|word| matches!(word.text.as_str(), "-e" | "-c" | "-a"));
            match start {
                Some(position) if args[position].text == "-e" => {
                    let rest = &args[position + 1..];
                    if !rest.is_empty() {
                        analysis.absorb(scope.nested_words(rest, Dialect::Posix));
                    }
                }
                Some(_) => analysis.cannot_understand(),
                None => {}
            }
            true
        }
        "su" => {
            analysis.add(PrivilegeEscalation);
            if let Some(command) = option_value(args, &["-c", "--command"]) {
                nested(&command, analysis);
            }
            true
        }
        "script" => {
            if let Some(command) = option_value(args, &["-c", "--command"]) {
                nested(&command, analysis);
            } else if let Some(command) = args
                .iter()
                .position(|word| {
                    word.text.starts_with('-')
                        && !word.text.starts_with("--")
                        && word.text.ends_with('c')
                })
                .and_then(|cluster| args.get(cluster + 1))
            {
                nested(command, analysis);
            }
            true
        }
        "flock" | "env" => {
            let flags: &[&str] = if name == "flock" {
                &["-c", "--command"]
            } else {
                &["-S", "--split-string"]
            };
            match option_value(args, flags) {
                Some(command) => {
                    nested(&command, analysis);
                    true
                }
                None => false,
            }
        }
        "command"
            if args
                .iter()
                .any(|word| word.text == "-v" || word.text == "-V") =>
        {
            true
        }
        "watch" => {
            let start = skip_options(args, &["-n", "--interval", "-d", "--differences"]);
            let rest = &args[start..];
            if !rest.is_empty() {
                analysis.absorb(scope.nested_words(rest, Dialect::Posix));
            }
            true
        }
        "forfiles" => {
            let command = args
                .iter()
                .position(|word| word.lower() == "/c")
                .and_then(|position| args.get(position + 1));
            if let Some(command) = command {
                let mut inner = scope.nested(&command.text, Dialect::Cmd);
                if command.dynamic {
                    inner.cannot_understand();
                }
                analysis.absorb(inner);
            }
            true
        }
        "runas" => {
            analysis.add(PrivilegeEscalation);
            if let Some(program) = args.iter().find(|word| !word.text.starts_with('/')) {
                let mut inner = scope.nested(&program.text, Dialect::Cmd);
                if program.dynamic {
                    inner.cannot_understand();
                }
                analysis.absorb(inner);
            }
            true
        }
        _ => false,
    }
}

pub(super) fn assignment_loads_code(word: &Word, analysis: &mut Analysis) {
    let Some((name, _)) = word.text.split_once('=') else {
        return;
    };
    if known::loads_code(name) {
        analysis.class(ExecClass::CodeLoading);
        analysis.refuse_read_only(format!("code-loading assignment {name}"));
    }
}

fn unwrap<'a>(name: &str, args: &'a [Word], analysis: &mut Analysis) -> Option<&'a [Word]> {
    let wrapper = wrapper_for(name)?;
    analysis.add_all(wrapper.adds);
    if matches!(name, "nohup" | "setsid" | "daemonize") {
        analysis.class(ExecClass::Detached);
    }
    let mut index = skip_options(args, wrapper.value_flags);
    if wrapper.assignments {
        while args
            .get(index)
            .is_some_and(|word| word.text.contains('=') && !word.is_flag())
        {
            assignment_loads_code(&args[index], analysis);
            index += 1;
        }
    }
    if name == "nice"
        && args
            .get(index)
            .is_some_and(|word| word.text.parse::<i64>().is_ok())
    {
        index += 1;
    }
    let mut remaining = wrapper.positionals;
    while remaining > 0 && args.get(index).is_some_and(|word| !word.is_flag()) {
        index += 1;
        remaining -= 1;
    }
    Some(&args[index.min(args.len())..])
}

fn resolve_program(
    first: &Word,
    name: &str,
    scope: &Scope<'_>,
    analysis: &mut Analysis,
) -> Resolution {
    if is_path_like(&first.text) {
        analysis.unchecked_program(name, Some(&first.text), ExecClass::Relocated);
        analysis.refuse_read_only(format!("path-like program {}", first.text));
        return Resolution::ByName;
    }
    if known::is_builtin(name) {
        return Resolution::ByName;
    }
    let resolution = scope.surroundings.resolve(&first.text);
    if resolution.relocated() {
        analysis.unchecked_program(name, resolution.path(), ExecClass::Relocated);
    }
    resolution
}

pub(super) fn classify(call: &Call<'_>, scope: &Scope<'_>, analysis: &mut Analysis) {
    let snapshot = analysis.targets_snapshot();
    classify_command(call, scope, analysis);
    analysis.settle_targets(snapshot);
}

fn classify_command(call: &Call<'_>, scope: &Scope<'_>, analysis: &mut Analysis) {
    let Some(first) = call.words.first() else {
        return;
    };
    if first.dynamic || is_pattern_program(first) {
        analysis.cannot_understand();
        return;
    }
    if let Some(dialect) = Dialect::of_script(&first.text) {
        analysis.absorb(scope.script(&first.text, Some(dialect)));
        return;
    }
    let name = known::canonical_name(&program_name(&first.text));
    let args = &call.words[1..];
    if is_path_like(&first.text) && scope.surroundings.script(&first.text).is_some() {
        analysis.absorb(scope.optional_script(&first.text));
        if known::runner_class(&name, &texts(args)).is_some() {
            analysis.class(ExecClass::ProjectRunner);
        }
        return;
    }
    let resolution = resolve_program(first, &name, scope, analysis);
    if launchers::classify(&name, args, call, scope, analysis) {
        return;
    }
    if special_wrapper(&name, args, scope, analysis) {
        return;
    }
    if let Some(rest) = unwrap(&name, args, analysis) {
        if !rest.is_empty() {
            classify(
                &Call {
                    words: rest,
                    ..*call
                },
                scope,
                analysis,
            );
        }
        return;
    }
    if interpreters::run(&name, args, call, scope, analysis) {
        return;
    }
    let known = classify_program(&name, args, scope, analysis);
    if !known && is_path_like(&first.text) {
        analysis.absorb(scope.optional_script(&first.text));
        return;
    }
    if !known {
        analysis.unchecked_program(&name, resolution.path(), ExecClass::Unknown);
    }
}

fn is_pattern_program(word: &Word) -> bool {
    !word.quoted
        && !matches!(word.text.as_str(), "[" | "[[" | "]]")
        && word.text.contains(['{', '}', '*', '?', '[', ','])
}

fn texts(args: &[Word]) -> Vec<&str> {
    args.iter().map(|word| word.text.as_str()).collect()
}

fn add(analysis: &mut Analysis, capabilities: &[Capability]) -> bool {
    analysis.add_all(capabilities);
    !capabilities.is_empty()
}

fn classify_program(name: &str, args: &[Word], scope: &Scope<'_>, analysis: &mut Analysis) -> bool {
    let words = texts(args);
    if OPTION_SENSITIVE.contains(&name) && option_programs::has_option_injection(name, args) {
        analysis.cannot_understand();
        analysis.refuse_read_only(format!("{name} has an argument that can become an option"));
    }
    let mut known = add(analysis, programs::program_capabilities(name)) || known::is_known(name);
    if let Some(class) = known::runner_class(name, &words) {
        analysis.class(class);
        known = true;
    }
    if known::is_compiler(name)
        && !words
            .iter()
            .any(|word| matches!(*word, "--version" | "-v" | "--help"))
    {
        analysis.write_unknown();
    }
    if let Some(subcommand) = words
        .iter()
        .find(|word| !word.starts_with('-') && !word.starts_with('/'))
    {
        known |= add(
            analysis,
            programs::subcommand_capabilities(name, subcommand),
        );
    }
    for flag in words.iter().filter(|word| word.starts_with('-')) {
        known |= add(analysis, programs::subcommand_capabilities(name, flag));
    }
    known |= classify_by_arguments(name, &words, args, scope, analysis);
    targets::record(name, args, analysis);
    known
}

fn short_cluster_has(words: &[&str], letter: char) -> bool {
    words
        .iter()
        .any(|word| word.starts_with('-') && !word.starts_with("--") && word.contains(letter))
}

fn classify_by_arguments(
    name: &str,
    words: &[&str],
    args: &[Word],
    scope: &Scope<'_>,
    analysis: &mut Analysis,
) -> bool {
    let lower: Vec<String> = words.iter().map(|word| word.to_lowercase()).collect();
    let has = |flag: &str| lower.iter().any(|word| word == flag);
    match name {
        "git" => {
            if programs::git_runs_configured_code(words) {
                analysis.cannot_understand();
            }
            git_repository(words, scope, analysis);
            option_programs::git(args, analysis);
            add(analysis, &programs::git_capabilities(words))
        }
        "find" => find(args, scope, analysis),
        "docker" | "podman" | "nerdctl" if option_programs::container_escalates(args) => {
            analysis.add(PrivilegeEscalation);
            false
        }
        "nc" | "ncat" | "netcat" => {
            if short_cluster_has(words, 'l') || has("--listen") {
                analysis.add(NetworkListen);
            } else {
                analysis.add(NetworkOutbound);
            }
            true
        }
        "socat" => {
            let listening = lower.iter().any(|word| word.contains("listen"));
            analysis.add(if listening {
                NetworkListen
            } else {
                NetworkOutbound
            });
            true
        }
        "ssh" if words.iter().any(|word| matches!(*word, "-L" | "-R" | "-D")) => {
            analysis.add(NetworkListen);
            true
        }
        "tee" => {
            analysis.add(FileWrite);
            let appends = has("-a") || has("--append");
            let real_target = words
                .iter()
                .any(|word| !word.starts_with('-') && !word.starts_with("/dev/"));
            if !appends && real_target {
                analysis.add(DiskWriteBulk);
            }
            true
        }
        "sed" => {
            option_programs::sed(args, analysis);
            true
        }
        "perl" | "ruby" if short_cluster_has(words, 'i') => {
            analysis.add(FileWrite);
            true
        }
        "sort" => {
            if has("/o") {
                analysis.write_unknown();
            }
            option_programs::sort(args, scope, analysis);
            true
        }
        "uniq" => {
            let operands: Vec<&Word> = args.iter().filter(|word| !word.is_flag()).collect();
            if let Some(output) = operands.get(1) {
                analysis.write(output);
            }
            true
        }
        "rg" => {
            if let Some(program) = option_value(args, &["--pre"]) {
                launchers::run_program_word(&program, scope, analysis);
            }
            true
        }
        "tar" => {
            let mode = lower
                .iter()
                .find(|word| !word.starts_with('-'))
                .cloned()
                .unwrap_or_default();
            let extracts = has("-x")
                || has("--extract")
                || has("--get")
                || short_cluster_has(words, 'x')
                || mode.contains('x');
            let creates =
                has("-c") || has("--create") || short_cluster_has(words, 'c') || mode.contains('c');
            if extracts || creates {
                analysis.add(FileWrite);
            }
            launchers::tar_programs(args, scope, analysis);
            true
        }
        "curl"
            if short_cluster_has(words, 'o')
                || short_cluster_has(words, 'O')
                || has("--output")
                || has("--remote-name")
                || lower.iter().any(|word| word.starts_with("--output=")) =>
        {
            analysis.add(FileWrite);
            true
        }
        "wget" if !has("--spider") => {
            analysis.add(FileWrite);
            true
        }
        "rsync" => {
            if lower
                .iter()
                .any(|word| word.starts_with("--delete") || word == "--remove-source-files")
            {
                analysis.add(FileDelete);
            }
            if words.iter().any(|word| is_remote(word)) {
                analysis.add(NetworkOutbound);
            }
            true
        }
        "robocopy"
            if lower
                .iter()
                .any(|word| matches!(word.as_str(), "/mir" | "/purge" | "/mov" | "/move")) =>
        {
            analysis.add(FileDelete);
            true
        }
        "xattr"
            if short_cluster_has(words, 'w')
                || short_cluster_has(words, 'd')
                || short_cluster_has(words, 'c')
                || short_cluster_has(words, 'r') =>
        {
            analysis.add(FilePermission);
            true
        }
        "icacls" | "cacls"
            if lower.iter().any(|word| {
                matches!(
                    word.as_str(),
                    "/grant"
                        | "/deny"
                        | "/remove"
                        | "/setowner"
                        | "/reset"
                        | "/inheritance"
                        | "/setintegritylevel"
                        | "/restore"
                        | "/e"
                        | "/g"
                        | "/r"
                        | "/p"
                        | "/d"
                ) || word_has_prefix(&lower, "/grant")
                    || word_has_prefix(&lower, "/inheritance")
            }) =>
        {
            analysis.add(FilePermission);
            true
        }
        "attrib"
            if words.iter().any(|word| {
                word.starts_with('+') || (word.starts_with('-') && word.len() == 2)
            }) =>
        {
            analysis.add(FilePermission);
            true
        }
        "reg"
            if lower
                .iter()
                .find(|word| !word.starts_with('/'))
                .is_some_and(|sub| !matches!(sub.as_str(), "query" | "export" | "compare")) =>
        {
            analysis.add(SystemAdmin);
            true
        }
        "cipher" if lower.iter().any(|word| word.starts_with("/w")) => {
            analysis.add(DestructiveIo);
            true
        }
        "softwareupdate" if has("-i") || has("--install") || has("-a") || has("--all") => {
            analysis.add(PackageInstall);
            true
        }
        "awk" | "gawk" | "mawk" | "nawk" => {
            launchers::awk(args, scope, analysis);
            true
        }
        "php" if has("-s") => {
            analysis.add(NetworkListen);
            true
        }
        _ => false,
    }
}

fn git_repository(words: &[&str], scope: &Scope<'_>, analysis: &mut Analysis) {
    let directory = words
        .iter()
        .position(|word| *word == "-C")
        .and_then(|position| words.get(position + 1))
        .copied();
    match scope.surroundings.repository(directory) {
        RepositoryCode::Config => {
            analysis.class(ExecClass::CodeLoading);
            analysis.refuse_read_only("repository git config runs code");
        }
        RepositoryCode::Hooks => {
            let runs_hooks = programs::git_subcommand(words)
                .and_then(|position| words.get(position))
                .is_some_and(|subcommand| known::git_runs_hooks(subcommand));
            if runs_hooks {
                analysis.class(ExecClass::ProjectRunner);
            }
        }
        RepositoryCode::None => {}
    }
}

fn word_has_prefix(words: &[String], prefix: &str) -> bool {
    words.iter().any(|word| word.starts_with(prefix))
}

fn is_remote(word: &str) -> bool {
    if word.starts_with("rsync://") || word.starts_with("ssh://") {
        return true;
    }
    let Some((host, _)) = word.split_once(':') else {
        return false;
    };
    !word.starts_with('-') && host.len() > 1 && !host.contains('/') && !host.contains('\\')
}

fn find(args: &[Word], scope: &Scope<'_>, analysis: &mut Analysis) -> bool {
    let mut index = 0;
    while index < args.len() {
        match args[index].text.as_str() {
            "-delete" => {
                let root = args
                    .iter()
                    .find(|word| !word.text.starts_with('-'))
                    .cloned()
                    .unwrap_or_else(|| Word::literal("."));
                analysis.delete(&root, true, false);
            }
            "-exec" | "-execdir" | "-ok" | "-okdir" => {
                analysis.add(ArbitraryCode);
                let start = index + 1;
                let end = args[start..]
                    .iter()
                    .position(|word| matches!(word.text.as_str(), ";" | "\\;" | "+"))
                    .map(|offset| start + offset)
                    .unwrap_or(args.len());
                let payload: Vec<Word> = args[start..end].to_vec();
                let stdin = Stdin::Terminal;
                classify(
                    &Call {
                        words: &payload,
                        stdin: &stdin,
                    },
                    scope,
                    analysis,
                );
                index = end;
            }
            _ => {}
        }
        index += 1;
    }
    true
}
