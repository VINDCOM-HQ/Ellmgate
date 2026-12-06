use serde_json::json;

use super::*;
use crate::tools::ToolResult;

fn args(values: &[&str]) -> Vec<String> {
    values.iter().map(|value| (*value).to_string()).collect()
}

const BOT_COMMANDS: &[&[&str]] = &[
    &["bot-supervisor"],
    &["bot", "doctor"],
    &["bot", "rewrap-kek"],
    &["serve", "--bot-worker"],
    &["enrollment", "--bot-replica"],
];

#[test]
fn community_hooks_refuse_every_bot_command_before_the_runtime_starts() {
    for command in BOT_COMMANDS {
        let refused = CommunityBotHooks.harden(&args(command));
        let Err(error) = refused else {
            panic!("{command:?} was not refused");
        };
        assert_eq!(error.to_string(), ENTERPRISE_REQUIRED, "{command:?}");
    }
}

#[test]
fn community_hooks_never_move_the_user_layout_even_for_a_worker_partition() {
    let worker = args(&[
        "serve",
        "--bot-worker",
        "--partition",
        "/var/lib/ellmgate/users/abc",
    ]);
    assert_eq!(CommunityBotHooks.layout_home(&worker), None);
    assert_eq!(CommunityBotHooks.layout_home(&args(&["serve"])), None);
}

#[tokio::test]
async fn community_hooks_exit_non_zero_for_bot_commands() {
    for command in BOT_COMMANDS {
        let owned = args(command);
        assert_eq!(
            CommunityBotHooks.cli_dispatch(&owned).await,
            Some(1),
            "{command:?}"
        );
    }
}

#[tokio::test]
async fn community_hooks_leave_ordinary_commands_alone() {
    for command in [
        &["serve"][..],
        &["--version"],
        &["debug", "config"],
        &["enrollment", "status"],
    ] {
        let owned = args(command);
        assert!(matches!(CommunityBotHooks.harden(&owned), Ok(false)));
        assert_eq!(CommunityBotHooks.cli_dispatch(&owned).await, None);
    }
}

#[test]
fn community_hooks_are_inert_outside_a_bot_host() {
    let hooks = CommunityBotHooks;
    assert!(!hooks.active());
    assert!(
        hooks
            .gateway_auth_headers("POST", "https://gw.example.com/api/v1/chat", "token")
            .is_empty()
    );
    assert_eq!(hooks.managed_config(), None);
    assert_eq!(hooks.gateway_url(), None);
    assert_eq!(
        hooks.refuse_tool("bash", &json!({}), None, "/workspace"),
        None
    );
    assert!(hooks.model_refusal(&[]).is_none());
    let definitions = vec![json!({ "name": "read" }), json!({ "name": "bash" })];
    assert_eq!(
        hooks.narrow_tools(definitions.clone(), &|_| None),
        definitions
    );
}

#[test]
fn community_hooks_run_tools_unguarded() {
    let ran = std::sync::atomic::AtomicUsize::new(0);
    let result = CommunityBotHooks.guarded("write", &json!({}), "/workspace", &|| {
        ran.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        Ok(ToolResult {
            title: String::new(),
            output: String::new(),
            metadata: None,
        })
    });
    assert!(result.is_ok());
    assert_eq!(ran.load(std::sync::atomic::Ordering::SeqCst), 1);
}

#[test]
fn the_default_hooks_are_the_community_hooks() {
    assert!(!hooks().active());
    assert!(hooks().harden(&args(&["bot-supervisor"])).is_err());
}
