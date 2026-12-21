use super::*;

pub(super) const QUEUE_CAP: usize = crate::delegation::MAX_QUEUED_SUBAGENTS;

pub(super) const TOKEN: &str = "eyJhbGciOiJFZERTQSJ9.eyJzdWIiOiJ1In0.c2ln";

#[derive(Clone)]
pub(super) enum Model {
    Loop,
    Hang,
    Answer,
    Scripted(Arc<Script>),
    Metered(Arc<Script>),
}

pub(super) enum Step {
    Gated(Value),
    Call(Value),
    Text,
}

pub(super) struct Script {
    pub(super) steps: Vec<Step>,
    pub(super) gate: tokio::sync::Semaphore,
}

impl Script {
    pub(super) fn new(steps: Vec<Step>) -> Arc<Self> {
        Arc::new(Self {
            steps,
            gate: tokio::sync::Semaphore::new(0),
        })
    }

    pub(super) fn open(&self) {
        self.gate.add_permits(1024);
    }
}

pub(super) fn call(name: &str, arguments: Value) -> Value {
    json!({ "name": name, "arguments": arguments })
}

pub(super) fn tool_reply(turn: usize, planned: &Value) -> String {
    let wire = json!({
        "id": format!("call-{turn}"),
        "name": planned["name"],
        "arguments": planned["arguments"].to_string(),
    });
    sse(&format!(
        "event: turn.tool_call.requested\ndata: {wire}\n\nevent: turn.finished\ndata: {{\"finishReason\":\"tool_calls\"}}\n\n"
    ))
}

pub(super) fn text_reply() -> String {
    sse(
        "event: turn.text.appended\ndata: {\"content\":\"done\"}\n\nevent: turn.finished\ndata: {\"finishReason\":\"stop\"}\n\n",
    )
}

pub(super) async fn scripted_reply(script: &Script, turn: usize) -> String {
    match script.steps.get(turn.saturating_sub(1)) {
        Some(Step::Gated(planned)) => {
            if let Ok(permit) = script.gate.acquire().await {
                permit.forget();
            }
            tool_reply(turn, planned)
        }
        Some(Step::Call(planned)) => tool_reply(turn, planned),
        Some(Step::Text) | None => text_reply(),
    }
}

pub(super) fn usage_event(turn: usize) -> String {
    let usage = json!({ "promptTokens": 100 * turn, "completionTokens": 10 * turn });
    format!(
        "event: turn.usage.reported
data: {usage}

"
    )
}

pub(super) fn metered_reply(script: &Script, turn: usize) -> String {
    let (event, reason) = match script.steps.get(turn.saturating_sub(1)) {
        Some(Step::Gated(planned) | Step::Call(planned)) => {
            let wire = json!({
                "id": format!("call-{turn}"),
                "name": planned["name"],
                "arguments": planned["arguments"].to_string(),
            });
            (
                format!(
                    "event: turn.tool_call.requested
data: {wire}

"
                ),
                "tool_calls",
            )
        }
        Some(Step::Text) | None => (
            String::from(
                "event: turn.text.appended
data: {\"content\":\"done\"}

",
            ),
            "stop",
        ),
    };
    sse(&format!(
        "{event}{}event: turn.finished
data: {{\"finishReason\":\"{reason}\"}}

",
        usage_event(turn)
    ))
}

pub(super) type Requests = Arc<std::sync::Mutex<Vec<String>>>;

pub(super) struct Gateway {
    pub(super) url: String,
    pub(super) turns: Arc<AtomicUsize>,
    pub(super) requests: Requests,
    pub(super) server: tokio::task::JoinHandle<()>,
}

impl Drop for Gateway {
    fn drop(&mut self) {
        self.server.abort();
    }
}

pub(super) async fn read_head(stream: &mut tokio::net::TcpStream) -> String {
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 8192];
    while let Ok(read) = stream.read(&mut chunk).await {
        if read == 0 {
            break;
        }
        buffer.extend_from_slice(&chunk[..read]);
        let text = String::from_utf8_lossy(&buffer).to_string();
        if let Some(split) = text.find("\r\n\r\n") {
            let length = text[..split]
                .lines()
                .find_map(|line| {
                    line.to_ascii_lowercase()
                        .strip_prefix("content-length:")
                        .and_then(|value| value.trim().parse::<usize>().ok())
                })
                .unwrap_or(0);
            if buffer.len() >= split + 4 + length {
                return text;
            }
        }
    }
    String::new()
}

pub(super) fn sse(body: &str) -> String {
    format!(
        "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nconnection: close\r\ncontent-length: {}\r\n\r\n{body}",
        body.len()
    )
}

pub(super) fn reply_for(model: &Model, turn: usize) -> String {
    match model {
        Model::Loop => {
            let arguments =
                json!({ "tool": format!("probe-{turn}"), "error": format!("step {turn}") })
                    .to_string();
            let call =
                json!({ "id": format!("call-{turn}"), "name": "invalid", "arguments": arguments });
            sse(&format!(
                "event: turn.tool_call.requested\ndata: {call}\n\nevent: turn.finished\ndata: {{\"finishReason\":\"tool_calls\"}}\n\n"
            ))
        }
        Model::Answer | Model::Hang | Model::Scripted(_) | Model::Metered(_) => text_reply(),
    }
}

pub(super) async fn serve(
    mut stream: tokio::net::TcpStream,
    model: Model,
    turns: Arc<AtomicUsize>,
    requests: Requests,
) {
    let head = read_head(&mut stream).await;
    if !head.contains("/turns") {
        let _ = stream
            .write_all(b"HTTP/1.1 404 Not Found\r\nconnection: close\r\ncontent-length: 0\r\n\r\n")
            .await;
        return;
    }
    requests
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .push(head);
    let turn = turns.fetch_add(1, Ordering::SeqCst) + 1;
    let reply = match &model {
        Model::Hang => std::future::pending::<String>().await,
        Model::Scripted(script) => scripted_reply(script, turn).await,
        Model::Metered(script) => metered_reply(script, turn),
        other => reply_for(other, turn),
    };
    let _ = stream.write_all(reply.as_bytes()).await;
    let _ = stream.shutdown().await;
}

pub(super) async fn gateway(model: Model) -> Gateway {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .unwrap_or_else(|error| panic!("{error}"));
    let address = listener
        .local_addr()
        .unwrap_or_else(|error| panic!("{error}"));
    let turns = Arc::new(AtomicUsize::new(0));
    let requests = Requests::default();
    let counted = turns.clone();
    let recorded = requests.clone();
    let server = tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            tokio::spawn(serve(
                stream,
                model.clone(),
                counted.clone(),
                recorded.clone(),
            ));
        }
    });
    Gateway {
        url: crate::gateway_device::fixture_url(address),
        turns,
        requests,
        server,
    }
}

pub(super) struct Live {
    pub(super) gateway: Gateway,
    pub(super) _credential: crate::runtime_auth::CredentialTestGuard,
    pub(super) _scope: crate::enrollment::console::ManagedDirScope,
    pub(super) _managed: ellmgate_safe_remove::ScratchDir,
    pub(super) world: World,
}

pub(super) fn enterprise_world(name: &str) -> World {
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
    let directory = workspace.to_string_lossy().into_owned();
    World {
        _scratch: scratch,
        state,
        directory,
    }
}

pub(super) async fn live(name: &str, model: Model, policy: Value) -> Live {
    let world = enterprise_world(name);
    let gateway = gateway(model).await;
    let managed = ellmgate_safe_remove::ScratchDir::new(&format!("{name}-managed"))
        .unwrap_or_else(|error| panic!("{error}"));
    let mut config = policy;
    config["gateway"] = json!({ "url": gateway.url });
    std::fs::write(managed.path().join("ellmgate.json"), config.to_string())
        .unwrap_or_else(|error| panic!("{error}"));
    let scope = crate::enrollment::console::ManagedDirScope::enter(managed.path());
    let credential = crate::runtime_auth::CredentialTestGuard::new();
    crate::runtime_auth::install_bound_credential(
        &world.state.storage,
        TOKEN,
        crate::storage::StorageBinding {
            tenant_id: String::from("11111111-1111-4111-8111-111111111111"),
            issuer: String::from("https://console.example.com"),
            subject: String::from("governance"),
        },
        u64::MAX,
    )
    .unwrap_or_else(|error| panic!("{error}"));
    Live {
        gateway,
        _credential: credential,
        _scope: scope,
        _managed: managed,
        world,
    }
}

impl Live {
    pub(super) fn ask_root(&self, agent: &str, text: &str) -> (String, String) {
        let (root, message) = self.world.root(agent);
        let user = id_mint::mint_string(id_mint::EidKind::Message);
        session::update_message(
            &self.world.state,
            &self.world.directory,
            &json!({ "id": user, "sessionId": root, "role": "user", "agent": agent, "time": { "created": clock::now_ms() } }),
        );
        session::update_part(
            &self.world.state,
            &self.world.directory,
            &json!({ "id": id_mint::mint_string(id_mint::EidKind::Block), "messageId": user, "sessionId": root, "type": "text", "text": text }),
            None,
        );
        (root, message)
    }

    pub(super) async fn task(
        &self,
        parent: (&str, &str),
        input: Value,
    ) -> anyhow::Result<crate::tools::ToolResult> {
        execute_task(
            &self.world.state,
            &self.world.directory,
            parent.0,
            &self.world.directory,
            &self.world.directory,
            parent.1,
            &input,
        )
        .await
    }
}

impl Live {
    pub(super) fn say(&self, session_id: &str, agent: &str, text: &str) {
        let user = id_mint::mint_string(id_mint::EidKind::Message);
        session::update_message(
            &self.world.state,
            &self.world.directory,
            &json!({ "id": user, "sessionId": session_id, "role": "user", "agent": agent, "time": { "created": clock::now_ms() } }),
        );
        session::update_part(
            &self.world.state,
            &self.world.directory,
            &json!({ "id": id_mint::mint_string(id_mint::EidKind::Block), "messageId": user, "sessionId": session_id, "type": "text", "text": text }),
            None,
        );
    }
}

pub(super) fn background(description: &str) -> Value {
    json!({ "subagent_type": "general", "prompt": "work", "description": description, "background": true })
}

pub(super) fn task_id_of(result: &crate::tools::ToolResult) -> String {
    result
        .output
        .lines()
        .next()
        .and_then(|line| line.strip_prefix("task_id: "))
        .map(|id| id.split_whitespace().next().unwrap_or_default().to_string())
        .unwrap_or_default()
}

pub(super) fn resume_request<'a>(
    delegator: &'a Delegator,
    agent_value: &'a Value,
    parent: &'a str,
    task_id: &'a str,
) -> ChildRequest<'a> {
    ChildRequest {
        parent_session_id: parent,
        delegator,
        agent_value,
        title: String::from("Again"),
        task_id: Some(task_id),
    }
}

pub(super) fn move_on_disk(world: &World, session_id: &str, new_parent: &str) {
    let database = crate::delegation::seal::key_dir(&world.state.storage)
        .join("local")
        .join("ellmgate.db");
    let connection =
        rusqlite::Connection::open(&database).unwrap_or_else(|error| panic!("{error}"));
    let changed = connection
        .execute(
            "UPDATE session SET parent_id = ?1 WHERE id = ?2",
            rusqlite::params![new_parent, session_id],
        )
        .unwrap_or_else(|error| panic!("{error}"));
    assert_eq!(changed, 1);
    let moved = session::session_record(&world.state, &world.directory, session_id)
        .and_then(|record| record["parentId"].as_str().map(str::to_string));
    assert_eq!(moved.as_deref(), Some(new_parent));
}

pub(super) async fn resume(
    world: &World,
    parent: (&str, &str),
    task_id: &str,
) -> anyhow::Result<String> {
    let delegator = delegator(&world.state, &world.directory, parent.0, parent.1)?;
    let general = agent::agent_get(&world.directory, "general").unwrap_or_default();
    open_child(
        &world.state,
        &world.directory,
        &resume_request(&delegator, &general, parent.0, task_id),
    )
    .await
}

pub(super) async fn child_of_build(world: &World) -> (String, String) {
    let (root, message) = world.root("build");
    let child = world
        .delegate((&root, &message), "general", "Work (@general subagent)")
        .await;
    (root, child)
}

pub(super) async fn fails_closed(world: &World, child: &str) {
    let message = world.speak(child, "general");
    let mut events = crate::event_hub::subscribe();
    let refused = delegator(&world.state, &world.directory, child, &message);
    assert_eq!(
        refused.err().map(|error| error.to_string()),
        Some(crate::delegation::integrity_message())
    );
    assert!(denial_published(
        &mut events,
        child,
        crate::delegation::INTEGRITY_PERMISSION
    ));
    let rules = world.rules(child, "general");
    assert_eq!(crate::delegation::approval_session(child), child);
    let write = json!({ "filePath": format!("{}/x.txt", world.directory), "content": "x" });
    assert_eq!(
        settle(world, child, &rules, "write", write, Reply::Reject(None)).await,
        Seen::Denied
    );
}
