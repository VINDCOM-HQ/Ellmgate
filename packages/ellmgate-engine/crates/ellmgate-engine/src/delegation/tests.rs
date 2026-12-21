use std::time::Duration;

use serde_json::{Value, json};

use super::*;

fn rule(permission: &str, action: &str) -> Value {
    json!({ "permission": permission, "pattern": "*", "action": action })
}

fn record(id: &str, parent: Option<&str>, parent_agent: Option<&str>, rules: Value) -> Value {
    let mut value = json!({ "id": id, "permission": rules });
    if let Some(parent) = parent {
        value["parentId"] = json!(parent);
    }
    if let Some(agent) = parent_agent {
        value["delegation"] = json!({ "parentAgent": agent });
    }
    value
}

fn placed(mut value: Value, root: &str, depth: usize) -> Value {
    value["delegation"]["root"] = json!(root);
    value["delegation"]["depth"] = json!(depth);
    value
}

fn trusted(_: &Value) -> bool {
    true
}

fn store(records: Vec<Value>) -> impl Fn(&str) -> Option<Value> {
    move |id: &str| {
        records
            .iter()
            .find(|candidate| candidate["id"].as_str() == Some(id))
            .cloned()
    }
}

#[test]
fn the_lineage_names_each_ancestor_with_the_agent_that_delegated() {
    let root = record("root", None, None, json!([]));
    let child = placed(
        record("child", Some("root"), Some("plan"), json!([])),
        "root",
        1,
    );
    let grandchild = placed(
        record("grandchild", Some("child"), Some("general"), json!([])),
        "root",
        2,
    );
    let read = store(vec![root, child, grandchild.clone()]);
    let found = lineage_from("grandchild", Some(&grandchild), &read, &trusted);
    assert!(found.complete);
    let names: Vec<(&str, Vec<String>)> = found
        .ancestors
        .iter()
        .map(|ancestor| (ancestor.id.as_str(), ancestor.agents.clone()))
        .collect();
    assert_eq!(
        names,
        vec![
            ("child", vec![String::from("general")]),
            ("root", vec![String::from("plan")])
        ]
    );
}

#[test]
fn a_missing_ancestor_leaves_the_lineage_incomplete() {
    let child = record("child", Some("gone"), Some("build"), json!([]));
    let found = lineage_from("child", Some(&child), &store(Vec::new()), &trusted);
    assert!(!found.complete);
    let ceilings = ceilings_for(Some(&child), &found, &|_| Some(Vec::new()));
    assert!(ceilings.iter().any(|layer| {
        layer
            .iter()
            .any(|rule| rule["permission"] == "edit" && rule["action"] == "deny")
    }));
}

#[test]
fn every_agent_that_delegated_to_a_resumed_child_stays_in_its_lineage() {
    let first = delegation_record(
        "build",
        None,
        Some(Position {
            root: "root",
            depth: 1,
        }),
    );
    let child = json!({ "id": "child", "delegation": first });
    let second = delegation_record("plan", Some(&child), None);
    assert_eq!(second["parentAgent"], "plan");
    assert_eq!(second["parentAgents"], json!(["build", "plan"]));
    assert_eq!(second["root"], "root");
    assert_eq!(second["depth"], 1);
}

#[test]
fn a_parent_cycle_ends_the_lineage_instead_of_looping() {
    let first = record("first", Some("second"), None, json!([]));
    let second = record("second", Some("first"), None, json!([]));
    let read = store(vec![first.clone(), second]);
    let found = lineage_from("first", Some(&first), &read, &trusted);
    assert_eq!(found.ancestors.len(), 1);
    assert!(!found.complete);
}

#[test]
fn ceilings_carry_the_session_and_every_ancestor_restriction_marked_as_delegated() {
    let root = record("root", None, None, json!([rule("webfetch", "deny")]));
    let child = placed(
        record(
            "child",
            Some("root"),
            Some("persona"),
            json!([rule("task", "deny")]),
        ),
        "root",
        1,
    );
    let read = store(vec![root]);
    let found = lineage_from("child", Some(&child), &read, &trusted);
    assert!(found.complete);
    let ceilings = ceilings_for(Some(&child), &found, &|agent| {
        (agent == "persona").then(|| vec![rule("bash", "ask")])
    });
    assert_eq!(ceilings.len(), 3);
    assert_eq!(ceilings[0][0]["permission"], "task");
    assert_eq!(ceilings[1][0]["permission"], "webfetch");
    assert_eq!(ceilings[2][0]["permission"], "bash");
    assert!(ceilings.iter().flatten().all(is_delegated_restriction));
}

#[test]
fn a_session_without_restrictions_or_ancestors_has_no_ceiling() {
    let root = record("root", None, None, json!([]));
    let found = Lineage {
        ancestors: Vec::new(),
        complete: true,
        intact: true,
    };
    assert!(ceilings_for(Some(&root), &found, &|_| Some(Vec::new())).is_empty());
}

#[test]
fn a_writing_delegator_passes_down_every_rule_except_its_role_edit_limit() {
    let persona_rule = json!({
        "permission": "edit", "pattern": "*", "action": "deny",
        "managed": true, "managedLayer": crate::agent::PERSONA_LAYER,
    });
    let rules = json!([
        rule("edit", "deny"),
        rule("webfetch", "deny"),
        persona_rule.clone()
    ]);
    let everything = rules.as_array().cloned().unwrap_or_default();
    let without_role_limit = vec![rule("webfetch", "deny"), persona_rule];
    for (name, native, expected) in [
        ("plan", true, &everything),
        ("explore", true, &everything),
        ("auditor", false, &everything),
        ("build", true, &without_role_limit),
        ("general", true, &without_role_limit),
        ("harness", true, &without_role_limit),
        ("orchestrator", true, &without_role_limit),
    ] {
        let agent = json!({ "name": name, "native": native, "permission": rules });
        assert_eq!(&propagated_from(&agent), expected, "{name}");
    }
}

#[test]
fn a_deny_rule_naming_task_is_not_permission_to_delegate() {
    assert!(!may_delegate(&[rule("task", "deny")]));
    assert!(!may_delegate(&[rule("task", "allow"), rule("*", "deny")]));
    assert!(may_delegate(&[rule("task", "allow")]));
    assert!(may_delegate(&[rule("task", "ask")]));
}

#[test]
fn child_restrictions_add_the_task_deny_only_when_the_child_agent_denies_task() {
    let denied = child_restrictions(&[rule("task", "deny")], false);
    assert!(
        denied
            .as_array()
            .is_some_and(|rules| rules.contains(&rule("task", "deny")))
    );
    let allowed = child_restrictions(&[rule("task", "allow")], false);
    assert!(
        allowed
            .as_array()
            .is_some_and(|rules| !rules.contains(&rule("task", "deny")))
    );
    let read_only = child_restrictions(&[rule("task", "allow")], true);
    for expected in read_only_rules() {
        assert!(
            read_only
                .as_array()
                .is_some_and(|rules| rules.contains(&expected))
        );
    }
}

fn denial_for(
    events: &mut tokio::sync::broadcast::Receiver<crate::event_hub::Notice>,
    session: &str,
    tool: &str,
) -> bool {
    while let Ok(notice) = events.try_recv() {
        let properties = &notice.payload["properties"];
        if notice.kind == Some(crate::event_kind::EventKind::AgentPermissionDenied)
            && properties["sessionId"] == session
            && properties["toolName"] == tool
        {
            return true;
        }
    }
    false
}

#[test]
fn the_depth_ceiling_refuses_past_the_limit_and_audits_the_refusal() {
    let mut events = crate::event_hub::subscribe();
    for depth in 0..MAX_SUBAGENT_DEPTH {
        assert!(
            depth_refusal(
                "/tmp/delegation-depth",
                "depth-ok",
                depth,
                MAX_SUBAGENT_DEPTH
            )
            .is_none()
        );
    }
    let refused = depth_refusal(
        "/tmp/delegation-depth",
        "depth-refused",
        MAX_SUBAGENT_DEPTH,
        MAX_SUBAGENT_DEPTH,
    );
    let Some(refused) = refused else {
        panic!("a session at the ceiling cannot delegate further");
    };
    assert_eq!(refused.to_string(), depth_message(MAX_SUBAGENT_DEPTH));
    assert_eq!(
        crate::tool_refusal::failure_of(&refused).0,
        ellmgate_engine_api::block::ToolFailure::PermissionDenied
    );
    assert!(denial_for(&mut events, "depth-refused", DEPTH_PERMISSION));
}

#[test]
fn the_step_ceiling_allows_exactly_the_limit_and_audits_the_stop() {
    let limits = TurnLimits::default();
    assert!(!limits.exhausted(MAX_AGENT_STEPS));
    assert!(limits.exhausted(MAX_AGENT_STEPS + 1));
    let mut events = crate::event_hub::subscribe();
    let notice = refuse_more_steps("/tmp/delegation-steps", "steps-session", MAX_AGENT_STEPS);
    assert_eq!(notice, steps_message(MAX_AGENT_STEPS));
    assert!(denial_for(&mut events, "steps-session", STEPS_PERMISSION));
}

#[test]
fn a_child_scope_shares_its_root_for_approvals_and_labels() {
    register(
        "scope-child",
        Scope {
            root: Some(String::from("scope-root")),
            agent: String::from("explore"),
            ..Scope::default()
        },
    );
    assert_eq!(approval_session("scope-child"), "scope-root");
    assert_eq!(approval_session("scope-unknown"), "scope-unknown");
    let info = labelled("scope-child", json!({ "id": "q" }));
    assert_eq!(info["rootSessionId"], "scope-root");
    assert_eq!(info["agent"], "explore");
    register("scope-root", Scope::default());
    assert_eq!(
        labelled("scope-root", json!({ "id": "q" })),
        json!({ "id": "q" })
    );
}

#[tokio::test]
async fn the_running_ceiling_queues_extra_sub_agents_until_one_finishes() {
    let root = "slots-queue-root";
    let mut held = Vec::new();
    for index in 0..MAX_RUNNING_SUBAGENTS {
        held.push(slots::occupy(root, &format!("slots-queue-{index}")).await);
    }
    assert_eq!(slots::running(root), MAX_RUNNING_SUBAGENTS);
    let queued = tokio::time::timeout(
        Duration::from_millis(100),
        slots::occupy(root, "slots-queue-extra"),
    )
    .await;
    assert!(
        queued.is_err(),
        "a fifth sub-agent waits instead of running"
    );
    held.pop();
    let admitted = tokio::time::timeout(
        Duration::from_secs(5),
        slots::occupy(root, "slots-queue-extra"),
    )
    .await;
    assert!(
        admitted.is_ok(),
        "the queued sub-agent starts once one finishes"
    );
    assert_eq!(slots::running(root), MAX_RUNNING_SUBAGENTS);
}

#[tokio::test]
async fn a_sub_agent_waiting_on_its_own_sub_agents_gives_up_its_place() {
    let root = "slots-pause-root";
    let mut held = Vec::new();
    for index in 0..MAX_RUNNING_SUBAGENTS {
        held.push(slots::occupy(root, &format!("slots-pause-{index}")).await);
    }
    let paused = slots::pause(root, "slots-pause-0");
    assert_eq!(slots::running(root), MAX_RUNNING_SUBAGENTS - 1);
    let nested = tokio::time::timeout(
        Duration::from_secs(5),
        slots::occupy(root, "slots-pause-nested"),
    )
    .await;
    assert!(
        nested.is_ok(),
        "the nested sub-agent runs in the place given up"
    );
    drop(nested);
    tokio::time::timeout(Duration::from_secs(5), slots::resume(paused))
        .await
        .unwrap_or_else(|_| panic!("the parent takes a place back"));
    assert_eq!(slots::running(root), MAX_RUNNING_SUBAGENTS);
    let not_running = slots::pause(root, "slots-pause-never-ran");
    slots::resume(not_running).await;
    assert_eq!(slots::running(root), MAX_RUNNING_SUBAGENTS);
}

#[test]
fn admissions_past_the_queue_cap_are_refused_and_an_idle_pool_is_dropped() {
    let root = "slots-cap-root";
    let admitted: Vec<slots::Admission> = (0..MAX_QUEUED_SUBAGENTS)
        .filter_map(|_| slots::admit_for_tests(root, None).ok())
        .collect();
    assert_eq!(admitted.len(), MAX_QUEUED_SUBAGENTS);
    assert!(matches!(
        slots::admit_for_tests(root, None),
        Err(slots::Refusal::Full(MAX_QUEUED_SUBAGENTS))
    ));
    drop(admitted);
    assert!(!slots::tracked(root), "an idle root keeps no pool");
}

#[test]
fn a_session_already_running_is_not_admitted_twice() {
    let root = "slots-busy-root";
    let first = slots::admit_for_tests(root, Some("slots-busy-child"));
    assert!(first.is_ok());
    assert!(matches!(
        slots::admit_for_tests(root, Some("slots-busy-child")),
        Err(slots::Refusal::Busy)
    ));
    drop(first);
    assert!(slots::admit_for_tests(root, Some("slots-busy-child")).is_ok());
}

#[test]
fn a_record_whose_position_does_not_match_its_lineage_is_not_intact() {
    let root = record("root", None, None, json!([]));
    let child = placed(
        record("child", Some("root"), Some("build"), json!([])),
        "elsewhere",
        1,
    );
    let found = lineage_from("child", Some(&child), &store(vec![root]), &trusted);
    assert!(!found.intact);
    assert!(!found.complete);
}

#[test]
fn a_record_that_fails_its_seal_is_never_walked() {
    let root = record("root", None, None, json!([]));
    let child = placed(
        record("child", Some("root"), Some("build"), json!([])),
        "root",
        1,
    );
    let found = lineage_from("child", Some(&child), &store(vec![root]), &|_| false);
    assert!(!found.intact);
    assert!(found.ancestors.is_empty());
    assert_eq!(depth_of(&found), MAX_SUBAGENT_DEPTH);
    assert_eq!(root_in(&found, "child"), "child");
}

#[test]
fn the_stored_root_names_the_conversation_a_sub_agent_belongs_to() {
    let child = placed(
        record("child", Some("root"), Some("build"), json!([])),
        "root",
        1,
    );
    assert_eq!(stored_root(&child, "child").as_deref(), Some("root"));
    let root = record("root", None, None, json!([]));
    assert_eq!(stored_root(&root, "root"), None);
    let own = placed(record("self", None, Some("build"), json!([])), "self", 0);
    assert_eq!(stored_root(&own, "self"), None);
    let blank = placed(
        record("blank", Some("root"), Some("build"), json!([])),
        "",
        1,
    );
    assert_eq!(stored_root(&blank, "blank"), None);
}
