use std::net::SocketAddr;

use axum::http::StatusCode;
use axum::routing::get;
use axum::{Json, Router};
use secrecy::SecretString;
use tokio::net::TcpListener;

use super::*;
use crate::auth::AuthedUser;
use crate::ids::{TenantId, UserId};
use crate::managed_tool_policy::ManagedToolPolicy;

const DEPLOYMENT_TENANT: uuid::Uuid =
    uuid::Uuid::from_u128(0x2222_0000_0000_4000_8000_0000_0000_0002);
const ASK_RULE_ID: &str = "019b0a52-7c00-7a3e-9d41-5b2f8c6e1a02";

async fn client_for(reply: serde_json::Value) -> HttpAdminClient {
    let app = Router::new().route(
        "/internal/v1/gateway/users/{user}/agent-tools",
        get(move || {
            let reply = reply.clone();
            async move { (StatusCode::OK, Json(reply)) }
        }),
    );
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr: SocketAddr = listener.local_addr().expect("addr");
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    HttpAdminClient {
        outbox: None,
        audit_outbox: None,
        deployment_tenant: Some(TenantId::new(DEPLOYMENT_TENANT)),
        base_url: format!("http://{addr}"),
        service_token: SecretString::from("gateway-service-token"),
        http: reqwest::Client::new(),
    }
}

fn web_user() -> AuthContext {
    AuthContext::oidc(AuthedUser::for_test_with_client(
        TenantId::new(DEPLOYMENT_TENANT),
        UserId::new(uuid::Uuid::new_v4()),
        "ellmgate-webui",
    ))
    .with_client_type(Some("webui"))
}

fn tools_with(rules: serde_json::Value) -> serde_json::Value {
    serde_json::json!({ "data": [{
        "type": "function",
        "function": {
            "name": "webfetch",
            "description": "Fetch a page",
            "parameters": { "type": "object", "properties": {} }
        },
        "policyRules": rules
    }] })
}

#[tokio::test]
async fn rules_carrying_a_rule_id_keep_the_tools_and_their_ids() {
    let client = client_for(tools_with(serde_json::json!([
        { "ruleId": "019b0a52-7c00-7a3e-9d41-5b2f8c6e1a01", "permission": "webfetch", "pattern": "*", "action": "allow" },
        { "ruleId": ASK_RULE_ID, "permission": "webfetch", "pattern": "https://docs/*", "action": "ask" }
    ])))
    .await;
    let tools = client
        .fetch_agent_tools(&web_user(), "build")
        .await
        .expect("tools");
    assert_eq!(tools.len(), 1);
    assert_eq!(tools[0].name, "webfetch");
    let ids: Vec<Option<&str>> = tools[0]
        .policy_rules
        .iter()
        .map(|rule| rule.rule_id.as_deref())
        .collect();
    assert_eq!(
        ids,
        vec![
            Some("019b0a52-7c00-7a3e-9d41-5b2f8c6e1a01"),
            Some(ASK_RULE_ID)
        ]
    );
    let policy = ManagedToolPolicy::from_tools(&tools);
    assert_eq!(
        policy
            .rules_for("webfetch")
            .iter()
            .map(|rule| (rule.rule_id.as_deref(), rule.action.as_str()))
            .collect::<Vec<_>>(),
        vec![
            (Some("019b0a52-7c00-7a3e-9d41-5b2f8c6e1a01"), "allow"),
            (Some(ASK_RULE_ID), "ask")
        ]
    );
}

#[tokio::test]
async fn rules_from_a_console_without_rule_ids_still_keep_the_tools() {
    let client = client_for(tools_with(serde_json::json!([
        { "permission": "webfetch", "pattern": "*", "action": "allow" }
    ])))
    .await;
    let tools = client
        .fetch_agent_tools(&web_user(), "build")
        .await
        .expect("tools");
    assert_eq!(tools.len(), 1);
    assert_eq!(tools[0].policy_rules[0].rule_id, None);
}

#[tokio::test]
async fn a_malformed_rule_id_is_refused_like_any_reply_outside_the_contract() {
    for bad in [
        serde_json::json!("rule one"),
        serde_json::json!(""),
        serde_json::json!(7),
        serde_json::json!("r".repeat(129)),
    ] {
        let client = client_for(tools_with(serde_json::json!([
            { "ruleId": bad, "permission": "webfetch", "pattern": "*", "action": "allow" }
        ])))
        .await;
        assert!(
            client
                .fetch_agent_tools(&web_user(), "build")
                .await
                .is_err(),
            "{bad} was accepted"
        );
    }
}

#[test]
fn the_rule_id_follows_the_console_contract() {
    assert!(crate::admin::is_policy_rule_id(
        "019b0a52-7c00-7a3e-9d41-5b2f8c6e1a01"
    ));
    assert!(crate::admin::is_policy_rule_id("policy:1.rule_2-x"));
    assert!(crate::admin::is_policy_rule_id(
        &"r".repeat(crate::admin::POLICY_RULE_ID_MAX_LEN)
    ));
    for text in ["", " a", "-a", "a b", "a/b", "ü"] {
        assert!(!crate::admin::is_policy_rule_id(text), "{text:?}");
    }
}
