use crate::capability::analysis::Analysis;
use crate::capability::analysis::located::{Reach, Spelled};
use crate::capability::words::Word;

const GIT_READS: [&str; 14] = [
    "status",
    "log",
    "diff",
    "show",
    "ls-files",
    "rev-parse",
    "blame",
    "grep",
    "describe",
    "shortlog",
    "ls-tree",
    "cat-file",
    "remote",
    "help",
];

fn lowered(args: &[Word]) -> Vec<String> {
    args.iter().map(Word::lower).collect()
}

fn run_key(text: &str) -> bool {
    let squeezed: String = text.chars().filter(char::is_ascii_alphanumeric).collect();
    squeezed.contains("windowscurrentversionrun")
}

fn git_config_persists(args: &[String]) -> bool {
    let reading = args.iter().any(|arg| {
        matches!(
            arg.as_str(),
            "--get" | "--get-all" | "--get-regexp" | "--list" | "-l" | "get" | "list"
        )
    });
    let wide = args
        .iter()
        .any(|arg| matches!(arg.as_str(), "--global" | "--system"));
    let keyed = args.iter().any(|arg| {
        arg.starts_with("core.hookspath")
            || arg.starts_with("core.fsmonitor")
            || arg.starts_with("include")
    });
    !reading && (wide || keyed)
}

fn husky(tool: Option<&String>) -> bool {
    tool.is_some_and(|tool| tool.starts_with("husky"))
}

fn package_runner(first: &str, args: &[String]) -> bool {
    let tool = if matches!(first, "exec" | "dlx" | "x") {
        args.iter().skip(1).find(|arg| !arg.starts_with('-'))
    } else {
        args.first()
    };
    husky(tool)
}

pub(in crate::capability) fn installs(name: &str, args: &[Word]) -> bool {
    let args = lowered(args);
    let first = args.first().map(String::as_str).unwrap_or_default();
    match name {
        "crontab" => !args.iter().any(|arg| arg == "-l"),
        "schtasks" => args.iter().any(|arg| arg == "/create" || arg == "-create"),
        "reg" => {
            matches!(first, "add" | "import" | "restore" | "load")
                && (first != "add" || args.iter().any(|arg| run_key(arg)))
        }
        "launchctl" => matches!(first, "load" | "bootstrap" | "enable" | "submit"),
        "systemctl" => {
            args.iter().any(|arg| arg == "--user")
                && args
                    .iter()
                    .any(|arg| matches!(arg.as_str(), "enable" | "link" | "reenable" | "preset"))
        }
        "pre-commit" => first == "install",
        "husky" => matches!(first, "" | "install" | "init"),
        "husky-init" => true,
        "npx" | "bunx" | "pnpx" => husky(args.iter().find(|arg| !arg.starts_with('-'))),
        "npm" | "pnpm" | "yarn" => package_runner(first, &args),
        "new-itemproperty" | "set-itemproperty" => args.iter().any(|arg| run_key(arg)),
        _ => false,
    }
}

fn leading(args: &[Word], analysis: &mut Analysis) -> (usize, Vec<Word>) {
    let mut index = 0;
    let mut directories = Vec::new();
    while let Some(word) = args.get(index) {
        match word.text.as_str() {
            "-C" => {
                directories.extend(args.get(index + 1).cloned());
                index += 2;
            }
            text if text.starts_with("-C") && text.len() > 2 => {
                directories.push(Word {
                    text: text[2..].to_string(),
                    ..word.clone()
                });
                index += 1;
            }
            text if text.starts_with("--work-tree")
                || text.starts_with("--git-dir")
                || text == "--namespace" =>
            {
                analysis.outside_grammar();
                analysis.target_unresolved();
                index += if text.contains('=') { 1 } else { 2 };
            }
            "-c" => {
                let value = args
                    .get(index + 1)
                    .map(Word::lower)
                    .into_iter()
                    .collect::<Vec<_>>();
                if git_config_persists(&value)
                    || value.iter().any(|text| {
                        text.starts_with("core.hookspath") || text.starts_with("core.fsmonitor")
                    })
                {
                    analysis.installs_persistence();
                }
                index += 2;
            }
            text if text.starts_with('-') => index += 1,
            _ => break,
        }
    }
    (index, directories)
}

fn repository(directories: &[Word]) -> Spelled {
    let mut spelled = Spelled::plain("");
    for directory in directories {
        let joined = if spelled.text.is_empty() || directory.text.starts_with(['/', '\\', '~']) {
            directory.text.clone()
        } else {
            format!("{}/{}", spelled.text, directory.text)
        };
        spelled = Spelled {
            text: joined,
            dynamic: spelled.dynamic || directory.dynamic,
            quoted: spelled.quoted || directory.quoted,
            glob: false,
        };
    }
    let text = if spelled.text.is_empty() {
        String::from(".git")
    } else {
        format!("{}/.git", spelled.text)
    };
    Spelled { text, ..spelled }
}

fn git_files(sub: &str, rest: &[Word], analysis: &mut Analysis) {
    let value_of = |flags: &[&str]| {
        rest.iter().enumerate().find_map(|(at, word)| {
            flags.iter().find_map(|flag| {
                if word.text == *flag {
                    rest.get(at + 1).cloned()
                } else {
                    word.text
                        .strip_prefix(&format!("{flag}="))
                        .map(|value| Word {
                            text: value.to_string(),
                            ..word.clone()
                        })
                }
            })
        })
    };
    match sub {
        "config" => {
            if let Some(file) = value_of(&["-f", "--file"]) {
                analysis.locate(Spelled::of(&file), Reach::Write);
            }
        }
        "bundle" if rest.first().is_some_and(|word| word.text == "create") => {
            if let Some(file) = rest.get(1) {
                analysis.locate(Spelled::of(file), Reach::Write);
            }
        }
        "apply" | "am" => {
            if let Some(folder) = value_of(&["--directory"]) {
                analysis.locate(Spelled::of(&folder), Reach::Fill);
            }
            if rest.iter().any(|word| word.text == "--unsafe-paths") {
                analysis.outside_grammar();
                analysis.target_unresolved();
            }
        }
        _ => {}
    }
}

pub(in crate::capability) fn git(args: &[Word], analysis: &mut Analysis) {
    let (index, directories) = leading(args, analysis);
    let Some(sub) = args.get(index) else {
        return;
    };
    let rest = &args[index + 1..];
    let sub = sub.lower();
    if sub == "config" && git_config_persists(&lowered(rest)) {
        analysis.installs_persistence();
    }
    git_files(&sub, rest, analysis);
    let destination = match sub.as_str() {
        "clone" => rest
            .iter()
            .filter(|word| !word.text.starts_with('-'))
            .nth(1),
        "worktree" if rest.first().is_some_and(|word| word.text == "add") => {
            rest[1..].iter().find(|word| !word.text.starts_with('-'))
        }
        "submodule" => rest
            .iter()
            .filter(|word| !word.text.starts_with('-'))
            .nth(2),
        _ => None,
    };
    if let Some(destination) = destination {
        analysis.locate(Spelled::of(destination), Reach::Fill);
    }
    if !directories.is_empty() && !GIT_READS.contains(&sub.as_str()) {
        analysis.locate(repository(&directories), Reach::Write);
    }
}
