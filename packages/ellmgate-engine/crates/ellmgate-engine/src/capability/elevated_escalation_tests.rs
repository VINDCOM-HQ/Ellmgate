use super::Capability;
use super::Dialect;
use super::classes::{ExecClass, ProgramUse};
use super::controls::{
    Controls, Refusal, SessionState, Verdict, from_value, with_escalation_denied,
};
use super::test_support::{analysed, analysed_with_scripts};

struct CleanTree;

impl SessionState for CleanTree {
    fn runner_allowed(&self) -> bool {
        true
    }
}

fn verdict(controls: &Controls, command: &str) -> Verdict {
    controls.shell(&analysed(Dialect::Posix, command), &CleanTree)
}

#[test]
fn a_refused_elevation_denies_every_escalation_route_even_without_controls() {
    let controls = with_escalation_denied(Controls::default(), true);
    for command in [
        "sudo ls",
        "doas ls",
        "pkexec ls",
        "su -c ls",
        "chroot / ls",
        "nsenter -t 1 ls",
        "unshare -r ls",
        "capsh --print",
        "setcap cap_net_raw+ep ./x",
    ] {
        assert_eq!(
            verdict(&controls, command),
            Verdict::Deny(Refusal::Capability(Capability::PrivilegeEscalation)),
            "{command}"
        );
    }
}

struct DirtyTree;

impl SessionState for DirtyTree {
    fn runner_allowed(&self) -> bool {
        false
    }
}

#[test]
fn the_escalation_floor_does_not_apply_the_closure_rule() {
    let controls = with_escalation_denied(Controls::default(), true);
    for command in [
        "python -c 'import os'",
        "node -e 'console.log(1)'",
        "frobnicate --now",
        "$TOOL x",
        "eval \"$CMD\"",
        "npm install left-pad",
        "make test",
    ] {
        assert_eq!(
            controls.shell(&analysed(Dialect::Posix, command), &DirtyTree),
            Verdict::Allow,
            "{command}"
        );
    }
}

#[test]
fn the_escalation_floor_leaves_scripts_and_relocated_programs_to_the_controls() {
    let controls = with_escalation_denied(Controls::default(), true);
    let script = analysed_with_scripts(
        Dialect::Posix,
        "./build.sh",
        &[(
            "build.sh", "ls
",
        )],
    );
    assert_eq!(controls.shell(&script, &DirtyTree), Verdict::Allow);
    let mut relocated = analysed(Dialect::Posix, "cargo --version");
    relocated.class(ExecClass::Relocated);
    relocated.unchecked.push(ProgramUse {
        name: String::from("cargo"),
        path: Some(String::from("/home/dev/.cargo/bin/cargo")),
        class: ExecClass::Relocated,
    });
    let admin = with_escalation_denied(
        from_value(Some(&serde_json::json!([
            { "id": "block_network", "version": 1 }
        ]))),
        true,
    );
    assert_eq!(
        admin.shell(&relocated, &DirtyTree),
        Verdict::Ask(Refusal::Unanalysed)
    );
    assert_eq!(controls.shell(&relocated, &DirtyTree), Verdict::Allow);
}

#[test]
fn the_escalation_floor_still_finds_escalation_inside_nested_shells() {
    let controls = with_escalation_denied(Controls::default(), true);
    for command in ["bash -c 'sudo ls'", "env sudo ls", "timeout 5 sudo ls"] {
        assert_eq!(
            verdict(&controls, command),
            Verdict::Deny(Refusal::Capability(Capability::PrivilegeEscalation)),
            "{command}"
        );
    }
}

#[test]
fn an_admin_control_keeps_its_closure_rule_next_to_the_escalation_floor() {
    let admin = from_value(Some(&serde_json::json!([
        { "id": "block_network", "version": 1 }
    ])));
    let controls = with_escalation_denied(admin, true);
    assert!(matches!(
        controls.shell(
            &analysed(Dialect::Posix, "python -c 'import os'"),
            &DirtyTree
        ),
        Verdict::Deny(_)
    ));
    assert_eq!(
        verdict(&controls, "sudo ls"),
        Verdict::Deny(Refusal::Capability(Capability::PrivilegeEscalation))
    );
}

#[test]
fn the_escalation_floor_leaves_known_harmless_commands_alone() {
    let controls = with_escalation_denied(Controls::default(), true);
    for command in ["ls -la", "git status", "cat README.md"] {
        assert_eq!(verdict(&controls, command), Verdict::Allow, "{command}");
    }
}

#[test]
fn without_a_refusal_escalation_is_left_to_the_controls_and_rules() {
    let controls = with_escalation_denied(Controls::default(), false);
    assert!(controls.is_empty());
    assert_eq!(verdict(&controls, "sudo ls"), Verdict::Allow);
}

#[test]
fn powershell_and_windows_escalation_routes_are_denied() {
    let controls = with_escalation_denied(Controls::default(), true);
    for (dialect, command) in [
        (Dialect::PowerShell, "Start-Process notepad -Verb RunAs"),
        (Dialect::Cmd, "runas /user:Administrator cmd"),
        (Dialect::Posix, "gsudo ls"),
    ] {
        assert!(
            matches!(
                controls.shell(&analysed(dialect, command), &CleanTree),
                Verdict::Deny(_)
            ),
            "{command}"
        );
    }
}
