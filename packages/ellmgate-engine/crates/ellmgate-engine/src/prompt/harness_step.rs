use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

use crate::AppState;
use crate::delegation::{TreeWatch, TurnLimits};
use crate::harness_triggers::{Ending, StepScope, StepVerdict};
use crate::model_stream::ToolInvocation;

pub(super) struct StepPlace<'a> {
    pub(super) state: &'a AppState,
    pub(super) directory: &'a str,
    pub(super) session_id: &'a str,
    pub(super) agent: &'a str,
    pub(super) worktree: &'a str,
    pub(super) cwd: &'a str,
    pub(super) assistant_id: &'a str,
    pub(super) offered: &'a super::unoffered_tools::OfferedTools,
}

pub(super) struct StepEnd<'a> {
    pub(super) last_step: bool,
    pub(super) halted: bool,
    pub(super) files_changed: bool,
    pub(super) calls: &'a [ToolInvocation],
}

pub(super) async fn ends_turn(
    place: &StepPlace<'_>,
    abort: &CancellationToken,
    end: StepEnd<'_>,
) -> bool {
    if crate::abort::stop_requested(abort, place.session_id) {
        return end.last_step;
    }
    let call_ids: Vec<String> = end.calls.iter().map(|call| call.call_id.clone()).collect();
    let scope = StepScope {
        state: place.state,
        directory: place.directory,
        session_id: place.session_id,
        agent: place.agent,
        worktree: place.worktree,
        cwd: place.cwd,
        assistant_id: place.assistant_id,
        call_ids: &call_ids,
        files_changed: end.files_changed,
        ending: Ending::of_step(end.last_step, end.halted),
        abort,
        offered: place.offered,
    };
    let verdict = crate::harness_triggers::after_step(&scope).await;
    end.last_step && verdict != StepVerdict::ContinueTurn
}

pub(super) fn turn_limits(session_id: &str, agent: &str, limits: TurnLimits) -> TurnLimits {
    limits.with(
        crate::harness::limits::policy_limits()
            .narrowed(crate::harness::limits::harness_limits(agent))
            .narrowed(crate::improvement::registry::limits(session_id)),
    )
}

fn stop_at_step_limit(place: &StepPlace<'_>, assistant: &mut Value, max_steps: i64) {
    let notice = crate::delegation::refuse_more_steps(place.directory, place.session_id, max_steps);
    let part = json!({
        "id": crate::id_mint::mint_string(crate::id_mint::EidKind::Block),
        "messageId": place.assistant_id,
        "sessionId": place.session_id,
        "type": "text",
        "text": notice,
    });
    crate::session::update_part(place.state, place.directory, &part, None);
    if let Value::Object(map) = assistant {
        map.insert(String::from("finish"), json!("length"));
    }
}

pub(super) fn out_of_steps(
    place: &StepPlace<'_>,
    watch: &mut TreeWatch,
    limits: &TurnLimits,
    step: i64,
    assistant: &mut Value,
) -> bool {
    crate::delegation::refresh(
        place.state,
        place.directory,
        place.session_id,
        place.agent,
        watch,
    );
    if !limits.exhausted(step) {
        return false;
    }
    stop_at_step_limit(place, assistant, limits.max_steps);
    true
}

pub(super) async fn refused_call(
    place: &StepPlace<'_>,
    invocation: &ToolInvocation,
    mcp_server: Option<&str>,
    gateway_tool: bool,
) -> Option<anyhow::Error> {
    if let Some(rejection) = invocation.rejection {
        return Some(anyhow::anyhow!(rejection));
    }
    let screen = super::ToolScreen {
        directory: place.directory,
        session_id: place.session_id,
        name: &invocation.name,
        input: &invocation.input,
        mcp_server,
        gateway_tool,
    };
    if let Some(refused) = super::screen_tool(&screen).await {
        return Some(refused);
    }
    place
        .offered
        .refusal(place.directory, place.session_id, &invocation.name)
}
