use super::carries;
use super::transport::transport;
use crate::capability::analysis::{Analysis, Scope};
use crate::capability::words::Word;

pub(in crate::capability) fn models_git_setting(setting: &str) -> bool {
    setting.split_once('=').is_some_and(|(key, value)| {
        let lower = key.to_ascii_lowercase();
        !value.contains(['$', '`'])
            && (crate::capability::repo_config::risky_key(key, value)
                || lower.starts_with("alias."))
    })
}

pub(super) fn git_setting(setting: &str, scope: &Scope<'_>, analysis: &mut Analysis) {
    let Some((key, value)) = setting.split_once('=') else {
        return;
    };
    let lower = key.to_ascii_lowercase();
    if lower == "core.sshcommand" {
        transport(value, Some(scope), analysis);
    } else if crate::capability::repo_config::risky_key(key, value) {
        carries(analysis, value.strip_prefix('!').unwrap_or(value));
    }
}

fn config_setting(rest: &[Word]) -> Option<(String, String)> {
    let texts: Vec<String> = rest.iter().map(|word| word.text.clone()).collect();
    crate::capability::credentials::stored_setting(&texts)
}

pub(in crate::capability) fn stored_code(
    args: &[Word],
    scope: &Scope<'_>,
    analysis: &mut Analysis,
) {
    let texts: Vec<&str> = args.iter().map(|word| word.text.as_str()).collect();
    let Some(position) = crate::capability::programs::git_subcommand(&texts) else {
        return;
    };
    if args[position].text != "config" {
        return;
    }
    let Some((key, value)) = config_setting(&args[position + 1..]) else {
        return;
    };
    if key == "core.sshcommand" {
        analysis.add(crate::capability::Capability::ArbitraryCode);
        super::stored_transport(&value, scope, analysis);
    } else if crate::capability::credentials::stores_code(&key, Some(&value)) {
        carries(analysis, value.strip_prefix('!').unwrap_or(&value));
    }
}

pub(in crate::capability) fn git(args: &[Word], scope: &Scope<'_>, analysis: &mut Analysis) {
    stored_code(args, scope, analysis);
    for index in 0..args.len() {
        let text = args[index].text.as_str();
        let setting = if text == "-c" {
            args.get(index + 1).map(|word| word.text.clone())
        } else {
            text.strip_prefix("-c")
                .filter(|rest| !rest.is_empty())
                .map(str::to_string)
        };
        if let Some(setting) = setting {
            git_setting(&setting, scope, analysis);
        }
    }
}
