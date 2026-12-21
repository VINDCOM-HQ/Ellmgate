use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use crate::{AppState, clock, id_mint, project, session};

const WAIT: Duration = Duration::from_secs(60);
const TOKEN: &str = "eyJhbGciOiJFZERTQSJ9.eyJzdWIiOiJ1In0.c2ln";

#[derive(Clone)]
enum Reply {
    Answer,
    CallBash,
    CallInvalidForever,
}

struct Gateway {
    url: String,
    bodies: Arc<Mutex<Vec<Value>>>,
    server: tokio::task::JoinHandle<()>,
}

impl Drop for Gateway {
    fn drop(&mut self) {
        self.server.abort();
    }
}

fn sse(body: &str) -> String {
    format!(
        "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nconnection: close\r\ncontent-length: {}\r\n\r\n{body}",
        body.len()
    )
}

fn tool_call(turn: usize, name: &str, arguments: Value) -> String {
    let call =
        json!({ "id": format!("call-{turn}"), "name": name, "arguments": arguments.to_string() });
    sse(&format!(
        "event: turn.tool_call.requested\ndata: {call}\n\nevent: turn.finished\ndata: {{\"finishReason\":\"tool_calls\"}}\n\n"
    ))
}

fn text() -> String {
    sse(
        "event: turn.text.appended\ndata: {\"content\":\"done\"}\n\nevent: turn.finished\ndata: {\"finishReason\":\"stop\"}\n\n",
    )
}

fn reply_for(reply: &Reply, turn: usize) -> String {
    match (reply, turn) {
        (Reply::Answer, _) => text(),
        (Reply::CallBash, 1) => tool_call(turn, "bash", json!({ "command": "echo hi" })),
        (Reply::CallBash, _) => text(),
        (Reply::CallInvalidForever, _) => tool_call(
            turn,
            "invalid",
            json!({ "tool": format!("probe-{turn}"), "error": "again" }),
        ),
    }
}

async fn read_request(stream: &mut tokio::net::TcpStream) -> (String, Value) {
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 16384];
    while let Ok(read) = stream.read(&mut chunk).await {
        if read == 0 {
            break;
        }
        buffer.extend_from_slice(&chunk[..read]);
        let text = String::from_utf8_lossy(&buffer).to_string();
        let Some(split) = text.find("\r\n\r\n") else {
            continue;
        };
        let length = text[..split]
            .lines()
            .find_map(|line| {
                line.to_ascii_lowercase()
                    .strip_prefix("content-length:")
                    .and_then(|value| value.trim().parse::<usize>().ok())
            })
            .unwrap_or(0);
        if buffer.len() >= split + 4 + length {
            let body = serde_json::from_slice(&buffer[split + 4..]).unwrap_or(Value::Null);
            return (text[..split].to_string(), body);
        }
    }
    (String::new(), Value::Null)
}

async fn serve(mut stream: tokio::net::TcpStream, reply: Reply, bodies: Arc<Mutex<Vec<Value>>>) {
    let (head, body) = read_request(&mut stream).await;
    if !head.contains("/turns") {
        let _ = stream
            .write_all(b"HTTP/1.1 404 Not Found\r\nconnection: close\r\ncontent-length: 0\r\n\r\n")
            .await;
        return;
    }
    let turn = {
        let mut seen = bodies
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        seen.push(body);
        seen.len()
    };
    let _ = stream.write_all(reply_for(&reply, turn).as_bytes()).await;
    let _ = stream.shutdown().await;
}

async fn gateway(reply: Reply) -> Gateway {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .unwrap_or_else(|error| panic!("{error}"));
    let address = listener
        .local_addr()
        .unwrap_or_else(|error| panic!("{error}"));
    let bodies = Arc::new(Mutex::new(Vec::new()));
    let seen = bodies.clone();
    let server = tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            tokio::spawn(serve(stream, reply.clone(), seen.clone()));
        }
    });
    Gateway {
        url: crate::gateway_device::fixture_url(address),
        bodies,
        server,
    }
}

struct Turn {
    gateway: Gateway,
    _credential: crate::runtime_auth::CredentialTestGuard,
    _scope: crate::enrollment::console::ManagedDirScope,
    _managed: ellmgate_safe_remove::ScratchDir,
    _scratch: ellmgate_safe_remove::ScratchDir,
    state: AppState,
    directory: String,
}

fn with_test_key(storage: &std::path::Path) {
    std::fs::create_dir_all(storage).unwrap_or_else(|error| panic!("{error}"));
    std::fs::write(
        storage.join(crate::local_integrity::TEST_KEY_FILE),
        "harness-turn-test-integrity-key",
    )
    .unwrap_or_else(|error| panic!("{error}"));
}

fn install_credential(state: &AppState) -> crate::runtime_auth::CredentialTestGuard {
    let credential = crate::runtime_auth::CredentialTestGuard::new();
    crate::runtime_auth::install_bound_credential(
        &state.storage,
        TOKEN,
        crate::storage::StorageBinding {
            tenant_id: String::from("11111111-1111-4111-8111-111111111111"),
            issuer: String::from("https://console.example.com"),
            subject: String::from("harness"),
        },
        u64::MAX,
    )
    .unwrap_or_else(|error| panic!("{error}"));
    credential
}

async fn turn(name: &str, reply: Reply, managed: Value) -> Turn {
    let scratch =
        ellmgate_safe_remove::ScratchDir::new(name).unwrap_or_else(|error| panic!("{error}"));
    let storage = crate::storage::Storage::enterprise_at(scratch.path().join("storage"));
    with_test_key(&crate::delegation::seal::key_dir(&storage));
    let state = AppState {
        client: reqwest::Client::new(),
        storage,
    };
    let workspace = scratch.path().join("workspace");
    std::fs::create_dir_all(&workspace).unwrap_or_else(|error| panic!("{error}"));
    let gateway = gateway(reply).await;
    let managed_dir = ellmgate_safe_remove::ScratchDir::new(&format!("{name}-managed"))
        .unwrap_or_else(|error| panic!("{error}"));
    let mut config = managed;
    config["gateway"] = json!({ "url": gateway.url });
    std::fs::write(managed_dir.path().join("ellmgate.json"), config.to_string())
        .unwrap_or_else(|error| panic!("{error}"));
    let scope = crate::enrollment::console::ManagedDirScope::enter(managed_dir.path());
    let credential = install_credential(&state);
    Turn {
        gateway,
        _credential: credential,
        _scope: scope,
        _managed: managed_dir,
        _scratch: scratch,
        state,
        directory: workspace.to_string_lossy().into_owned(),
    }
}

impl Turn {
    fn ask(&self, agent: &str, text: &str) -> String {
        let project = project::resolve_project_id(&self.directory);
        let record =
            session::create_session(&self.state, &self.directory, &project, None, None, None);
        let root = record["id"].as_str().unwrap_or_default().to_string();
        let user = id_mint::mint_string(id_mint::EidKind::Message);
        session::update_message(
            &self.state,
            &self.directory,
            &json!({ "id": user, "sessionId": root, "role": "user", "agent": agent, "time": { "created": clock::now_ms() } }),
        );
        session::update_part(
            &self.state,
            &self.directory,
            &json!({ "id": id_mint::mint_string(id_mint::EidKind::Block), "messageId": user, "sessionId": root, "type": "text", "text": text }),
            None,
        );
        root
    }

    async fn drive(&self, session_id: &str) -> Value {
        tokio::time::timeout(
            WAIT,
            crate::prompt::drive_session(
                &self.state,
                &self.directory,
                session_id,
                &self.directory,
                &self.directory,
            ),
        )
        .await
        .unwrap_or_else(|_| panic!("the turn finishes"))
        .unwrap_or_else(|error| panic!("{error}"))
    }

    fn first_request(&self) -> Value {
        self.gateway
            .bodies
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .first()
            .cloned()
            .unwrap_or(Value::Null)
    }

    fn requests(&self) -> usize {
        self.gateway
            .bodies
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .len()
    }
}

fn offered(request: &Value) -> Vec<String> {
    request["tools"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|tool| super::tool_name(tool).to_string())
        .collect()
}

fn system(request: &Value) -> String {
    request["messages"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|message| message["role"] == "system")
        .filter_map(|message| message["content"].as_str())
        .collect::<Vec<&str>>()
        .join("\n")
}

fn tool_state(result: &Value, tool: &str) -> Value {
    result["parts"]
        .as_array()
        .and_then(|parts| parts.iter().find(|part| part["tool"] == tool))
        .map(|part| part["state"].clone())
        .unwrap_or(Value::Null)
}

fn scoped_persona(harness: Value) -> Value {
    json!({
        "agent": {
            "scoped": {
                "managed": true,
                "mode": "primary",
                "prompt": "You are the scoped persona.",
                "permission": { "*": "allow" },
                "harness": harness
            }
        }
    })
}

fn denial_published(
    events: &mut tokio::sync::broadcast::Receiver<crate::event_hub::Notice>,
    session_id: &str,
    tool: &str,
) -> bool {
    while let Ok(notice) = events.try_recv() {
        let denied = notice.kind == Some(crate::event_kind::EventKind::AgentPermissionDenied);
        let properties = &notice.payload["properties"];
        if denied && properties["sessionId"] == session_id && properties["toolName"] == tool {
            return true;
        }
    }
    false
}

fn lock() -> std::sync::MutexGuard<'static, ()> {
    crate::config_get::managed_config_test_lock()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[tokio::test(flavor = "current_thread")]
async fn a_managed_harness_narrows_the_offered_tools_and_refuses_an_unoffered_call() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let harness = json!({
        "version": 1,
        "workingRules": "Read before you answer.",
        "toolSet": ["invalid", "question", "read", "grep"],
        "toolGuidance": { "read": "Open files with read.", "bash": "Never shown." }
    });
    let turn = turn(
        "harness-turn-narrowed",
        Reply::CallBash,
        scoped_persona(harness),
    )
    .await;
    let root = turn.ask("scoped", "look around");
    let mut events = crate::event_hub::subscribe();
    let result = turn.drive(&root).await;
    let request = turn.first_request();
    let mut tools = offered(&request);
    tools.sort();
    assert_eq!(tools, vec!["grep", "invalid", "question", "read"]);
    let prompt = system(&request);
    assert!(prompt.contains("You are the scoped persona."), "{prompt}");
    assert!(prompt.contains("<agent_guidance>"), "{prompt}");
    assert!(prompt.contains("Read before you answer."), "{prompt}");
    assert!(prompt.contains("Open files with read."), "{prompt}");
    assert!(!prompt.contains("Never shown."), "{prompt}");
    let state = tool_state(&result, "bash");
    assert_eq!(state["status"], "error", "{state}");
    assert!(denial_published(&mut events, &root, "bash"));
}

#[tokio::test(flavor = "current_thread")]
async fn a_harness_step_limit_stops_the_turn() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let harness = json!({ "version": 1, "limits": { "maxSteps": 2 } });
    let turn = turn(
        "harness-turn-steps",
        Reply::CallInvalidForever,
        scoped_persona(harness),
    )
    .await;
    let root = turn.ask("scoped", "keep going");
    let mut events = crate::event_hub::subscribe();
    let result = turn.drive(&root).await;
    assert_eq!(result["info"]["finish"], "length");
    assert_eq!(turn.requests(), 2);
    assert!(denial_published(
        &mut events,
        &root,
        crate::delegation::STEPS_PERMISSION
    ));
}

#[tokio::test(flavor = "current_thread")]
async fn a_local_config_harness_is_ignored() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let local = json!({
        "agentAvailability": { "build": ["desktop"] },
        "agent": {
            "build": { "harness": { "version": 1, "toolSet": ["invalid", "question"] }, "apps": ["desktop"] }
        }
    })
    .to_string();
    let turn = turn("harness-turn-local", Reply::Answer, json!({})).await;
    let root = turn.ask("build", "hello");
    let _local = crate::config::developer_override_scope::DeveloperOverrideScope::enter(&local);
    turn.drive(&root).await;
    let tools = offered(&turn.first_request());
    assert!(tools.iter().any(|tool| tool == "bash"), "{tools:?}");
    assert!(tools.iter().any(|tool| tool == "edit"), "{tools:?}");
}

#[tokio::test(flavor = "current_thread")]
async fn the_built_in_harness_prompt_reaches_the_model() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let turn = turn("harness-turn-builtin", Reply::Answer, json!({})).await;
    let root = turn.ask("plan", "plan the change");
    turn.drive(&root).await;
    let request = turn.first_request();
    let prompt = system(&request);
    let plan = super::builtin::agent("plan").unwrap_or_else(|| panic!("plan is built in"));
    assert!(prompt.starts_with(plan.instructions.as_str()), "{prompt}");
    assert!(prompt.contains("<agent_guidance>"), "{prompt}");
    let tools = offered(&request);
    assert!(
        !tools.iter().any(|tool| tool == "office_write"),
        "{tools:?}"
    );
    assert!(tools.iter().any(|tool| tool == "plan_exit"), "{tools:?}");
}

fn mcp_inventory() -> crate::mcp_client::Inventory {
    let entry =
        crate::mcp_client::testing::tool_entry("github_issues", crate::mcp_client::Severity::Read);
    let entry = crate::mcp_client::ToolEntry {
        server_name: String::from("github"),
        ..entry
    };
    crate::mcp_client::testing::inventory_with(
        Arc::new(crate::clock::SystemClock),
        clock::now_ms(),
        3600,
        vec![("github_issues", entry)],
    )
}

#[test]
fn a_managed_persona_with_an_mcp_pattern_keeps_its_mcp_tools() {
    let _guard = lock();
    let scratch = ellmgate_safe_remove::ScratchDir::new("harness-turn-mcp")
        .unwrap_or_else(|error| panic!("{error}"));
    let managed =
        scoped_persona(json!({ "version": 1, "toolSet": ["invalid", "question", "mcp:github:*"] }));
    std::fs::write(scratch.path().join("ellmgate.json"), managed.to_string())
        .unwrap_or_else(|error| panic!("{error}"));
    let _scope = crate::enrollment::console::ManagedDirScope::enter(scratch.path());
    let directory = scratch.path().to_string_lossy().into_owned();
    let tools = crate::turn_tools::turn_tools(&directory, "scoped", &mcp_inventory(), None);
    let mut names: Vec<String> = tools
        .tool_defs
        .iter()
        .map(|tool| super::tool_name(tool).to_string())
        .collect();
    names.sort();
    assert_eq!(names, vec!["github_issues", "invalid", "question"]);
    assert!(tools.mcp_keys.contains("github_issues"));
}
