use super::super::linux::tests_support::{bwrap_args, firejail_args};
use super::super::policy::SandboxSpec;
use super::*;

const HOME: &str = "/home/u";
const MANAGED: &str = "/home/u/.config/ellmgate/managed";

fn spec(mode: &str) -> SandboxSpec {
    SandboxSpec {
        mode: mode.to_string(),
        allow_network: true,
        allow_hosts: Vec::new(),
        allow_paths: Vec::new(),
    }
}

fn view() -> ManagedView {
    ManagedView::for_provisioned(std::path::Path::new(MANAGED)).expect("view")
}

fn under(path: &str, root: &str) -> bool {
    path == root
        || path
            .strip_prefix(root)
            .is_some_and(|rest| rest.starts_with('/'))
}

fn bwrap_visible(args: &[String], path: &str) -> bool {
    let end = args
        .iter()
        .position(|arg| arg == "--")
        .unwrap_or(args.len());
    let mut visible = false;
    let mut deepest = 0usize;
    let mut index = 0;
    while index < end {
        let (target, shows) = match args[index].as_str() {
            "--bind" | "--ro-bind" | "--bind-try" | "--ro-bind-try" => {
                index += 3;
                (args[index - 1].as_str(), true)
            }
            "--tmpfs" => {
                index += 2;
                (args[index - 1].as_str(), false)
            }
            "--proc" | "--dev" | "--setenv" | "--chdir" => {
                index += if args[index] == "--setenv" { 3 } else { 2 };
                continue;
            }
            _ => {
                index += 1;
                continue;
            }
        };
        if under(path, target) && target.len() >= deepest {
            deepest = target.len();
            visible = shows;
        }
    }
    visible
}

fn seatbelt_allows(profile: &str, operation: &str, path: &str) -> bool {
    let mut allowed = false;
    for line in profile.lines() {
        let line = line.trim();
        let (verdict, rest) = if let Some(rest) = line.strip_prefix("(allow ") {
            (true, rest)
        } else if let Some(rest) = line.strip_prefix("(deny ") {
            (false, rest)
        } else {
            continue;
        };
        let Some(rest) = rest.strip_prefix(operation) else {
            continue;
        };
        if rest == ")" {
            allowed = verdict;
        } else if let Some(subpath) = rest
            .strip_prefix(" (subpath \"")
            .and_then(|tail| tail.strip_suffix("\"))"))
            && under(path, subpath)
        {
            allowed = verdict;
        }
    }
    allowed
}

const SECRETS: [&str; 4] = [
    "/home/u/.config/ellmgate/managed/ellmgate.json",
    "/home/u/.config/ellmgate/managed/ellmgate.json.sig",
    "/home/u/.config/ellmgate/managed/.config-meta",
    "/home/u/.config/ellmgate/managed/security-config.json",
];
const SKILL: &str = "/home/u/.config/ellmgate/managed/skills/release-notes/SKILL.md";

#[test]
fn bwrap_hides_the_provisioned_config_and_plugin_secrets_but_shows_the_skills() {
    for mode in ["workspace", "strict"] {
        let args = hide_in_linux("/usr/bin/bwrap", bwrap_args(&spec(mode)), &view(), HOME);
        for secret in SECRETS {
            assert!(!bwrap_visible(&args, secret), "{mode}: {secret}");
        }
        assert!(bwrap_visible(&args, SKILL), "{mode}: skills");
        assert!(bwrap_visible(&args, "/ws/src/main.rs"), "{mode}: workspace");
        let skills = format!("{MANAGED}/skills");
        assert!(
            args.windows(3)
                .any(|w| w == ["--ro-bind-try", skills.as_str(), skills.as_str()]),
            "{mode}: skills are read-only"
        );
        assert!(
            !args
                .windows(2)
                .any(|w| (w[0] == "--bind" || w[0] == "--bind-try") && under(&w[1], MANAGED)),
            "{mode}: nothing in the provisioned folder is writable"
        );
    }
}

#[test]
fn firejail_exposes_only_the_skills_read_only() {
    let args = hide_in_linux(
        "/usr/bin/firejail",
        firejail_args(&spec("strict")),
        &view(),
        HOME,
    );
    let skills = format!("{MANAGED}/skills");
    assert!(args.contains(&format!("--whitelist={skills}")));
    assert!(args.contains(&format!("--read-only={skills}")));
    assert!(!args.contains(&format!("--whitelist={MANAGED}")));
    let separator = args.iter().position(|arg| arg == "--").expect("separator");
    assert!(
        args.iter()
            .position(|arg| arg == &format!("--read-only={skills}"))
            .expect("read-only")
            < separator
    );

    let outside = ManagedView::for_provisioned(std::path::Path::new("/var/lib/ellmgate/managed"))
        .expect("view");
    let args = hide_in_linux(
        "/usr/bin/firejail",
        firejail_args(&spec("strict")),
        &outside,
        HOME,
    );
    assert!(args.contains(&String::from("--blacklist=/var/lib/ellmgate/managed")));
}

#[test]
fn the_macos_profile_hides_the_provisioned_config_and_plugin_secrets_but_shows_the_skills() {
    for mode in ["workspace", "strict"] {
        let (_binary, args) = super::super::macos::build_argv(
            &spec(mode),
            "/Users/u/ws",
            "/Users/u/Library/Application Support/ellmgate/sandbox",
            "/Users/u",
            "/bin/zsh",
            "true",
            None,
        )
        .expect("profile");
        let macos_view = ManagedView::for_provisioned(std::path::Path::new(
            "/Users/u/Library/Application Support/ellmgate/managed",
        ))
        .expect("view");
        let profile = hide_in_profile(args[1].clone(), &macos_view);
        for secret in [
            "ellmgate.json",
            "ellmgate.json.sig",
            ".config-meta",
            "security-config.json",
        ] {
            let path = format!("/Users/u/Library/Application Support/ellmgate/managed/{secret}");
            assert!(
                !seatbelt_allows(&profile, "file-read*", &path),
                "{mode}: read {secret}"
            );
            assert!(
                !seatbelt_allows(&profile, "file-write*", &path),
                "{mode}: write {secret}"
            );
        }
        let skill = "/Users/u/Library/Application Support/ellmgate/managed/skills/x/SKILL.md";
        assert!(
            seatbelt_allows(&profile, "file-read*", skill),
            "{mode}: skills"
        );
        assert!(
            !seatbelt_allows(&profile, "file-write*", skill),
            "{mode}: skills read-only"
        );
        assert!(
            seatbelt_allows(&profile, "file-read*", "/Users/u/ws/a.txt"),
            "{mode}: workspace"
        );
    }
}

#[test]
fn an_unsafe_provisioned_path_refuses_the_view() {
    for path in [
        "relative/managed",
        "/home/u/\"quoted\"",
        "/home/u/new\nline",
    ] {
        assert!(
            ManagedView::for_provisioned(std::path::Path::new(path)).is_err(),
            "{path:?}"
        );
    }
}

#[test]
fn each_workspace_gets_its_own_scratch_folder_beside_the_provisioned_folder() {
    let base = crate::test_workspace_guard::isolated_dir("sandbox-scratch");
    let provisioned = base.join("managed");
    let scratch = super::super::sandbox_scratch_dir(&provisioned, "/work/one").expect("scratch");
    assert_eq!(
        scratch.parent(),
        Some(base.join("managed-sandbox").as_path())
    );
    assert!(scratch.is_dir());
    assert!(!scratch.starts_with(&provisioned));
    let again = super::super::sandbox_scratch_dir(&provisioned, "/work/one/").expect("again");
    assert_eq!(again, scratch);
    let other = super::super::sandbox_scratch_dir(&provisioned, "/work/two").expect("other");
    assert_ne!(other, scratch);
    assert_eq!(other.parent(), scratch.parent());
    let _ = std::fs::remove_dir_all(&base);
}

fn seatbelt_denies_literal_write(profile: &str, path: &str) -> bool {
    profile
        .lines()
        .any(|line| line.trim() == format!("(deny file-write* (literal \"{path}\"))"))
}

#[test]
fn the_macos_profile_stops_every_ancestor_of_the_provisioned_folder_being_renamed() {
    let macos_view = ManagedView::for_provisioned(std::path::Path::new(
        "/Users/u/Library/Application Support/ellmgate/managed",
    ))
    .expect("view");
    let profile = hide_in_profile(String::from("(version 1)"), &macos_view);
    for ancestor in [
        "/Users/u/Library/Application Support/ellmgate",
        "/Users/u/Library/Application Support",
        "/Users/u/Library",
        "/Users/u",
        "/Users",
        "/",
    ] {
        assert!(
            seatbelt_denies_literal_write(&profile, ancestor),
            "{ancestor}"
        );
    }
    assert!(!seatbelt_denies_literal_write(
        &profile,
        "/Users/u/Library/Application Support/ellmgate/managed/skills"
    ));
}

#[test]
fn a_writable_root_that_covers_the_provisioned_folder_is_refused_for_bwrap_and_firejail() {
    for covering in [
        MANAGED,
        "/home/u/.config/ellmgate",
        "/home/u/.config",
        HOME,
        "/home",
        "/",
        "/home/u/.config/ellmgate/managed/",
    ] {
        assert!(
            refuse_covering_roots(&view(), &[String::from("/ws"), covering.to_string()]).is_err(),
            "{covering}"
        );
    }
    for separate in [
        "/ws",
        "/home/u/projects/app",
        "/home/u/.config/ellmgate/managed-sandbox",
        "/home/u/.config/ellmgate/managed/skills",
        "/home/u/.configx",
    ] {
        assert!(
            refuse_covering_roots(&view(), &[separate.to_string()]).is_ok(),
            "{separate}"
        );
    }
}
