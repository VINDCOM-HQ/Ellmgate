use serde_json::{Value, json};

use super::super::Capability;
use super::super::Dialect;
use super::super::test_support::analysed;
use super::{folds_case, home, refused};

fn rule(position: u64, capability: &str, pattern: &str, action: &str) -> Value {
    json!({
        "permission": format!("capability:{capability}"),
        "pattern": pattern,
        "action": action,
        "managed": true,
        "position": position,
    })
}

fn screen(dialect: Dialect, command: &str, rules: &[Value]) -> Option<Capability> {
    refused(&analysed(dialect, command), rules, "/work", None)
}

fn delete_deny() -> Vec<Value> {
    vec![rule(1, "file_delete", "/repo/secrets/*", "deny")]
}

fn network_deny(pattern: &str) -> Vec<Value> {
    vec![rule(1, "network_outbound", pattern, "deny")]
}

fn slashed(path: &std::path::Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}

fn real(path: &std::path::Path) -> String {
    slashed(&dunce::canonicalize(path).unwrap_or_else(|_| path.to_path_buf()))
}

struct Scratch(std::path::PathBuf);

impl Scratch {
    fn new(label: &str) -> Self {
        let path = std::env::temp_dir().join(format!(
            "ellmgate-target-screen-{label}-{}-{}",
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
fn link_folder(target: &std::path::Path, link: &std::path::Path) -> std::io::Result<()> {
    std::os::windows::fs::symlink_dir(target, link)
}

#[cfg(unix)]
fn link_folder(target: &std::path::Path, link: &std::path::Path) -> std::io::Result<()> {
    std::os::unix::fs::symlink(target, link)
}

#[test]
fn an_unknown_delete_target_fails_closed_under_a_targeted_deny() {
    for command in [
        "rm $f",
        "rm \"$(cat list)\"",
        "rm `cat list`",
        "rm /repo/other/a $f",
        "rm {a,b}",
        "$TOOL /repo/secrets/a",
    ] {
        assert_eq!(
            screen(Dialect::Posix, command, &delete_deny()),
            Some(Capability::FileDelete),
            "{command}"
        );
    }
}

#[test]
fn a_glob_is_refused_when_it_could_reach_the_denied_folder() {
    assert_eq!(
        screen(Dialect::Posix, "rm /repo/sec*/a", &delete_deny()),
        Some(Capability::FileDelete)
    );
    assert_eq!(
        screen(Dialect::Posix, "rm /repo/?ecrets/a", &delete_deny()),
        Some(Capability::FileDelete)
    );
    assert_eq!(
        screen(Dialect::Posix, "rm /repo/other/*.log", &delete_deny()),
        None
    );
}

#[test]
fn a_glob_expanded_on_disk_is_refused_when_a_match_resolves_into_the_denied_folder() {
    let scratch = Scratch::new("glob-link");
    let secrets = scratch.0.join("secrets");
    std::fs::create_dir_all(&secrets).expect("secrets folder");
    let link = scratch.0.join("linked");
    if link_folder(&secrets, &link).is_err() {
        panic!("the test could not create a folder link");
    }
    let rules = vec![rule(
        1,
        "file_delete",
        &format!("{}/secrets/*", real(&scratch.0)),
        "deny",
    )];
    let command = format!("rm {}/lin*/a", slashed(&scratch.0));
    assert_eq!(
        screen(Dialect::Posix, &command, &rules),
        Some(Capability::FileDelete)
    );
}

#[test]
fn a_home_path_is_expanded_before_it_is_compared() {
    let Some(home) = home() else {
        panic!("the test environment has no home folder");
    };
    let rules = vec![rule(
        1,
        "file_delete",
        &format!("{}/secrets/*", home.replace('\\', "/")),
        "deny",
    )];
    assert_eq!(
        screen(Dialect::Posix, "rm ~/secrets/a", &rules),
        Some(Capability::FileDelete)
    );
    assert_eq!(screen(Dialect::Posix, "rm ~/notes/a", &rules), None);
    assert_eq!(
        screen(Dialect::Posix, "rm ~other/secrets/a", &rules),
        Some(Capability::FileDelete)
    );
}

#[test]
fn a_bare_host_is_compared_as_http_and_https() {
    for pattern in ["https://host.example/*", "http://host.example/*"] {
        for command in ["curl host.example/x", "wget host.example/x"] {
            assert_eq!(
                screen(Dialect::Posix, command, &network_deny(pattern)),
                Some(Capability::NetworkOutbound),
                "{pattern} {command}"
            );
        }
        assert_eq!(
            screen(
                Dialect::PowerShell,
                "Invoke-WebRequest host.example/x",
                &network_deny(pattern)
            ),
            Some(Capability::NetworkOutbound),
            "{pattern}"
        );
        assert_eq!(
            screen(
                Dialect::Posix,
                "curl other.example/x",
                &network_deny(pattern)
            ),
            None
        );
    }
    assert_eq!(
        screen(
            Dialect::Posix,
            "curl http://host.example/x",
            &network_deny("https://host.example/*")
        ),
        Some(Capability::NetworkOutbound)
    );
}

#[test]
fn an_unknown_network_target_fails_closed_under_a_targeted_deny() {
    for command in ["curl $URL", "git push origin main", "ssh host.example"] {
        assert_eq!(
            screen(
                Dialect::Posix,
                command,
                &network_deny("https://host.example/*")
            ),
            Some(Capability::NetworkOutbound),
            "{command}"
        );
    }
}

#[test]
fn a_windows_path_is_compared_without_case_where_the_file_system_ignores_it() {
    let rules = vec![rule(1, "file_delete", "c:/repo/secrets/*", "deny")];
    let expected = folds_case().then_some(Capability::FileDelete);
    assert_eq!(
        screen(Dialect::Cmd, "del C:\\Repo\\SECRETS\\a", &rules),
        expected
    );
    assert_eq!(
        screen(Dialect::Cmd, "del c:\\repo\\secrets\\a", &rules),
        Some(Capability::FileDelete)
    );
}

#[test]
fn a_symlink_into_the_denied_folder_is_refused() {
    let scratch = Scratch::new("symlink");
    let secrets = scratch.0.join("secrets");
    std::fs::create_dir_all(&secrets).expect("secrets folder");
    let link = scratch.0.join("shortcut");
    if link_folder(&secrets, &link).is_err() {
        panic!("the test could not create a folder link");
    }
    let rules = vec![rule(
        1,
        "file_delete",
        &format!("{}/secrets/*", real(&scratch.0)),
        "deny",
    )];
    let through_link = format!("rm {}/shortcut/a", slashed(&scratch.0));
    assert_eq!(
        screen(Dialect::Posix, &through_link, &rules),
        Some(Capability::FileDelete)
    );
    let elsewhere = format!("rm {}/other/a", slashed(&scratch.0));
    assert_eq!(screen(Dialect::Posix, &elsewhere, &rules), None);
}

#[test]
fn a_higher_rule_still_decides_over_the_targeted_deny() {
    let rules = vec![
        rule(1, "file_delete", "/repo/secrets/*", "deny"),
        rule(2, "file_delete", "/repo/secrets/scratch/*", "allow"),
    ];
    assert_eq!(
        screen(Dialect::Posix, "rm /repo/secrets/scratch/a", &rules),
        None
    );
    let every_delete_on_top = vec![
        rule(1, "file_delete", "/repo/secrets/*", "deny"),
        rule(2, "file_delete", "*", "allow"),
    ];
    assert_eq!(screen(Dialect::Posix, "rm $f", &every_delete_on_top), None);
    let analysis = analysed(Dialect::Posix, "rm $f");
    assert_eq!(refused(&analysis, &delete_deny(), "/work", Some(5)), None);
}

#[test]
fn commands_with_no_targeted_deny_in_play_are_not_screened() {
    let allow_and_ask = vec![
        rule(1, "file_delete", "/repo/secrets/*", "allow"),
        rule(2, "network_outbound", "https://host.example/*", "ask"),
        rule(3, "file_delete", "*", "deny"),
    ];
    for command in [
        "rm $f",
        "rm /repo/sec*/a",
        "curl host.example/x",
        "curl $URL",
        "git push origin main",
        "$TOOL x",
    ] {
        assert_eq!(
            screen(Dialect::Posix, command, &allow_and_ask),
            None,
            "{command}"
        );
        assert_eq!(screen(Dialect::Posix, command, &[]), None, "{command}");
    }
    assert_eq!(screen(Dialect::Posix, "echo hello", &delete_deny()), None);
}
