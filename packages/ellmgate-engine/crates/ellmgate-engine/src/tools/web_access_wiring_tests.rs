use std::path::PathBuf;

use serde_json::{Value, json};

use super::{ToolContext, bash, web_policy, webfetch};

pub(crate) struct GovernedWorkspace {
    root: PathBuf,
    project: PathBuf,
    _managed: crate::enrollment::console::ManagedDirScope,
    _lock: std::sync::MutexGuard<'static, ()>,
}

impl GovernedWorkspace {
    pub(crate) fn new(name: &str, policy: Value) -> Self {
        let lock = crate::config_get::managed_config_test_lock()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let root = std::env::temp_dir()
            .canonicalize()
            .expect("canonical temp dir")
            .join(format!("ellmgate-web-wiring-{name}-{}", std::process::id()));
        std::fs::remove_dir_all(&root).ok();
        let project = root.join("project");
        let managed = root.join("managed");
        std::fs::create_dir_all(&project).expect("create project dir");
        std::fs::create_dir_all(&managed).expect("create managed dir");
        let config = json!({ "webSearch": policy }).to_string();
        let managed_config = json!({
            "webSearch": policy,
            "elevatedExecution": crate::elevated_execution::escalation_follows_controls_for_test(),
        })
        .to_string();
        std::fs::write(managed.join("ellmgate.json"), &managed_config)
            .expect("write managed config");
        std::fs::write(project.join("ellmgate.json"), &config).expect("write project config");
        let managed_scope = crate::enrollment::console::ManagedDirScope::enter(&managed);
        let workspace = Self {
            root,
            project,
            _managed: managed_scope,
            _lock: lock,
        };
        assert!(
            web_policy::web_policy_value(&workspace.directory()).is_some(),
            "the governed workspace must deliver its webSearch policy to the tools"
        );
        workspace
    }

    pub(crate) fn directory(&self) -> String {
        self.project.to_string_lossy().into_owned()
    }

    fn ctx(&self, session_id: &str) -> ToolContext {
        let directory = self.directory();
        ToolContext {
            session_id: session_id.to_string(),
            message_id: String::new(),
            worktree: directory.clone(),
            cwd: directory.clone(),
            directory,
        }
    }
}

impl Drop for GovernedWorkspace {
    fn drop(&mut self) {
        std::fs::remove_dir_all(&self.root).ok();
    }
}

pub(crate) fn blocklist(domains: &[&str]) -> Value {
    json!({
        "enabled": true,
        "mode": "blocklist",
        "blockedDomains": domains,
        "allowedDomains": []
    })
}

#[test]
fn bash_execute_refuses_a_curl_to_a_blocked_host_before_anything_runs() {
    let workspace = GovernedWorkspace::new("bash-curl", blocklist(&["blocked.example"]));
    let marker = workspace.root.join("command-ran");
    let command = format!(
        "touch {}; curl https://blocked.example/x",
        marker.to_string_lossy()
    );
    let outcome = bash::execute_with_shell(
        &json!({ "command": command, "description": "fetch" }),
        &workspace.ctx("web-wiring-bash-curl"),
        &crate::shell_cwd_probe::test_support::bash_shell(),
    );
    let error = outcome
        .err()
        .map(|error| error.to_string())
        .unwrap_or_default();
    assert!(error.contains("blocked.example"), "unexpected: {error}");
    assert!(error.contains("was not run"), "unexpected: {error}");
    assert!(
        !marker.exists(),
        "a policy-refused command must not run any part of itself"
    );
}

#[test]
fn a_bash_command_refused_by_web_access_is_reported_as_a_policy_denial() {
    let workspace = GovernedWorkspace::new("bash-policy-kind", blocklist(&["blocked.example"]));
    let Err(error) = bash::execute_with_shell(
        &json!({ "command": "curl https://blocked.example/x", "description": "fetch" }),
        &workspace.ctx("web-wiring-bash-policy-kind"),
        &crate::shell_cwd_probe::test_support::bash_shell(),
    ) else {
        panic!("a blocked host must refuse the command");
    };
    let refusal = error
        .downcast_ref::<crate::tool_refusal::ToolRefusal>()
        .expect("the refusal keeps its tool failure kind");
    assert_eq!(
        refusal.failure,
        ellmgate_engine_api::block::ToolFailure::PolicyDenied
    );
    assert!(
        refusal.to_string().contains("was not run"),
        "unexpected: {refusal}"
    );
}

#[test]
fn bash_execute_refuses_a_scheme_less_wget_to_a_blocked_host() {
    let workspace = GovernedWorkspace::new("bash-wget", blocklist(&["blocked.example"]));
    let error = bash::execute_with_shell(
        &json!({ "command": "wget -q -O- sub.blocked.example/page" }),
        &workspace.ctx("web-wiring-bash-wget"),
        &crate::shell_cwd_probe::test_support::bash_shell(),
    )
    .err()
    .map(|error| error.to_string())
    .unwrap_or_default();
    assert!(error.contains("sub.blocked.example"), "unexpected: {error}");
}

#[test]
fn webfetch_execute_refuses_a_blocked_url_without_requesting_it() {
    let workspace = GovernedWorkspace::new("webfetch", blocklist(&["blocked.example"]));
    let error = webfetch::execute(
        &json!({ "url": "https://www.blocked.example/page" }),
        &workspace.ctx("web-wiring-webfetch"),
    )
    .err()
    .map(|error| error.to_string())
    .unwrap_or_default();
    assert_eq!(
        error,
        "This organisation's web access policy does not permit www.blocked.example. Do not try to reach it another way."
    );
}

#[test]
fn webfetch_execute_in_allowlist_mode_refuses_an_unlisted_host() {
    let policy = json!({
        "enabled": true,
        "mode": "allowlist",
        "blockedDomains": [],
        "allowedDomains": ["docs.rs"]
    });
    let workspace = GovernedWorkspace::new("webfetch-allowlist", policy);
    let error = webfetch::execute(
        &json!({ "url": "https://unlisted.example/" }),
        &workspace.ctx("web-wiring-webfetch-allowlist"),
    )
    .err()
    .map(|error| error.to_string())
    .unwrap_or_default();
    assert!(error.contains("unlisted.example"), "unexpected: {error}");
    assert!(error.contains("web access policy does not permit"));
}

#[test]
fn webfetch_execute_refuses_a_private_address_before_resolving_the_gateway() {
    let workspace = GovernedWorkspace::new("webfetch-private", blocklist(&[]));
    let error = webfetch::execute(
        &json!({ "url": "http://169.254.169.254/latest/meta-data" }),
        &workspace.ctx("web-wiring-webfetch-private"),
    )
    .err()
    .map(|error| error.to_string())
    .unwrap_or_default();
    assert!(
        error.contains("private, local, or internal network addresses"),
        "unexpected: {error}"
    );
}

#[test]
fn bash_execute_in_observe_mode_runs_a_command_the_policy_would_block() {
    let policy = json!({
        "enabled": true,
        "mode": "blocklist",
        "enforcement": "observe",
        "blockedDomains": ["blocked.example"],
        "allowedDomains": []
    });
    let workspace = GovernedWorkspace::new("bash-observe", policy);
    let marker = workspace.root.join("command-ran");
    let command = format!(
        "touch {} && true || curl https://blocked.example/x",
        crate::shell_cwd_probe::test_support::quoted(&dunce::simplified(&marker).to_string_lossy())
    );
    let outcome = bash::execute_with_shell(
        &json!({ "command": command, "description": "observe" }),
        &workspace.ctx("web-wiring-bash-observe"),
        &crate::shell_cwd_probe::test_support::bash_shell(),
    );
    assert!(outcome.is_ok(), "unexpected: {:?}", outcome.err());
    assert!(marker.exists(), "observe mode must not refuse the command");
}

#[test]
fn webfetch_execute_in_observe_mode_still_refuses_a_private_address() {
    let policy = json!({
        "enabled": true,
        "mode": "allowlist",
        "enforcement": "observe",
        "blockedDomains": [],
        "allowedDomains": []
    });
    let workspace = GovernedWorkspace::new("webfetch-observe-private", policy);
    let error = webfetch::execute(
        &json!({ "url": "http://127.0.0.1:9/" }),
        &workspace.ctx("web-wiring-webfetch-observe-private"),
    )
    .err()
    .map(|error| error.to_string())
    .unwrap_or_default();
    assert!(
        error.contains("private, local, or internal network addresses"),
        "unexpected: {error}"
    );
}
