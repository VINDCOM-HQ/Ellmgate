use crate::capability::Dialect;

const POSIX_FORMS: [&str; 12] = [
    "\"$(cd \"$(dirname \"$0\")\" && pwd)\"",
    "$(cd \"$(dirname \"$0\")\" && pwd)",
    "\"$(cd \"$(dirname \"${BASH_SOURCE[0]}\")\" && pwd)\"",
    "$(cd \"$(dirname \"${BASH_SOURCE[0]}\")\" && pwd)",
    "\"$(dirname \"$0\")\"",
    "$(dirname \"$0\")",
    "$(dirname $0)",
    "\"$(dirname \"${BASH_SOURCE[0]}\")\"",
    "$(dirname \"${BASH_SOURCE[0]}\")",
    "\"$(dirname \"$BASH_SOURCE\")\"",
    "\"${0%/*}\"",
    "${0%/*}",
];
const POWERSHELL_FORMS: [&str; 5] = [
    "(Split-Path -Parent $PSCommandPath)",
    "(Split-Path $PSCommandPath)",
    "(Split-Path -Parent $MyInvocation.MyCommand.Path)",
    "\"$PSScriptRoot\"",
    "$PSScriptRoot",
];
const BASH_SOURCE_FORMS: [&str; 4] = [
    "\"${BASH_SOURCE[0]%/*}\"",
    "${BASH_SOURCE[0]%/*}",
    "\"${BASH_SOURCE%/*}\"",
    "$(dirname \"$BASH_SOURCE\")",
];
const ENVIRONMENT_FOLDERS: [&str; 3] = [".venv", "venv", "env"];
const ACTIVATION_SCRIPTS: [&str; 3] = ["scripts/activate.ps1", "bin/activate.ps1", "bin/activate"];
const PROVIDERS: [&str; 4] = ["function:", "env:", "variable:", "alias:"];

fn folder(path: &str) -> String {
    match path.rfind(['/', '\\']) {
        Some(0) => "/".to_string(),
        Some(at) => path[..at].to_string(),
        None => ".".to_string(),
    }
}

fn plain(folder: &str) -> bool {
    folder
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || "._/\\-".contains(c))
}

fn names_own_file(form: &str) -> bool {
    form.contains("BASH_SOURCE")
        || form.contains("PSScriptRoot")
        || form.contains("PSCommandPath")
        || form.contains("MyInvocation")
}

pub(in crate::capability) fn substituted(body: &str, path: &str, mode: (Dialect, bool)) -> String {
    let (dialect, sourced) = mode;
    let folder = folder(path);
    if !plain(&folder) {
        return body.to_string();
    }
    let forms: Vec<&str> = match dialect {
        Dialect::Posix => POSIX_FORMS
            .iter()
            .chain(BASH_SOURCE_FORMS.iter())
            .copied()
            .collect(),
        Dialect::PowerShell => POWERSHELL_FORMS.to_vec(),
        Dialect::Cmd => Vec::new(),
    };
    forms
        .into_iter()
        .filter(|form| !sourced || names_own_file(form))
        .fold(body.to_string(), |text, form| {
            let replacement = if form.starts_with('"') {
                format!("\"{folder}\"")
            } else {
                folder.clone()
            };
            text.replace(form, &replacement)
        })
}

pub(crate) fn environment_setup(path: &str) -> bool {
    let normal = path.replace('\\', "/").to_ascii_lowercase();
    let trimmed = normal.trim_start_matches("./");
    !trimmed.contains("..")
        && ENVIRONMENT_FOLDERS.iter().any(|folder| {
            ACTIVATION_SCRIPTS
                .iter()
                .any(|script| trimmed == format!("{folder}/{script}"))
        })
}

pub(super) fn in_environment_folder(text: &str) -> bool {
    ENVIRONMENT_FOLDERS.iter().any(|folder| {
        text.strip_prefix(folder)
            .is_some_and(|rest| rest.starts_with('/'))
    })
}

pub(crate) fn provider_path(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    PROVIDERS.iter().any(|provider| lower.starts_with(provider))
}
