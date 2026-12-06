use super::*;
use crate::shell_cwd_probe::test_support::{SandboxFree, bash_shell};

fn request<'a>(shell: &'a str, command: &'a str, cwd: &'a str) -> ShellRun<'a> {
    ShellRun {
        shell,
        command,
        profile: ShellProfile::Plain,
        positional: &[],
        extra_env: &[],
        base_env: None,
        workspace: cwd,
        cwd,
        web_policy_directory: None,
        timeout: Some(Duration::from_secs(30)),
        cancel: None,
    }
}

#[test]
fn network_layer_denials_are_explained_to_the_model_but_observations_are_not() {
    let note = network_egress_note(&[
        EgressEvent::blocked("facebook.com"),
        EgressEvent::would_block("reddit.com"),
    ]);
    assert!(note.contains(
        "This organisation's web access policy does not permit facebook.com. Do not try to reach it another way."
    ));
    assert!(!note.contains("reddit.com"));
    assert!(network_egress_note(&[EgressEvent::would_block("reddit.com")]).is_empty());
    assert!(network_egress_note(&[]).is_empty());
}

#[test]
fn observe_mode_proxy_events_already_reported_by_the_command_gate_are_not_sent_twice() {
    let gate = [EgressEvent::would_block("Reddit.com.")];
    let proxy = vec![
        EgressEvent::would_block("reddit.com"),
        EgressEvent::would_block("news.ycombinator.com"),
        EgressEvent::blocked("reddit.com"),
    ];
    assert_eq!(
        not_yet_reported(proxy, &gate),
        vec![
            EgressEvent::would_block("news.ycombinator.com"),
            EgressEvent::blocked("reddit.com"),
        ]
    );
    assert_eq!(
        not_yet_reported(vec![EgressEvent::would_block("a.test")], &[]),
        vec![EgressEvent::would_block("a.test")]
    );
}

#[test]
fn the_child_never_reads_the_parent_stdin() {
    let _guard = SandboxFree::new();
    let shell = bash_shell();
    let cwd = std::env::temp_dir().to_string_lossy().into_owned();
    let outcome = run(&request(&shell, "read -r line; printf '[%s]' \"$?\"", &cwd)).unwrap();
    assert_eq!(outcome.stdout, "[1]");
}

#[test]
fn extra_env_and_positional_arguments_reach_the_command_without_being_parsed() {
    let _guard = SandboxFree::new();
    let shell = bash_shell();
    let cwd = std::env::temp_dir().to_string_lossy().into_owned();
    let positional = vec![String::from("a; echo injected"), String::from("$(id)")];
    let extra = vec![(String::from("ARGUMENTS"), String::from("x `id` y"))];
    let mut req = request(&shell, "printf '%s|' \"$1\" \"$2\" \"$ARGUMENTS\"", &cwd);
    req.positional = &positional;
    req.extra_env = &extra;
    let outcome = run(&req).unwrap();
    assert_eq!(outcome.stdout, "a; echo injected|$(id)|x `id` y|");
}

#[test]
fn a_cleared_base_environment_keeps_only_what_was_given_plus_the_command_transport() {
    let _guard = SandboxFree::new();
    let shell = bash_shell();
    let cwd = std::env::temp_dir().to_string_lossy().into_owned();
    let mut base: Vec<(String, String)> = std::env::vars()
        .filter(|(key, _)| ["PATH", "SystemRoot", "HOME", "TEMP", "TMP"].contains(&key.as_str()))
        .collect();
    base.push((String::from("ONLY_THIS"), String::from("kept")));
    let mut req = request(
        &shell,
        "printf '%s|%s' \"$ONLY_THIS\" \"${ELLMGATE_SECRET_PROBE-unset}\"",
        &cwd,
    );
    req.base_env = Some(&base);
    let outcome = run(&req).unwrap();
    assert_eq!(outcome.stdout, "kept|unset");
}

#[test]
fn a_timed_out_command_is_killed_and_reports_no_directory() {
    let _guard = SandboxFree::new();
    let shell = bash_shell();
    let cwd = std::env::temp_dir().to_string_lossy().into_owned();
    let mut req = request(&shell, "sleep 5", &cwd);
    req.timeout = Some(Duration::from_millis(200));
    let outcome = run(&req).unwrap();
    assert!(outcome.timed_out);
    assert_eq!(outcome.exit_code, None);
    assert_eq!(outcome.probed_cwd, None);
}

#[test]
fn a_cancelled_command_is_killed() {
    let _guard = SandboxFree::new();
    let shell = bash_shell();
    let cwd = std::env::temp_dir().to_string_lossy().into_owned();
    let token = tokio_util::sync::CancellationToken::new();
    token.cancel();
    let mut req = request(&shell, "sleep 5", &cwd);
    req.cancel = Some(&token);
    let outcome = run(&req).unwrap();
    assert!(outcome.cancelled);
}

#[test]
fn the_project_root_prefers_the_worktree_and_never_a_filesystem_root() {
    assert_eq!(project_root("/repo", "/repo/sub"), "/repo");
    assert_eq!(project_root("", "/repo/sub"), "/repo/sub");
    assert_eq!(project_root("/", "/repo/sub"), "/repo/sub");
}

#[test]
fn a_sandbox_network_proxy_in_front_keeps_its_own_proxy_variables() {
    assert!(netproxy_in_front(&[(
        String::from("HTTP_PROXY"),
        String::from("http://127.0.0.1:40123")
    )]));
    assert!(!netproxy_in_front(&[(
        String::from("PATH"),
        String::from("/bin")
    )]));
    assert!(managed_network_env(&[]).is_empty());
}
