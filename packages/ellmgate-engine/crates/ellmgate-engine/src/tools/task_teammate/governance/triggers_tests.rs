use std::sync::Mutex;

use super::*;

#[path = "triggers_turns_tests.rs"]
mod turns;

#[path = "triggers_hardening_tests.rs"]
mod hardening;

#[path = "triggers_narrowing_tests.rs"]
mod narrowing;

#[path = "triggers_history_tests.rs"]
mod history;

const LINT: &str = "lint";
const LABEL: &str = "Harness check `lint` after `before_finish`";

fn script(name: &str, content: &str) -> Value {
    json!({
        "name": name,
        "interpreter": "sh",
        "digest": ellmgate_engine_config::content_digest(content),
        "content": content,
    })
}

fn run_script(event: &str, name: &str) -> Value {
    json!({ "event": event, "action": { "kind": "run_script", "script": name } })
}

fn remind(event: &str, text: &str) -> Value {
    json!({ "event": event, "action": { "kind": "remind", "text": text } })
}

fn harness(scripts: Vec<Value>, triggers: Vec<Value>, max_retries: u32) -> Value {
    json!({
        "version": 1,
        "checkScripts": scripts,
        "triggers": triggers,
        "limits": { "maxRetries": max_retries },
    })
}

fn persona(permission: Value, harness: Value) -> Value {
    json!({ "agent": { "checker": {
        "managed": true,
        "mode": "primary",
        "prompt": "You check your work.",
        "permission": permission,
        "harness": harness,
    } } })
}

fn read_only_persona(harness: Value) -> Value {
    let mut config = persona(json!({ "*": "allow" }), harness);
    config["agent"]["checker"]["readOnlyDelegation"] = json!(true);
    config
}

type Asks = Arc<Mutex<Vec<Value>>>;

fn answer_asks(directory: String, reply: Reply) -> (Asks, tokio::task::JoinHandle<()>) {
    let asks: Asks = Arc::new(Mutex::new(Vec::new()));
    let seen = asks.clone();
    let handle = tokio::spawn(async move {
        loop {
            for item in crate::permission::list() {
                let id = item["id"].as_str().unwrap_or_default().to_string();
                if crate::permission::respond(&directory, &id, reply.clone()).is_ok() {
                    seen.lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner)
                        .push(item);
                }
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    });
    (asks, handle)
}

fn asked(asks: &Asks) -> Vec<Value> {
    asks.lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone()
}

async fn drive(live: &live::Live, session_id: &str) -> Value {
    tokio::time::timeout(
        Duration::from_secs(120),
        crate::prompt::drive_session(
            &live.world.state,
            &live.world.directory,
            session_id,
            &live.world.directory,
            &live.world.directory,
        ),
    )
    .await
    .unwrap_or_else(|_| panic!("the turn finishes"))
    .unwrap_or_else(|error| panic!("{error}"))
}

fn drained(
    events: &mut tokio::sync::broadcast::Receiver<crate::event_hub::Notice>,
) -> Vec<crate::event_hub::Notice> {
    let mut notices = Vec::new();
    loop {
        match events.try_recv() {
            Ok(notice) => notices.push(notice),
            Err(tokio::sync::broadcast::error::TryRecvError::Lagged(_)) => continue,
            Err(_) => return notices,
        }
    }
}

fn ran(notices: &[crate::event_hub::Notice], session_id: &str) -> Vec<Value> {
    notices
        .iter()
        .filter(|notice| notice.kind == Some(crate::event_kind::EventKind::HarnessTriggerRan))
        .map(|notice| notice.payload["properties"].clone())
        .filter(|properties| properties["sessionId"] == session_id)
        .collect()
}

fn outcomes(notices: &[crate::event_hub::Notice], session_id: &str) -> Vec<String> {
    ran(notices, session_id)
        .iter()
        .map(|properties| {
            properties["outcome"]
                .as_str()
                .unwrap_or_default()
                .to_string()
        })
        .collect()
}

fn audited(notices: &[crate::event_hub::Notice], session_id: &str) -> Vec<(u64, String)> {
    let machine = crate::audit::MachineInfo {
        os_version: String::from("testos"),
        agent_version: String::from("0.0.0-test"),
    };
    notices
        .iter()
        .filter(|notice| notice.payload["properties"]["sessionId"] == session_id)
        .filter_map(|notice| crate::audit::map_bus_event(&notice.payload, &machine, "tui"))
        .map(|event| (event.event_id, event.details.tool_name))
        .collect()
}

fn denials(notices: &[crate::event_hub::Notice], session_id: &str, tool: &str) -> usize {
    audited(notices, session_id)
        .iter()
        .filter(|(id, name)| *id == 2001 && name == tool)
        .count()
}

fn synthetic_texts(live: &live::Live, session_id: &str) -> Vec<String> {
    session::assemble_messages(&live.world.state, &live.world.directory, session_id)
        .iter()
        .filter(|message| message["info"]["role"] == "user")
        .flat_map(|message| message["parts"].as_array().cloned().unwrap_or_default())
        .filter(|part| part["synthetic"] == true)
        .filter_map(|part| part["text"].as_str().map(str::to_string))
        .collect()
}

fn bash_states(result: &Value) -> Vec<Value> {
    result["parts"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|part| part["tool"] == "bash")
        .map(|part| part["state"].clone())
        .collect()
}

struct Case {
    name: &'static str,
    permission: Value,
    reply: Reply,
    model_ran: bool,
    trigger: &'static str,
    asks: usize,
}

fn matrix_cases() -> Vec<Case> {
    vec![
        Case {
            name: "allow",
            permission: json!({ "*": "allow" }),
            reply: Reply::Once,
            model_ran: true,
            trigger: "passed",
            asks: 0,
        },
        Case {
            name: "deny",
            permission: json!({ "*": "allow", "bash": "deny" }),
            reply: Reply::Once,
            model_ran: false,
            trigger: "denied",
            asks: 0,
        },
        Case {
            name: "ask-rejected",
            permission: json!({ "*": "allow", "bash": "ask" }),
            reply: Reply::Reject(Some(String::from("not now"))),
            model_ran: false,
            trigger: "rejected",
            asks: 1,
        },
        Case {
            name: "ask-once",
            permission: json!({ "*": "allow", "bash": "ask" }),
            reply: Reply::Once,
            model_ran: true,
            trigger: "passed",
            asks: 1,
        },
        Case {
            name: "ask-session",
            permission: json!({ "*": "allow", "bash": "ask_allow_session" }),
            reply: Reply::Always,
            model_ran: true,
            trigger: "passed",
            asks: 1,
        },
    ]
}

const BODY: &str = "echo checked
";

async fn model_call(case: &Case) -> (Value, Vec<Value>, usize) {
    let steps = vec![
        Step::Call(call("bash", json!({ "command": "sh check.sh" }))),
        Step::Text,
    ];
    let config = persona(case.permission.clone(), json!({ "version": 1 }));
    let name = format!("triggers-matrix-model-{}", case.name);
    let live = live(&name, Model::Scripted(Script::new(steps)), config).await;
    std::fs::write(Path::new(&live.world.directory).join("check.sh"), BODY)
        .unwrap_or_else(|error| panic!("{error}"));
    let (root, _) = live.ask_root("checker", "check");
    let mut events = crate::event_hub::subscribe();
    let (asks, responder) = answer_asks(live.world.directory.clone(), case.reply.clone());
    let result = drive(&live, &root).await;
    responder.abort();
    let notices = drained(&mut events);
    let states = bash_states(&result);
    assert_eq!(states.len(), 1, "{}: {result}", case.name);
    (
        states[0].clone(),
        asked(&asks),
        denials(&notices, &root, "bash"),
    )
}

async fn model_and_trigger(case: &Case) {
    let (model, model_asks, model_denials) = model_call(case).await;
    assert_eq!(
        model["status"] == "completed",
        case.model_ran,
        "{}: {model}",
        case.name
    );
    let name = format!("triggers-matrix-trigger-{}", case.name);
    let config = persona(case.permission.clone(), one_script(BODY));
    let (root, notices, trigger_asks) = trigger_alone(&name, config, case.reply.clone()).await;
    assert_eq!(
        outcomes(&notices, &root),
        vec![case.trigger.to_string()],
        "{}",
        case.name
    );
    assert_eq!(model_asks.len(), case.asks, "{}: {model_asks:?}", case.name);
    assert_eq!(
        trigger_asks.len(),
        case.asks,
        "{}: {trigger_asks:?}",
        case.name
    );
    assert!(model_asks.iter().all(|ask| {
        ask.get(crate::harness_triggers::label::LABEL_FIELD)
            .is_none()
    }));
    assert!(
        trigger_asks
            .iter()
            .all(|ask| ask[crate::harness_triggers::label::LABEL_FIELD] == LABEL),
        "{}: {trigger_asks:?}",
        case.name
    );
    let expected_denials = usize::from(case.trigger == "denied");
    assert_eq!(model_denials, expected_denials, "{}", case.name);
    assert_eq!(
        denials(&notices, &root, "bash"),
        expected_denials,
        "{}",
        case.name
    );
}

#[tokio::test(flavor = "current_thread")]
async fn a_trigger_script_meets_the_same_decision_as_a_model_call() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    for case in matrix_cases() {
        model_and_trigger(&case).await;
    }
}

async fn trigger_alone(
    name: &str,
    config: Value,
    reply: Reply,
) -> (String, Vec<crate::event_hub::Notice>, Vec<Value>) {
    let live = live(name, Model::Answer, config).await;
    let (root, _) = live.ask_root("checker", "check");
    let mut events = crate::event_hub::subscribe();
    let (asks, responder) = answer_asks(live.world.directory.clone(), reply);
    drive(&live, &root).await;
    responder.abort();
    (root, drained(&mut events), asked(&asks))
}

fn one_script(content: &str) -> Value {
    harness(
        vec![script(LINT, content)],
        vec![run_script("before_finish", LINT)],
        0,
    )
}

#[tokio::test(flavor = "current_thread")]
async fn a_read_only_persona_refuses_its_check_script_like_any_script() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let (root, notices, asks) = trigger_alone(
        "triggers-read-only",
        read_only_persona(one_script("ls\n")),
        Reply::Once,
    )
    .await;
    assert_eq!(outcomes(&notices, &root), vec![String::from("denied")]);
    assert!(asks.is_empty(), "{asks:?}");
    assert_eq!(denials(&notices, &root, "read_only_shell"), 1);
}

#[tokio::test(flavor = "current_thread")]
async fn a_script_that_writes_a_protected_place_is_denied() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let home = ellmgate_safe_remove::ScratchDir::new("triggers-protected-home")
        .unwrap_or_else(|error| panic!("{error}"));
    let body = format!(
        "export HOME='{}'\nrm -f ~/.ssh/ellmgate-harness-never-exists\n",
        slashed(&home.path().to_string_lossy())
    );
    let (root, notices, asks) = trigger_alone(
        "triggers-protected",
        persona(json!({ "*": "allow" }), one_script(&body)),
        Reply::Once,
    )
    .await;
    assert_eq!(outcomes(&notices, &root), vec![String::from("denied")]);
    assert!(asks.is_empty(), "{asks:?}");
    assert_eq!(denials(&notices, &root, "protected_location"), 1);
}

#[tokio::test(flavor = "current_thread")]
async fn a_forced_ask_in_a_script_still_asks_under_allow_everything() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let (root, notices, asks) = trigger_alone(
        "triggers-forced",
        persona(json!({ "*": "allow" }), one_script("echo token=x > .env\n")),
        Reply::Reject(Some(String::from("no"))),
    )
    .await;
    assert_eq!(outcomes(&notices, &root), vec![String::from("rejected")]);
    assert_eq!(asks.len(), 1, "{asks:?}");
    assert_eq!(asks[0][crate::harness_triggers::label::LABEL_FIELD], LABEL);
}

#[tokio::test(flavor = "current_thread")]
async fn project_checks_run_without_a_prompt_under_allow_everything() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let (root, notices, asks) = trigger_alone(
        "triggers-usability",
        persona(
            json!({ "*": "allow" }),
            one_script("cargo fmt --check && cargo test\n"),
        ),
        Reply::Reject(Some(String::from("no"))),
    )
    .await;
    assert!(asks.is_empty(), "{asks:?}");
    let ran = outcomes(&notices, &root);
    assert!(
        ran == vec![String::from("passed")] || ran == vec![String::from("failed")],
        "{ran:?}"
    );
}
