use super::{Reach, Spelled};
use crate::capability::analysis::Analysis;
use crate::capability::words::{Simple, Word};

const POSITIONAL_READS: [&str; 34] = [
    "cat",
    "head",
    "tail",
    "less",
    "more",
    "wc",
    "grep",
    "egrep",
    "fgrep",
    "rg",
    "ls",
    "stat",
    "file",
    "diff",
    "ssh-add",
    "get-content",
    "gc",
    "type",
    "select-string",
    "sls",
    "get-childitem",
    "gci",
    "dir",
    "test-path",
    "findstr",
    "get-item",
    "gi",
    "md5sum",
    "sha256sum",
    "sha1sum",
    "sha512sum",
    "du",
    "tree",
    "b2sum",
];
const FIND_ACTIONS: [&str; 9] = [
    "-exec", "-execdir", "-ok", "-okdir", "-delete", "-fprint", "-fprint0", "-fprintf", "-fls",
];
const SSH_PROGRAMS: [&str; 4] = ["ssh", "scp", "sftp", "autossh"];
const SSH_QUIET_KEYS: [&str; 3] = ["identityfile", "certificatefile", "controlpath"];
const CONFIG_FILES: [&str; 3] = [
    "KUBECONFIG",
    "AWS_CONFIG_FILE",
    "AWS_SHARED_CREDENTIALS_FILE",
];
const CONFIG_FOLDERS: [(&str, &str); 5] = [
    ("AZURE_CONFIG_DIR", "~/.azure"),
    ("CLOUDSDK_CONFIG", "~/.config/gcloud"),
    ("GNUPGHOME", "~/.gnupg"),
    ("DOCKER_CONFIG", "~/.docker"),
    ("KUBECACHEDIR", "~/.kube/cache"),
];
const FOLDER_OPTIONS: [(&str, &str, &str); 5] = [
    ("gpg", "--homedir", "~/.gnupg"),
    ("gpg2", "--homedir", "~/.gnupg"),
    ("docker", "--config", "~/.docker"),
    ("podman", "--config", "~/.docker"),
    ("kubectl", "--cache-dir", "~/.kube/cache"),
];
const HOME_SPELLINGS: [&str; 4] = ["$HOME", "${HOME}", "%USERPROFILE%", "$env:USERPROFILE"];

fn program(word: Option<&Word>) -> String {
    word.map(|word| crate::capability::credentials::program(&word.text))
        .unwrap_or_default()
}

fn values_after(command: &[Word], quiet: &mut [bool], flags: &[&str]) {
    for index in 1..command.len() {
        let text = command[index].text.as_str();
        if flags.contains(&text) {
            if let Some(slot) = quiet.get_mut(index + 1) {
                *slot = true;
            }
        } else if flags
            .iter()
            .any(|flag| text.len() > flag.len() && text.starts_with(flag))
        {
            quiet[index] = true;
        }
    }
}

fn ssh_options(command: &[Word], quiet: &mut [bool]) {
    values_after(command, quiet, &["-i", "-F"]);
    for index in 1..command.len() {
        let option = match command[index].text.as_str() {
            "-o" => index + 1,
            text if text.starts_with("-o") => index,
            _ => continue,
        };
        let Some(word) = command.get(option) else {
            continue;
        };
        let text = word.text.trim_start_matches("-o").to_ascii_lowercase();
        let key = text.split(['=', ' ']).next().unwrap_or_default();
        if SSH_QUIET_KEYS.contains(&key) {
            quiet[option] = true;
        }
    }
}

fn positionals(command: &[Word], quiet: &mut [bool]) {
    for (index, word) in command.iter().enumerate().skip(1) {
        if !word.text.starts_with('-') {
            quiet[index] = true;
        }
    }
}

fn has(command: &[Word], wanted: &[&str]) -> bool {
    command.iter().any(|word| {
        wanted
            .iter()
            .any(|flag| word.text == *flag || word.text.starts_with(&format!("{flag}=")))
    })
}

fn credential_read(name: &str, command: &[Word]) -> bool {
    !crate::capability::credentials::writes(name, &command[1..])
}

fn keygen_reads(command: &[Word], quiet: &mut [bool]) {
    positionals(command, quiet);
    values_after(command, quiet, &["-f"]);
    for (index, word) in command.iter().enumerate() {
        let cluster = word.text.starts_with('-') && word.text.ends_with('f') && word.text.len() > 2;
        if let Some(slot) = quiet.get_mut(index + 1).filter(|_| cluster) {
            *slot = true;
        }
    }
}

fn readers(name: &str, command: &[Word], quiet: &mut [bool]) -> bool {
    let reads = match name {
        name if POSITIONAL_READS.contains(&name) => true,
        "find" => !has(command, &FIND_ACTIONS),
        "jq" => true,
        "yq" => !has(command, &["-i", "--inplace"]),
        "gpg" | "gpg2" => {
            has(command, &["--verify"])
                || command.iter().any(|word| word.text.starts_with("--list-"))
        }
        _ => false,
    };
    if reads {
        positionals(command, quiet);
    }
    reads
}

fn quiet_positions(command: &[Word]) -> Vec<bool> {
    let name = program(command.first());
    let mut quiet = vec![false; command.len()];
    if readers(&name, command, &mut quiet) {
        return quiet;
    }
    match name.as_str() {
        name if SSH_PROGRAMS.contains(&name) => ssh_options(command, &mut quiet),
        "ssh-keygen" if credential_read(&name, command) => keygen_reads(command, &mut quiet),
        "git" => values_after(command, &mut quiet, &["-C"]),
        "kubectl" | "oc" | "helm" if credential_read(&name, command) => {
            values_after(command, &mut quiet, &["--kubeconfig"])
        }
        _ => {}
    }
    quiet
}

pub(super) fn own_store(value: &str, store: &str) -> bool {
    let mut normal = value.replace('\\', "/");
    for spelling in HOME_SPELLINGS {
        if let Some(rest) = normal.strip_prefix(spelling) {
            normal = format!("~{rest}");
        }
    }
    normal.trim_end_matches('/') == store
}

fn folder_written(value: &Word, text: &str, store: &str, analysis: &mut Analysis) {
    if text.is_empty() || own_store(text, store) {
        return;
    }
    let mut spelled = Spelled::of(value);
    spelled.text = text.to_string();
    analysis.writes_placed();
    analysis.locate(spelled, Reach::Fill);
}

fn assignment_quiet(word: &Word, analysis: &mut Analysis) -> bool {
    let Some((name, value)) = word.text.split_once('=') else {
        return false;
    };
    let upper = name.to_ascii_uppercase();
    if let Some((_, store)) = CONFIG_FOLDERS
        .iter()
        .find(|(variable, _)| *variable == upper)
    {
        folder_written(word, value, store, analysis);
        return true;
    }
    CONFIG_FILES.contains(&upper.as_str())
}

fn folder_options(command: &[Word], quiet: &mut [bool], analysis: &mut Analysis) {
    let name = program(command.first());
    for (tool, flag, store) in FOLDER_OPTIONS {
        if name != tool {
            continue;
        }
        for index in 1..command.len() {
            let word = &command[index];
            let (value, slot) = match word.text.strip_prefix(&format!("{flag}=")) {
                Some(value) => (value.to_string(), index),
                None if word.text == flag => match command.get(index + 1) {
                    Some(next) => (next.text.clone(), index + 1),
                    None => continue,
                },
                None => continue,
            };
            quiet[slot] = true;
            folder_written(&command[slot], &value, store, analysis);
        }
    }
}

fn path_like(text: &str) -> bool {
    text.contains(['/', '\\', '~', '$', '%']) || text.starts_with('.')
}

fn drive(part: &str, next: Option<&&str>) -> bool {
    part.len() == 1
        && part.chars().all(|letter| letter.is_ascii_alphabetic())
        && next.is_some_and(|rest| rest.starts_with(['\\', '/']))
}

fn colon_parts(text: &str) -> Vec<String> {
    let raw: Vec<&str> = text.split(':').collect();
    let mut parts = Vec::new();
    let mut index = 0;
    while let Some(part) = raw.get(index) {
        if drive(part, raw.get(index + 1)) {
            parts.push(format!("{part}:{}", raw[index + 1]));
            index += 2;
        } else {
            parts.push(part.to_string());
            index += 1;
        }
    }
    parts
}

fn candidates(word: &Word) -> Vec<String> {
    let text = word.text.as_str();
    let mut found = vec![text.to_string()];
    if text.len() > 2 && text.starts_with('-') && !text.starts_with("--") {
        found.extend(text.get(2..).map(str::to_string));
    }
    for piece in text.split([',', '=']) {
        found.extend(colon_parts(piece));
        found.push(piece.to_string());
    }
    let stripped: Vec<String> = found
        .iter()
        .filter_map(|candidate| candidate.strip_prefix('@').map(str::to_string))
        .collect();
    found.extend(stripped);
    found.retain(|candidate| !candidate.is_empty() && path_like(candidate));
    found.sort();
    found.dedup();
    found
}

fn spelled(word: &Word, text: String) -> Spelled {
    let mut spelled = Spelled::of(word);
    spelled.glob = spelled.glob && text.contains(['*', '?', '[']);
    spelled.text = text;
    spelled
}

fn mention_all(word: &Word, quiet: bool, analysis: &mut Analysis) {
    for candidate in candidates(word) {
        analysis.mention(spelled(word, candidate), quiet);
    }
}

fn exports(command: &[Word]) -> bool {
    command.first().is_some_and(|word| {
        matches!(
            word.text.as_str(),
            "export" | "declare" | "typeset" | "readonly" | "local" | "set" | "setx"
        )
    })
}

pub(in crate::capability) fn record(simple: &Simple, command: &[Word], analysis: &mut Analysis) {
    let mut quiet = quiet_positions(command);
    folder_options(command, &mut quiet, analysis);
    let leading = simple.words.len().saturating_sub(command.len());
    let exported = exports(command);
    for (index, word) in simple.words.iter().enumerate() {
        let assignment = index < leading || (exported && index > leading);
        let quiet_word = if assignment && assignment_quiet(word, analysis) {
            true
        } else {
            index >= leading && quiet.get(index - leading).copied().unwrap_or(false)
        };
        mention_all(word, quiet_word, analysis);
    }
    for redirect in simple.redirects.iter().filter(|redirect| !redirect.writes) {
        mention_all(&redirect.target, false, analysis);
    }
}
