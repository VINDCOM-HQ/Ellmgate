use std::collections::HashMap;
use std::path::{Path, PathBuf};

use crate::capability::{Capability, Dialect};
use crate::protected_locations::{Category, Change, Environment, Screened, screen_found};

use super::{Found, shell_found};

#[path = "credential_clis_tests.rs"]
mod credential_clis;
#[path = "destinations_tests.rs"]
mod destinations;
#[path = "git_config_tests.rs"]
mod git_config;
#[path = "globs_tests.rs"]
mod globs;
#[path = "inline_code_tests.rs"]
mod inline_code;
#[path = "links_tests.rs"]
mod links;
#[path = "protected_names_tests.rs"]
mod protected_names;
#[path = "usability_tests.rs"]
mod usability;
#[path = "variables_tests.rs"]
mod variables;

fn scan(env: &Environment, cwd: &Path, command: &str, dialect: Dialect) -> Vec<Found> {
    let analysis = crate::capability::analyse(command, dialect, &|_| None, &|_| false);
    shell_found(env, cwd, command, dialect, &analysis)
}

fn env(
    os: &'static str,
    home: &str,
    workspace: &str,
    private: &[&str],
    vars: &[(&str, &str)],
) -> Environment {
    Environment::new(
        os,
        PathBuf::from(home),
        vars.iter()
            .map(|(key, value)| ((*key).to_string(), (*value).to_string()))
            .collect::<HashMap<_, _>>(),
        private.iter().map(PathBuf::from).collect(),
        PathBuf::from(workspace),
    )
}

fn linux() -> Environment {
    env(
        "linux",
        "/home/u",
        "/home/u/src/app",
        &[
            "/home/u/.local/share/ellmgate/storage",
            "/usr/local/lib/ellmgate",
        ],
        &[("HOME", "/home/u"), ("PROJECT", "/home/u/src/app")],
    )
}

fn macos() -> Environment {
    env(
        "macos",
        "/Users/u",
        "/Users/u/src/app",
        &[],
        &[("HOME", "/Users/u")],
    )
}

fn windows() -> Environment {
    env(
        "windows",
        r"C:\Users\u",
        r"C:\Users\u\src\app",
        &[r"C:\Users\u\AppData\Local\Ellmgate\storage"],
        &[
            ("USERPROFILE", r"C:\Users\u"),
            ("SystemRoot", r"C:\Windows"),
            ("ProgramFiles", r"C:\Program Files"),
            ("APPDATA", r"C:\Users\u\AppData\Roaming"),
            ("COMPUTERNAME", "DEVBOX"),
        ],
    )
}

fn verdict(env: &Environment, command: &str, dialect: Dialect) -> Screened {
    let cwd = env.workspace.clone();
    let found = scan(env, &cwd, command, dialect);
    screen_found(env, &found, command)
}

fn protected(env: &Environment, command: &str, dialect: Dialect) -> Option<Category> {
    verdict(env, command, dialect)
        .protected
        .map(|(category, _)| category)
}

fn policy(env: &Environment, command: &str, dialect: Dialect) -> Vec<Capability> {
    verdict(env, command, dialect)
        .policy
        .into_iter()
        .map(|(capability, _)| capability)
        .collect()
}

fn assert_protected(env: &Environment, command: &str, dialect: Dialect) {
    assert!(
        protected(env, command, dialect).is_some(),
        "{command} must be refused: {:?}",
        scan(env, &env.workspace.clone(), command, dialect)
    );
}

fn assert_guarded(env: &Environment, command: &str, dialect: Dialect) {
    let screened = verdict(env, command, dialect);
    assert!(
        screened.protected.is_some() || screened.unresolved.is_some() || screened.outside,
        "{command} must never be let through quietly: {screened:?}"
    );
}

fn assert_clear(env: &Environment, command: &str, dialect: Dialect) {
    let screened = verdict(env, command, dialect);
    assert!(
        screened.protected.is_none() && screened.policy.is_empty() && screened.unresolved.is_none(),
        "{command} must stay ordinary: {screened:?}"
    );
}

struct Scratch {
    _dir: ellmgate_safe_remove::ScratchDir,
    path: PathBuf,
}

impl std::ops::Deref for Scratch {
    type Target = Path;

    fn deref(&self) -> &Path {
        &self.path
    }
}

impl AsRef<Path> for Scratch {
    fn as_ref(&self) -> &Path {
        &self.path
    }
}

fn identity_scratch(name: &str) -> Scratch {
    let scratch = ellmgate_safe_remove::ScratchDir::new(&format!("ph-identity-{name}"))
        .unwrap_or_else(|error| panic!("{error}"));
    std::fs::create_dir_all(scratch.path().join("home").join(".ssh"))
        .unwrap_or_else(|error| panic!("{error}"));
    std::fs::create_dir_all(scratch.path().join("work").join("node_modules"))
        .unwrap_or_else(|error| panic!("{error}"));
    let path = dunce::simplified(scratch.path()).to_path_buf();
    Scratch {
        _dir: scratch,
        path,
    }
}

fn noise(seed: u64, length: usize) -> String {
    const ALPHABET: &[u8] = b"ab ~/.$`'\"(){}[]<>|&;\\*?!%=-\n\t{,}AB01";
    let mut state = seed;
    (0..length)
        .map(|_| {
            state = state
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            ALPHABET[(state >> 33) as usize % ALPHABET.len()] as char
        })
        .collect()
}

fn analysis_of(command: &str, dialect: Dialect) -> crate::capability::Analysis {
    crate::capability::analyse(command, dialect, &|_| None, &|_| false)
}

fn credential(command: &str, dialect: Dialect) -> bool {
    analysis_of(command, dialect)
        .capabilities
        .contains(&Capability::CredentialStoreWrite)
}

fn assert_credential(commands: &[&str], dialect: Dialect, expected: bool) {
    for command in commands {
        assert_eq!(credential(command, dialect), expected, "{command}");
    }
}

fn quiet(env: &Environment, command: &str, dialect: Dialect) {
    let screened = verdict(env, command, dialect);
    assert!(
        screened.protected.is_none() && screened.read.is_none() && screened.unresolved.is_none(),
        "{command}: {screened:?}"
    );
}

fn capabilities(command: &str, dialect: Dialect) -> Vec<Capability> {
    crate::capability::analyse(command, dialect, &|_| None, &|_| false)
        .capabilities
        .into_iter()
        .collect()
}

fn asks(env: &Environment, command: &str, dialect: Dialect) {
    let screened = verdict(env, command, dialect);
    assert!(
        screened.protected.is_none() && screened.read.is_some(),
        "{command}: {screened:?}"
    );
}

fn unresolved(env: &Environment, command: &str, dialect: Dialect) {
    let screened = verdict(env, command, dialect);
    assert!(screened.unresolved.is_some(), "{command}: {screened:?}");
}

fn unresolved_or_protected(env: &Environment, command: &str, dialect: Dialect) {
    let screened = verdict(env, command, dialect);
    assert!(
        screened.unresolved.is_some() || screened.protected.is_some(),
        "{command}: {screened:?}"
    );
}

fn scripted(
    names: &'static [&'static str],
    body: &'static str,
    command: &str,
    dialect: Dialect,
) -> (Vec<Found>, Screened) {
    let linux = linux();
    let scripts = move |path: &str| {
        let lower = path.to_ascii_lowercase();
        names
            .iter()
            .any(|name| lower.ends_with(name))
            .then(|| body.to_string())
    };
    let analysis = crate::capability::analyse(command, dialect, &scripts, &|_| true);
    let found = shell_found(
        &linux,
        &linux.workspace.clone(),
        command,
        dialect,
        &analysis,
    );
    let screened = screen_found(&linux, &found, command);
    (found, screened)
}

fn reaches_dist(found: &[Found]) -> bool {
    found.iter().any(|item| {
        matches!(item, Found::Path(path, _) if path.to_string_lossy().replace('\\', "/").ends_with("app/scripts/dist"))
    })
}
