use super::*;

fn handler_body(name: &str) -> &'static str {
    let source = include_str!("../../mcp.rs");
    let start = source
        .find(name)
        .unwrap_or_else(|| panic!("{name} must exist"));
    let rest = &source[start..];
    let end = rest.find("\n}\n").unwrap_or(rest.len());
    Box::leak(rest[..end].to_string().into_boxed_str())
}

#[test]
fn both_governed_surfaces_hand_the_observed_catalogue_to_the_console() {
    for handler in ["pub async fn get_inventory(", "pub async fn post_call("] {
        let body = handler_body(handler);
        assert!(
            body.contains("spawn_observed_catalogue_submission("),
            "{handler} lists a per-user server's tools and must offer that evidence to the console"
        );
        assert!(
            body.contains("observed_catalogues()"),
            "{handler} must submit what the registry actually observed"
        );
    }
}

#[test]
fn the_submission_is_never_awaited_on_the_request_path() {
    for handler in ["pub async fn get_inventory(", "pub async fn post_call("] {
        let body = handler_body(handler);
        let start = body
            .find("spawn_observed_catalogue_submission(")
            .expect("the submission is wired");
        let call = &body[start..];
        let end = call.find(");").map_or(call.len(), |index| index + 2);
        assert!(
            !call[..end].contains(".await"),
            "{handler} must not wait on the console; a submission failure is invisible to the caller"
        );
    }
}

#[test]
fn the_inventory_answer_is_decided_before_the_console_is_told_anything() {
    let body = handler_body("pub async fn get_inventory(");
    let governed = body
        .find("let governed = governed_registry(")
        .expect("the governed registry is built");
    let submission = body
        .find("spawn_observed_catalogue_submission(")
        .expect("the submission is wired");
    assert!(
        governed < submission,
        "evidence is submitted from a listing that already happened, never to obtain one"
    );
}

#[test]
fn a_call_to_a_server_awaiting_user_authorisation_is_a_401_not_a_bare_denial() {
    let decision = access(&[], &[("srv-jira", "jira")]);
    let mut registry = McpRegistry::for_test_with_servers(
        Vec::new(),
        Vec::new(),
        vec![McpUnavailableServer {
            server_name: "jira".to_string(),
            credential_mode: "per_user_oauth".to_string(),
            reason: McpUnavailableReason::UserAuthorizationRequired,
        }],
    );
    registry.retain_allowed(McpEnforcement::Enforce(McpAllowSnapshot::from_decision(
        &[],
        &decision,
    )));

    assert_eq!(
        enforce_pending_authorisation(&registry, "jira").err(),
        Some(McpToolError::AuthRequired),
        "the developer must be prompted to authorise, not told the tool does not exist"
    );
    assert!(enforce_pending_authorisation(&registry, "github").is_ok());
    assert_eq!(
        registry.authorise_call("jira_search").err(),
        Some(McpToolError::Denied),
        "the underlying denial is still a denial; the 401 is the one the caller sees first"
    );

    let source = include_str!("../../mcp.rs");
    let call_path = source
        .split("pub async fn post_call(")
        .nth(1)
        .and_then(|rest| rest.split("#[cfg(test)]").next())
        .expect("post_call body");
    let pending = call_path
        .find("enforce_pending_authorisation(")
        .expect("the call path checks for a server awaiting authorisation");
    let authorise = call_path
        .find("registry.authorise_call(")
        .expect("the call path re-checks the allow-set");
    assert!(
        pending < authorise,
        "the authorisation prompt must win over the denial, or the developer never sees it"
    );
}

fn reported_unavailable(reason: McpUnavailableReason) -> McpRegistry {
    McpRegistry::for_test_with_servers(
        Vec::new(),
        Vec::new(),
        vec![McpUnavailableServer {
            server_name: "jira".to_string(),
            credential_mode: "per_user_oauth".to_string(),
            reason,
        }],
    )
}

fn wire_status(error: &McpToolError) -> (axum::http::StatusCode, Option<String>) {
    use axum::response::IntoResponse;
    let response = mcp_call_failure(error).into_response();
    let code = response
        .headers()
        .get("x-ellmgate-error-code")
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    (response.status(), code)
}

#[test]
fn a_call_to_a_server_the_gateway_could_not_reach_is_unavailable_not_denied() {
    let registry = reported_unavailable(McpUnavailableReason::ServerUnreachable);

    let refusal = enforce_server_available(&registry, "jira")
        .expect_err("a server the gateway never reached cannot serve a call");
    assert_eq!(refusal, McpToolError::Unavailable);
    assert_eq!(
        wire_status(&refusal),
        (
            axum::http::StatusCode::BAD_GATEWAY,
            Some("mcp_server_unavailable".to_string())
        ),
        "an unreachable server must not read as a policy denial"
    );
    assert!(
        enforce_server_available(&registry, "github").is_ok(),
        "one server's failure must not refuse calls to another"
    );
}

#[test]
fn a_call_to_a_server_that_refused_the_stored_credential_is_an_authorisation_failure() {
    let registry = reported_unavailable(McpUnavailableReason::CredentialUnavailable);

    let refusal = enforce_server_available(&registry, "jira")
        .expect_err("a credential the server refused cannot serve a call");
    assert_eq!(refusal, McpToolError::AuthRequired);
    assert_eq!(
        wire_status(&refusal),
        (
            axum::http::StatusCode::FORBIDDEN,
            Some("mcp_authorization_required".to_string())
        )
    );
}

#[test]
fn a_call_to_a_misconfigured_server_is_unavailable_rather_than_a_sign_in_prompt() {
    let registry = reported_unavailable(McpUnavailableReason::ServerMisconfigured);

    let refusal = enforce_server_available(&registry, "jira")
        .expect_err("a server an administrator must fix cannot serve a call");
    assert_eq!(refusal, McpToolError::Unavailable);
    assert_eq!(
        wire_status(&refusal).0,
        axum::http::StatusCode::BAD_GATEWAY,
        "a deployment fault must not be dressed up as something the developer can sign into"
    );
}

#[test]
fn a_governance_exclusion_stays_a_denial_on_the_call_path() {
    let registry = reported_unavailable(McpUnavailableReason::ExcludedByGovernance);

    let refusal = enforce_server_available(&registry, "jira")
        .expect_err("a server policy offers nothing from cannot serve a call");
    assert_eq!(refusal, McpToolError::Denied);
    assert_eq!(wire_status(&refusal).0, axum::http::StatusCode::FORBIDDEN);
}

fn enforced_single_tool_server(live_hash: &str, granted: &[&str]) -> McpRegistry {
    let decision = access(
        &[("github__search", "hash-from-console", SEVERITY_READ)],
        &[("srv-github", "github")],
    );
    let mut registry = McpRegistry::for_test_with_servers(
        vec![server("github", "http://127.0.0.1:9", "tenant_shared")],
        vec![spec("github", "search", live_hash)],
        Vec::new(),
    );
    let granted: Vec<String> = granted.iter().map(|name| (*name).to_string()).collect();
    registry.retain_allowed(McpEnforcement::Enforce(McpAllowSnapshot::from_decision(
        &granted, &decision,
    )));
    registry
}

#[test]
fn a_server_excluded_only_because_its_tool_drifted_reports_the_drift() {
    let registry = enforced_single_tool_server("hash-live-and-different", &["github__search"]);

    assert_eq!(
        enforce_server_available(&registry, "github").err(),
        Some(McpToolError::Denied),
        "the server is excluded: it offers nothing the principal may call"
    );
    let refusal = enforce_call_server_available(&registry, "github", "github_search")
        .expect_err("a drifted definition cannot serve a call");
    assert_eq!(refusal, McpToolError::DriftBlocked);
    assert_eq!(
        wire_status(&refusal),
        (
            axum::http::StatusCode::FORBIDDEN,
            Some("mcp_definition_drift".to_string())
        ),
        "an administrator must be told the definition changed, not that the tool was never granted"
    );
}

#[test]
fn a_server_excluded_because_nothing_on_it_is_granted_stays_a_denial() {
    let registry = enforced_single_tool_server("hash-from-console", &[]);

    assert_eq!(
        enforce_call_server_available(&registry, "github", "github_search").err(),
        Some(McpToolError::Denied)
    );
    assert_eq!(
        enforce_call_server_available(&registry, "github", "github_never_offered").err(),
        Some(McpToolError::Denied)
    );
}

#[test]
fn a_server_with_a_current_granted_tool_is_available() {
    let registry = enforced_single_tool_server("hash-from-console", &["github__search"]);
    assert!(enforce_call_server_available(&registry, "github", "github_search").is_ok());
}

#[test]
fn an_unreachable_server_is_still_unavailable_whatever_tool_is_named() {
    let registry = reported_unavailable(McpUnavailableReason::ServerUnreachable);
    assert_eq!(
        enforce_call_server_available(&registry, "jira", "jira_search").err(),
        Some(McpToolError::Unavailable)
    );
}

#[test]
fn a_server_with_nothing_reported_against_it_is_available() {
    let registry = McpRegistry::for_test_with_servers(Vec::new(), Vec::new(), Vec::new());
    assert!(enforce_server_available(&registry, "jira").is_ok());
}

#[test]
fn the_call_path_answers_reachability_before_it_consults_the_allow_set() {
    let source = include_str!("../../mcp.rs");
    let call_path = source
        .split("pub async fn post_call(")
        .nth(1)
        .and_then(|rest| rest.split("#[cfg(test)]").next())
        .expect("post_call body");
    let available = call_path
        .find("enforce_call_server_available(")
        .expect("the call path checks whether the server was reachable at all");
    let authorise = call_path
        .find("registry.authorise_call(")
        .expect("the call path re-checks the allow-set");
    assert!(
        available < authorise,
        "a server the gateway could not reach must not be reported as a denied tool"
    );
}

#[test]
fn a_server_marked_human_gate_refuses_a_call_that_claims_no_gate() {
    let policy = McpGatePolicy::new(None, Some("jira, github"));
    assert_eq!(
        policy.requirement_for("github"),
        McpGateRequirement::HumanGate
    );
    assert_eq!(policy.requirement_for("notion"), McpGateRequirement::None);

    assert_eq!(
        enforce_gate(McpGateRequirement::HumanGate, McpGateAttestation::Absent).err(),
        Some(McpToolError::GateRequired)
    );
    assert_eq!(
        enforce_gate(
            McpGateRequirement::HumanGate,
            McpGateAttestation::NotRequired
        )
        .err(),
        Some(McpToolError::GateRequired)
    );
    assert!(enforce_gate(McpGateRequirement::HumanGate, McpGateAttestation::Approved).is_ok());
    assert!(enforce_gate(McpGateRequirement::None, McpGateAttestation::Absent).is_ok());
}

#[test]
fn an_unrecognised_gate_requirement_fails_closed() {
    let policy = McpGatePolicy::new(Some("something-new"), None);
    assert_eq!(
        policy.requirement_for("github"),
        McpGateRequirement::Unrecognised
    );
    assert!(policy.requirement_for("github").requires_human_gate());
    assert_eq!(
        enforce_gate(McpGateRequirement::Unrecognised, McpGateAttestation::Absent).err(),
        Some(McpToolError::GateRequired)
    );

    let deployment_wide = McpGatePolicy::new(Some("human_gate"), None);
    assert!(
        deployment_wide
            .requirement_for("any-server-at-all")
            .requires_human_gate()
    );
}

#[test]
fn an_unrecognised_gate_attestation_is_rejected_rather_than_downgraded() {
    assert_eq!(
        McpGateAttestation::from_wire(None),
        Ok(McpGateAttestation::Absent)
    );
    assert_eq!(
        McpGateAttestation::from_wire(Some("approved")),
        Ok(McpGateAttestation::Approved)
    );
    assert_eq!(
        McpGateAttestation::from_wire(Some("not_required")),
        Ok(McpGateAttestation::NotRequired)
    );
    assert!(McpGateAttestation::from_wire(Some("APPROVED")).is_err());
    assert!(McpGateAttestation::from_wire(Some("yes")).is_err());
    assert!(McpGateAttestation::from_wire(Some("")).is_err());
}

#[test]
fn every_exit_from_the_call_path_emits_an_attributed_record() {
    let source = include_str!("../../mcp.rs");
    let call_path = source
        .split("pub async fn post_call(")
        .nth(1)
        .and_then(|rest| rest.split("#[cfg(test)]").next())
        .expect("post_call body");
    let returns = call_path.matches("return Err(").count();
    let emits = call_path.matches("attributed(").count() + call_path.matches("record(").count();
    assert!(
        emits > returns,
        "every governed exit must be attributed: {returns} early returns, {emits} record sites"
    );
    for outcome in [
        "policy_unavailable",
        "server_unreachable",
        "call_outcome(Some(&error))",
        "call_outcome(None)",
    ] {
        assert!(
            call_path.contains(outcome),
            "{outcome} must be attributable on the call path"
        );
    }
    assert_eq!(
        call_outcome(None),
        "allowed",
        "a call that ran is recorded as allowed"
    );
    for (error, code) in [
        (McpToolError::Denied, "mcp_tool_denied"),
        (McpToolError::DriftBlocked, "mcp_definition_drift"),
        (McpToolError::GateRequired, "mcp_gate_required"),
        (McpToolError::AuthRequired, "mcp_authorization_required"),
    ] {
        assert_eq!(call_outcome(Some(&error)), code);
    }
}

#[test]
fn every_call_record_carries_gate_attribution() {
    for attestation in [
        McpGateAttestation::Approved,
        McpGateAttestation::NotRequired,
        McpGateAttestation::Absent,
    ] {
        let record = mcp_call_record(
            "github__search",
            "github",
            McpGateRequirement::None,
            attestation,
            "allowed",
        );
        assert!(
            record.gate.starts_with("gate:"),
            "every call record must be attributable to a gate claim"
        );
        assert_eq!(record.gate, attestation.attribution());
        assert_eq!(record.policy_name, "github__search");
        assert_eq!(record.server_name, "github");
        assert_eq!(record.outcome, "allowed");
        let rendered = format!("{record:?}");
        assert!(!rendered.contains("arguments"));
        assert!(!rendered.contains("result"));
    }
    assert_eq!(McpGateAttestation::Approved.attribution(), "gate:approved");
    assert_eq!(
        McpGateAttestation::NotRequired.attribution(),
        "gate:not_required"
    );
    assert_eq!(McpGateAttestation::Absent.attribution(), "gate:absent");
}

#[test]
fn the_rate_limit_principal_is_the_integration_key_when_one_is_acting() {
    use crate::ids::{TenantId, UserId};
    use uuid::Uuid;

    let tenant = TenantId::new(Uuid::new_v4());
    let subject = UserId::new(Uuid::new_v4());
    let key = Uuid::new_v4();

    assert_eq!(
        principal_ref(None, subject),
        format!("user:{subject}"),
        "an interactive principal is keyed by its subject"
    );
    assert_eq!(
        principal_ref(Some(key), subject),
        format!("key:{key}"),
        "an integration key is the principal, not the acting subject"
    );
    assert_ne!(
        principal_ref(Some(key), subject),
        principal_ref(None, subject)
    );

    let interactive = AuthContext::for_test(tenant, subject);
    assert_eq!(
        mcp_operation_principal(&interactive),
        format!("user:{subject}")
    );
}

#[test]
fn inventory_and_call_consume_separate_budgets() {
    assert_ne!(
        MCP_OPERATION_INVENTORY, MCP_OPERATION_CALL,
        "polling the inventory must not exhaust the call budget"
    );
    let source = include_str!("../../mcp.rs");
    let production = source
        .split("#[cfg(test)]")
        .next()
        .expect("production module precedes tests");
    for wiring in [
        "MCP_OPERATION_INVENTORY,\n            MCP_INVENTORY_BUDGET_PER_MINUTE,",
        "MCP_OPERATION_CALL,\n            MCP_CALL_BUDGET_PER_MINUTE,",
    ] {
        assert!(
            production.contains(wiring),
            "each operation must be rate limited under its own budget"
        );
    }
    assert!(
        production.contains("check_mcp_operation("),
        "both endpoints must go through the per-principal budget"
    );
    assert_eq!(
        production.matches("check_mcp_operation(").count(),
        2,
        "the inventory and the call each take the budget exactly once"
    );
}

#[test]
fn a_capturing_server_records_every_call_that_reached_it_without_waiting_on_the_console() {
    let body = handler_body("pub async fn post_call(");
    let call = body
        .find(".call_tool_detailed(")
        .expect("the call reaches the server");
    let capture = body
        .find("registry.capture_target(")
        .expect("the call path asks whether the server captures payloads");
    let answered = body
        .find("let outcome = match called")
        .expect("the outcome is decided after capture is handed off");
    assert!(call < capture && capture < answered);
    let spawn = &body[capture..answered];
    assert!(spawn.contains("spawn_capture("));
    assert!(
        !spawn.contains(".await"),
        "a capture must never hold up or fail the tool call"
    );
    assert!(
        spawn.contains("outcome: called.clone()"),
        "a failed or timed out call is captured as well as a completed one"
    );
    assert!(
        spawn.contains("arguments: scanned_arguments.clone()"),
        "the capture carries the arguments after the call's own DLP scan, never the raw body"
    );
}

#[test]
fn the_web_chat_mcp_path_captures_through_the_same_module() {
    let source = include_str!("../../../agent_tools.rs");
    let branch = source
        .split("async fn call_mcp_tool(")
        .nth(1)
        .and_then(|rest| rest.split("\n    }\n").next())
        .expect("the MCP branch of the agent tool registry");
    assert!(branch.contains("registry.capture_target(wire_name)"));
    assert!(branch.contains("spawn_agentic_capture("));
    assert!(branch.contains("McpCallSurface::Agentic"));
}

#[test]
fn a_timed_out_call_answers_504_mcp_tool_timeout() {
    use axum::response::IntoResponse;
    let response = mcp_call_failure(&McpToolError::Timeout).into_response();
    assert_eq!(response.status(), axum::http::StatusCode::GATEWAY_TIMEOUT);
    assert_eq!(
        response
            .headers()
            .get("x-ellmgate-error-code")
            .and_then(|value| value.to_str().ok()),
        Some("mcp_tool_timeout")
    );
    assert_eq!(
        call_outcome(Some(&McpToolError::Timeout)),
        "mcp_tool_timeout"
    );
}
