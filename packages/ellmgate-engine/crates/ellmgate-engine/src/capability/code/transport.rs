use super::written;
use crate::capability::Capability;
use crate::capability::analysis::located::{MentionKind, Spelled};
use crate::capability::analysis::{Analysis, Dialect, Scope};
use crate::capability::words::Word;

pub(super) const SSH_COMMANDS: [&str; 4] = [
    "proxycommand",
    "localcommand",
    "knownhostscommand",
    "permitlocalcommand",
];
pub(super) const SSH_QUIET_OPTIONS: [&str; 2] = ["identityfile", "certificatefile"];
pub(super) const SSH_WRITE_OPTIONS: [&str; 2] = ["userknownhostsfile", "identityagent"];
pub(super) const SSH_VALUES: &str = "BbcDEeFIiJLlmOopQRSWw";
pub(super) const SCP_VALUES: &str = "cDFiJlOoPSX";
pub(super) const SFTP_VALUES: &str = "BbcDFiJlOoPRSs";
pub(super) const RSYNC_VALUES: &str = "eBfTM";
pub(super) const TRANSPORT_VARIABLES: [&str; 2] = ["GIT_SSH_COMMAND", "GIT_SSH"];

pub(super) fn shell_word(text: &str) -> Vec<String> {
    let mut words = Vec::new();
    let mut current = String::new();
    let mut quote: Option<char> = None;
    for character in text.chars() {
        match (quote, character) {
            (Some(open), close) if open == close => quote = None,
            (None, '\'' | '"') => quote = Some(character),
            (None, space) if space.is_whitespace() => {
                if !current.is_empty() {
                    words.push(std::mem::take(&mut current));
                }
            }
            _ => current.push(character),
        }
    }
    if !current.is_empty() {
        words.push(current);
    }
    words
}

pub(super) fn ssh_option_name(option: &str) -> String {
    option
        .split(|c: char| c == '=' || c.is_whitespace())
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase()
}

pub(super) fn quiet_ssh_words(words: &[String]) -> (Vec<String>, Vec<String>) {
    let mut kept = Vec::new();
    let mut quiet = Vec::new();
    let mut index = 0;
    while let Some(word) = words.get(index) {
        index += 1;
        let next = words.get(index).cloned();
        match word.as_str() {
            "-i" | "-F" => {
                quiet.extend(next);
                index += 1;
            }
            "-o" if next.as_deref().is_some_and(|option| {
                SSH_QUIET_OPTIONS.contains(&ssh_option_name(option).as_str())
            }) =>
            {
                quiet.extend(next.map(|option| {
                    option
                        .split_once(['=', ' '])
                        .map_or(option.clone(), |(_, value)| value.trim().to_string())
                }));
                index += 1;
            }
            text if (text.starts_with("-i") || text.starts_with("-F")) && text.len() > 2 => {
                quiet.push(text[2..].to_string());
            }
            _ => kept.push(word.clone()),
        }
    }
    (kept, quiet)
}

pub(super) fn is_ssh(words: &[String]) -> bool {
    words.first().is_some_and(|first| {
        let lower = first.to_ascii_lowercase();
        let name = lower.rsplit(['/', '\\']).next().unwrap_or_default();
        matches!(name.trim_end_matches(".exe"), "ssh" | "plink")
    })
}

pub(in crate::capability) fn transport(
    value: &str,
    scope: Option<&Scope<'_>>,
    analysis: &mut Analysis,
) {
    analysis.add(Capability::ArbitraryCode);
    let Some(scope) = scope.filter(|_| !value.contains(['$', '`'])) else {
        analysis.run_code(value);
        return;
    };
    let inner = scope.nested(value, Dialect::Posix);
    if inner.indeterminate || inner.locations.hidden || inner.locations.unresolved {
        analysis.run_code(value);
        return;
    }
    carry(value, inner, analysis);
}

pub(in crate::capability) fn stored_transport(
    value: &str,
    scope: &Scope<'_>,
    analysis: &mut Analysis,
) {
    let inner = scope.nested(value, Dialect::Posix);
    if inner.indeterminate || inner.locations.hidden || inner.locations.unresolved {
        analysis.transported(value, &[]);
        analysis.locations.adopt(inner.locations.located);
        return;
    }
    let words = shell_word(value);
    let (kept, quiet) = if is_ssh(&words) {
        quiet_ssh_words(&words)
    } else {
        (words, Vec::new())
    };
    analysis.transported(&kept.join(" "), &quiet);
    analysis.locations.adopt(inner.locations.located);
}

pub(in crate::capability) fn carry(value: &str, inner: Analysis, analysis: &mut Analysis) {
    let words = shell_word(value);
    let (kept, quiet) = if is_ssh(&words) {
        quiet_ssh_words(&words)
    } else {
        (words, Vec::new())
    };
    analysis.transported(&kept.join(" "), &quiet);
    analysis.absorb_process(inner);
}

pub(super) fn is_transport_variable(name: &str) -> bool {
    TRANSPORT_VARIABLES.contains(&name.to_ascii_uppercase().as_str())
}

pub(super) fn cluster_values(args: &[Word], letters: &str, wanted: char) -> Vec<String> {
    let mut found = Vec::new();
    let mut index = 0;
    while let Some(word) = args.get(index) {
        index += 1;
        let Some(cluster) = word
            .text
            .strip_prefix('-')
            .filter(|rest| !rest.starts_with('-') && !rest.is_empty())
        else {
            continue;
        };
        for (at, letter) in cluster.char_indices() {
            if !letters.contains(letter) {
                continue;
            }
            let rest = &cluster[at + letter.len_utf8()..];
            let value = if rest.is_empty() {
                index += 1;
                args.get(index - 1).map(|next| next.text.clone())
            } else {
                Some(rest.to_string())
            };
            if letter == wanted {
                found.extend(value);
            }
            break;
        }
    }
    found
}

pub(in crate::capability) fn long_values(args: &[Word], flag: &str) -> Vec<String> {
    args.iter()
        .enumerate()
        .filter_map(|(index, word)| {
            if word.text == flag {
                args.get(index + 1).map(|next| next.text.clone())
            } else {
                word.text
                    .strip_prefix(&format!("{flag}="))
                    .map(str::to_string)
            }
        })
        .collect()
}

pub(super) fn ssh_command_option(option: &str) -> Option<&str> {
    let name = ssh_option_name(option);
    if !SSH_COMMANDS.contains(&name.as_str()) {
        return None;
    }
    let rest = option.trim_start()[name.len()..].trim_start();
    Some(rest.strip_prefix('=').unwrap_or(rest).trim())
}

pub(super) fn ssh_written(option: &str, analysis: &mut Analysis) {
    let name = ssh_option_name(option);
    let rest = option.trim_start()[name.len()..].trim_start();
    let value = rest.strip_prefix('=').unwrap_or(rest);
    if name == "controlpath" && !value.contains('%') {
        let socket = Spelled {
            text: value.trim().to_string(),
            dynamic: value.contains('$'),
            quoted: false,
            glob: false,
        };
        analysis.mention_as(socket, true, MentionKind::Socket);
        return;
    }
    if !SSH_WRITE_OPTIONS.contains(&name.as_str()) {
        return;
    }
    value
        .split_whitespace()
        .for_each(|file| written(analysis, file));
}

pub(super) fn ssh_like(name: &str, args: &[Word], scope: &Scope<'_>, analysis: &mut Analysis) {
    let letters = match name {
        "scp" => SCP_VALUES,
        "sftp" => SFTP_VALUES,
        _ => SSH_VALUES,
    };
    for option in cluster_values(args, letters, 'o') {
        if let Some(code) = ssh_command_option(&option) {
            transport(code, Some(scope), analysis);
        }
        ssh_written(&option, analysis);
    }
    if letters.contains('E') {
        for log in cluster_values(args, letters, 'E') {
            written(analysis, &log);
        }
    }
    if matches!(name, "scp" | "sftp") {
        for program in cluster_values(args, letters, 'S') {
            transport(&program, Some(scope), analysis);
        }
    }
}

pub(in crate::capability) fn rsync(args: &[Word], scope: &Scope<'_>, analysis: &mut Analysis) {
    let shells = cluster_values(args, RSYNC_VALUES, 'e')
        .into_iter()
        .chain(long_values(args, "--rsh"));
    for shell in shells.collect::<Vec<_>>() {
        transport(&shell, Some(scope), analysis);
    }
}
