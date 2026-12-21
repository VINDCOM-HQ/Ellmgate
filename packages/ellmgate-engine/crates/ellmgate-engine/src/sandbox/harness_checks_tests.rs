use super::super::AdapterRequest;
use super::super::policy::SandboxSpec;

const ROOT: &str = "/home/u/.local/share/ellmgate";
const CHECKS: &str = "/home/u/.local/share/ellmgate/harness-checks";

fn spec(mode: &str) -> SandboxSpec {
    SandboxSpec {
        mode: mode.to_string(),
        allow_network: false,
        allow_hosts: Vec::new(),
        allow_paths: Vec::new(),
    }
}

fn request<'a>(spec: &'a SandboxSpec, private_root: &'a str) -> AdapterRequest<'a> {
    AdapterRequest {
        private_root,
        spec,
        workspace: "/ws",
        state_dir: "/state",
        home: "/home/u",
        cwd: "/ws",
        shell: "/bin/sh",
        command: "true",
        proxy: None,
    }
}

fn position(args: &[String], window: &[&str]) -> Option<usize> {
    args.windows(window.len())
        .position(|found| found.iter().zip(window).all(|(left, right)| left == right))
}

#[test]
fn bubblewrap_mounts_the_check_folder_read_only_over_the_hidden_private_root() {
    for mode in ["strict", "workspace", "open"] {
        let spec = spec(mode);
        let (_, args) = super::super::linux::unconfined_bwrap(&request(&spec, ROOT))
            .unwrap_or_else(|error| panic!("{error}"));
        let hidden = position(&args, &["--tmpfs", ROOT]).unwrap_or(usize::MAX);
        let mounted = position(&args, &["--ro-bind-try", CHECKS, CHECKS]).unwrap_or(0);
        assert!(hidden < mounted, "{mode}: {args:?}");
        assert!(
            position(&args, &["--bind", CHECKS, CHECKS]).is_none(),
            "{mode}"
        );
    }
}

#[test]
fn firejail_marks_the_check_folder_read_only() {
    for mode in ["strict", "workspace"] {
        let spec = spec(mode);
        let (_, args) = super::super::linux::unconfined_firejail(&request(&spec, ROOT))
            .unwrap_or_else(|error| panic!("{error}"));
        let flag = format!("--read-only={CHECKS}");
        assert!(args.contains(&flag), "{mode}: {args:?}");
        assert!(
            !args
                .iter()
                .any(|arg| arg == &format!("--whitelist={CHECKS}"))
        );
    }
}

#[test]
fn landlock_reads_the_check_folder_and_never_writes_it() {
    let root = "/nonexistent/ellmgate-landlock-root";
    let spec = spec("workspace");
    let plan = super::super::landlock::plan_for(&request(&spec, root), true)
        .unwrap_or_else(|error| panic!("{error}"));
    assert!(plan.read.is_empty(), "a missing folder is not granted");
    assert!(
        plan.write
            .iter()
            .all(|path| !path.ends_with("/harness-checks"))
    );
    assert_eq!(
        super::landlock_read(root, &|_| true),
        vec![format!("{root}/harness-checks")]
    );
    assert!(super::landlock_read(root, &|_| false).is_empty());
}

#[test]
fn the_macos_profile_lets_commands_read_the_check_folder_but_not_write_it() {
    let profile = super::super::managed_view::hide_private_root_in_profile(
        String::from("(version 1)\n(deny file-write*)"),
        "/Users/u/Library/Application Support/Ellmgate",
    );
    let checks = "/Users/u/Library/Application Support/Ellmgate/harness-checks";
    let read = format!("(allow file-read* (subpath \"{checks}\"))");
    let write = format!("(deny file-write* (subpath \"{checks}\"))");
    assert!(profile.contains(&read), "{profile}");
    assert!(profile.contains(&write), "{profile}");
    assert!(profile.find(&write) > profile.find(&read));
}

#[test]
fn every_sandbox_lists_the_check_folder_as_a_protected_location() {
    let checks = crate::config::harness_checks_dir()
        .to_string_lossy()
        .into_owned();
    {
        let os = std::env::consts::OS;
        let listed = crate::protected_locations::sandbox_paths(os, &crate::config::home());
        assert!(
            listed.iter().any(|path| path
                .replace('\\', "/")
                .eq_ignore_ascii_case(&checks.replace('\\', "/"))),
            "{os}: {listed:?}"
        );
    }
}
