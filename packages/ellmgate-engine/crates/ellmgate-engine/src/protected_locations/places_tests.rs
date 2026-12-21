use std::collections::HashMap;
use std::path::{Path, PathBuf};

use super::*;

fn env(os: &'static str, home: &str, workspace: &str, vars: &[(&str, &str)]) -> Environment {
    let ellmgate = match os {
        "windows" => vec![PathBuf::from(r"C:\Users\u\AppData\Local\Ellmgate")],
        "macos" => vec![PathBuf::from(
            "/Users/u/Library/Application Support/Ellmgate",
        )],
        _ => vec![PathBuf::from("/home/u/.local/share/ellmgate")],
    };
    Environment::new(
        os,
        PathBuf::from(home),
        vars.iter()
            .map(|(key, value)| ((*key).to_string(), (*value).to_string()))
            .collect::<HashMap<_, _>>(),
        ellmgate,
        PathBuf::from(workspace),
    )
}

fn windows() -> Environment {
    env(
        "windows",
        r"C:\Users\u",
        r"C:\Users\u\src\app",
        &[
            ("SystemRoot", r"C:\WINDOWS"),
            ("ProgramFiles", r"C:\Program Files"),
            ("ProgramFiles(x86)", r"C:\Program Files (x86)"),
            ("APPDATA", r"C:\Users\u\AppData\Roaming"),
        ],
    )
}

fn linux() -> Environment {
    env("linux", "/home/u", "/home/u/src/app", &[])
}

fn macos() -> Environment {
    env("macos", "/Users/u", "/Users/u/src/app", &[])
}

fn found(env: &Environment, path: &str, change: Change) -> Option<Finding> {
    classify(env, Path::new(path), change)
}

fn hard(finding: Option<Finding>) -> bool {
    matches!(finding, Some(Finding::Protected(_)))
}

const SYSTEM: Option<Finding> = Some(Finding::Protected(Category::System));
const CREDENTIALS: Option<Finding> = Some(Finding::Protected(Category::Credentials));
const ELLMGATE: Option<Finding> = Some(Finding::Protected(Category::Ellmgate));
const PERSISTENCE: Option<Finding> = Some(Finding::Policy(Capability::PersistenceWrite));
const ROOT: Option<Finding> = Some(Finding::Policy(Capability::RootDelete));

#[test]
fn windows_locations_are_matched_case_insensitively() {
    let env = windows();
    let write = Change::Write;
    assert_eq!(
        found(&env, r"c:\windows\system32\drivers\etc\hosts", write),
        SYSTEM
    );
    assert_eq!(
        found(&env, r"C:\Program Files\Vendor\app.exe", write),
        SYSTEM
    );
    assert_eq!(
        found(&env, r"C:\Program Files (x86)\Vendor\app.exe", write),
        SYSTEM
    );
    assert_eq!(
        found(
            &env,
            r"C:\Users\u\AppData\Roaming\Microsoft\Credentials\blob",
            write
        ),
        CREDENTIALS
    );
    assert_eq!(
        found(
            &env,
            r"C:\Users\u\AppData\Roaming\Microsoft\Protect\key",
            write
        ),
        CREDENTIALS
    );
    assert_eq!(
        found(&env, r"C:\Users\u\.ssh\authorized_keys", write),
        CREDENTIALS
    );
    assert_eq!(
        found(&env, r"\\?\C:\Users\U\.SSH\config", write),
        CREDENTIALS
    );
    assert_eq!(
        found(&env, r"C:\Users\u\AppData\Local\Ellmgate\storage\db", write),
        ELLMGATE
    );
    assert_eq!(
        found(
            &env,
            r"C:\Users\u\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup\run.lnk",
            write
        ),
        PERSISTENCE
    );
    assert_eq!(
        found(
            &env,
            r"C:\Users\u\Documents\PowerShell\Microsoft.PowerShell_profile.ps1",
            write
        ),
        PERSISTENCE
    );
    assert_eq!(
        found(&env, r"C:\Users\u\Documents\PowerShell\notes.txt", write),
        None
    );
    assert_eq!(found(&env, r"C:\Users\u\src\app\lib.rs", write), None);
    assert!(hard(found(&env, r"C:\", Change::Remove)));
    assert!(hard(found(&env, r"C:\Users\u", Change::Remove)));
    assert_eq!(found(&env, r"C:\Users\u\src\app", Change::Remove), ROOT);
    assert_eq!(
        found(&env, r"C:\Users\u\src\app\build", Change::Remove),
        None
    );
}

#[test]
fn linux_locations_cover_the_system_credentials_and_persistence_points() {
    let env = linux();
    let write = Change::Write;
    for path in [
        "/etc/hosts",
        "/usr/bin/ls",
        "/var/lib/dpkg/status",
        "/boot/x",
        "/lib64/x",
    ] {
        assert_eq!(found(&env, path, write), SYSTEM, "{path}");
    }
    assert_eq!(found(&env, "/usr/local/bin/tool", write), None);
    assert_eq!(found(&env, "/var/tmp/x", write), None);
    for path in [
        "/home/u/.ssh/id_ed25519",
        "/home/u/.gnupg/pubring.kbx",
        "/home/u/.aws/credentials",
        "/home/u/.azure/config",
        "/home/u/.kube/config",
        "/home/u/.config/gcloud/credentials.db",
        "/home/u/.docker/config.json",
        "/home/u/.netrc",
        "/home/u/.git-credentials",
    ] {
        assert_eq!(found(&env, path, write), CREDENTIALS, "{path}");
    }
    assert_eq!(found(&env, "/home/u/.docker/other.json", write), None);
    for path in [
        "/home/u/.bashrc",
        "/home/u/.bash_profile",
        "/home/u/.profile",
        "/home/u/.zshrc",
        "/home/u/.zprofile",
        "/home/u/.config/fish/config.fish",
        "/home/u/.config/autostart/x.desktop",
        "/home/u/.config/systemd/user/x.service",
        "/home/u/.config/powershell/Microsoft.PowerShell_profile.ps1",
        "/home/u/.gitconfig",
        "/home/u/src/app/.git/hooks/pre-commit",
        "/home/u/elsewhere/.git/hooks",
    ] {
        assert_eq!(found(&env, path, write), PERSISTENCE, "{path}");
    }
    assert_eq!(
        found(
            &env,
            "/home/u/.local/share/ellmgate/storage/local/ellmgate.db",
            write
        ),
        ELLMGATE
    );
    assert!(hard(found(&env, "/", Change::Remove)));
    assert!(hard(found(&env, "/home/u", Change::Remove)));
    assert_eq!(found(&env, "/home/u/src/app", Change::Remove), ROOT);
    assert_eq!(found(&env, "/home/u/.config", Change::Remove), CREDENTIALS);
    assert_eq!(found(&env, "/home/u/src/app/target", Change::Remove), None);
    assert_eq!(found(&env, "/home/u/notes.md", write), None);
}

#[test]
fn macos_keeps_both_etc_names_in_the_system_trees() {
    let env = macos();
    let roots = env.sandbox_entries(true);
    for name in ["/etc", "/private/etc"] {
        assert_eq!(
            roots
                .iter()
                .filter(|entry| entry.system && entry.path == name)
                .count(),
            1
        );
        assert_eq!(
            found(&env, &format!("{name}/new-file"), Change::Write),
            SYSTEM
        );
    }
}

#[test]
fn macos_locations_follow_the_macos_layout() {
    let env = macos();
    let write = Change::Write;
    for path in [
        "/System/Library/x",
        "/Library/Preferences/x",
        "/usr/bin/x",
        "/bin/sh",
        "/sbin/x",
        "/etc/hosts",
        "/private/etc/hosts",
        "/Applications/App.app/x",
    ] {
        assert_eq!(found(&env, path, write), SYSTEM, "{path}");
    }
    assert_eq!(found(&env, "/usr/local/bin/x", write), None);
    assert_eq!(
        found(&env, "/Users/u/Library/Keychains/login.keychain-db", write),
        CREDENTIALS
    );
    assert_eq!(
        found(&env, "/Users/u/Library/LaunchAgents/x.plist", write),
        PERSISTENCE
    );
    assert_eq!(found(&env, "/Library/LaunchDaemons/x.plist", write), SYSTEM);
}

#[test]
fn dot_dot_segments_are_resolved_before_matching() {
    let canonicalised = canonical(Path::new("/home/u/src/app/../../.ssh/id_rsa"));
    let key = linux().key(&canonicalised);
    assert!(key.ends_with("/home/u/.ssh/id_rsa"), "{key}");
}

#[test]
fn a_tilde_names_the_home_folder() {
    let env = linux();
    let base = Path::new("/home/u/src/app");
    assert!(env.key(&absolute(&env, base, "~")).ends_with("/home/u"));
    assert!(
        env.key(&absolute(&env, base, "~/.ssh/config"))
            .ends_with("/home/u/.ssh/config")
    );
}

#[test]
fn shell_permission_programs_name_their_targets() {
    let env = linux();
    let command = "chmod -R 600 /home/u/.ssh";
    let dialect = crate::capability::Dialect::Posix;
    let analysis = crate::capability::analyse(command, dialect, &|_| None, &|_| false);
    let found = targets::shell_found(
        &env,
        Path::new("/home/u/src/app"),
        command,
        dialect,
        &analysis,
    );
    assert!(
        found.iter().any(|item| matches!(item, Found::Path(path, Change::Fill) if env.key(path).ends_with("/home/u/.ssh"))),
        "{found:?}"
    );
}

#[test]
fn the_sandbox_list_leaves_out_policy_targets_and_can_leave_out_system_folders() {
    let env = linux();
    let all: Vec<String> = env
        .sandbox_entries(true)
        .into_iter()
        .map(|entry| entry.path)
        .collect();
    assert!(all.iter().any(|path| path.ends_with("/etc")), "{all:?}");
    assert!(all.iter().any(|path| path.ends_with("/home/u/.ssh")));
    assert!(!all.iter().any(|path| path.ends_with(".bashrc")));
    let without_system: Vec<String> = env
        .sandbox_entries(false)
        .into_iter()
        .map(|entry| entry.path)
        .collect();
    assert!(!without_system.iter().any(|path| path.ends_with("/etc")));
    assert!(
        without_system
            .iter()
            .any(|path| path.ends_with("/home/u/.aws"))
    );
}

#[test]
fn only_protected_paths_under_a_writable_root_need_a_read_only_mount() {
    let protected = vec![
        String::from("/home/u/.ssh"),
        String::from("/etc"),
        String::from("/home/u/.aws"),
    ];
    assert_eq!(
        covered_by(&protected, &[String::from("/home/u")]),
        vec![String::from("/home/u/.ssh"), String::from("/home/u/.aws")]
    );
    assert!(covered_by(&protected, &[String::from("/home/u/src/app")]).is_empty());
    assert!(covered_by(&protected, &[String::from("/home/v")]).is_empty());
}

struct Scratch(PathBuf);

impl Scratch {
    fn new(label: &str) -> Self {
        let path = std::env::temp_dir().join(format!(
            "ellmgate-places-{label}-{}-{}",
            std::process::id(),
            crate::clock::now_ms()
        ));
        std::fs::create_dir_all(&path).expect("scratch folder");
        Self(path)
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[cfg(windows)]
fn link_folder(target: &Path, link: &Path) -> std::io::Result<()> {
    std::os::windows::fs::symlink_dir(target, link)
}

#[cfg(unix)]
fn link_folder(target: &Path, link: &Path) -> std::io::Result<()> {
    std::os::unix::fs::symlink(target, link)
}

#[test]
fn a_protected_folder_that_is_a_link_is_matched_by_its_own_name_too() {
    let scratch = Scratch::new("linked");
    let home = scratch.0.join("home");
    let keys = scratch.0.join("keys");
    std::fs::create_dir_all(&home).expect("home folder");
    std::fs::create_dir_all(&keys).expect("keys folder");
    link_folder(&keys, &home.join(".ssh")).expect("folder link");
    let env = Environment::new(
        std::env::consts::OS,
        home.clone(),
        HashMap::new(),
        Vec::new(),
        scratch.0.join("work"),
    );
    let home_key = env.raw_key(&canonical(&home));
    let through_link = format!("{home_key}/.ssh/id_ed25519");
    assert_eq!(
        found(&env, &through_link, Change::Write),
        CREDENTIALS,
        "{through_link}"
    );
    let pattern = paths::pattern(&env, &canonical(&home), ".ss*/id_ed25519");
    assert_eq!(
        classify_pattern(&env, &pattern, Change::Write, false),
        CREDENTIALS,
        "{pattern}"
    );
    let resolved = format!("{}/id_ed25519", env.raw_key(&canonical(&keys)));
    assert_eq!(found(&env, &resolved, Change::Write), CREDENTIALS);
}
