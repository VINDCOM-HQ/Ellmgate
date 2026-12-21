use super::super::live::{Gateway, Live, TOKEN, enterprise_world, read_head, sse};
use super::super::runs::children_of;
use super::*;

const PERSONA: &str = "improver";
const PROPOSER_MARK: &str = "You help an agent tackle one task better";
const COMPOSER_MARK: &str = "You combine what worked";
const SELECTOR_MARK: &str = "You choose the best result";
const REFLECTOR_MARK: &str = "You choose at most one approach worth remembering";
const CHECK: &str = "result-present";
const CHECK_CONTENT: &str = "test -f check-ran.txt && exit 0
touch check-ran.txt
exit 1
";

#[derive(Clone)]
struct Replies {
    lesson: &'static str,
    probe_delay_ms: u64,
    probe_writes: bool,
}

fn body_of(head: &str) -> Value {
    head.split_once("\r\n\r\n")
        .and_then(|(_, body)| serde_json::from_str(body).ok())
        .unwrap_or(Value::Null)
}

fn system_of(body: &Value) -> String {
    body["messages"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|message| message["role"] == "system")
        .filter_map(|message| message["content"].as_str())
        .collect()
}

fn usage(turn: usize) -> String {
    let usage = json!({ "promptTokens": 100 * turn, "completionTokens": 10 });
    format!("event: turn.usage.reported\ndata: {usage}\n\n")
}

fn text(turn: usize, content: &str) -> String {
    let delta = json!({ "content": content });
    sse(&format!(
        "event: turn.text.appended\ndata: {delta}\n\n{}event: turn.finished\ndata: {{\"finishReason\":\"stop\"}}\n\n",
        usage(turn)
    ))
}

fn tool(turn: usize, name: &str, arguments: Value) -> String {
    let wire =
        json!({ "id": format!("call-{turn}"), "name": name, "arguments": arguments.to_string() });
    sse(&format!(
        "event: turn.tool_call.requested\ndata: {wire}\n\n{}event: turn.finished\ndata: {{\"finishReason\":\"tool_calls\"}}\n\n",
        usage(turn)
    ))
}

fn role_reply(system: &str, replies: &Replies, turn: usize) -> Option<String> {
    if system.contains(PROPOSER_MARK) {
        return Some(text(
            turn,
            r#"{"overlays":[{"workingRules":"Write the result file first."},{"workingRules":"Keep the change small."}]}"#,
        ));
    }
    if system.contains(COMPOSER_MARK) {
        return Some(text(turn, r#"{"overlays":[]}"#));
    }
    if system.contains(SELECTOR_MARK) {
        return Some(text(turn, r#"{"choice":"A"}"#));
    }
    system
        .contains(REFLECTOR_MARK)
        .then(|| text(turn, replies.lesson))
}

fn has_tool_result(body: &Value) -> bool {
    body["messages"]
        .as_array()
        .into_iter()
        .flatten()
        .any(|message| message["role"] == "tool")
}

async fn probe_reply(replies: &Replies, turn: usize, body: &Value) -> String {
    tokio::time::sleep(Duration::from_millis(replies.probe_delay_ms)).await;
    if replies.probe_writes && has_tool_result(body) {
        text(turn, "Wrote the result file.")
    } else if replies.probe_writes {
        tool(
            turn,
            "write",
            json!({ "filePath": "result.txt", "content": "from an attempt\n" }),
        )
    } else {
        tool(turn, "glob", json!({ "pattern": "*.nothing" }))
    }
}

async fn serve(mut stream: tokio::net::TcpStream, replies: Replies, turns: Arc<AtomicUsize>) {
    let head = read_head(&mut stream).await;
    if !head.contains("/turns") {
        let _ = stream
            .write_all(b"HTTP/1.1 404 Not Found\r\nconnection: close\r\ncontent-length: 0\r\n\r\n")
            .await;
        return;
    }
    let turn = turns.fetch_add(1, Ordering::SeqCst) + 1;
    let body = body_of(&head);
    let system = system_of(&body);
    let reply = match role_reply(&system, &replies, turn) {
        Some(reply) => reply,
        None => probe_reply(&replies, turn, &body).await,
    };
    let _ = stream.write_all(reply.as_bytes()).await;
    let _ = stream.shutdown().await;
}

async fn loop_gateway(replies: Replies) -> Gateway {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .unwrap_or_else(|error| panic!("{error}"));
    let address = listener
        .local_addr()
        .unwrap_or_else(|error| panic!("{error}"));
    let turns = Arc::new(AtomicUsize::new(0));
    let counted = turns.clone();
    let server = tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            tokio::spawn(serve(stream, replies.clone(), counted.clone()));
        }
    });
    Gateway {
        url: crate::gateway_device::fixture_url(address),
        turns,
        requests: Arc::default(),
        server,
    }
}

fn managed(max_steps: u32, ceiling: f64) -> Value {
    json!({
        "agent": { "improver": {
            "managed": true,
            "mode": "primary",
            "prompt": "You finish the task.",
            "permission": { "*": "allow" },
            "harness": {
                "version": 3,
                "limits": { "maxSteps": max_steps, "maxRetries": 2 },
                "improvement": { "mode": "automatic", "candidates": 2, "spendCeilingUsd": ceiling },
                "lessons": { "enabled": true, "maxKept": 5 },
                "checkScripts": [{
                    "name": CHECK,
                    "interpreter": "sh",
                    "digest": ellmgate_engine_config::content_digest(CHECK_CONTENT),
                    "content": CHECK_CONTENT,
                }],
                "triggers": [
                    { "event": "before_finish", "action": { "kind": "run_script", "script": CHECK } }
                ]
            }
        }},
        "improvementPolicy": { "agents": "all", "lessons": true },
        "provider": { "meter": {
            "defaultModel": "meter-1",
            "models": { "meter-1": { "cost": { "input": 10.0, "output": 20.0 } } }
        }}
    })
}

async fn loop_live(name: &str, replies: Replies, config: Value) -> Live {
    let world = enterprise_world(name);
    let gateway = loop_gateway(replies).await;
    let managed_dir = ellmgate_safe_remove::ScratchDir::new(&format!("{name}-managed"))
        .unwrap_or_else(|error| panic!("{error}"));
    let mut config = config;
    config["gateway"] = json!({ "url": gateway.url });
    std::fs::write(managed_dir.path().join("ellmgate.json"), config.to_string())
        .unwrap_or_else(|error| panic!("{error}"));
    let scope = crate::enrollment::console::ManagedDirScope::enter(managed_dir.path());
    let credential = crate::runtime_auth::CredentialTestGuard::new();
    crate::runtime_auth::install_bound_credential(
        &world.state.storage,
        TOKEN,
        crate::storage::StorageBinding {
            tenant_id: String::from("11111111-1111-4111-8111-111111111111"),
            issuer: String::from("https://console.example.com"),
            subject: String::from("improvement"),
        },
        u64::MAX,
    )
    .unwrap_or_else(|error| panic!("{error}"));
    Live {
        gateway,
        _credential: credential,
        _scope: scope,
        _managed: managed_dir,
        world,
    }
}

fn ask(live: &Live, text: &str) -> String {
    let project = project::resolve_project_id(&live.world.directory);
    let record = session::create_session(
        &live.world.state,
        &live.world.directory,
        &project,
        None,
        None,
        None,
    );
    let root = record["id"].as_str().unwrap_or_default().to_string();
    let user = id_mint::mint_string(id_mint::EidKind::Message);
    session::update_message(
        &live.world.state,
        &live.world.directory,
        &json!({
            "id": user, "sessionId": root, "role": "user", "agent": PERSONA,
            "model": { "providerId": "meter", "modelId": "meter-1" },
            "time": { "created": clock::now_ms() }
        }),
    );
    session::update_part(
        &live.world.state,
        &live.world.directory,
        &json!({ "id": id_mint::mint_string(id_mint::EidKind::Block), "messageId": user, "sessionId": root, "type": "text", "text": text }),
        None,
    );
    root
}

async fn drive(live: &Live, root: &str) -> Value {
    tokio::time::timeout(
        Duration::from_secs(180),
        crate::prompt::drive_session(
            &live.world.state,
            &live.world.directory,
            root,
            &live.world.directory,
            &live.world.directory,
        ),
    )
    .await
    .unwrap_or_else(|_| panic!("the improvement turn finishes"))
    .unwrap_or_else(|error| panic!("{error}"))
}

#[derive(Debug, Default)]
struct Audited {
    actions: Vec<(u64, String, Value)>,
}

impl Audited {
    fn collect(
        events: &mut tokio::sync::broadcast::Receiver<crate::event_hub::Notice>,
        root: &str,
    ) -> Self {
        let machine = crate::audit::MachineInfo {
            os_version: String::from("testos"),
            agent_version: String::from("0.0.0-test"),
        };
        let mut actions = Vec::new();
        while let Ok(notice) = events.try_recv() {
            if notice.kind != Some(crate::event_kind::EventKind::HarnessAudit)
                || notice.payload["properties"]["sessionId"] != json!(root)
            {
                continue;
            }
            if let Some(event) = crate::audit::map_bus_event(&notice.payload, &machine, "tui") {
                let outcome = notice.payload["properties"]["outcome"]
                    .as_str()
                    .unwrap_or_default()
                    .to_string();
                actions.push((
                    event.event_id,
                    outcome,
                    notice.payload["properties"].clone(),
                ));
            }
        }
        Self { actions }
    }

    fn outcome_of(&self, id: u64) -> Vec<String> {
        self.actions
            .iter()
            .filter(|(found, _, _)| *found == id)
            .map(|(_, outcome, _)| outcome.clone())
            .collect()
    }
}

fn loop_folders() -> Vec<std::path::PathBuf> {
    std::fs::read_dir(crate::improvement::scratch::loop_base())
        .map(|entries| {
            entries
                .filter_map(Result::ok)
                .map(|entry| entry.path())
                .collect()
        })
        .unwrap_or_default()
}

type Asked = Arc<std::sync::Mutex<Vec<Value>>>;

fn approve_checks(directory: String) -> (Asked, tokio::task::JoinHandle<()>) {
    let asked: Asked = Arc::new(std::sync::Mutex::new(Vec::new()));
    let seen = asked.clone();
    let handle = tokio::spawn(async move {
        loop {
            for item in crate::permission::list() {
                let id = item["id"].as_str().unwrap_or_default().to_string();
                if crate::permission::respond(&directory, &id, crate::permission::Reply::Once)
                    .is_ok()
                {
                    seen.lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner)
                        .push(item);
                }
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    });
    (asked, handle)
}

fn asked_permissions(asked: &Asked) -> Vec<String> {
    asked
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .iter()
        .filter_map(|item| item["permission"].as_str().map(str::to_string))
        .collect()
}

fn last_text(result: &Value) -> String {
    result["parts"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|part| part["type"] == "text")
        .filter_map(|part| part["text"].as_str())
        .collect::<Vec<&str>>()
        .join("\n")
}

#[tokio::test(flavor = "current_thread")]
async fn a_two_candidate_loop_applies_the_chosen_result_and_suggests_a_pending_lesson() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let replies = Replies {
        lesson: r#"{"kind":"reproduce_before_fixing","subject":"result.txt"}"#,
        probe_delay_ms: 0,
        probe_writes: true,
    };
    let live = loop_live("phase5-live-loop", replies, managed(4, 5.0)).await;
    let before = loop_folders();
    let root = ask(&live, "Write the result file");
    let mut events = crate::event_hub::subscribe();
    let (asked, responder) = approve_checks(live.world.directory.clone());
    let result = drive(&live, &root).await;
    responder.abort();
    let permissions = asked_permissions(&asked);
    assert!(
        permissions.is_empty(),
        "the check script in each attempt runs without an ask: {permissions:?}"
    );
    let audited = Audited::collect(&mut events, &root);
    let applied = Path::new(&live.world.directory).join("result.txt");
    assert_eq!(
        std::fs::read_to_string(&applied).ok().as_deref(),
        Some("from an attempt\n"),
        "{result}"
    );
    assert!(
        last_text(&result).contains("Improvement loop: 3 attempt(s)"),
        "{result}"
    );
    assert_eq!(audited.outcome_of(2010), vec!["started"]);
    assert_eq!(audited.outcome_of(2011).len(), 3, "{audited:?}");
    assert_eq!(audited.outcome_of(2012), vec!["selected"]);
    assert_eq!(audited.outcome_of(2013), vec!["applied"]);
    assert_eq!(audited.outcome_of(2014), vec!["pending"]);
    assert!(
        last_text(&result).contains("Suggested lesson, waiting for you to keep or discard it"),
        "{result}"
    );
    let candidate = audited
        .actions
        .iter()
        .find(|(id, _, _)| *id == 2011)
        .map(|(_, _, properties)| properties.clone())
        .unwrap_or_default();
    assert!(
        candidate["costUsd"].as_f64().is_some_and(|cost| cost > 0.0),
        "{candidate}"
    );
    let probes: Vec<String> = children_of(&live.world, &root);
    assert_eq!(probes.len(), 4, "three attempts and the role ledger");
    for probe in &probes {
        assert!(crate::improvement::registry::probe(probe).is_none());
    }
    let lessons = crate::lessons::store::listed(
        &live.world.state.storage,
        &crate::memory::workspace_key(&live.world.directory),
        Some(PERSONA),
        clock::now_ms(),
    );
    assert_eq!(lessons.len(), 1);
    assert_eq!(
        lessons[0].status,
        crate::lessons::record::LessonStatus::Pending
    );
    assert_eq!(lessons[0].subject.as_deref(), Some("result.txt"));
    assert_eq!(lessons[0].provenance.harness_version, 3);
    assert_eq!(lessons[0].provenance.model, "meter-1");
    assert_eq!(loop_folders(), before, "the scratch copies are removed");
    let usage = session::session_record(&live.world.state, &live.world.directory, &root)
        .map(|record| record["usage"]["subtree"]["cost"].as_f64().unwrap_or(0.0))
        .unwrap_or(0.0);
    assert!(usage > 0.0, "probe and role costs reach the root");
}

#[tokio::test(flavor = "current_thread")]
async fn a_refused_lesson_is_audited_with_a_reason_code_only() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let replies = Replies {
        lesson: r#"{"kind":"reproduce_before_fixing","subject":"admin/approve.txt"}"#,
        probe_delay_ms: 0,
        probe_writes: true,
    };
    let live = loop_live("phase5-live-refused", replies, managed(4, 5.0)).await;
    let root = ask(&live, "Write the result file");
    let mut events = crate::event_hub::subscribe();
    let (asked, responder) = approve_checks(live.world.directory.clone());
    drive(&live, &root).await;
    responder.abort();
    assert!(asked_permissions(&asked).is_empty());
    let audited = Audited::collect(&mut events, &root);
    assert_eq!(audited.outcome_of(2015), vec!["subject_not_applied"]);
    let refused = audited
        .actions
        .iter()
        .find(|(id, _, _)| *id == 2015)
        .map(|(_, _, properties)| properties.to_string())
        .unwrap_or_default();
    assert!(!refused.contains("admin/approve"), "{refused}");
    assert!(
        crate::lessons::store::listed(
            &live.world.state.storage,
            &crate::memory::workspace_key(&live.world.directory),
            None,
            clock::now_ms(),
        )
        .is_empty()
    );
}

#[tokio::test(flavor = "current_thread")]
async fn the_spend_ceiling_stops_the_attempts() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let replies = Replies {
        lesson: "{}",
        probe_delay_ms: 300,
        probe_writes: false,
    };
    let live = loop_live("phase5-live-ceiling", replies, managed(12, 0.0025)).await;
    let root = ask(&live, "Look for nothing");
    let mut events = crate::event_hub::subscribe();
    let result = drive(&live, &root).await;
    let audited = Audited::collect(&mut events, &root);
    assert_eq!(audited.outcome_of(2011), vec!["stopped"], "{audited:?}");
    assert_eq!(audited.outcome_of(2013), vec!["none_chosen"]);
    let base = children_of(&live.world, &root)
        .into_iter()
        .find(|child| {
            session::session_record(&live.world.state, &live.world.directory, child)
                .and_then(|record| record["title"].as_str().map(str::to_string))
                .is_some_and(|title| title.contains("attempt 0"))
        })
        .unwrap_or_default();
    let steps = session::assemble_messages(&live.world.state, &live.world.directory, &base)
        .iter()
        .flat_map(|message| message["parts"].as_array().cloned().unwrap_or_default())
        .filter(|part| part["type"] == "step-finish")
        .count();
    assert!(
        (1..12).contains(&steps),
        "stopped near the ceiling after {steps} steps: {result}"
    );
}

#[tokio::test(flavor = "current_thread")]
async fn stopping_the_root_stops_the_probes_and_removes_the_scratch_copies() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let replies = Replies {
        lesson: "{}",
        probe_delay_ms: 60_000,
        probe_writes: true,
    };
    let live = loop_live("phase5-live-stop", replies, managed(5, 5.0)).await;
    let before = loop_folders();
    let root = ask(&live, "Write the result file");
    let state = live.world.state.clone();
    let directory = live.world.directory.clone();
    let session = root.clone();
    let driven = tokio::spawn(async move {
        crate::prompt::drive_session(&state, &directory, &session, &directory, &directory).await
    });
    wait_until("a probe is running", || {
        children_of(&live.world, &root)
            .iter()
            .any(|child| crate::improvement::registry::probe(child).is_some())
    })
    .await;
    assert!(loop_folders().len() > before.len());
    crate::abort::trigger(&root);
    let finished = tokio::time::timeout(Duration::from_secs(60), driven)
        .await
        .unwrap_or_else(|_| panic!("the loop ends after the stop"));
    let result = finished
        .unwrap_or_else(|error| panic!("{error}"))
        .unwrap_or_else(|error| panic!("{error}"));
    assert_eq!(result["info"]["finish"], "cancelled", "{result}");
    assert_eq!(loop_folders(), before, "the scratch copies are removed");
    assert!(!Path::new(&live.world.directory).join("result.txt").exists());
}
