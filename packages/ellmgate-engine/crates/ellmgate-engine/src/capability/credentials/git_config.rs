use super::options::{self, resolve};

const GIT_CONFIG_LONG: [&str; 40] = [
    "global",
    "system",
    "local",
    "worktree",
    "file",
    "blob",
    "get",
    "get-all",
    "get-regexp",
    "get-urlmatch",
    "replace-all",
    "add",
    "unset",
    "unset-all",
    "rename-section",
    "remove-section",
    "list",
    "fixed-value",
    "edit",
    "get-color",
    "get-colorbool",
    "type",
    "bool",
    "int",
    "bool-or-int",
    "path",
    "expiry-date",
    "null",
    "name-only",
    "includes",
    "no-includes",
    "show-origin",
    "show-scope",
    "default",
    "comment",
    "no-type",
    "value",
    "all",
    "regexp",
    "url",
];
const GIT_CONFIG_VALUES: [&str; 8] = [
    "file",
    "blob",
    "type",
    "default",
    "comment",
    "value",
    "url",
    "get-color",
];
const GIT_CONFIG_READS: [&str; 7] = [
    "get",
    "get-all",
    "get-regexp",
    "get-urlmatch",
    "list",
    "get-color",
    "get-colorbool",
];
pub(super) const GIT_CREDENTIAL_WRITES: [&str; 6] = [
    "approve",
    "reject",
    "store",
    "erase",
    "configure",
    "unconfigure",
];

fn outside_file(value: &str) -> bool {
    value.starts_with(['/', '\\', '~'])
        || value.contains("..")
        || value.as_bytes().get(1) == Some(&b':')
}

struct ConfigCall<'a> {
    wide: bool,
    read: bool,
    unknown: bool,
    section: bool,
    removes: bool,
    positionals: Vec<&'a str>,
}

fn long_value(
    name: &str,
    inline: Option<String>,
    next: Option<&String>,
) -> (Option<String>, usize) {
    if !GIT_CONFIG_VALUES.contains(&name) {
        return (None, 0);
    }
    match inline {
        Some(value) => (Some(value), 0),
        None => (next.cloned(), 1),
    }
}

fn config_options(rest: &[String]) -> ConfigCall<'_> {
    let mut wide = false;
    let mut read = false;
    let mut unknown = false;
    let mut section = false;
    let mut removes = false;
    let mut positionals: Vec<&str> = Vec::new();
    let mut index = 0;
    while let Some(arg) = rest.get(index) {
        index += 1;
        if let Some(long) = arg.strip_prefix("--") {
            let (given, inline) = match long.split_once('=') {
                Some((given, value)) => (given, Some(value.to_string())),
                None => (long, None),
            };
            let Some(name) = resolve(given, &GIT_CONFIG_LONG) else {
                unknown = true;
                continue;
            };
            let (value, used) = long_value(name, inline, rest.get(index));
            index += used;
            wide |= matches!(name, "global" | "system")
                || (matches!(name, "file" | "blob") && value.as_deref().is_some_and(outside_file));
            read |= GIT_CONFIG_READS.contains(&name);
            section |= matches!(name, "rename-section" | "remove-section" | "edit");
            removes |= matches!(name, "unset" | "unset-all");
            continue;
        }
        match arg.as_str() {
            "-e" => section = true,
            "-f" => {
                wide |= rest.get(index).is_some_and(|value| outside_file(value));
                index += 1;
            }
            "-l" => read = true,
            "-t" => index += 1,
            text if text.starts_with('-') && text.len() > 1 => {}
            text => positionals.push(text),
        }
    }
    ConfigCall {
        wide,
        read,
        unknown,
        section,
        removes,
        positionals,
    }
}

pub(in crate::capability) fn config_reads(rest: &[String]) -> bool {
    let call = config_options(rest);
    call.read || matches!(call.positionals.first(), Some(&("get" | "list")))
}

pub(in crate::capability) fn stored_setting(rest: &[String]) -> Option<(String, String)> {
    let call = config_options(rest);
    if call.read || call.section || call.removes {
        return None;
    }
    let names = match call.positionals.as_slice() {
        [
            "get" | "list" | "unset" | "rename-section" | "remove-section" | "edit",
            ..,
        ] => return None,
        ["set", names @ ..] => names,
        names => names,
    };
    match names {
        [key, value, ..] => Some((key.to_ascii_lowercase(), value.to_string())),
        _ => None,
    }
}

const RISKY_SECTIONS: [&str; 15] = [
    "credential",
    "alias",
    "core",
    "gpg",
    "diff",
    "difftool",
    "merge",
    "mergetool",
    "filter",
    "pager",
    "interactive",
    "submodule",
    "url",
    "include",
    "includeif",
];

fn risky_section(name: &str) -> bool {
    let section = name
        .split('.')
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase();
    RISKY_SECTIONS.contains(&section.as_str())
}

fn dynamic(text: &str) -> bool {
    text.contains(['$', '`', '%'])
}

fn git_config(rest: &[String]) -> bool {
    let call = config_options(rest);
    let (action, names) = match call.positionals.as_slice() {
        [
            verb
            @ ("get" | "list" | "set" | "unset" | "rename-section" | "remove-section" | "edit"),
            rest @ ..,
        ] => (Some(*verb), rest),
        names => (None, names),
    };
    let read = call.read || matches!(action, Some("get" | "list"));
    if call.section || matches!(action, Some("rename-section" | "remove-section" | "edit")) {
        return call.wide
            || call.unknown
            || names
                .iter()
                .any(|name| dynamic(name) || risky_section(name));
    }
    if read {
        return false;
    }
    let key = names.first().copied();
    let value = names.get(1).copied();
    let lower = key.map(str::to_ascii_lowercase).unwrap_or_default();
    let undetermined = call.unknown || key.is_none_or(dynamic);
    let dynamic_value = value.is_some_and(dynamic);
    let alias_code = lower.starts_with("alias.")
        && (dynamic_value || value.is_some_and(|value| value.starts_with('!')));
    lower.starts_with("credential.")
        || alias_code
        || (call.wide && (undetermined || stores_code(&lower, value)))
}

pub(in crate::capability) fn stores_code(key: &str, value: Option<&str>) -> bool {
    crate::capability::repo_config::risky_key(key, value.unwrap_or("!"))
}

pub(super) fn git(args: &[String]) -> bool {
    let walk = options::walk(args, &options::GIT, 2);
    let (Some(sub), Some(&at)) = (walk.positionals.first(), walk.indices.first()) else {
        return walk.blocked;
    };
    let rest = &args[at + 1..];
    let action = walk.positionals.get(1).map(String::as_str);
    match sub.as_str() {
        "config" => git_config(rest),
        sub if sub == "credential" || sub.starts_with("credential-") => {
            !rest
                .iter()
                .any(|arg| matches!(arg.as_str(), "--version" | "--help" | "-h"))
                && action.is_none_or(|action| GIT_CREDENTIAL_WRITES.contains(&action))
        }
        _ => false,
    }
}
