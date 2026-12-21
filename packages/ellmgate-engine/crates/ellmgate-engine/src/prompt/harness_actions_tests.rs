use reqwest::header::HeaderMap;

use super::*;
use crate::bot_seam::{BotWorkerHooks, CliDispatch, CommunityBotHooks};
use crate::turn_gate::{ModelRef, Refusal};

const BOT_REFUSAL: &str = "This bot host does not run shell commands";

pub(crate) struct RefusingBot;

impl BotWorkerHooks for RefusingBot {
    fn cli_dispatch<'a>(&'a self, args: &'a [String]) -> CliDispatch<'a> {
        CommunityBotHooks.cli_dispatch(args)
    }

    fn harden(&self, args: &[String]) -> anyhow::Result<bool> {
        CommunityBotHooks.harden(args)
    }

    fn layout_home(&self, args: &[String]) -> Option<std::path::PathBuf> {
        CommunityBotHooks.layout_home(args)
    }

    fn active(&self) -> bool {
        true
    }

    fn gateway_auth_headers(&self, method: &str, url: &str, access_token: &str) -> HeaderMap {
        CommunityBotHooks.gateway_auth_headers(method, url, access_token)
    }

    fn managed_config(&self) -> Option<Value> {
        None
    }

    fn gateway_url(&self) -> Option<String> {
        None
    }

    fn guarded(
        &self,
        name: &str,
        args: &Value,
        directory: &str,
        run: &dyn Fn() -> anyhow::Result<tools::ToolResult>,
    ) -> anyhow::Result<tools::ToolResult> {
        CommunityBotHooks.guarded(name, args, directory, run)
    }

    fn narrow_tools(
        &self,
        definitions: Vec<Value>,
        server_of: &dyn Fn(&str) -> Option<String>,
    ) -> Vec<Value> {
        CommunityBotHooks.narrow_tools(definitions, server_of)
    }

    fn refuse_tool(
        &self,
        name: &str,
        _args: &Value,
        _mcp_server: Option<&str>,
        _directory: &str,
    ) -> Option<&'static str> {
        matches!(name, "bash" | "apply_patch").then_some(BOT_REFUSAL)
    }

    fn model_refusal(&self, requested: &[ModelRef]) -> Option<Refusal> {
        CommunityBotHooks.model_refusal(requested)
    }
}

fn bash_screen<'a>(input: &'a Value) -> ToolScreen<'a> {
    ToolScreen {
        directory: "/harness-actions",
        session_id: "ses_harness_actions",
        name: "bash",
        input,
        mcp_server: None,
        gateway_tool: false,
    }
}

#[tokio::test(flavor = "current_thread")]
async fn a_bot_host_refusal_stops_a_check_script_before_it_runs() {
    let input = json!({ "command": "sh lint.sh" });
    let refused = screen_tool_with(&RefusingBot, &bash_screen(&input)).await;
    assert_eq!(
        refused.map(|error| error.to_string()),
        Some(String::from(BOT_REFUSAL))
    );
    assert!(
        screen_tool_with(&CommunityBotHooks, &bash_screen(&input))
            .await
            .is_none()
    );
}

#[tokio::test(flavor = "current_thread")]
async fn an_elevated_engine_under_refuse_refuses_the_screened_call() {
    let _assumed = crate::elevated_execution::test_state::Assumed::assessment(
        crate::elevated_execution::Assessment {
            privilege: ellmgate_local_storage::privilege::Privilege {
                elevated: true,
                kinds: vec![ellmgate_local_storage::privilege::PrivilegeKind::Administrators],
            },
            effective: ellmgate_engine_config::ElevatedMode::Refuse,
            source: crate::elevated_execution::Source::Default,
        },
    );
    let input = json!({ "command": "sh lint.sh" });
    assert!(screen_tool(&bash_screen(&input)).await.is_some());
}

#[tokio::test(flavor = "current_thread")]
async fn inside_a_trigger_action_a_background_task_is_refused_and_audited() {
    let background = json!({ "subagent_type": "general", "prompt": "x", "description": "x", "background": true });
    let in_turn = json!({ "subagent_type": "general", "prompt": "x", "description": "x" });
    let screen = |input| ToolScreen {
        directory: "/harness-actions",
        session_id: "ses_harness_background",
        name: "task",
        input,
        mcp_server: None,
        gateway_tool: false,
    };
    assert!(screen_tool(&screen(&background)).await.is_none());
    let mut events = crate::event_hub::subscribe();
    let (refused, allowed) =
        crate::harness_triggers::label::within_sub_agent("reviewer", "before_finish", async {
            (
                screen_tool(&screen(&background)).await,
                screen_tool(&screen(&in_turn)).await,
            )
        })
        .await;
    assert_eq!(
        refused.map(|error| error.to_string()),
        Some(String::from(
            crate::harness_triggers::label::BACKGROUND_REFUSED
        ))
    );
    assert!(allowed.is_none());
    let mut audited = false;
    while let Ok(notice) = events.try_recv() {
        let properties = &notice.payload["properties"];
        audited |=
            properties["sessionId"] == "ses_harness_background" && properties["toolName"] == "task";
    }
    assert!(audited);
}
