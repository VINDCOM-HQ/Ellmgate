use serde_json::{Value, json};

use super::*;
use crate::permission::{PermVal, Reply};

impl RepeatTracker {
    fn is_looping(&self) -> bool {
        self.repeated_pattern().is_some()
    }
}

fn observe_all(calls: &[(&str, Value)]) -> RepeatTracker {
    calls
        .iter()
        .fold(RepeatTracker::default(), |tracker, (tool, input)| {
            tracker.observe(tool, input)
        })
}

fn single(tool: &str) -> RepeatedPattern {
    RepeatedPattern {
        tools: vec![tool.to_string()],
        repeats: repeats_to_flag(1),
    }
}

#[test]
fn the_doom_loop_permission_key_is_stable() {
    assert_eq!(REPEATED_CALLS_PERMISSION, "doom_loop");
}

#[test]
fn every_cycle_length_is_flagged_after_the_same_amount_of_wasted_work() {
    assert_eq!(repeats_to_flag(1), 4);
    assert_eq!(repeats_to_flag(2), 2);
    assert_eq!(repeats_to_flag(3), 2);
    assert_eq!(history_length(), 6);
}

#[test]
fn a_retry_and_a_second_retry_are_not_a_loop() {
    let input = json!({ "filePath": "a.rs" });
    let tracker = observe_all(&[
        ("read", input.clone()),
        ("read", input.clone()),
        ("read", input.clone()),
    ]);
    assert!(!tracker.is_looping());
}

#[test]
fn the_fourth_identical_call_in_a_row_is_a_loop() {
    let input = json!({ "filePath": "a.rs" });
    let tracker = observe_all(&[
        ("read", input.clone()),
        ("read", input.clone()),
        ("read", input.clone()),
        ("read", input.clone()),
    ]);
    assert_eq!(tracker.repeated_pattern(), Some(single("read")));
    assert!(tracker.observe("read", &input).is_looping());
}

#[test]
fn key_order_does_not_hide_identical_input() {
    let tracker = observe_all(&[
        ("grep", json!({ "pattern": "x", "path": "src" })),
        ("grep", json!({ "path": "src", "pattern": "x" })),
        ("grep", json!({ "pattern": "x", "path": "src" })),
        ("grep", json!({ "path": "src", "pattern": "x" })),
    ]);
    assert!(tracker.is_looping());
}

#[test]
fn an_alternating_pair_of_identical_calls_is_a_loop() {
    let a = json!({ "filePath": "a.rs" });
    let test = json!({ "command": "cargo test" });
    let three = observe_all(&[
        ("read", a.clone()),
        ("bash", test.clone()),
        ("read", a.clone()),
    ]);
    assert!(!three.is_looping());
    let pattern = three.observe("bash", &test).repeated_pattern();
    assert_eq!(
        pattern,
        Some(RepeatedPattern {
            tools: vec![String::from("read"), String::from("bash")],
            repeats: 2,
        })
    );
}

#[test]
fn a_repeated_three_call_sequence_is_a_loop() {
    let edit = json!({ "filePath": "a.rs", "oldString": "x", "newString": "y" });
    let test = json!({ "command": "cargo test" });
    let read = json!({ "filePath": "a.rs" });
    let calls = [
        ("edit", edit.clone()),
        ("bash", test.clone()),
        ("read", read.clone()),
        ("edit", edit.clone()),
        ("bash", test.clone()),
    ];
    assert!(!observe_all(&calls).is_looping());
    let tracker = observe_all(&calls).observe("read", &read);
    let pattern = tracker.repeated_pattern().expect("a three call cycle");
    assert_eq!(pattern.tools, vec!["edit", "bash", "read"]);
    assert_eq!(pattern.repeats, 2);
}

#[test]
fn progress_between_repeats_resets_the_run() {
    let a = json!({ "filePath": "a.rs" });
    let b = json!({ "filePath": "b.rs" });
    assert!(
        !observe_all(&[
            ("read", a.clone()),
            ("read", a.clone()),
            ("read", a.clone()),
            ("read", b.clone())
        ])
        .is_looping()
    );
    assert!(
        !observe_all(&[
            ("read", a.clone()),
            ("read", a.clone()),
            ("read", a.clone()),
            ("glob", a.clone())
        ])
        .is_looping()
    );
    assert!(
        !observe_all(&[
            ("read", a.clone()),
            ("read", a.clone()),
            ("read", a.clone()),
            ("read", b.clone()),
            ("read", a.clone()),
            ("read", a.clone()),
            ("read", a.clone()),
        ])
        .is_looping()
    );
}

#[test]
fn the_history_stays_bounded() {
    let tracker = (0..50).fold(RepeatTracker::default(), |tracker, index| {
        tracker.observe("read", &json!({ "filePath": format!("{index}.rs") }))
    });
    assert_eq!(tracker.recent.len(), history_length());
}

#[test]
fn the_refusal_names_the_repeated_calls() {
    let one = denial_message(&single("read"));
    assert!(one.contains("`read`"), "{one}");
    assert!(one.contains("4 times"), "{one}");
    let pair = denial_message(&RepeatedPattern {
        tools: vec![String::from("read"), String::from("bash")],
        repeats: 2,
    });
    assert!(pair.contains("2 tool calls (read, bash)"), "{pair}");
    assert!(pair.contains("2 times"), "{pair}");
}

fn ruleset(action: &'static str) -> Vec<Value> {
    crate::permission::from_config(vec![(REPEATED_CALLS_PERMISSION, PermVal::Action(action))])
}

#[tokio::test]
async fn a_deny_rule_stops_the_repeated_call_without_halting_the_turn() {
    let rules = ruleset("deny");
    let gate = RepeatGate {
        directory: "/tmp/repeat-guard-deny",
        session_id: "ses_repeat_deny",
        ruleset: &rules,
        agent_ruleset: &[],
    };
    let (error, halt) = authorise(&gate, "read", &single("read"))
        .await
        .expect_err("a doom_loop deny must stop the call");
    assert!(!halt);
    let message = error.to_string();
    assert!(message.contains("read"), "{message}");
    assert!(message.contains("4 times"), "{message}");
}

#[tokio::test]
async fn an_allow_rule_lets_the_repeated_call_run() {
    let rules = ruleset("allow");
    let gate = RepeatGate {
        directory: "/tmp/repeat-guard-allow",
        session_id: "ses_repeat_allow",
        ruleset: &rules,
        agent_ruleset: &[],
    };
    assert!(authorise(&gate, "read", &single("read")).await.is_ok());
}

async fn pending_id_for(session_id: &str) -> String {
    for _ in 0..1000 {
        if let Some(id) = crate::permission::list()
            .into_iter()
            .find(|item| item.get("sessionId").and_then(Value::as_str) == Some(session_id))
            .and_then(|item| item.get("id").and_then(Value::as_str).map(str::to_string))
        {
            return id;
        }
        tokio::task::yield_now().await;
    }
    panic!("no permission was asked for {session_id}");
}

async fn answer_pending(session_id: &str, directory: &str, reply: Reply) -> Value {
    for _ in 0..1000 {
        if let Some(item) = crate::permission::list()
            .into_iter()
            .find(|item| item.get("sessionId").and_then(Value::as_str) == Some(session_id))
        {
            let id = item
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string();
            crate::permission::respond(directory, &id, reply).expect("the reply is accepted");
            return item;
        }
        tokio::task::yield_now().await;
    }
    panic!("the doom_loop permission was never asked");
}

#[tokio::test]
async fn an_ask_rule_prompts_for_the_doom_loop_permission_and_runs_on_approval() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let rules = ruleset("ask");
    let directory = "/tmp/repeat-guard-ask";
    let session_id = "ses_repeat_ask_once";
    let task_rules = rules.clone();
    let handle = tokio::spawn(async move {
        let gate = RepeatGate {
            directory,
            session_id,
            ruleset: &task_rules,
            agent_ruleset: &[],
        };
        authorise(&gate, "bash", &single("bash"))
            .await
            .map_err(|(error, halt)| (error.to_string(), halt))
    });
    let asked = answer_pending(session_id, directory, Reply::Once).await;
    assert_eq!(asked["permission"], REPEATED_CALLS_PERMISSION);
    assert_eq!(asked["patterns"], json!(["bash"]));
    assert_eq!(asked["always"], json!(["bash"]));
    assert!(handle.await.expect("ask task").is_ok());
}

fn spawn_authorise(
    directory: &'static str,
    session_id: &'static str,
    rules: Vec<Value>,
) -> tokio::task::JoinHandle<Result<(), (String, bool)>> {
    tokio::spawn(async move {
        let gate = RepeatGate {
            directory,
            session_id,
            ruleset: &rules,
            agent_ruleset: &[],
        };
        authorise(&gate, "bash", &single("bash"))
            .await
            .map_err(|(error, halt)| (error.to_string(), halt))
    })
}

#[tokio::test]
async fn an_always_reply_approves_only_the_current_loop_and_never_disables_protection() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let rules = ruleset("ask_every_time");
    let directory = "/tmp/repeat-guard-always";
    let first = spawn_authorise(directory, "ses_repeat_always_first", rules.clone());
    let pending = pending_id_for("ses_repeat_always_first").await;
    assert_eq!(
        crate::permission::respond(directory, &pending, Reply::Always),
        Err(crate::permission::ReplyRefusal::AlwaysNotPermitted)
    );
    answer_pending("ses_repeat_always_first", directory, Reply::Once).await;
    assert!(first.await.expect("ask task").is_ok());

    let second = spawn_authorise(directory, "ses_repeat_always_second", rules.clone());
    let asked = answer_pending("ses_repeat_always_second", directory, Reply::Once).await;
    assert_eq!(asked["permission"], REPEATED_CALLS_PERMISSION);
    assert!(second.await.expect("ask task").is_ok());

    let same_session = spawn_authorise(directory, "ses_repeat_always_first", rules);
    answer_pending("ses_repeat_always_first", directory, Reply::Once).await;
    assert!(same_session.await.expect("ask task").is_ok());
}

#[tokio::test]
async fn a_bare_rejection_halts_the_turn() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let rules = ruleset("ask");
    let directory = "/tmp/repeat-guard-reject";
    let session_id = "ses_repeat_ask_reject";
    let task_rules = rules.clone();
    let handle = tokio::spawn(async move {
        let gate = RepeatGate {
            directory,
            session_id,
            ruleset: &task_rules,
            agent_ruleset: &[],
        };
        authorise(&gate, "bash", &single("bash"))
            .await
            .map_err(|(error, halt)| (error.to_string(), halt))
    });
    answer_pending(session_id, directory, Reply::Reject(None)).await;
    let (_, halt) = handle
        .await
        .expect("ask task")
        .expect_err("a rejection stops the call");
    assert!(halt);
}

#[test]
fn the_default_agent_permissions_ask_on_a_doom_loop() {
    let fixture = crate::turn_gate_fixture::ManagedFixture::new("repeat-guard-defaults", false);
    let directory = fixture.root.join("project").to_string_lossy().to_string();
    let build = crate::agent::agent_permission(&directory, "build");
    assert_eq!(
        crate::permission::evaluate(REPEATED_CALLS_PERMISSION, "read", &[&build]),
        "ask"
    );
}

#[tokio::test]
async fn screening_asks_only_once_the_same_call_repeats_four_times() {
    let rules = ruleset("deny");
    let gate = RepeatGate {
        directory: "/tmp/repeat-guard-screen",
        session_id: "ses_repeat_screen",
        ruleset: &rules,
        agent_ruleset: &[],
    };
    let input = json!({ "filePath": "a.rs" });
    let mut tracker = RepeatTracker::default();
    for _ in 0..3 {
        let (next, outcome) = screen(&gate, tracker, "read", &input).await;
        assert!(outcome.is_ok());
        tracker = next;
    }
    let (tracker, fourth) = screen(&gate, tracker, "read", &input).await;
    assert!(tracker.is_looping());
    let (error, halt) = fourth.expect_err("the fourth identical call is screened");
    assert!(!halt);
    assert!(error.to_string().contains("read"));
    let (tracker, other) = screen(&gate, tracker, "glob", &input).await;
    assert!(!tracker.is_looping());
    assert!(other.is_ok());
}
