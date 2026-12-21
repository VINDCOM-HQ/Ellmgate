use super::{Analysis, Capability, Dialect};

pub(super) fn no_scripts(_: &str) -> Option<String> {
    None
}

pub(super) fn trusted(_: &str) -> bool {
    true
}

pub(super) fn analysed(dialect: Dialect, command: &str) -> Analysis {
    super::analyse(command, dialect, &no_scripts, &trusted)
}

pub(super) fn analysed_with_scripts(
    dialect: Dialect,
    command: &str,
    scripts: &[(&str, &str)],
) -> Analysis {
    let reader = |path: &str| {
        scripts
            .iter()
            .find(|(name, _)| *name == path)
            .map(|(_, body)| (*body).to_string())
    };
    super::analyse(command, dialect, &reader, &trusted)
}

pub(super) fn analysed_with_untrusted_scripts(
    dialect: Dialect,
    command: &str,
    scripts: &[(&str, &str)],
) -> Analysis {
    let reader = |path: &str| {
        scripts
            .iter()
            .find(|(name, _)| *name == path)
            .map(|(_, body)| (*body).to_string())
    };
    super::analyse(command, dialect, &reader, &|_: &str| false)
}

pub(super) fn has(dialect: Dialect, command: &str, capability: Capability) -> bool {
    analysed(dialect, command)
        .capabilities
        .contains(&capability)
}

pub(super) fn names(dialect: Dialect, command: &str) -> Vec<&'static str> {
    analysed(dialect, command)
        .capabilities
        .iter()
        .map(|capability| capability.name())
        .collect()
}

#[derive(Debug)]
pub(super) enum Outcome {
    Decided(crate::permission::Decision),
    Prompted(String),
}

impl Outcome {
    pub(super) fn denied(&self) -> bool {
        matches!(
            self,
            Outcome::Decided(crate::permission::Decision::Denied(_))
        )
    }

    pub(super) fn allowed(&self) -> bool {
        matches!(self, Outcome::Decided(crate::permission::Decision::Allowed))
    }

    pub(super) fn prompted(&self) -> Option<&str> {
        match self {
            Outcome::Prompted(permission) => Some(permission),
            Outcome::Decided(_) => None,
        }
    }
}

pub(super) fn context(session: &str) -> crate::tools::ToolContext {
    let root = crate::test_workspace_guard::physical_temp_dir()
        .join("ellmgate-capability-gate")
        .to_string_lossy()
        .replace('\\', "/");
    crate::tools::ToolContext {
        session_id: format!("capability-{session}"),
        message_id: String::new(),
        worktree: root.clone(),
        cwd: root.clone(),
        directory: root,
    }
}

pub(super) async fn settle(
    session: &str,
    shell: &str,
    name: &str,
    input: serde_json::Value,
    ruleset: &[serde_json::Value],
) -> Outcome {
    settle_in(context(session), shell, name, input, ruleset).await
}

pub(super) async fn settle_in(
    ctx: crate::tools::ToolContext,
    shell: &str,
    name: &str,
    input: serde_json::Value,
    ruleset: &[serde_json::Value],
) -> Outcome {
    let session_id = ctx.session_id.clone();
    let directory = ctx.directory.clone();
    let shell = shell.to_string();
    let name = name.to_string();
    let ruleset = ruleset.to_vec();
    let handle = tokio::spawn(async move {
        let gate = super::gate::CallGate {
            directory: &ctx.directory,
            session_id: &ctx.session_id,
            ruleset: &ruleset,
            agent_ruleset: &[],
        };
        super::gate::authorise_call(&gate, &name, &input, &ctx, &shell)
            .await
            .unwrap_or(crate::permission::Decision::Allowed)
    });
    loop {
        if handle.is_finished() {
            return Outcome::Decided(
                handle
                    .await
                    .unwrap_or(crate::permission::Decision::Rejected(None)),
            );
        }
        let pending = crate::permission::list().into_iter().find(|item| {
            item.get("sessionId").and_then(serde_json::Value::as_str) == Some(session_id.as_str())
        });
        if let Some(item) = pending {
            let id = item["id"].as_str().unwrap_or_default().to_string();
            let permission = item["permission"].as_str().unwrap_or_default().to_string();
            let _ =
                crate::permission::respond(&directory, &id, crate::permission::Reply::Reject(None));
            let _ = handle.await;
            return Outcome::Prompted(permission);
        }
        tokio::task::yield_now().await;
    }
}

pub(super) struct Fake {
    pub scripts: Vec<(&'static str, &'static str)>,
    pub trust: super::classes::ScriptTrust,
    pub resolutions: Vec<(&'static str, super::classes::Resolution)>,
    pub repository: super::classes::RepositoryCode,
}

impl Default for Fake {
    fn default() -> Self {
        Fake {
            scripts: Vec::new(),
            trust: super::classes::ScriptTrust::CommittedBeforeSession,
            resolutions: Vec::new(),
            repository: super::classes::RepositoryCode::None,
        }
    }
}

impl super::surroundings::Surroundings for Fake {
    fn script(&self, path: &str) -> Option<String> {
        self.scripts
            .iter()
            .find(|(name, _)| *name == path)
            .map(|(_, body)| (*body).to_string())
    }

    fn trust(&self, _path: &str) -> super::classes::ScriptTrust {
        self.trust
    }

    fn resolve(&self, name: &str) -> super::classes::Resolution {
        self.resolutions
            .iter()
            .find(|(candidate, _)| *candidate == name)
            .map(|(_, resolution)| resolution.clone())
            .unwrap_or(super::classes::Resolution::ByName)
    }

    fn repository(&self, _directory: Option<&str>) -> super::classes::RepositoryCode {
        self.repository
    }
}

pub(super) fn analysed_with(dialect: Dialect, command: &str, fake: &Fake) -> Analysis {
    super::analyse_in(command, dialect, fake)
}

pub(super) fn class_names(analysis: &Analysis) -> Vec<&'static str> {
    analysis.classes.iter().map(|class| class.name()).collect()
}

pub(super) fn classes(dialect: Dialect, command: &str) -> Vec<&'static str> {
    class_names(&analysed(dialect, command))
}

pub(super) fn read_only(dialect: Dialect, command: &str) -> bool {
    analysed(dialect, command).read_only_admitted()
}

pub(super) fn controls(entries: serde_json::Value) -> super::controls::Controls {
    super::controls::from_value(Some(&entries))
}

pub(super) fn under(session: &str, entries: serde_json::Value) -> String {
    let session_id = format!("capability-{session}");
    super::controls::test_controls::set(&session_id, controls(entries));
    super::ledger::forget(&session_id);
    session.to_string()
}

pub(super) struct Fixture {
    pub name: String,
    pub allowed: Vec<String>,
    pub denied: Vec<String>,
}

fn texts(value: &serde_json::Value) -> Vec<String> {
    value
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(serde_json::Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

pub(super) fn allow_list_json() -> serde_json::Value {
    serde_json::from_str(super::controls_contract::ALLOW_LIST_TEXT).expect("the allow-list is JSON")
}

fn with_subcommands(entry: &serde_json::Value) -> Vec<&serde_json::Value> {
    let nested: Vec<&serde_json::Value> = entry["subcommands"]
        .as_array()
        .map(|items| items.iter().flat_map(with_subcommands).collect())
        .unwrap_or_default();
    std::iter::once(entry).chain(nested).collect()
}

pub(super) fn fixtures(pointer: &str) -> Vec<Fixture> {
    let list = allow_list_json();
    list.pointer(pointer)
        .and_then(serde_json::Value::as_array)
        .expect("allow-list entries")
        .iter()
        .flat_map(with_subcommands)
        .map(|entry| Fixture {
            name: entry["name"].as_str().unwrap_or_default().to_string(),
            allowed: texts(&entry["examples"]["allowed"]),
            denied: texts(&entry["examples"]["denied"]),
        })
        .collect()
}
