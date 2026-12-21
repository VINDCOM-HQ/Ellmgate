use super::Capability;
use super::analysis::located::{Reach, Spelled};
use super::analysis::{Analysis, Scope};
use super::words::Word;

mod containers;
mod git_settings;
pub(in crate::capability) mod scripts;
mod transport;

use containers::container_mounts;
pub(super) use containers::names_cwd;
use git_settings::git;
pub(super) use git_settings::models_git_setting;
pub(super) use transport::stored_transport;
use transport::{is_transport_variable, rsync, ssh_like, transport};

pub(super) fn carries(analysis: &mut Analysis, code: &str) {
    analysis.add(Capability::ArbitraryCode);
    analysis.run_code(code);
}

pub(super) fn written(analysis: &mut Analysis, text: &str) {
    let spelled = Spelled {
        text: text.to_string(),
        dynamic: text.contains('$'),
        quoted: false,
        glob: false,
    };
    analysis.writes_placed();
    analysis.locate(spelled, Reach::Write);
}

pub(super) fn record(name: &str, args: &[Word], scope: &Scope<'_>, analysis: &mut Analysis) {
    super::located::zones::record(name, args, analysis);
    if name == "kubectl" {
        super::credentials::kuberc(args, scope, analysis);
    }
    match name {
        "docker" | "podman" | "nerdctl" => container_mounts(args, analysis),
        "ssh" | "scp" | "sftp" | "autossh" => ssh_like(name, args, scope, analysis),
        "rsync" => rsync(args, scope, analysis),
        "git" => git(args, scope, analysis),
        _ => {}
    }
}

pub(super) fn transport_assignment(
    word: &Word,
    scope: Option<&Scope<'_>>,
    analysis: &mut Analysis,
) {
    if let Some((name, value)) = word.text.split_once('=')
        && is_transport_variable(name)
    {
        transport(value, scope, analysis);
    }
}

pub(super) fn assignment_loads_code(word: &Word, analysis: &mut Analysis) {
    let Some((name, value)) = word.text.split_once('=') else {
        return;
    };
    if super::known::loads_code(name) && (word.dynamic || !super::known::benign_value(name, value))
    {
        if super::known::runs_programs(name) {
            analysis.add(super::Capability::ArbitraryCode);
            if !is_transport_variable(name) {
                analysis.run_code(value);
            }
        }
        analysis.class(super::classes::ExecClass::CodeLoading);
        analysis.refuse_read_only(format!("code-loading assignment {name}"));
    }
}

pub(super) const CONFIG_VARIABLES: [&str; 5] = [
    "HOME",
    "XDG_CONFIG_HOME",
    "GIT_DIR",
    "GIT_WORK_TREE",
    "USERPROFILE",
];

pub(super) fn changes_config(name: &str) -> bool {
    let upper = name.trim_start_matches('$').to_ascii_uppercase();
    let upper = upper.strip_prefix("ENV:").unwrap_or(&upper).to_string();
    CONFIG_VARIABLES.contains(&upper.as_str()) || upper.starts_with("GIT_CONFIG")
}

pub(super) fn wrapper_environment(options: &[Word], analysis: &mut Analysis) {
    if options.iter().any(|word| {
        matches!(
            word.text.as_str(),
            "-i" | "--ignore-environment" | "-" | "-u" | "--unset"
        ) || word.text.starts_with("--unset=")
    }) {
        analysis.config_changed();
    }
}

pub(super) fn wrapped_assignments(words: &[Word], analysis: &mut Analysis) {
    let assigned: Vec<(String, String, bool)> = words
        .iter()
        .filter_map(|word| {
            word.text
                .split_once('=')
                .map(|(name, value)| (name.to_string(), value.to_string(), word.dynamic))
        })
        .collect();
    analysis.command_env.extend(assigned);
}
