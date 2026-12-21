use std::path::{Path, PathBuf};

use super::linux::tests_support::{bwrap_args, firejail_args};
use super::policy::SandboxSpec;

fn spec(paths: &[&str]) -> SandboxSpec {
    SandboxSpec {
        mode: String::from("workspace"),
        allow_network: false,
        allow_hosts: Vec::new(),
        allow_paths: paths.iter().map(|path| (*path).to_string()).collect(),
    }
}

#[test]
fn bubblewrap_starts_when_the_workspace_is_home() {
    let open = bwrap_args(&spec(&["/home/u"]));
    assert!(!open.is_empty());
    assert!(
        !open
            .iter()
            .any(|arg| arg == "/home/u/.ssh" || arg == "/home/u/.netrc"),
        "no host placeholders: {open:?}"
    );
}

#[test]
fn firejail_starts_when_the_workspace_is_home() {
    assert!(!firejail_args(&spec(&["/home/u"])).is_empty());
}

fn entry(path: &str, file: bool, system: bool) -> crate::protected_locations::SandboxEntry {
    crate::protected_locations::SandboxEntry {
        path: path.to_string(),
        file,
        system,
    }
}

fn disk(present: &'static [&'static str]) -> impl Fn(&str) -> super::protected_profiles::Exists {
    move |path: &str| {
        if present.contains(&path) {
            super::protected_profiles::Exists::Dir
        } else {
            super::protected_profiles::Exists::Missing
        }
    }
}

#[test]
fn every_profile_protects_existing_entries_without_host_artefacts() {
    let entries = [
        entry("/home/u/.docker/config.json", true, false),
        entry("/home/u/.ssh", false, false),
        entry("/usr", false, true),
    ];
    let home = [String::from("/home/u")];
    let present = disk(&["/home/u/.ssh"]);
    assert_eq!(
        super::protected_profiles::bwrap(&entries, &home, &present),
        Ok(vec![vec![
            String::from("--ro-bind"),
            String::from("/home/u/.ssh"),
            String::from("/home/u/.ssh")
        ]])
    );
    assert_eq!(
        super::protected_profiles::firejail(&entries, &home, &present),
        Ok(vec![String::from("--read-only=/home/u/.ssh")])
    );
    assert!(super::protected_profiles::seatbelt(&entries, &|_| true).is_ok());
}

#[test]
fn the_seatbelt_profile_denies_renaming_parents_and_creating_missing_entries() {
    let entries = [
        entry("/Users/u/.docker/config.json", true, false),
        entry("/Users/u/.config/gcloud", false, false),
        entry("/usr", false, true),
    ];
    let lines = super::protected_profiles::seatbelt(&entries, &|_| true)
        .unwrap_or_else(|error| panic!("{error}"));
    for wanted in [
        "(deny file-write* (literal \"/Users/u/.docker/config.json\"))",
        "(deny file-write* (literal \"/Users/u/.docker\"))",
        "(deny file-write* (literal \"/Users/u/.config\"))",
        "(deny file-write* (subpath \"/Users/u/.config/gcloud\"))",
        "(deny file-write* (require-all (subpath \"/usr\") (require-not (subpath \"/usr/local\"))))",
    ] {
        assert!(
            lines.iter().any(|line| line == wanted),
            "{wanted}: {lines:?}"
        );
    }
}

#[test]
fn landlock_refuses_a_writable_root_that_covers_a_protected_path() {
    let wide = spec(&["/home/u"]);
    let request = super::AdapterRequest {
        private_root: "/home/u/.local/share/ellmgate",
        spec: &wide,
        workspace: "/ws",
        state_dir: "/home/u/.local/state/ellmgate/sandbox",
        home: "/home/u",
        cwd: "/ws",
        shell: "/bin/sh",
        command: "true",
        proxy: None,
    };
    let refused = super::landlock::plan_for(&request, true)
        .err()
        .unwrap_or_default();
    assert!(refused.contains("protected location"), "{refused}");
    let narrow = spec(&[]);
    let allowed = super::AdapterRequest {
        spec: &narrow,
        ..request
    };
    assert!(super::landlock::plan_for(&allowed, true).is_ok());
}

#[test]
fn the_macos_profile_denies_writes_to_every_protected_path() {
    let wide = spec(&[]);
    let (_, args) =
        super::macos::build_argv(&wide, "/ws", "/state", "/Users/u", "/bin/sh", "true", None)
            .unwrap_or_else(|error| panic!("{error}"));
    let profile = args.join("\n");
    assert!(profile.contains("(require-not (subpath \"/usr/local\"))"));
    for path in [
        "/System",
        "/etc",
        "/private/etc",
        "/Applications",
        "/Users/u/.ssh",
        "/Users/u/.gnupg",
        "/Users/u/Library/Keychains",
    ] {
        assert!(
            profile.contains(&format!("(deny file-write* (subpath \"{path}\"))")),
            "{path}"
        );
    }
    let allow = profile
        .find("(allow file-write* (subpath \"/ws\"))")
        .unwrap_or(usize::MAX);
    let deny = profile
        .find("(deny file-write* (subpath \"/Users/u/.ssh\"))")
        .unwrap_or(0);
    assert!(allow < deny, "the protected denies come after the allows");
}

#[test]
fn the_windows_sandbox_protects_the_built_in_locations() {
    let built_in = vec![
        PathBuf::from(r"C:\Users\u\AppData\Local\Ellmgate\storage"),
        PathBuf::from(r"C:\Users\u\.ssh"),
    ];
    let protected = super::windows_roots::protected_folders(
        &super::windows_roots::Locations {
            provisioned: Path::new(r"C:\Users\u\AppData\Local\Ellmgate\managed"),
            scratch: Path::new(r"C:\Users\u\AppData\Local\Ellmgate\managed-sandbox\ws"),
            machine_managed: None,
            engine_program: None,
            sandbox_helper: None,
            built_in: &built_in,
        },
        &|_| None,
    );
    let helper = super::windows_roots::helper_protected_paths(&protected);
    for path in &built_in {
        let wanted = path.to_string_lossy().to_lowercase();
        assert!(
            helper.iter().any(|entry| entry.to_lowercase() == wanted),
            "{wanted}: {helper:?}"
        );
    }
    let covering = super::windows_roots::refuse_covering_roots(
        &[String::from(r"C:\Users\u\AppData\Local\Ellmgate")],
        &protected,
    );
    assert!(covering.is_err());
}

#[test]
fn the_windows_list_leaves_out_system_folders_and_keeps_credentials() {
    let paths = crate::protected_locations::sandbox_paths_with("windows", r"C:\Users\u", false);
    assert!(paths.iter().any(|path| path.ends_with("/.ssh")));
    assert!(
        !paths
            .iter()
            .any(|path| path.to_lowercase().ends_with("/windows"))
    );
}
