use super::super::policy::SandboxSpec;
use super::*;

fn spec(mode: &str, paths: &[&str]) -> SandboxSpec {
    SandboxSpec {
        mode: mode.to_string(),
        allow_network: true,
        allow_hosts: Vec::new(),
        allow_paths: paths.iter().map(|path| path.to_string()).collect(),
    }
}

fn request<'a>(spec: &'a SandboxSpec, workspace: &'a str) -> AdapterRequest<'a> {
    AdapterRequest {
        spec,
        workspace,
        state_dir: "/home/u/.local/share/ellmgate/managed-sandbox/0123456789abcdef",
        home: "/home/u",
        cwd: workspace,
        shell: "/bin/sh",
        command: "make test",
        private_root: "/home/u/.local/share/ellmgate",
        proxy: None,
    }
}

fn strings(values: &[&str]) -> Vec<String> {
    values.iter().map(|value| value.to_string()).collect()
}

#[test]
fn strict_mode_writes_only_the_workspace_the_scratch_folder_and_allowed_paths() {
    let spec = spec("strict", &["/data/shared"]);
    let plan = plan_for(&request(&spec, "/ws"), true).expect("plan");
    assert_eq!(
        plan.write,
        strings(&[
            "/ws",
            "/home/u/.local/share/ellmgate/managed-sandbox/0123456789abcdef",
            "/data/shared"
        ])
    );
    assert_eq!(plan.net, Net::Denied);
    assert_eq!(
        plan.home,
        "/home/u/.local/share/ellmgate/managed-sandbox/0123456789abcdef/home"
    );
    assert_eq!(
        plan.tmp,
        "/home/u/.local/share/ellmgate/managed-sandbox/0123456789abcdef/tmp"
    );
    assert!(plan.read.is_empty());
    assert_eq!(plan.command, strings(&["/bin/sh", "-c", "make test"]));
}

#[test]
fn no_mode_grants_the_home_folder_or_the_private_root() {
    for mode in ["strict", "workspace", "open"] {
        let spec = spec(mode, &[]);
        let plan = plan_for(&request(&spec, "/ws"), false).expect("plan");
        for granted in plan.write.iter().chain(plan.read.iter()) {
            assert_ne!(granted, "/home/u");
            assert_ne!(granted, "/home/u/.local/share/ellmgate");
            assert!(!granted.ends_with("/state") && !granted.ends_with("/secure"));
        }
        assert_eq!(
            plan.write.iter().any(|path| path == "/tmp"),
            mode != "strict"
        );
    }
    for system in READ_ONLY_SYSTEM {
        assert!(!system.starts_with("/home"), "{system}");
        assert_ne!(system, "/");
        assert_ne!(system, "/tmp");
        assert_ne!(system, "/run");
    }
    assert!(!DEVICES.contains(&"/dev/shm"));
}

#[test]
fn the_arguments_round_trip_and_keep_the_command_after_the_separator() {
    let spec = spec("workspace", &["/data"]);
    let plan = plan_for(&request(&spec, "/ws"), false).expect("plan");
    let args = to_args(&plan);
    assert_eq!(args.first().map(String::as_str), Some(SUBCOMMAND));
    let rest = exec_arguments(&args).expect("subcommand");
    assert_eq!(parse(rest).expect("parsed"), plan);
    let separator = args.iter().position(|arg| arg == "--").expect("separator");
    assert_eq!(&args[separator + 1..], ["/bin/sh", "-c", "make test"]);
}

#[test]
fn a_command_that_looks_like_an_option_stays_the_command() {
    let spec = spec("strict", &[]);
    let mut plan = plan_for(&request(&spec, "/ws"), true).expect("plan");
    plan.command = strings(&["/bin/sh", "-c", "--write / --net allowed"]);
    let args = to_args(&plan);
    let parsed = parse(&args[1..]).expect("parsed");
    assert_eq!(parsed.net, Net::Denied);
    assert!(!parsed.write.contains(&String::from("/")));
    assert_eq!(parsed.command, plan.command);
}

#[test]
fn malformed_sandbox_arguments_are_refused() {
    for bad in [
        strings(&["--net", "denied", "--home", "/h", "--tmp", "/t", "--", "sh"]),
        strings(&[
            "--net", "maybe", "--home", "/h", "--tmp", "/t", "--", "/bin/sh",
        ]),
        strings(&[
            "--net", "denied", "--home", "rel", "--tmp", "/t", "--", "/bin/sh",
        ]),
        strings(&[
            "--net", "denied", "--home", "/h", "--tmp", "/a/../b", "--", "/bin/sh",
        ]),
        strings(&[
            "--net", "denied", "--net", "allowed", "--home", "/h", "--tmp", "/t", "--", "/bin/sh",
        ]),
        strings(&["--home", "/h", "--tmp", "/t", "--", "/bin/sh"]),
        strings(&[
            "--net", "denied", "--home", "/h", "--tmp", "/t", "--bind", "/", "--", "/bin/sh",
        ]),
        strings(&["--net", "denied", "--home", "/h", "--tmp", "/t"]),
    ] {
        assert!(parse(&bad).is_err(), "{bad:?}");
    }
}

#[test]
fn relative_workspaces_and_traversal_in_allowed_paths_are_refused() {
    let relative = spec("strict", &[]);
    assert!(plan_for(&request(&relative, "ws"), true).is_err());
    let traversal = spec("strict", &["/data/../etc"]);
    assert!(plan_for(&request(&traversal, "/ws"), true).is_err());
}

#[test]
fn only_the_subcommand_in_first_place_starts_the_sandbox() {
    assert!(exec_arguments(&strings(&["serve", "sandbox-exec"])).is_none());
    assert!(exec_arguments(&strings(&["sandbox-exec"])).is_some());
}

#[test]
fn the_managed_skills_are_added_read_only_before_the_command() {
    let spec = spec("workspace", &[]);
    let (engine, args) = build(
        String::from("/usr/bin/ellmgate-engine"),
        &request(&spec, "/ws"),
        false,
    )
    .expect("argv");
    let view = super::super::managed_view::ManagedView::for_provisioned(std::path::Path::new(
        "/home/u/.local/share/ellmgate/managed",
    ))
    .expect("view");
    let args = super::super::managed_view::hide_in_linux(&engine, args, &view, "/home/u");
    let parsed = parse(&args[1..]).expect("parsed");
    assert_eq!(
        parsed.read,
        strings(&["/home/u/.local/share/ellmgate/managed/skills"])
    );
    assert!(!args.iter().any(|arg| arg == "--tmpfs"));
    assert_eq!(parsed.command, strings(&["/bin/sh", "-c", "make test"]));
}
