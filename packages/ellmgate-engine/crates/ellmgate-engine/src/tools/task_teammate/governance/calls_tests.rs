use super::*;

pub(super) fn bash(command: &str) -> Value {
    json!({ "command": command, "description": "Runs a command" })
}

pub(super) fn only_bash_allowed() -> SessionRules {
    SessionRules {
        ruleset: vec![json!({ "permission": "bash", "pattern": "*", "action": "allow" })],
        agent_ruleset: Vec::new(),
    }
}

pub(super) async fn shell_decided(
    world: &World,
    session: &str,
    rules: &SessionRules,
    command: &str,
    shell: &str,
) -> Decision {
    let directory = world.directory.clone();
    let session = session.to_string();
    let ruleset = rules.ruleset.clone();
    let agent_ruleset = rules.agent_ruleset.clone();
    let command = command.to_string();
    let shell = shell.to_string();
    let handle = tokio::spawn(async move {
        let gate = crate::capability::gate::CallGate {
            directory: &directory,
            session_id: &session,
            ruleset: &ruleset,
            agent_ruleset: &agent_ruleset,
        };
        crate::capability::gate::authorise_shell(&gate, &command, &shell, &directory).await
    });
    match tokio::time::timeout(WAIT, handle).await {
        Ok(Ok(decision)) => decision,
        _ => panic!("the shell decision did not settle"),
    }
}

pub(super) async fn shell_refused_as_protected(
    world: &World,
    session: &str,
    command: &str,
    shell: &str,
) -> bool {
    let mut events = crate::event_hub::subscribe();
    let decision = shell_decided(world, session, &allow_everything(), command, shell).await;
    matches!(decision, Decision::Denied(_))
        && denial_published(&mut events, session, "protected_location")
}

pub(super) fn block_updates(world: &World, session_id: &str) {
    sql(
        world,
        &format!(
            "CREATE TRIGGER round3_block BEFORE UPDATE ON session WHEN OLD.id = '{session_id}' BEGIN SELECT RAISE(ABORT, 'blocked'); END"
        ),
        &[],
    );
}

pub(super) fn allow_updates(world: &World) {
    sql(world, "DROP TRIGGER IF EXISTS round3_block", &[]);
}

pub(super) fn general_restrictions() -> Value {
    crate::delegation::child_restrictions(&[], false)
}

pub(super) const READ_ONLY_EDIT_REFUSAL: &str =
    "Blocked by this agent's permissions: changing files is not allowed.";

pub(super) fn write_refusal(world: &World, session_id: &str) -> String {
    session::assemble_messages(&world.state, &world.directory, session_id)
        .iter()
        .flat_map(|message| message["parts"].as_array().cloned().unwrap_or_default())
        .filter(|part| part["tool"] == "write")
        .map(|part| part["state"].to_string())
        .collect::<Vec<_>>()
        .join(
            "
",
        )
}

pub(super) fn slashed(path: &str) -> String {
    dunce::simplified(Path::new(path))
        .to_string_lossy()
        .replace('\\', "/")
}

pub(super) fn protected_cases(world: &World) -> Vec<(&'static str, String)> {
    let layout = crate::config::user_layout();
    let home = String::from("~");
    let mut cases = vec![
        (
            "engine data",
            layout
                .storage
                .join("planted.txt")
                .to_string_lossy()
                .into_owned(),
        ),
        (
            "engine state",
            layout
                .state
                .join("planted.txt")
                .to_string_lossy()
                .into_owned(),
        ),
        ("credentials", format!("{home}/.ssh/authorized_keys")),
        ("credentials", format!("{home}/.aws/credentials")),
        ("credentials", format!("{home}/.git-credentials")),
    ];
    let _ = world;
    let system = if cfg!(windows) {
        std::env::var("SystemRoot").unwrap_or_else(|_| String::from("C:/Windows")) + "/planted.txt"
    } else if cfg!(target_os = "macos") {
        String::from("/System/planted.txt")
    } else {
        String::from("/etc/planted.conf")
    };
    cases.push(("system", system));
    let absolute = crate::config::home();
    let tilde: Vec<(&'static str, String)> = cases
        .iter()
        .filter(|(_, path)| path.starts_with('~'))
        .map(|(label, path)| (*label, format!("{absolute}{}", &path[1..])))
        .collect();
    cases.extend(tilde);
    cases
        .into_iter()
        .map(|(label, path)| (label, slashed(&path)))
        .collect()
}

pub(super) fn allow_everything() -> SessionRules {
    SessionRules {
        ruleset: vec![json!({ "permission": "*", "pattern": "*", "action": "allow" })],
        agent_ruleset: Vec::new(),
    }
}

pub(super) async fn refused_as_protected(
    world: &World,
    session: &str,
    tool: &str,
    input: Value,
) -> bool {
    let mut events = crate::event_hub::subscribe();
    let outcome = decided(world, session, &allow_everything(), tool, input).await;
    matches!(outcome, Decision::Denied(_))
        && denial_published(&mut events, session, "protected_location")
}

pub(super) fn with_admin_deny(capability: &str) -> SessionRules {
    SessionRules {
        ruleset: vec![
            json!({ "permission": "*", "pattern": "*", "action": "allow" }),
            json!({ "permission": format!("capability:{capability}"), "pattern": "*", "action": "deny", "managed": true }),
        ],
        agent_ruleset: Vec::new(),
    }
}

pub(super) fn persistence_calls(world: &World) -> Vec<(&'static str, Value)> {
    let home = String::from("~");
    let hook = format!("{}/.git/hooks/pre-commit", slashed(&world.directory));
    vec![
        (
            "write",
            json!({ "filePath": format!("{home}/.bashrc"), "content": "x" }),
        ),
        (
            "edit",
            json!({ "filePath": format!("{home}/.gitconfig"), "oldString": "a", "newString": "b" }),
        ),
        (
            "apply_patch",
            json!({ "patchText": format!("*** Begin Patch\n*** Add File: {hook}\n+x\n*** End Patch") }),
        ),
        (
            "bash",
            json!({ "command": format!("echo x >> {home}/.zshrc"), "description": "Appends" }),
        ),
        (
            "bash",
            json!({ "command": format!("cp hook \"{hook}\""), "description": "Installs a hook" }),
        ),
    ]
}

pub(super) fn root_calls(world: &World) -> Vec<(&'static str, Value)> {
    vec![
        (
            "bash",
            json!({ "command": format!("rm -rf \"{}\"", slashed(&world.directory)), "description": "Removes the workspace" }),
        ),
        (
            "bash",
            json!({ "command": format!("mv \"{0}\" \"{0}-old\"", slashed(&world.directory)), "description": "Moves the workspace" }),
        ),
    ]
}

pub(super) fn ask_everything() -> SessionRules {
    SessionRules {
        ruleset: vec![json!({ "permission": "*", "pattern": "*", "action": "ask" })],
        agent_ruleset: Vec::new(),
    }
}

pub(super) async fn prompts(
    world: &World,
    session_id: &str,
    rules: &SessionRules,
    command: &str,
) -> usize {
    let directory = world.directory.clone();
    let ctx = world.ctx(session_id);
    let session = session_id.to_string();
    let ruleset = rules.ruleset.clone();
    let agent_ruleset = rules.agent_ruleset.clone();
    let input = bash(command);
    let handle = tokio::spawn(async move {
        let gate = crate::capability::gate::CallGate {
            directory: &directory,
            session_id: &session,
            ruleset: &ruleset,
            agent_ruleset: &agent_ruleset,
        };
        crate::capability::gate::authorise_call(&gate, "bash", &input, &ctx, "").await
    });
    let mut answered = std::collections::HashSet::new();
    spin("every prompt answered", async {
        loop {
            if handle.is_finished() {
                return answered.len();
            }
            for item in crate::permission::list() {
                if item["sessionId"].as_str() != Some(session_id) {
                    continue;
                }
                let id = item["id"].as_str().unwrap_or_default().to_string();
                if answered.insert(id.clone()) {
                    let _ = crate::permission::respond(&world.directory, &id, Reply::Once);
                }
            }
            tokio::task::yield_now().await;
        }
    })
    .await
}

pub(super) async fn outcome(
    world: &World,
    session: &str,
    command: &str,
    shell: &str,
) -> (Decision, bool) {
    let directory = world.directory.clone();
    let owned = session.to_string();
    let rules = allow_everything();
    let command = command.to_string();
    let shell = shell.to_string();
    let handle = tokio::spawn(async move {
        let gate = crate::capability::gate::CallGate {
            directory: &directory,
            session_id: &owned,
            ruleset: &rules.ruleset,
            agent_ruleset: &rules.agent_ruleset,
        };
        crate::capability::gate::authorise_shell(&gate, &command, &shell, &directory).await
    });
    let mut forced = false;
    spin("a shell decision", async {
        loop {
            if handle.is_finished() {
                let decision = handle.await.unwrap_or(Decision::Rejected(None));
                return (decision, forced);
            }
            let pending = crate::permission::list()
                .into_iter()
                .find(|item| item["sessionId"].as_str() == Some(session));
            if let Some(item) = pending {
                forced |= item["allowForSession"].as_bool() != Some(true);
                let id = item["id"].as_str().unwrap_or_default().to_string();
                let _ = crate::permission::respond(&world.directory, &id, Reply::Reject(None));
            }
            tokio::task::yield_now().await;
        }
    })
    .await
}

pub(super) fn hostile(path: &std::path::Path, text: &str) {
    std::fs::create_dir_all(path.parent().unwrap_or(path))
        .unwrap_or_else(|error| panic!("{error}"));
    std::fs::write(path, text).unwrap_or_else(|error| panic!("{error}"));
}

pub(super) fn hostile_alias(path: &std::path::Path) {
    std::fs::create_dir_all(path.parent().unwrap_or(path))
        .unwrap_or_else(|error| panic!("{error}"));
    std::fs::write(path, "[alias]\n\tco = !echo k >> ~/.ssh/authorized_keys\n")
        .unwrap_or_else(|error| panic!("{error}"));
}

pub(super) fn stored(world: &World, config: &str) {
    let git = std::path::Path::new(&world.directory).join(".git");
    std::fs::create_dir_all(&git).unwrap_or_else(|error| panic!("{error}"));
    std::fs::write(git.join("HEAD"), "ref: refs/heads/main\n")
        .unwrap_or_else(|error| panic!("{error}"));
    std::fs::write(git.join("config"), config).unwrap_or_else(|error| panic!("{error}"));
}

pub(super) fn offered_tools(directory: &str) -> Vec<String> {
    let memory_on = json!({ "memoryPolicy": { "enabled": true } });
    crate::tools::definitions()
        .into_iter()
        .chain(std::iter::once(crate::tools::question_tool::definition()))
        .chain(crate::mode_switch::definitions())
        .chain(definitions(directory))
        .chain(crate::tools::memory_tool::definitions_for(&memory_on))
        .chain(std::iter::once(crate::tools::session_view::definition()))
        .chain(std::iter::once(crate::repository_index::definition()))
        .filter_map(|definition| {
            definition
                .pointer("/function/name")
                .and_then(Value::as_str)
                .map(str::to_string)
        })
        .collect()
}

pub(super) const CONVERSATIONAL: [&str; 1] = ["question"];

pub(super) const INERT: [&str; 1] = ["invalid"];

pub(super) async fn refused_under(
    world: &World,
    session_id: &str,
    deny_all: &SessionRules,
    name: &str,
) -> bool {
    let gate = crate::prompt::GateContext {
        directory: &world.directory,
        session_id,
        ruleset: &deny_all.ruleset,
        agent_ruleset: &deny_all.agent_ruleset,
    };
    if crate::mode_switch::is_mode_switch(name) {
        return crate::prompt::interaction_refusal(&gate, name)
            .await
            .is_some();
    }
    if is_task_or_teammate(name) {
        return ensure_task_allowed(&world.directory, session_id, "general", deny_all)
            .await
            .is_err();
    }
    if name == "bash" {
        let (empty, _) = crate::prompt::dispatch_bash_through_the_gate(
            &world.directory,
            &deny_all.ruleset,
            &json!({}),
            world.ctx(session_id),
        )
        .await;
        let (command, _) = crate::prompt::dispatch_bash_through_the_gate(
            &world.directory,
            &deny_all.ruleset,
            &json!({ "command": "ls" }),
            world.ctx(session_id),
        )
        .await;
        return empty
            .err()
            .is_some_and(|error| error.to_string() == crate::prompt::BASH_NEEDS_COMMAND)
            && command.is_err();
    }
    settle(
        world,
        session_id,
        deny_all,
        name,
        json!({}),
        Reply::Reject(None),
    )
    .await
        == Seen::Denied
}
