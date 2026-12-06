use serde_json::{Value, json};

use crate::AppState;
use crate::tools::ToolResult;
use crate::{clock, id_mint};

const PLAN_ENTER_DESC: &str = include_str!("../assets/tools/plan-enter.txt");
const PLAN_EXIT_DESC: &str = include_str!("../assets/tools/plan-exit.txt");
const SPEC_ENTER_DESC: &str = include_str!("../assets/tools/spec-enter.txt");
const SPEC_EXIT_DESC: &str = include_str!("../assets/tools/spec-exit.txt");
const HARNESS_ENTER_DESC: &str = include_str!("../assets/tools/harness-enter.txt");
const HARNESS_EXIT_DESC: &str = include_str!("../assets/tools/harness-exit.txt");

const NAMES: [&str; 6] = [
    "plan_enter",
    "plan_exit",
    "spec_enter",
    "spec_exit",
    "harness_enter",
    "harness_exit",
];

pub fn is_mode_switch(name: &str) -> bool {
    NAMES.contains(&name)
}

fn description(name: &str) -> &'static str {
    match name {
        "plan_enter" => PLAN_ENTER_DESC,
        "plan_exit" => PLAN_EXIT_DESC,
        "spec_enter" => SPEC_ENTER_DESC,
        "spec_exit" => SPEC_EXIT_DESC,
        "harness_enter" => HARNESS_ENTER_DESC,
        "harness_exit" => HARNESS_EXIT_DESC,
        _ => "",
    }
}

pub fn definitions() -> Vec<Value> {
    NAMES
        .iter()
        .map(|name| {
            json!({
                "type": "function",
                "function": {
                    "name": name,
                    "description": description(name),
                    "parameters": { "type": "object", "properties": {} }
                }
            })
        })
        .collect()
}

fn kind(name: &str) -> &'static str {
    match name {
        "plan_enter" | "plan_exit" => "plans",
        "spec_enter" | "spec_exit" => "specs",
        _ => "harness",
    }
}

fn entered_agent(name: &str) -> Option<&'static str> {
    match name {
        "plan_enter" => Some("plan"),
        "spec_enter" => Some("spec"),
        "harness_enter" => Some("harness"),
        _ => None,
    }
}

fn target_agent(directory: &str, name: &str) -> anyhow::Result<String> {
    let target = match entered_agent(name) {
        Some(agent) => agent.to_string(),
        None => crate::agent_controls::default_for(directory, None),
    };
    if crate::agent::agent_get(directory, &target).is_none() {
        return Err(anyhow::anyhow!(
            "{}",
            crate::turn_gate::AGENT_NOT_AVAILABLE_MESSAGE
        ));
    }
    Ok(target)
}

fn relative_path(directory: &str, kind: &str, created: u64, slug: &str) -> String {
    let file = format!("{created}-{slug}.md");
    if crate::project::is_git(directory) {
        format!(".ellmgate/{kind}/{file}")
    } else {
        let absolute = crate::storage::data_dir().join(kind).join(&file);
        let worktree = crate::project::worktree(directory);
        pathdiff::diff_paths(&absolute, &worktree)
            .map(|path| path.to_string_lossy().replace('\\', "/"))
            .unwrap_or_else(|| absolute.to_string_lossy().replace('\\', "/"))
    }
}

fn prompt(name: &str, path: &str) -> (String, String, String, String) {
    match name {
        "plan_enter" => (
            format!(
                "Hand this over to the plan agent? It will research first and write the plan to {path}."
            ),
            String::from("Plan Mode"),
            String::from("Plan first: investigate and write a plan, no edits yet"),
            String::from("Stay with the build agent and keep making changes"),
        ),
        "plan_exit" => (
            format!("The plan in {path} is ready. Hand it to the build agent to carry it out?"),
            String::from("Build Agent"),
            String::from("Build it: the build agent edits files to carry out the plan"),
            String::from("Keep planning: the plan agent goes on refining it"),
        ),
        "spec_enter" => (
            format!(
                "Hand this over to the spec agent? It will write a staged specification to {path}."
            ),
            String::from("Spec Mode"),
            String::from(
                "Specify first: Requirements \u{2192} Design \u{2192} Tasks, each approved in turn",
            ),
            String::from("Stay with the build agent and keep making changes"),
        ),
        "spec_exit" => (
            format!("The spec in {path} is ready. Hand it to the build agent to carry it out?"),
            String::from("Build Agent"),
            String::from("Build it: the build agent edits files following the spec"),
            String::from("Keep specifying: the spec agent goes on refining it"),
        ),
        "harness_enter" => (
            format!(
                "Run this task through the harness (Planner \u{2192} Generator \u{2192} Evaluator)? Its plan and sprint log go to {path}."
            ),
            String::from("Harness"),
            String::from("Use the harness: plan, build in sprints, evaluate each sprint"),
            String::from("Stay with the build agent and make the change directly"),
        ),
        _ => (
            format!(
                "The harness has finished; its record is in {path}. Return to the build agent?"
            ),
            String::from("Build Agent"),
            String::from("Return to the build agent"),
            String::from("Stay in the harness for another round"),
        ),
    }
}

fn switch_text(name: &str, path: &str) -> String {
    match name {
        "plan_enter" => String::from(
            "The user approved planning mode. You are now the plan agent: investigate and draft the plan.",
        ),
        "plan_exit" => {
            format!(
                "The user approved the plan in {path}. File edits are allowed again; carry out the plan step by step."
            )
        }
        "spec_enter" => String::from(
            "The user approved spec mode. You are now the spec agent: start the staged Requirements, Design and Tasks workflow.",
        ),
        "spec_exit" => format!(
            "The user approved the spec in {path}. File edits are allowed again; build it in the order its Tasks section gives."
        ),
        "harness_enter" => String::from(
            "The user approved the harness. You are now the harness agent: open with the Planner phase.",
        ),
        _ => format!(
            "The harness run is over. {path} holds its plan and the result of every sprint. Carry on as the build agent."
        ),
    }
}

fn result(name: &str, path: &str) -> ToolResult {
    let (title, output) = match name {
        "plan_enter" => (
            "Switching to plan agent",
            format!(
                "The user said yes. A follow-up message now puts you in plan mode; write the plan to {path} and start investigating."
            ),
        ),
        "plan_exit" => (
            "Switching to build agent",
            String::from(
                "The user said yes. The build agent takes over from the next message; wait for it.",
            ),
        ),
        "spec_enter" => (
            "Switching to spec agent",
            format!(
                "The user said yes. A follow-up message now puts you in spec mode; write the spec to {path} and start with Requirements."
            ),
        ),
        "spec_exit" => (
            "Switching to build agent",
            String::from(
                "The user said yes. The build agent takes over from the next message; wait for it.",
            ),
        ),
        "harness_enter" => (
            "Switching to harness agent",
            format!(
                "The user said yes. Record the harness plan and sprints in {path}, starting with the Planner phase."
            ),
        ),
        _ => (
            "Switching to build agent",
            String::from(
                "The user said yes. The harness run is closed and the build agent takes over.",
            ),
        ),
    };
    ToolResult {
        title: String::from(title),
        output,
        metadata: None,
    }
}

pub async fn execute(
    state: &AppState,
    directory: &str,
    session_id: &str,
    message_id: &str,
    call_id: &str,
    name: &str,
) -> anyhow::Result<ToolResult> {
    let target = target_agent(directory, name)?;
    let session =
        crate::session::session_record(state, directory, session_id).unwrap_or_else(|| json!({}));
    let slug = session.get("slug").and_then(Value::as_str).unwrap_or("");
    let created = session
        .get("time")
        .and_then(|time| time.get("created"))
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let path = relative_path(directory, kind(name), created, slug);

    let (question, header, yes, no) = prompt(name, &path);
    let questions = json!([{
        "question": question,
        "header": header,
        "custom": false,
        "options": [
            { "label": "Yes", "description": yes },
            { "label": "No", "description": no },
        ],
    }]);
    let tool = json!({ "messageId": message_id, "callId": call_id });
    let outcome = crate::question::ask(directory, session_id, questions, Some(tool)).await;
    let approved = match &outcome {
        crate::question::Outcome::Answers(answers) => {
            answers
                .get(0)
                .and_then(|first| first.get(0))
                .and_then(Value::as_str)
                != Some("No")
        }
        crate::question::Outcome::Rejected => false,
    };
    if !approved {
        return Err(anyhow::anyhow!("The user rejected this action"));
    }

    let (provider_id, model_id) = crate::session::last_model(state, directory, session_id);
    let new_message_id = id_mint::mint_string(id_mint::EidKind::Message);
    let user_message = json!({
        "id": new_message_id,
        "sessionId": session_id,
        "role": "user",
        "time": { "created": clock::now_ms() },
        "agent": target,
        "model": { "providerId": provider_id, "modelId": model_id },
    });
    crate::session::update_message(state, directory, &user_message);
    let part = json!({
        "id": id_mint::mint_string(id_mint::EidKind::Block),
        "messageId": new_message_id,
        "sessionId": session_id,
        "type": "text",
        "text": switch_text(name, &path),
        "synthetic": true,
    });
    crate::session::update_part(state, directory, &part, None);

    Ok(result(name, &path))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_names_recognized_with_definitions() {
        assert!(is_mode_switch("plan_exit"));
        assert!(!is_mode_switch("bash"));
        assert_eq!(definitions().len(), 6);
    }

    #[test]
    fn target_agents_and_kinds() {
        assert_eq!(entered_agent("plan_enter"), Some("plan"));
        assert_eq!(entered_agent("harness_exit"), None);
        assert_eq!(kind("spec_enter"), "specs");
        assert_eq!(kind("harness_exit"), "harness");
    }
}
