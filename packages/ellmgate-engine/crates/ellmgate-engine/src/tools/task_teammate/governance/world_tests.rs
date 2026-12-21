use super::*;

pub(super) struct World {
    pub(super) _scratch: ellmgate_safe_remove::ScratchDir,
    pub(super) state: AppState,
    pub(super) directory: String,
}

pub(super) fn with_test_key(storage: &std::path::Path) {
    std::fs::create_dir_all(storage).unwrap_or_else(|error| panic!("{error}"));
    std::fs::write(
        storage.join(crate::local_integrity::TEST_KEY_FILE),
        "governance-test-integrity-key",
    )
    .unwrap_or_else(|error| panic!("{error}"));
}

pub(super) fn world(name: &str) -> World {
    let scratch =
        ellmgate_safe_remove::ScratchDir::new(name).unwrap_or_else(|error| panic!("{error}"));
    with_test_key(&scratch.path().join("storage"));
    let state = AppState {
        client: reqwest::Client::new(),
        storage: crate::storage::Storage::at(scratch.path().join("storage")),
    };
    let directory = scratch.path().to_string_lossy().into_owned();
    World {
        _scratch: scratch,
        state,
        directory,
    }
}

impl World {
    pub(super) fn root(&self, agent: &str) -> (String, String) {
        let project = project::resolve_project_id(&self.directory);
        let record =
            session::create_session(&self.state, &self.directory, &project, None, None, None);
        let id = record["id"].as_str().unwrap_or_default().to_string();
        let message_id = self.speak(&id, agent);
        (id, message_id)
    }

    pub(super) fn speak(&self, session_id: &str, agent: &str) -> String {
        let message_id = id_mint::mint_string(id_mint::EidKind::Message);
        session::update_message(
            &self.state,
            &self.directory,
            &json!({
                "id": message_id,
                "sessionId": session_id,
                "role": "assistant",
                "agent": agent,
                "time": { "created": clock::now_ms() },
            }),
        );
        message_id
    }

    pub(super) async fn delegate(
        &self,
        parent: (&str, &str),
        child_agent: &str,
        title: &str,
    ) -> String {
        let (parent_id, message_id) = parent;
        let delegator = delegator(&self.state, &self.directory, parent_id, message_id)
            .unwrap_or_else(|error| panic!("{error}"));
        let agent_value = agent::agent_get(&self.directory, child_agent)
            .unwrap_or_else(|| panic!("{child_agent} is a known agent"));
        open_child(
            &self.state,
            &self.directory,
            &ChildRequest {
                parent_session_id: parent_id,
                delegator: &delegator,
                agent_value: &agent_value,
                title: title.to_string(),
                task_id: None,
            },
        )
        .await
        .unwrap_or_else(|error| panic!("{error}"))
    }

    pub(super) fn amend(&self, session_id: &str, change: impl Fn(&mut Value)) {
        let key_dir = crate::delegation::seal::key_dir(&self.state.storage);
        session::modify_session(&self.state, &self.directory, session_id, &mut |record| {
            change(record);
            *record = crate::delegation::seal::seal(&key_dir, record.take());
            true
        });
    }

    pub(super) fn rules(&self, session_id: &str, agent: &str) -> SessionRules {
        delegation::govern(&self.state, &self.directory, session_id, agent)
    }

    pub(super) fn ctx(&self, session_id: &str) -> crate::tools::ToolContext {
        crate::tools::ToolContext {
            session_id: session_id.to_string(),
            message_id: String::new(),
            worktree: self.directory.clone(),
            cwd: self.directory.clone(),
            directory: self.directory.clone(),
        }
    }

    pub(super) fn session_count(&self) -> usize {
        self.state
            .storage
            .repository()
            .and_then(|repository| repository.all_sessions())
            .map(|sessions| sessions.len())
            .unwrap_or_default()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Caller {
    Primary,
    Task,
    Teammate,
    SubtaskCommand,
    Background,
    Nested,
}

pub(super) struct Cast {
    pub(super) sessions: Vec<(Caller, String, &'static str)>,
    pub(super) root: String,
}

pub(super) async fn cast(world: &World) -> Cast {
    let (root, root_message) = world.root("build");
    let mut sessions = vec![(Caller::Primary, root.clone(), "build")];
    for (caller, title) in [
        (Caller::Task, "Look around (@general subagent)"),
        (Caller::Teammate, "Teammate: half (@general)"),
        (Caller::SubtaskCommand, "/review (@general subagent)"),
        (Caller::Background, "Background: sweep (@general subagent)"),
    ] {
        let child = world
            .delegate((&root, &root_message), "general", title)
            .await;
        sessions.push((caller, child, "general"));
    }
    let task_child = sessions[1].1.clone();
    let task_message = world.speak(&task_child, "general");
    let nested = world
        .delegate(
            (&task_child, &task_message),
            "general",
            "Deeper (@general subagent)",
        )
        .await;
    sessions.push((Caller::Nested, nested, "general"));
    Cast { sessions, root }
}

pub(super) fn under_policy<T>(policy: &str, name: &str, run: impl FnOnce() -> T) -> T {
    let _guard = crate::config_get::managed_config_test_lock()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let dir = crate::test_workspace_guard::physical_temp_dir().join(format!(
        "ellmgate-governance-policy-{name}-{}",
        std::process::id()
    ));
    std::fs::create_dir_all(&dir).unwrap_or_else(|error| panic!("{error}"));
    std::fs::write(dir.join("ellmgate.json"), policy).unwrap_or_else(|error| panic!("{error}"));
    let scope = crate::enrollment::console::ManagedDirScope::enter(&dir);
    let result = run();
    drop(scope);
    std::fs::remove_dir_all(&dir).ok();
    result
}

pub(super) fn govern_all(
    world: &World,
    cast: &Cast,
    policy: &str,
    name: &str,
) -> Vec<(Caller, String, SessionRules)> {
    under_policy(policy, name, || {
        cast.sessions
            .iter()
            .map(|(caller, id, agent)| (*caller, id.clone(), world.rules(id, agent)))
            .collect()
    })
}

pub(super) async fn spin<T>(what: &str, wait: impl std::future::Future<Output = T>) -> T {
    match tokio::time::timeout(std::time::Duration::from_secs(30), wait).await {
        Ok(value) => value,
        Err(_) => panic!("timed out waiting for {what}"),
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Seen {
    Allowed,
    Denied,
    Rejected,
    Asked { for_session: bool },
}

pub(super) async fn settle(
    world: &World,
    session_id: &str,
    rules: &SessionRules,
    tool: &str,
    input: Value,
    reply: Reply,
) -> Seen {
    let directory = world.directory.clone();
    let ctx = world.ctx(session_id);
    let session = session_id.to_string();
    let ruleset = rules.ruleset.clone();
    let agent_ruleset = rules.agent_ruleset.clone();
    let name = tool.to_string();
    let handle = tokio::spawn(async move {
        let gate = crate::capability::gate::CallGate {
            directory: &directory,
            session_id: &session,
            ruleset: &ruleset,
            agent_ruleset: &agent_ruleset,
        };
        crate::capability::gate::authorise_call(&gate, &name, &input, &ctx, "")
            .await
            .unwrap_or(Decision::Allowed)
    });
    let mut asked = None;
    spin("a settled decision", async {
        loop {
            if handle.is_finished() {
                let decision = handle.await.unwrap_or(Decision::Rejected(None));
                return match (asked, decision) {
                    (Some(for_session), _) => Seen::Asked { for_session },
                    (None, Decision::Allowed) => Seen::Allowed,
                    (None, Decision::Denied(_)) => Seen::Denied,
                    (None, Decision::Rejected(_)) => Seen::Rejected,
                };
            }
            let pending = crate::permission::list()
                .into_iter()
                .find(|item| item["sessionId"].as_str() == Some(session_id));
            if let Some(item) = pending {
                asked = Some(item["allowForSession"].as_bool() == Some(true));
                let id = item["id"].as_str().unwrap_or_default().to_string();
                let _ = crate::permission::respond(&world.directory, &id, reply.clone());
            }
            tokio::task::yield_now().await;
        }
    })
    .await
}

pub(super) fn fetch() -> Value {
    json!({ "url": "https://example.com/page", "format": "text" })
}

pub(super) fn denial_published(
    events: &mut tokio::sync::broadcast::Receiver<crate::event_hub::Notice>,
    session_id: &str,
    tool: &str,
) -> bool {
    denial_published_any(events, session_id, &[tool])
}

pub(super) fn denial_published_any(
    events: &mut tokio::sync::broadcast::Receiver<crate::event_hub::Notice>,
    session_id: &str,
    tools: &[&str],
) -> bool {
    loop {
        let notice = match events.try_recv() {
            Ok(notice) => notice,
            Err(tokio::sync::broadcast::error::TryRecvError::Lagged(_)) => continue,
            Err(_) => return false,
        };
        let denied = matches!(
            notice.kind,
            Some(
                crate::event_kind::EventKind::AgentPermissionDenied
                    | crate::event_kind::EventKind::EnterprisePermissionDenied
            )
        );
        let properties = &notice.payload["properties"];
        let named = tools
            .iter()
            .any(|tool| properties["toolName"].as_str() == Some(tool));
        if denied && properties["sessionId"] == session_id && named {
            let machine = crate::audit::MachineInfo {
                os_version: String::from("testos"),
                agent_version: String::from("0.0.0-test"),
            };
            return crate::audit::map_bus_event(&notice.payload, &machine, "tui")
                .is_some_and(|event| event.event_id == 2001);
        }
    }
}

pub(super) const WAIT: Duration = Duration::from_secs(30);

pub(super) fn database(world: &World) -> PathBuf {
    crate::delegation::seal::key_dir(&world.state.storage)
        .join("local")
        .join("ellmgate.db")
}

pub(super) fn sql(world: &World, statement: &str, params: &[&dyn rusqlite::ToSql]) {
    let connection =
        rusqlite::Connection::open(database(world)).unwrap_or_else(|error| panic!("{error}"));
    connection
        .execute(statement, params)
        .unwrap_or_else(|error| panic!("{error}"));
}

pub(super) fn approve_everything(
    directory: String,
    session_id: String,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        loop {
            for item in crate::permission::list() {
                if item["sessionId"].as_str() == Some(session_id.as_str()) {
                    let id = item["id"].as_str().unwrap_or_default().to_string();
                    let _ = crate::permission::respond(&directory, &id, Reply::Once);
                }
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
}

pub(super) async fn finished(
    events: &mut tokio::sync::broadcast::Receiver<crate::event_hub::Notice>,
    session_id: &str,
) -> bool {
    tokio::time::timeout(WAIT, async {
        loop {
            match events.recv().await {
                Ok(notice)
                    if matches!(
                        notice.kind,
                        Some(
                            crate::event_kind::EventKind::BackgroundTaskFinished
                                | crate::event_kind::EventKind::BackgroundTaskFailed
                        )
                    ) && notice.payload["properties"]["sessionId"] == json!(session_id) =>
                {
                    return true;
                }
                Ok(_) | Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {}
                Err(tokio::sync::broadcast::error::RecvError::Closed) => return false,
            }
        }
    })
    .await
    .unwrap_or(false)
}

pub(super) async fn wait_until(what: &str, check: impl Fn() -> bool) {
    let waited = tokio::time::timeout(Duration::from_secs(20), async {
        while !check() {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await;
    assert!(waited.is_ok(), "timed out waiting until {what}");
}

pub(super) fn refusal_audited(
    events: &mut tokio::sync::broadcast::Receiver<crate::event_hub::Notice>,
    session_id: &str,
    tool: &str,
) -> bool {
    denial_published(events, session_id, tool)
}

pub(super) async fn decided(
    world: &World,
    session_id: &str,
    rules: &SessionRules,
    tool: &str,
    input: Value,
) -> Decision {
    let directory = world.directory.clone();
    let ctx = world.ctx(session_id);
    let session = session_id.to_string();
    let ruleset = rules.ruleset.clone();
    let agent_ruleset = rules.agent_ruleset.clone();
    let name = tool.to_string();
    let handle = tokio::spawn(async move {
        let gate = crate::capability::gate::CallGate {
            directory: &directory,
            session_id: &session,
            ruleset: &ruleset,
            agent_ruleset: &agent_ruleset,
        };
        crate::capability::gate::authorise_call(&gate, &name, &input, &ctx, "")
            .await
            .unwrap_or(Decision::Allowed)
    });
    spin("a decision", async {
        while !handle.is_finished() {
            if let Some(item) = crate::permission::list()
                .into_iter()
                .find(|item| item["sessionId"].as_str() == Some(session_id))
            {
                let id = item["id"].as_str().unwrap_or_default().to_string();
                let _ = crate::permission::respond(&world.directory, &id, Reply::Once);
            }
            tokio::task::yield_now().await;
        }
    })
    .await;
    handle.await.unwrap_or(Decision::Rejected(None))
}

pub(super) fn elevated(
    mode: ellmgate_engine_config::ElevatedMode,
) -> crate::elevated_execution::Assessment {
    crate::elevated_execution::Assessment {
        privilege: ellmgate_local_storage::privilege::Privilege {
            elevated: true,
            kinds: vec![ellmgate_local_storage::privilege::PrivilegeKind::Administrators],
        },
        effective: mode,
        source: crate::elevated_execution::Source::Default,
    }
}
