use super::*;

pub(super) fn approve_all(directory: String) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        loop {
            for item in crate::permission::list() {
                let id = item["id"].as_str().unwrap_or_default().to_string();
                let _ = crate::permission::respond(&directory, &id, Reply::Once);
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
}

pub(super) fn children_of(world: &World, parent: &str) -> Vec<String> {
    world
        .state
        .storage
        .repository()
        .and_then(|repository| repository.all_sessions())
        .unwrap_or_default()
        .into_iter()
        .filter(|stored| stored.record["parentId"].as_str() == Some(parent))
        .filter_map(|stored| stored.record["id"].as_str().map(str::to_string))
        .collect()
}

pub(super) fn scope_denials(
    events: &mut tokio::sync::broadcast::Receiver<crate::event_hub::Notice>,
    session_id: &str,
) -> Vec<String> {
    let mut tools = Vec::new();
    while let Ok(notice) = events.try_recv() {
        let properties = &notice.payload["properties"];
        let denied = notice.kind == Some(crate::event_kind::EventKind::AgentPermissionDenied);
        let scoped = properties["toolName"] == crate::delegation::SCOPE_PERMISSION
            || properties["matchedRule"]
                .as_str()
                .is_some_and(|rule| rule.contains(crate::delegation::SCOPE_MARKER));
        if denied && scoped && properties["sessionId"] == session_id {
            tools.push(
                properties["toolName"]
                    .as_str()
                    .unwrap_or_default()
                    .to_string(),
            );
        }
    }
    tools
}

pub(super) fn scoped_task(scope: &[&str]) -> Value {
    json!({ "subagent_type": "general", "prompt": "work", "description": "scoped", "scope": scope })
}

pub(super) fn scoped_background(description: &str, scope: &[&str]) -> Value {
    json!({ "subagent_type": "general", "prompt": "work", "description": description, "scope": scope, "background": true })
}

pub(super) async fn drive_root(live: &live::Live, root: &str) -> Value {
    let responder = approve_all(live.world.directory.clone());
    let driven = tokio::time::timeout(
        Duration::from_secs(120),
        crate::prompt::drive_session(
            &live.world.state,
            &live.world.directory,
            root,
            &live.world.directory,
            &live.world.directory,
        ),
    )
    .await;
    responder.abort();
    driven
        .unwrap_or_else(|_| panic!("the root turn finishes"))
        .unwrap_or_else(|error| panic!("{error}"))
}

pub(super) async fn scoped_child(world: &World, scope: &[&str]) -> (String, String) {
    scoped_child_of(world, "build", scope).await
}

pub(super) async fn scoped_child_of(
    world: &World,
    root_agent: &str,
    scope: &[&str],
) -> (String, String) {
    let (root, message) = world.root(root_agent);
    let delegator = delegator(&world.state, &world.directory, &root, &message)
        .unwrap_or_else(|error| panic!("{error}"));
    let general = agent::agent_get(&world.directory, "general").unwrap_or_default();
    let scope: Vec<String> = scope.iter().map(|entry| (*entry).to_string()).collect();
    let child = open_scoped_child(
        &world.state,
        &world.directory,
        &ChildRequest {
            parent_session_id: &root,
            delegator: &delegator,
            agent_value: &general,
            title: String::from("Scoped (@general subagent)"),
            task_id: None,
        },
        &scope::ChildScope {
            globs: &scope,
            worktree: &world.directory,
        },
    )
    .await
    .unwrap_or_else(|error| panic!("{error}"));
    (root, child)
}
