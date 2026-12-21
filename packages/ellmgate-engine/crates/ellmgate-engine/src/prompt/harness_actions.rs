use super::*;

pub(crate) const CHECK_TIMEOUT_MS: u64 = 10 * 60 * 1000;
const CHECK_TOOL: &str = "bash";

pub(crate) struct CheckCall<'a> {
    pub(crate) state: &'a AppState,
    pub(crate) directory: &'a str,
    pub(crate) session_id: &'a str,
    pub(crate) agent: &'a str,
    pub(crate) worktree: &'a str,
    pub(crate) cwd: &'a str,
    pub(crate) assistant_id: &'a str,
    pub(crate) offered: &'a super::unoffered_tools::OfferedTools,
}

pub(crate) fn check_input(command: &str, description: &str) -> Value {
    json!({
        "command": command,
        "timeout": CHECK_TIMEOUT_MS,
        "description": description,
    })
}

pub(crate) struct CheckRun {
    pub(crate) result: anyhow::Result<tools::ToolResult>,
    pub(crate) halt: bool,
    pub(crate) screened: bool,
}

pub(crate) async fn run_check_command(call: &CheckCall<'_>, input: &Value) -> CheckRun {
    let started = clock::now_ms();
    let screened = screened(call, input).await;
    let screened_out = screened.is_some();
    let (result, halt) = match screened {
        Some(refused) => (Err(refused), false),
        None => dispatched(call, input).await,
    };
    let latency_ms = crate::tool_execution_audit::elapsed_ms(Some(started), clock::now_ms());
    crate::tool_execution_audit::record(
        call.directory,
        call.session_id,
        CHECK_TOOL,
        &result,
        latency_ms,
    );
    CheckRun {
        result,
        halt,
        screened: screened_out,
    }
}

async fn screened(call: &CheckCall<'_>, input: &Value) -> Option<anyhow::Error> {
    if let Some(refused) = call
        .offered
        .refusal(call.directory, call.session_id, CHECK_TOOL)
    {
        return Some(refused);
    }
    screen_tool(&ToolScreen {
        directory: call.directory,
        session_id: call.session_id,
        name: CHECK_TOOL,
        input,
        mcp_server: None,
        gateway_tool: false,
    })
    .await
}

async fn dispatched(
    call: &CheckCall<'_>,
    input: &Value,
) -> (anyhow::Result<tools::ToolResult>, bool) {
    let (ruleset, agent_ruleset) =
        session_rulesets(call.state, call.directory, call.session_id, call.agent);
    let ctx = ToolContext {
        session_id: call.session_id.to_string(),
        message_id: call.assistant_id.to_string(),
        worktree: call.worktree.to_string(),
        cwd: crate::session_cwd::get(call.session_id, call.cwd),
        directory: call.directory.to_string(),
    };
    dispatch_bash_tool(
        call.directory,
        call.session_id,
        input,
        &ruleset,
        &agent_ruleset,
        ctx,
    )
    .await
}

#[cfg(test)]
#[path = "harness_actions_tests.rs"]
pub(crate) mod tests;
