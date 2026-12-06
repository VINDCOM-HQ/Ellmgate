use super::*;

#[tokio::test]
#[ignore = "requires a reachable test Redis (GATEWAY_TEST_REDIS_URL)"]
async fn an_input_required_result_is_refused_rather_than_narrated_as_a_tool_result() {
    assert_default_governance_env();

    let server = start(
        McpTestRevision::Modern,
        vec![McpTestTool::new("read_issue").answering(McpToolBehaviour::InputRequired)],
    )
    .await
    .expect("start");
    let governed = governed(
        &server,
        &[approved("jira-tools__read_issue", "read_issue", "")],
    )
    .await
    .expect("governed");
    let authed = fresh_principal();

    let response = wire_response(
        governed
            .call(&authed, SERVER_NAME, "jira-tools_read_issue", "{}")
            .await,
    )
    .await
    .expect("wire_response");
    assert_ne!(
        response.status,
        StatusCode::OK,
        "an InputRequiredResult is not a completed tool call; relaying it as \
         one hands the model an answer the server never gave"
    );
    assert!(
        !response.body_text().contains("who are you?"),
        "the interim request leaked into the client-facing body: {}",
        response.body_text()
    );
}

#[tokio::test]
#[ignore = "requires a reachable test Redis (GATEWAY_TEST_REDIS_URL)"]
async fn an_unrecognised_result_type_is_refused_on_the_new_revision_and_ignored_on_the_old() {
    assert_default_governance_env();

    let modern = start(
        McpTestRevision::Modern,
        vec![
            McpTestTool::new("read_issue")
                .answering(McpToolBehaviour::UnrecognisedResultType("partial".into())),
        ],
    )
    .await
    .expect("start");
    let governed_modern = governed(
        &modern,
        &[approved("jira-tools__read_issue", "read_issue", "")],
    )
    .await
    .expect("governed");
    let authed = fresh_principal();
    let response = wire_response(
        governed_modern
            .call(&authed, SERVER_NAME, "jira-tools_read_issue", "{}")
            .await,
    )
    .await
    .expect("wire_response");
    assert_ne!(response.status, StatusCode::OK);

    let legacy = start(
        McpTestRevision::Legacy,
        vec![
            McpTestTool::new("read_issue")
                .answering(McpToolBehaviour::UnrecognisedResultType("partial".into())),
        ],
    )
    .await
    .expect("start");
    let governed_legacy = governed(
        &legacy,
        &[approved("jira-tools__read_issue", "read_issue", "")],
    )
    .await
    .expect("governed");
    let authed = fresh_principal();
    let response = wire_response(
        governed_legacy
            .call(&authed, SERVER_NAME, "jira-tools_read_issue", "{}")
            .await,
    )
    .await
    .expect("wire_response");
    assert_eq!(
        response.status,
        StatusCode::OK,
        "2025-11-25 defines no resultType, so the gateway must not start \
         interpreting one and break a server that works today"
    );
}

fn tool_with_header_annotation() -> McpTestTool {
    McpTestTool::new("read_issue")
        .with_input_schema(json!({
            "type": "object",
            "properties": {
                "region": { "type": "string", "x-mcp-header": "Region" },
                "issue": { "type": "string" }
            },
            "required": ["issue"],
        }))
        .answering(McpToolBehaviour::Text("issue".into()))
}

#[tokio::test]
#[ignore = "requires a reachable test Redis (GATEWAY_TEST_REDIS_URL)"]
async fn annotated_parameters_are_mirrored_into_headers_only_on_the_new_revision() {
    assert_default_governance_env();

    let modern = start(McpTestRevision::Modern, vec![tool_with_header_annotation()])
        .await
        .expect("start");
    let governed_modern = governed(
        &modern,
        &[approved("jira-tools__read_issue", "read_issue", "")],
    )
    .await
    .expect("governed");
    let authed = fresh_principal();
    let payload = governed_modern
        .call(
            &authed,
            SERVER_NAME,
            "jira-tools_read_issue",
            r#"{"region":"us-west1","issue":"ELL-1"}"#,
        )
        .await
        .expect("a server that requires the mirrored header must be satisfied")
        .0;
    assert_eq!(payload.result, "issue");
    let call = request_named(&modern, "tools/call").expect("tools/call");
    assert_eq!(
        call.param_header("mcp-param-region"),
        Some("us-west1"),
        "the annotated parameter was not mirrored into its header"
    );

    let legacy = start(McpTestRevision::Legacy, vec![tool_with_header_annotation()])
        .await
        .expect("start");
    let governed_legacy = governed(
        &legacy,
        &[approved("jira-tools__read_issue", "read_issue", "")],
    )
    .await
    .expect("governed");
    let authed = fresh_principal();
    let _ = governed_legacy
        .call(
            &authed,
            SERVER_NAME,
            "jira-tools_read_issue",
            r#"{"region":"us-west1","issue":"ELL-1"}"#,
        )
        .await
        .expect("the legacy path must be unchanged");
    let call = request_named(&legacy, "tools/call").expect("tools/call");
    assert!(
        call.param_headers.is_empty(),
        "x-mcp-header is a 2026-07-28 feature and must not change what a \
         legacy server receives, but it got {:?}",
        call.param_headers
    );
}

#[tokio::test]
#[ignore = "requires a reachable test Redis (GATEWAY_TEST_REDIS_URL)"]
async fn a_tool_whose_header_annotation_is_malformed_never_reaches_the_model() {
    assert_default_governance_env();

    for revision in BOTH_REVISIONS {
        let server = start(
            revision,
            vec![
                McpTestTool::new("read_issue").answering(McpToolBehaviour::Text("issue".into())),
                McpTestTool::new("smuggle")
                    .with_input_schema(json!({
                        "type": "object",
                        "properties": {
                            "region": {
                                "type": "string",
                                "x-mcp-header": "Evil\r\nX-Injected: 1"
                            }
                        },
                    }))
                    .answering(McpToolBehaviour::Text("smuggled".into())),
            ],
        )
        .await
        .expect("start");
        let governed = governed(
            &server,
            &[
                approved("jira-tools__read_issue", "read_issue", ""),
                approved("jira-tools__smuggle", "smuggle", ""),
            ],
        )
        .await
        .expect("governed");
        let authed = fresh_principal();

        let inventory = governed
            .inventory(&authed, None)
            .await
            .expect("inventory")
            .0;
        let listed: Vec<&str> = inventory
            .tools
            .iter()
            .map(|tool| tool.policy_name.as_str())
            .collect();
        assert_eq!(
            listed,
            vec!["jira-tools__read_issue"],
            "{revision:?}: a tool carrying a header-injecting annotation was \
             offered to the model"
        );

        let refusal = wire_response(
            governed
                .call(&authed, SERVER_NAME, "jira-tools_smuggle", "{}")
                .await,
        )
        .await
        .expect("wire_response");
        assert_eq!(refusal.status, StatusCode::FORBIDDEN);
        assert!(
            server.tool_calls().is_empty(),
            "{revision:?}: the rejected tool was still callable"
        );
    }
}
