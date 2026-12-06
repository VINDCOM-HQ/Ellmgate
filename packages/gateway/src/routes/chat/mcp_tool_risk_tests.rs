use std::sync::Mutex;

use ellmgate_gateway_api::mcp::McpToolSeverity;
use gateway_core::mcp::{ResolvedMcpAccess, ResolvedMcpAccessServer, ResolvedMcpAccessTool};
use uuid::Uuid;

use super::*;
use crate::ids::{TenantId, UserId};
use crate::test_support::fake_admin::FakeAdmin;

#[derive(Default)]
struct Recording {
    reviewed: Mutex<Vec<(&'static str, String)>>,
}

impl Recording {
    fn reviewed(&self) -> Vec<(&'static str, String)> {
        self.reviewed
            .lock()
            .map(|reviewed| reviewed.clone())
            .unwrap_or_default()
    }

    fn record(&self, how: &'static str, tool: &str) {
        if let Ok(mut reviewed) = self.reviewed.lock() {
            reviewed.push((how, tool.to_string()));
        }
    }
}

#[async_trait]
impl AdvisorEvaluator for Recording {
    async fn evaluate(&self, _auth: &AuthContext, tool: &str, _arguments: &str) -> Result<()> {
        self.record("high_risk", tool);
        Ok(())
    }

    async fn evaluate_destructive_mcp(
        &self,
        _auth: &AuthContext,
        tool: &str,
        _arguments: &str,
    ) -> Result<()> {
        self.record("destructive_mcp", tool);
        Ok(())
    }
}

fn auth() -> AuthContext {
    AuthContext::for_test(TenantId::new(Uuid::new_v4()), UserId::new(Uuid::new_v4()))
}

fn access() -> ResolvedMcpAccess {
    let tool = |name: &str, severity| ResolvedMcpAccessTool {
        mcp_server_id: String::from("server-1"),
        wire_name: format!("lookup__{name}"),
        tool_name: name.to_string(),
        definition_hash: String::new(),
        severity,
    };
    ResolvedMcpAccess {
        principal_status: String::from("active"),
        servers: vec![ResolvedMcpAccessServer {
            mcp_server_id: String::from("server-1"),
            slug: String::from("lookup"),
            name: String::from("lookup"),
            ..ResolvedMcpAccessServer::default()
        }],
        allowed_tools: vec![
            tool("find", McpToolSeverity::Read),
            tool("purge", McpToolSeverity::Destructive),
            tool("rotate", McpToolSeverity::Destructive),
        ],
        ..ResolvedMcpAccess::default()
    }
}

#[tokio::test]
async fn a_destructive_mcp_tool_is_reviewed_as_one_and_a_built_in_tool_as_before() {
    let inner = Arc::new(Recording::default());
    let advisor = reviewing_destructive_mcp(
        inner.clone(),
        true,
        DestructiveMcpTools::Known(vec![String::from("lookup_purge")]),
    );
    let high_risk = advisor.high_risk_tools(&auth()).await;
    assert!(high_risk.contains("lookup_purge"));
    assert!(high_risk.contains("bash"));
    assert!(!high_risk.contains("lookup_find"));
    for tool in ["lookup_purge", "bash"] {
        assert!(advisor.evaluate(&auth(), tool, "{}").await.is_ok());
    }
    assert_eq!(
        inner.reviewed(),
        vec![
            ("destructive_mcp", String::from("lookup_purge")),
            ("high_risk", String::from("bash")),
        ]
    );
}

#[tokio::test]
async fn an_engine_turn_looks_up_the_severities_of_the_mcp_tools_it_declared() {
    let admin = Arc::new(FakeAdmin {
        mcp_access: Some(access()),
        ..FakeAdmin::default()
    });
    let inner = Arc::new(Recording::default());
    let advisor = reviewing_destructive_mcp(
        inner.clone(),
        true,
        DestructiveMcpTools::Lookup {
            admin: admin.clone(),
            persona_name: String::from("Conformance"),
            declared: vec![String::from("lookup_purge"), String::from("lookup_find")],
        },
    );
    let high_risk = advisor.high_risk_tools(&auth()).await;
    assert!(high_risk.contains("lookup_purge"));
    assert!(
        !high_risk.contains("lookup_rotate"),
        "not declared this turn"
    );
    assert!(!high_risk.contains("lookup_find"), "a read tool");
    assert!(
        advisor
            .evaluate(&auth(), "lookup_purge", "{}")
            .await
            .is_ok()
    );
    assert_eq!(
        inner.reviewed(),
        vec![("destructive_mcp", String::from("lookup_purge"))]
    );
    assert_eq!(
        admin.mcp_access_personas(),
        vec![String::from("Conformance")],
        "the severities are read once per turn"
    );
}

#[tokio::test]
async fn unreadable_severities_leave_the_built_in_review_in_place() {
    let inner = Arc::new(Recording::default());
    let advisor = reviewing_destructive_mcp(
        inner.clone(),
        true,
        DestructiveMcpTools::Lookup {
            admin: Arc::new(FakeAdmin::default()),
            persona_name: String::from("Conformance"),
            declared: vec![String::from("lookup_purge")],
        },
    );
    let high_risk = advisor.high_risk_tools(&auth()).await;
    assert!(high_risk.contains("bash"));
    assert!(!high_risk.contains("lookup_purge"));
}

#[test]
fn nothing_is_wrapped_without_the_advisor_licence_or_without_mcp_tools() {
    let inner: Arc<dyn AdvisorEvaluator> = Arc::new(Recording::default());
    let unlicensed = reviewing_destructive_mcp(
        Arc::clone(&inner),
        false,
        DestructiveMcpTools::Known(vec![String::from("lookup_purge")]),
    );
    assert!(Arc::ptr_eq(&inner, &unlicensed));
    let empty = reviewing_destructive_mcp(
        Arc::clone(&inner),
        true,
        DestructiveMcpTools::Known(Vec::new()),
    );
    assert!(Arc::ptr_eq(&inner, &empty));
}

#[test]
fn the_access_names_destructive_tools_by_the_wire_name_the_model_calls() {
    assert_eq!(
        crate::mcp::destructive_wire_names_in(&access()),
        vec![String::from("lookup_purge"), String::from("lookup_rotate")]
    );
}
