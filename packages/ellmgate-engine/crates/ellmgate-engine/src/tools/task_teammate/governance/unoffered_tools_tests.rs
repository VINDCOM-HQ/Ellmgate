use super::*;

const UNOFFERED: &str = "unoffered_probe";
const HEAD_END: &str = "\r\n\r\n";

fn listed_tools(requests: &live::Requests) -> Vec<Vec<String>> {
    requests
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .iter()
        .filter_map(|head| head.split_once(HEAD_END))
        .filter_map(|(_, body)| serde_json::from_str::<Value>(body).ok())
        .filter_map(|body| body["tools"].as_array().cloned())
        .map(|tools| {
            tools
                .iter()
                .filter_map(|tool| tool.pointer("/function/name").and_then(Value::as_str))
                .map(str::to_string)
                .collect()
        })
        .collect()
}

async fn sweep_under_security_review(live: &live::Live) -> (String, String) {
    let (root, root_message) = live.world.root("build");
    let reviewer = live
        .world
        .delegate(
            (&root, &root_message),
            "security-review",
            "Review (@security-review subagent)",
        )
        .await;
    let reviewer_message = live.world.speak(&reviewer, "security-review");
    let sweep = live
        .world
        .delegate(
            (&reviewer, &reviewer_message),
            "explore",
            "Sweep (@explore subagent)",
        )
        .await;
    (root, sweep)
}

fn tool_state(result: &Value, tool: &str) -> Value {
    result["parts"]
        .as_array()
        .and_then(|parts| parts.iter().find(|part| part["tool"] == tool))
        .map(|part| part["state"].clone())
        .unwrap_or(Value::Null)
}

#[tokio::test(flavor = "current_thread")]
async fn a_call_to_a_tool_the_turn_did_not_offer_is_refused_and_audited() {
    let script = Script::new(vec![
        Step::Call(call(UNOFFERED, json!({ "target": "anything" }))),
        Step::Text,
    ]);
    let live = live("seam-unoffered-tool", Model::Scripted(script), json!({})).await;
    let (root, _) = live.ask_root("build", "use the probe");
    let responder = approve_everything(live.world.directory.clone(), root.clone());
    let mut events = crate::event_hub::subscribe();
    let driven = tokio::time::timeout(
        WAIT,
        crate::prompt::drive_session(
            &live.world.state,
            &live.world.directory,
            &root,
            &live.world.directory,
            &live.world.directory,
        ),
    )
    .await;
    responder.abort();
    let result = driven
        .unwrap_or_else(|_| panic!("the turn finishes"))
        .unwrap_or_else(|error| panic!("{error}"));
    let state = tool_state(&result, UNOFFERED);
    assert_eq!(state["status"], "error", "{state}");
    assert!(
        state
            .to_string()
            .contains(&crate::prompt::unoffered_tools::unoffered_message(
                UNOFFERED
            )),
        "{state}"
    );
    assert!(refusal_audited(&mut events, &root, UNOFFERED));
}

#[tokio::test(flavor = "current_thread")]
async fn a_sub_agent_call_to_a_tool_its_delegator_withholds_is_refused_and_audited() {
    let script = Script::new(vec![
        Step::Call(call(
            "webfetch",
            json!({ "url": "https://example.com", "format": "text" }),
        )),
        Step::Text,
    ]);
    let live = live(
        "inherited-unoffered-tool",
        Model::Scripted(script),
        json!({}),
    )
    .await;
    let (root, sweep) = sweep_under_security_review(&live).await;
    live.say(&sweep, "explore", "look it up");
    let responder = approve_everything(live.world.directory.clone(), root.clone());
    let mut events = crate::event_hub::subscribe();
    let driven = tokio::time::timeout(
        WAIT,
        crate::prompt::drive_session(
            &live.world.state,
            &live.world.directory,
            &sweep,
            &live.world.directory,
            &live.world.directory,
        ),
    )
    .await;
    responder.abort();
    let result = driven
        .unwrap_or_else(|_| panic!("the turn finishes"))
        .unwrap_or_else(|error| panic!("{error}"));
    let state = tool_state(&result, "webfetch");
    assert_eq!(state["status"], "error", "{state}");
    assert!(
        state
            .to_string()
            .contains(&delegation::withheld_message("webfetch", "security-review")),
        "{state}"
    );
    assert!(refusal_audited(&mut events, &sweep, "webfetch"));
}

#[tokio::test(flavor = "current_thread")]
async fn a_tool_its_delegator_withholds_is_not_listed_to_the_sub_agent() {
    let live = live(
        "inherited-unlisted-tool",
        Model::Scripted(Script::new(vec![Step::Text])),
        json!({}),
    )
    .await;
    let (_, sweep) = sweep_under_security_review(&live).await;
    live.say(&sweep, "explore", "look around");
    let driven = tokio::time::timeout(
        WAIT,
        crate::prompt::drive_session(
            &live.world.state,
            &live.world.directory,
            &sweep,
            &live.world.directory,
            &live.world.directory,
        ),
    )
    .await;
    driven
        .unwrap_or_else(|_| panic!("the turn finishes"))
        .unwrap_or_else(|error| panic!("{error}"));
    let listed = listed_tools(&live.gateway.requests);
    assert!(!listed.is_empty(), "the sweep's turn reached the gateway");
    for tools in &listed {
        assert!(!tools.iter().any(|name| name == "webfetch"), "{tools:?}");
        assert!(tools.iter().any(|name| name == "read"), "{tools:?}");
        assert!(tools.iter().any(|name| name == "question"), "{tools:?}");
    }
}

#[tokio::test(flavor = "current_thread")]
async fn a_root_session_still_lists_the_tools_its_own_harness_keeps() {
    let live = live(
        "inherited-root-listing",
        Model::Scripted(Script::new(vec![Step::Text])),
        json!({}),
    )
    .await;
    let (root, _) = live.ask_root("build", "look around");
    let driven = tokio::time::timeout(
        WAIT,
        crate::prompt::drive_session(
            &live.world.state,
            &live.world.directory,
            &root,
            &live.world.directory,
            &live.world.directory,
        ),
    )
    .await;
    driven
        .unwrap_or_else(|_| panic!("the turn finishes"))
        .unwrap_or_else(|error| panic!("{error}"));
    let listed = listed_tools(&live.gateway.requests);
    assert!(!listed.is_empty());
    for tools in &listed {
        assert!(tools.iter().any(|name| name == "webfetch"), "{tools:?}");
    }
}

fn system_prompts(requests: &live::Requests) -> Vec<String> {
    requests
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .iter()
        .filter_map(|head| head.split_once(HEAD_END))
        .filter_map(|(_, body)| serde_json::from_str::<Value>(body).ok())
        .map(|body| {
            body["messages"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|message| message["role"] == "system")
                .map(|message| message["content"].to_string())
                .collect::<Vec<String>>()
                .join("\n")
        })
        .collect()
}

#[tokio::test(flavor = "current_thread")]
async fn a_sub_agent_gets_no_guidance_for_a_tool_its_delegator_withholds() {
    let live = live(
        "inherited-unguided-tool",
        Model::Scripted(Script::new(vec![Step::Text])),
        json!({}),
    )
    .await;
    let (_, sweep) = sweep_under_security_review(&live).await;
    live.say(&sweep, "explore", "look around");
    tokio::time::timeout(
        WAIT,
        crate::prompt::drive_session(
            &live.world.state,
            &live.world.directory,
            &sweep,
            &live.world.directory,
            &live.world.directory,
        ),
    )
    .await
    .unwrap_or_else(|_| panic!("the turn finishes"))
    .unwrap_or_else(|error| panic!("{error}"));
    let prompts = system_prompts(&live.gateway.requests);
    assert!(!prompts.is_empty(), "the sweep's turn reached the gateway");
    for prompt in &prompts {
        assert!(prompt.contains("### read"), "{prompt}");
        assert!(!prompt.contains("### webfetch"), "{prompt}");
    }
}
