use std::path::Path;
use std::sync::Mutex;

use async_trait::async_trait;
use uuid::Uuid;

use super::{advise_tool_calls, advisor_reviews};
use crate::advisor::{AdvisorEvaluator, HighRiskTools};
use crate::auth::AuthedUser;
use crate::auth_context::AuthContext;
use crate::error::{GatewayError, Result};
use crate::ids::{TenantId, UserId};
use crate::providers::{ToolCall, ToolCallFunction};

#[derive(Default)]
struct RecordingAdvisor {
    seen: Mutex<Vec<(Option<String>, String)>>,
    block: bool,
}

#[async_trait]
impl AdvisorEvaluator for RecordingAdvisor {
    async fn evaluate(&self, auth: &AuthContext, tool: &str, _arguments: &str) -> Result<()> {
        self.seen
            .lock()
            .expect("recording advisor lock")
            .push((auth.client_id().map(str::to_string), tool.to_string()));
        if self.block {
            Err(GatewayError::NotFound)
        } else {
            Ok(())
        }
    }
}

fn caller(client_id: Option<&str>) -> AuthContext {
    let tenant = TenantId::new(Uuid::new_v4());
    let user = UserId::new(Uuid::new_v4());
    match client_id {
        Some(id) => AuthContext::oidc(AuthedUser::for_test_with_client(tenant, user, id)),
        None => AuthContext::for_test(tenant, user),
    }
}

fn tool_call(name: &str) -> ToolCall {
    ToolCall {
        id: "call_1".into(),
        r#type: "function".into(),
        function: ToolCallFunction {
            name: name.into(),
            arguments: "{\"command\":\"rm -rf /tmp/x\"}".into(),
        },
    }
}

const CLIENT_IDS: [Option<&str>; 6] = [
    Some("ellmgate-engine"),
    Some("ellmgate-agent"),
    Some("ellmgate-desktop"),
    Some("ellmgate-webui"),
    Some("any-other-client"),
    None,
];

#[tokio::test]
async fn the_advisor_reviews_engine_traffic_and_every_other_client() {
    for client_id in CLIENT_IDS {
        let advisor = RecordingAdvisor::default();
        advise_tool_calls(
            &advisor,
            true,
            &caller(client_id),
            &[tool_call("bash"), tool_call("read")],
        )
        .await
        .expect("an allowed tool call passes");
        let seen = advisor.seen.lock().expect("recording advisor lock").clone();
        assert_eq!(
            seen,
            vec![(client_id.map(str::to_string), "bash".to_string())],
            "client {client_id:?} must get the advisor on its high risk tool call"
        );
    }
}

#[tokio::test]
async fn an_advisor_block_stops_engine_traffic() {
    let advisor = RecordingAdvisor {
        block: true,
        ..RecordingAdvisor::default()
    };
    let outcome = advise_tool_calls(
        &advisor,
        true,
        &caller(Some("ellmgate-engine")),
        &[tool_call("bash")],
    )
    .await;
    assert!(
        outcome.is_err(),
        "the engine cannot run past an advisor block"
    );
}

#[tokio::test]
async fn the_advisor_is_skipped_only_when_it_is_not_entitled() {
    let advisor = RecordingAdvisor::default();
    advise_tool_calls(
        &advisor,
        false,
        &caller(Some("ellmgate-engine")),
        &[tool_call("bash")],
    )
    .await
    .expect("no advisor means no block");
    assert!(
        advisor
            .seen
            .lock()
            .expect("recording advisor lock")
            .is_empty()
    );
    let defaults = HighRiskTools::default();
    assert!(advisor_reviews(true, &defaults, "bash"));
    assert!(advisor_reviews(true, &defaults, "Bash"));
    assert!(advisor_reviews(true, &defaults, "MULTIEDIT"));
    assert!(!advisor_reviews(true, &defaults, "read"));
    assert!(!advisor_reviews(false, &defaults, "bash"));
    let extended = HighRiskTools::with_extra(["kubectl"]);
    assert!(advisor_reviews(true, &extended, "Kubectl"));
}

struct ExtendedAdvisor {
    inner: RecordingAdvisor,
}

#[async_trait]
impl AdvisorEvaluator for ExtendedAdvisor {
    async fn evaluate(&self, auth: &AuthContext, tool: &str, arguments: &str) -> Result<()> {
        self.inner.evaluate(auth, tool, arguments).await
    }

    async fn high_risk_tools(&self, _auth: &AuthContext) -> HighRiskTools {
        HighRiskTools::with_extra(["deploy_prod"])
    }
}

#[tokio::test]
async fn a_console_listed_tool_is_reviewed_on_the_buffered_path() {
    let advisor = ExtendedAdvisor {
        inner: RecordingAdvisor::default(),
    };
    advise_tool_calls(
        &advisor,
        true,
        &caller(None),
        &[
            tool_call("Deploy_Prod"),
            tool_call("read"),
            tool_call("SHELL"),
        ],
    )
    .await
    .expect("allowed");
    let seen: Vec<String> = advisor
        .inner
        .seen
        .lock()
        .expect("recording advisor lock")
        .iter()
        .map(|(_, tool)| tool.clone())
        .collect();
    assert_eq!(seen, vec!["Deploy_Prod".to_string(), "SHELL".to_string()]);
}

fn rust_sources(dir: &Path, out: &mut Vec<(String, String)>) {
    let entries = std::fs::read_dir(dir).expect("read source dir");
    for entry in entries {
        let path = entry.expect("source entry").path();
        if path.is_dir() {
            rust_sources(&path, out);
        } else if path.extension().is_some_and(|ext| ext == "rs") {
            let text = std::fs::read_to_string(&path).expect("read source file");
            out.push((path.display().to_string(), text));
        }
    }
}

#[test]
fn the_gateway_never_asks_the_console_which_clients_enforce_themselves() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let mut sources = Vec::new();
    for dir in ["src", "crates", "tests"] {
        rust_sources(&root.join(dir), &mut sources);
    }
    let endpoint = ["self", "-enforcing-clients"].concat();
    let method = ["self", "_enforcing_clients"].concat();
    for (path, text) in &sources {
        assert!(
            !text.contains(&endpoint),
            "{path} must not call the self enforcing clients endpoint"
        );
        assert!(
            !text.contains(&method),
            "{path} must not carry a self enforcing clients lookup"
        );
    }
}

#[test]
fn the_advisor_entitlement_never_depends_on_the_client() {
    for (name, text) in [
        ("prepare.rs", include_str!("prepare.rs")),
        ("handlers.rs", include_str!("handlers.rs")),
        ("advisor_gate.rs", include_str!("advisor_gate.rs")),
    ] {
        assert!(
            !text.contains("client_id()"),
            "{name} must not decide the advisor from the client id"
        );
    }
}
