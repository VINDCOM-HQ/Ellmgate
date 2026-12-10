use super::super::Capability::*;
use super::super::analysis::Analysis;
use super::super::analysis::Scope;
use super::super::options::{self, Matching, Spec, Token};
use super::super::sed_script;
use super::super::words::{Stdin, Word};

const SORT: Spec<'static> = Spec {
    style: options::Style::Gnu,
    short: "bdfgiMhnRrVcCmsuz",
    short_value: "ktSTo",
    short_optional: "",
    long: &[
        "--ignore-leading-blanks",
        "--dictionary-order",
        "--ignore-case",
        "--general-numeric-sort",
        "--ignore-nonprinting",
        "--month-sort",
        "--human-numeric-sort",
        "--numeric-sort",
        "--random-sort",
        "--reverse",
        "--version-sort",
        "--merge",
        "--stable",
        "--unique",
        "--zero-terminated",
        "--debug",
        "--help",
        "--version",
    ],
    long_value: &[
        "--key",
        "--field-separator",
        "--buffer-size",
        "--temporary-directory",
        "--output",
        "--compress-program",
        "--parallel",
        "--batch-size",
        "--files0-from",
        "--random-source",
        "--sort",
    ],
    long_optional: &["--check"],
    long_two_values: &[],
    numeric: false,
};

const SED: Spec<'static> = Spec {
    style: options::Style::Gnu,
    short: "nrEsuzb",
    short_value: "efl",
    short_optional: "i",
    long: &[
        "--quiet",
        "--silent",
        "--regexp-extended",
        "--separate",
        "--unbuffered",
        "--null-data",
        "--posix",
        "--debug",
        "--sandbox",
        "--follow-symlinks",
        "--binary",
        "--help",
        "--version",
    ],
    long_value: &["--expression", "--file", "--line-length"],
    long_optional: &["--in-place"],
    long_two_values: &[],
    numeric: false,
};

fn dynamic(tokens: &[Token]) -> bool {
    tokens
        .iter()
        .any(|token| matches!(token, Token::Dynamic(_)))
}

fn compressor(program: &Word, scope: &Scope<'_>, analysis: &mut Analysis) {
    if program.dynamic || program.split {
        analysis.cannot_understand();
        return;
    }
    let stdin = Stdin::Piped;
    super::classify(
        &super::Call {
            words: std::slice::from_ref(program),
            stdin: &stdin,
        },
        scope,
        analysis,
    );
}

pub(super) fn sort(args: &[Word], scope: &Scope<'_>, analysis: &mut Analysis) {
    let tokens = options::parse(args, &SORT, Matching::Prefix);
    if dynamic(&tokens) {
        analysis.cannot_understand();
    }
    for token in &tokens {
        if token.is("-o") || token.is("--output") {
            match token.value() {
                Some(target) => analysis.write(target),
                None => analysis.write_unknown(),
            }
        }
        if token.is("--compress-program") {
            match token.value() {
                Some(program) => compressor(program, scope, analysis),
                None => {
                    analysis.add(ArbitraryCode);
                    analysis.cannot_understand();
                }
            }
        }
    }
}

fn apply(findings: &sed_script::Findings, analysis: &mut Analysis) {
    if findings.executes {
        analysis.add(ArbitraryCode);
        analysis.cannot_understand();
    }
    if findings.unparsed {
        analysis.cannot_understand();
    }
    for target in &findings.writes {
        analysis.write(&Word::literal(target));
    }
}

fn sed_script_word(script: &Word, analysis: &mut Analysis) {
    if script.dynamic || script.split {
        analysis.cannot_understand();
        return;
    }
    apply(&sed_script::analyse(&script.text), analysis);
}

pub(super) fn sed(args: &[Word], analysis: &mut Analysis) {
    let tokens = options::parse(args, &SED, Matching::Prefix);
    if dynamic(&tokens) {
        analysis.cannot_understand();
    }
    let in_place: Vec<&Token> = tokens
        .iter()
        .filter(|token| token.is("-i") || token.is("--in-place"))
        .collect();
    let file_script = options::has(&tokens, "-f") || options::has(&tokens, "--file");
    if file_script {
        analysis.cannot_understand();
    }
    let given = options::values(&tokens, &["-e", "--expression"]);
    let operands = options::operands(&tokens);
    let inline = given.is_empty() && !file_script;
    let files = if inline {
        operands.get(1..).unwrap_or_default()
    } else {
        &operands[..]
    };
    if !in_place.is_empty() {
        if files.is_empty() {
            analysis.write_unknown();
        }
        files.iter().for_each(|file| analysis.write(file));
    }
    given
        .into_iter()
        .for_each(|script| sed_script_word(script, analysis));
    if !inline {
        return;
    }
    if let Some(script) = operands.first() {
        sed_script_word(script, analysis);
    }
    let bare_in_place = in_place.iter().any(|token| token.value().is_none());
    if let Some(alternative) = operands.get(1).filter(|_| bare_in_place) {
        let findings = sed_script::analyse(&alternative.text);
        if !findings.unparsed && !alternative.dynamic {
            apply(&findings, analysis);
        }
    }
}

const GIT_VALUE_FLAGS: &[&str] = &[
    "-C",
    "-m",
    "--message",
    "-F",
    "--file",
    "-b",
    "-B",
    "--author",
    "--date",
    "-t",
    "-S",
    "--format",
    "--pretty",
    "-n",
    "--since",
    "--until",
    "--grep",
    "-e",
    "--branch",
    "--depth",
    "--origin",
    "--reference",
    "--onto",
    "-X",
    "-s",
    "--strategy",
    "--strategy-option",
    "--message-file",
    "--committer",
    "--max-count",
    "--skip",
    "--word-diff-regex",
    "--ignore-rev",
    "--contents",
];

const FIND_VALUE_FLAGS: &[&str] = &[
    "-name",
    "-iname",
    "-path",
    "-ipath",
    "-wholename",
    "-iwholename",
    "-regex",
    "-iregex",
    "-lname",
    "-ilname",
    "-type",
    "-xtype",
    "-size",
    "-mtime",
    "-mmin",
    "-atime",
    "-amin",
    "-ctime",
    "-cmin",
    "-newer",
    "-anewer",
    "-cnewer",
    "-perm",
    "-user",
    "-group",
    "-uid",
    "-gid",
    "-links",
    "-inum",
    "-samefile",
    "-maxdepth",
    "-mindepth",
    "-printf",
    "-regextype",
    "-fstype",
    "-used",
    "-context",
];

fn takes_value(name: &str, previous: &Word) -> bool {
    if previous.dynamic || previous.split {
        return false;
    }
    match name {
        "git" => GIT_VALUE_FLAGS.contains(&previous.text.as_str()),
        "find" => FIND_VALUE_FLAGS.contains(&previous.text.as_str()),
        _ => {
            previous.text.starts_with('-')
                && previous.text.len() > 1
                && !previous.text.contains('=')
        }
    }
}

const GIT_OPTION_DANGER: &[&str] = &[
    "fetch",
    "pull",
    "clone",
    "ls-remote",
    "push",
    "archive",
    "send-pack",
    "fetch-pack",
    "grep",
    "rebase",
    "log",
    "diff",
    "show",
    "format-patch",
    "whatchanged",
    "range-diff",
    "shortlog",
    "difftool",
    "mergetool",
    "submodule",
    "bisect",
    "config",
    "init",
    "diff-tree",
    "diff-index",
    "diff-files",
    "send-email",
    "instaweb",
    "filter-branch",
];

fn quiet_git_operand(name: &str, args: &[Word], index: usize) -> bool {
    if name != "git" {
        return false;
    }
    let words: Vec<&str> = args.iter().map(|word| word.text.as_str()).collect();
    super::super::programs::git_subcommand(&words).is_some_and(|position| {
        position < index && !args[position].dynamic && !GIT_OPTION_DANGER.contains(&words[position])
    })
}

pub(super) fn has_option_injection(name: &str, args: &[Word]) -> bool {
    let mut over = false;
    args.iter().enumerate().any(|(index, word)| {
        if word.text == "--" && !word.dynamic && !word.split {
            over = true;
            return false;
        }
        if over || !options::may_expand_to_option(word) {
            return false;
        }
        let value = index
            .checked_sub(1)
            .and_then(|previous| args.get(previous))
            .is_some_and(|previous| takes_value(name, previous))
            || quiet_git_operand(name, args, index);
        word.split || !(word.quoted && value)
    })
}

struct GitDanger {
    spec: Spec<'static>,
    runs: &'static [&'static str],
    writes: &'static [&'static str],
    config: &'static [&'static str],
}

const fn git_danger(
    short_value: &'static str,
    short_optional: &'static str,
    long_value: &'static [&'static str],
    long_optional: &'static [&'static str],
) -> Spec<'static> {
    Spec {
        style: options::Style::Gnu,
        short: "",
        short_value,
        short_optional,
        long: &[],
        long_value,
        long_optional,
        long_two_values: &[],
        numeric: false,
    }
}

const NOTHING: &[&str] = &[];

fn git_danger_for(subcommand: &str) -> Option<GitDanger> {
    Some(match subcommand {
        "grep" => GitDanger {
            spec: git_danger("efABCm", "O", NOTHING, &["--open-files-in-pager"]),
            runs: &["-O", "--open-files-in-pager"],
            writes: NOTHING,
            config: NOTHING,
        },
        "rebase" => GitDanger {
            spec: git_danger("xsXC", "", &["--exec", "--onto", "--strategy"], NOTHING),
            runs: &["-x", "--exec"],
            writes: NOTHING,
            config: NOTHING,
        },
        "clone" => GitDanger {
            spec: git_danger(
                "ucbo",
                "",
                &[
                    "--upload-pack",
                    "--template",
                    "--config",
                    "--branch",
                    "--origin",
                    "--depth",
                ],
                NOTHING,
            ),
            runs: &["-u", "--upload-pack", "--template"],
            writes: NOTHING,
            config: &["-c", "--config"],
        },
        "init" => GitDanger {
            spec: git_danger("", "", &["--template", "--separate-git-dir"], NOTHING),
            runs: &["--template"],
            writes: NOTHING,
            config: NOTHING,
        },
        "fetch" | "pull" | "fetch-pack" => GitDanger {
            spec: git_danger("", "", &["--upload-pack", "--exec"], NOTHING),
            runs: &["--upload-pack", "--exec"],
            writes: NOTHING,
            config: NOTHING,
        },
        "ls-remote" => GitDanger {
            spec: git_danger("u", "", &["--upload-pack", "--exec"], NOTHING),
            runs: &["-u", "--upload-pack", "--exec"],
            writes: NOTHING,
            config: NOTHING,
        },
        "push" | "send-pack" => GitDanger {
            spec: git_danger("", "", &["--receive-pack", "--exec"], NOTHING),
            runs: &["--receive-pack", "--exec"],
            writes: NOTHING,
            config: NOTHING,
        },
        "archive" => GitDanger {
            spec: git_danger("o", "", &["--exec", "--output", "--remote"], NOTHING),
            runs: &["--exec"],
            writes: &["-o", "--output"],
            config: NOTHING,
        },
        "log" | "diff" | "show" | "format-patch" | "whatchanged" | "range-diff" | "shortlog"
        | "diff-tree" | "diff-index" | "diff-files" => GitDanger {
            spec: git_danger("nSGLUlO", "", &["--output"], NOTHING),
            runs: NOTHING,
            writes: &["--output"],
            config: NOTHING,
        },
        _ => return None,
    })
}

fn git_runs_whole(subcommand: &str, operands: &[&Word]) -> bool {
    let first = operands.first().map(|word| word.text.as_str());
    match subcommand {
        "difftool" | "mergetool" | "filter-branch" | "instaweb" | "send-email" | "daemon"
        | "upload-pack" | "receive-pack" | "upload-archive" | "credential" | "p4" | "svn"
        | "cvsserver" | "cvsimport" | "shell" => true,
        "bisect" => first == Some("run"),
        "submodule" => first == Some("foreach"),
        _ => false,
    }
}

fn config_sets_risky(rest: &[Word]) -> bool {
    let reads = [
        "--get",
        "--get-all",
        "--get-regexp",
        "--get-urlmatch",
        "--list",
        "-l",
        "get",
        "list",
    ];
    if rest.iter().any(|word| reads.contains(&word.text.as_str())) {
        return false;
    }
    rest.iter()
        .filter(|word| !word.text.starts_with('-') && !matches!(word.text.as_str(), "set"))
        .take(1)
        .any(|key| key.dynamic || super::super::programs::git_setting_is_risky(&key.text))
}

pub(super) fn git(args: &[Word], analysis: &mut Analysis) {
    let words: Vec<&str> = args.iter().map(|word| word.text.as_str()).collect();
    let Some(position) = super::super::programs::git_subcommand(&words) else {
        return;
    };
    let subcommand = args[position].text.as_str();
    let rest = &args[position + 1..];
    if args[position].dynamic {
        analysis.cannot_understand();
        return;
    }
    if subcommand == "config" && config_sets_risky(rest) {
        analysis.add(ArbitraryCode);
        analysis.class(super::super::classes::ExecClass::CodeLoading);
    }
    let Some(danger) = git_danger_for(subcommand) else {
        let tokens = options::parse(
            rest,
            &git_danger("", "", NOTHING, NOTHING),
            Matching::Prefix,
        );
        if git_runs_whole(subcommand, &options::operands(&tokens)) {
            analysis.add(ArbitraryCode);
            analysis.cannot_understand();
        }
        return;
    };
    let tokens = options::parse(rest, &danger.spec, Matching::Prefix);
    for token in &tokens {
        if danger.runs.iter().any(|name| token.is(name)) {
            analysis.add(ArbitraryCode);
            analysis.cannot_understand();
        }
        if danger.writes.iter().any(|name| token.is(name)) {
            match token.value() {
                Some(target) => analysis.write(target),
                None => analysis.write_unknown(),
            }
        }
        if danger.config.iter().any(|name| token.is(name))
            && token.value().is_none_or(|setting| {
                setting.dynamic || super::super::programs::git_setting_is_risky(&setting.text)
            })
        {
            analysis.add(ArbitraryCode);
            analysis.cannot_understand();
        }
    }
}

const HOST_NAMESPACES: &[&str] = &["--pid", "--ipc", "--uts", "--userns", "--cgroupns"];
const SENSITIVE_HOST_PATHS: &[&str] = &[
    "/etc", "/root", "/var/run", "/run", "/proc", "/sys", "/dev", "/boot", "/usr", "/bin", "/sbin",
    "/lib", "/lib64", "/var/lib", "/home", "/var/log", "/opt",
];

fn host_source(source: &str, dynamic: bool) -> bool {
    let trimmed = source.trim_end_matches('/');
    let lower = trimmed.to_lowercase();
    let cwd = ["$pwd", "${pwd}", "$(pwd)", "`pwd`", "."]
        .iter()
        .any(|prefix| lower == *prefix || lower.starts_with(&format!("{prefix}/")));
    if cwd {
        return false;
    }
    if dynamic {
        return true;
    }
    let drive_root = lower.len() <= 3
        && lower
            .chars()
            .next()
            .is_some_and(|letter| letter.is_ascii_alphabetic())
        && lower.get(1..2) == Some(":");
    trimmed.is_empty()
        || lower == "~"
        || drive_root
        || lower.contains("docker.sock")
        || lower.contains("podman.sock")
        || SENSITIVE_HOST_PATHS
            .iter()
            .any(|path| lower == *path || lower.starts_with(&format!("{path}/")))
}

fn mount_source(value: &str) -> Option<&str> {
    value.split(',').find_map(|part| {
        part.strip_prefix("source=")
            .or_else(|| part.strip_prefix("src="))
    })
}

fn volume_source(value: &str) -> Option<&str> {
    let source = value.split(':').next()?;
    let windows_drive = source.len() == 1 && value.get(1..3) == Some(":\\");
    if windows_drive {
        return Some(&value[..value.find(":\\").map_or(value.len(), |end| end + 2)]);
    }
    (source.starts_with('/')
        || source.starts_with('$')
        || source.starts_with('`')
        || source.starts_with('.')
        || source.starts_with('~'))
    .then_some(source)
}

fn privileged_option(word: &str, value: Option<&Word>) -> bool {
    let (name, attached) = match word.split_once('=') {
        Some((name, value)) => (name, Some(value)),
        None => (word, None),
    };
    let value_text = attached
        .or(value.map(|value| value.text.as_str()))
        .unwrap_or_default();
    let dynamic = value.is_some_and(|value| value.dynamic) && attached.is_none();
    match name {
        "--privileged" | "--cap-add" | "--device" | "--security-opt" | "--device-cgroup-rule" => {
            true
        }
        "--net" | "--network" => value_text == "host",
        name if HOST_NAMESPACES.contains(&name) => value_text == "host",
        "-v" | "--volume" => volume_source(value_text)
            .is_some_and(|source| host_source(source, dynamic || source.contains(['$', '`']))),
        "--mount" => mount_source(value_text)
            .is_some_and(|source| host_source(source, dynamic || source.contains(['$', '`']))),
        _ => false,
    }
}

const CONTAINER_VALUE_OPTIONS: &[&str] = &[
    "-v",
    "--volume",
    "--mount",
    "--net",
    "--network",
    "--pid",
    "--ipc",
    "--uts",
    "--userns",
    "--cgroupns",
    "--cap-add",
    "--device",
    "--security-opt",
    "--device-cgroup-rule",
];

pub(super) fn container_escalates(args: &[Word]) -> bool {
    let mut index = 0;
    while let Some(word) = args.get(index) {
        let text = word.text.as_str();
        let takes_next = CONTAINER_VALUE_OPTIONS.contains(&text);
        let value = takes_next.then(|| args.get(index + 1)).flatten();
        let short_volume = text
            .strip_prefix("-v")
            .filter(|rest| !rest.is_empty() && !text.starts_with("--"));
        let escalates = match short_volume {
            Some(rest) => privileged_option(
                "-v",
                Some(&Word {
                    text: rest.to_string(),
                    ..word.clone()
                }),
            ),
            None => privileged_option(text, value),
        };
        if escalates {
            return true;
        }
        index += if takes_next { 2 } else { 1 };
    }
    false
}
