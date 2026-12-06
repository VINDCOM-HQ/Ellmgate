use super::test_support::*;
use super::{BrokerRefusal, CallbackParams, LaunchParams, complete_callback, launch_authorization};
use url::Url;

#[tokio::test]
async fn leaked_authorize_url_cannot_land_an_attacker_token_in_the_victim_row() {
    let harness = harness_with(MockBehaviour::default())
        .await
        .expect("harness");

    let victim_txn = begin(&harness, tenant_a(), victim())
        .await
        .expect("begin authorization");
    let (authorize_url, victim_session) = launch(&harness, &victim_txn).await.expect("launch");
    let leaked_state = state_of(&authorize_url).expect("authorize url carries state");

    let attacker_txn = begin(&harness, tenant_a(), attacker())
        .await
        .expect("begin authorization");
    let (_attacker_authorize_url, attacker_session) =
        launch(&harness, &attacker_txn).await.expect("launch");

    let refusal = complete_callback(
        &harness.broker,
        Some(attacker_session),
        CallbackParams {
            code: Some("attacker-authorization-code".to_string()),
            state: Some(leaked_state.clone()),
            iss: None,
            error: None,
            error_description: None,
        },
    )
    .await
    .expect_err("an attacker session must not complete the victim's transaction");

    assert!(
        matches!(refusal, BrokerRefusal::InitiatorMismatch),
        "expected InitiatorMismatch, got {refusal:?}"
    );
    assert_eq!(
        harness.vault.len(),
        0,
        "no credential may be written when the completing party is not the initiator"
    );
    assert!(
        !harness.vault.has_credential_for(tenant_a(), victim()),
        "the victim's row must be untouched"
    );

    let after = complete_callback(
        &harness.broker,
        Some(victim_session),
        CallbackParams {
            code: Some("victim-code".to_string()),
            state: Some(leaked_state),
            iss: None,
            error: None,
            error_description: None,
        },
    )
    .await;
    assert!(
        after.is_err(),
        "a transaction burnt by an impersonation attempt must not be completable"
    );
}

#[tokio::test]
async fn callback_without_a_broker_session_is_refused() {
    let harness = harness_with(MockBehaviour::default())
        .await
        .expect("harness");
    let begun = begin(&harness, tenant_a(), victim())
        .await
        .expect("begin authorization");
    let (authorize_url, _session) = launch(&harness, &begun).await.expect("launch");

    let refusal = complete_callback(
        &harness.broker,
        None,
        CallbackParams {
            code: Some("code".to_string()),
            state: Some(state_of(&authorize_url).expect("authorize url carries state")),
            iss: None,
            error: None,
            error_description: None,
        },
    )
    .await
    .expect_err("no session cookie must be refused");

    assert!(matches!(refusal, BrokerRefusal::SessionRequired));
    assert_eq!(harness.vault.len(), 0);
}

#[tokio::test]
async fn tampered_broker_session_cookie_is_refused() {
    let harness = harness_with(MockBehaviour::default())
        .await
        .expect("harness");
    let begun = begin(&harness, tenant_a(), victim())
        .await
        .expect("begin authorization");
    let (authorize_url, session) = launch(&harness, &begun).await.expect("launch");

    let mut tampered = session.into_bytes();
    let last = tampered.len() - 1;
    tampered[last] ^= 0x01;
    let tampered = String::from_utf8_lossy(&tampered).to_string();

    let refusal = complete_callback(
        &harness.broker,
        Some(tampered),
        CallbackParams {
            code: Some("code".to_string()),
            state: Some(state_of(&authorize_url).expect("authorize url carries state")),
            iss: None,
            error: None,
            error_description: None,
        },
    )
    .await
    .expect_err("a tampered session cookie must be refused");

    assert!(matches!(refusal, BrokerRefusal::SessionRequired));
    assert_eq!(harness.vault.len(), 0);
}

#[tokio::test]
async fn foreign_tenant_session_cannot_complete_the_transaction() {
    let harness = harness_with(MockBehaviour::default())
        .await
        .expect("harness");
    let begun = begin(&harness, tenant_a(), victim())
        .await
        .expect("begin authorization");
    let (authorize_url, _session) = launch(&harness, &begun).await.expect("launch");

    let foreign_session = harness
        .broker
        .sessions
        .issue(tenant_foreign(), victim(), begun.authorization_id)
        .expect("issue foreign session");

    let refusal = complete_callback(
        &harness.broker,
        Some(foreign_session),
        CallbackParams {
            code: Some("code".to_string()),
            state: Some(state_of(&authorize_url).expect("authorize url carries state")),
            iss: None,
            error: None,
            error_description: None,
        },
    )
    .await
    .expect_err("a foreign-tenant session must be refused");

    assert!(matches!(refusal, BrokerRefusal::InitiatorMismatch));
    assert_eq!(harness.vault.len(), 0);
}

#[tokio::test]
async fn launch_token_is_single_use() {
    let harness = harness_with(MockBehaviour::default())
        .await
        .expect("harness");
    let begun = begin(&harness, tenant_a(), victim())
        .await
        .expect("begin authorization");
    let launch_url = Url::parse(&begun.launch_url).unwrap();
    let secret = launch_url
        .query_pairs()
        .find(|(k, _)| k == "lt")
        .map(|(_, v)| v.to_string())
        .unwrap();

    launch_authorization(
        &harness.broker,
        LaunchParams {
            authorization_id: begun.authorization_id,
            launch_token: secret.clone(),
        },
    )
    .await
    .expect("first launch succeeds");

    let second = launch_authorization(
        &harness.broker,
        LaunchParams {
            authorization_id: begun.authorization_id,
            launch_token: secret,
        },
    )
    .await;
    assert!(second.is_err(), "the launch token must be single use");
}

#[tokio::test]
async fn wrong_launch_token_is_refused() {
    let harness = harness_with(MockBehaviour::default())
        .await
        .expect("harness");
    let begun = begin(&harness, tenant_a(), victim())
        .await
        .expect("begin authorization");

    let refusal = launch_authorization(
        &harness.broker,
        LaunchParams {
            authorization_id: begun.authorization_id,
            launch_token: "not-the-launch-token".to_string(),
        },
    )
    .await
    .expect_err("a wrong launch token must be refused");
    assert!(matches!(refusal, BrokerRefusal::LaunchTokenInvalid));
}

#[tokio::test]
async fn state_is_single_use() {
    let harness = harness_with(MockBehaviour::default())
        .await
        .expect("harness");
    let begun = begin(&harness, tenant_a(), victim())
        .await
        .expect("begin authorization");
    let (authorize_url, session) = launch(&harness, &begun).await.expect("launch");
    let state = state_of(&authorize_url).expect("authorize url carries state");
    let issuer = harness.provider.base.origin().ascii_serialization();

    complete_callback(
        &harness.broker,
        Some(session.clone()),
        CallbackParams {
            code: Some("code".to_string()),
            state: Some(state.clone()),
            iss: Some(issuer.clone()),
            error: None,
            error_description: None,
        },
    )
    .await
    .expect("first completion succeeds");

    let replay = complete_callback(
        &harness.broker,
        Some(session),
        CallbackParams {
            code: Some("code".to_string()),
            state: Some(state),
            iss: Some(issuer),
            error: None,
            error_description: None,
        },
    )
    .await;
    assert!(replay.is_err(), "state must be single use");
    assert_eq!(harness.vault.len(), 1, "exactly one credential is stored");
}

#[tokio::test]
async fn state_expires() {
    let harness = harness_with(MockBehaviour::default())
        .await
        .expect("harness");
    let begun = begin(&harness, tenant_a(), victim())
        .await
        .expect("begin authorization");
    let (authorize_url, session) = launch(&harness, &begun).await.expect("launch");

    harness.broker.store.expire_all_for_test().await;

    let refusal = complete_callback(
        &harness.broker,
        Some(session),
        CallbackParams {
            code: Some("code".to_string()),
            state: Some(state_of(&authorize_url).expect("authorize url carries state")),
            iss: None,
            error: None,
            error_description: None,
        },
    )
    .await
    .expect_err("an expired transaction must be refused");
    assert!(matches!(refusal, BrokerRefusal::UnknownState));
    assert_eq!(harness.vault.len(), 0);
}

#[tokio::test]
async fn unknown_state_is_refused_without_touching_the_vault() {
    let harness = harness_with(MockBehaviour::default())
        .await
        .expect("harness");
    let begun = begin(&harness, tenant_a(), victim())
        .await
        .expect("begin authorization");
    let (_authorize_url, session) = launch(&harness, &begun).await.expect("launch");

    let refusal = complete_callback(
        &harness.broker,
        Some(session),
        CallbackParams {
            code: Some("code".to_string()),
            state: Some("a-state-that-was-never-issued".to_string()),
            iss: None,
            error: None,
            error_description: None,
        },
    )
    .await
    .expect_err("an unknown state must be refused");
    assert!(matches!(refusal, BrokerRefusal::UnknownState));
    assert_eq!(harness.vault.len(), 0);
}

#[tokio::test]
async fn authorize_url_carries_pkce_s256_and_the_resource_indicator() {
    let harness = harness_with(MockBehaviour::default())
        .await
        .expect("harness");
    let begun = begin(&harness, tenant_a(), victim())
        .await
        .expect("begin authorization");
    let (authorize_url, _session) = launch(&harness, &begun).await.expect("launch");

    let params: std::collections::HashMap<String, String> = authorize_url
        .query_pairs()
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect();

    assert_eq!(
        params.get("response_type").map(String::as_str),
        Some("code")
    );
    assert_eq!(
        params.get("code_challenge_method").map(String::as_str),
        Some("S256"),
        "PKCE S256 is mandatory; `plain` is never offered"
    );
    assert!(
        params
            .get("code_challenge")
            .is_some_and(|c| c.len() == 43 && !c.contains('=')),
        "code_challenge must be base64url(SHA-256(verifier)) with no padding"
    );
    assert_eq!(
        params.get("client_id").map(String::as_str),
        Some("pasted-client-id")
    );
    assert_eq!(
        params.get("redirect_uri").map(String::as_str),
        Some(format!("{GATEWAY_URL}/mcp/oauth/callback").as_str())
    );
    assert!(
        params.contains_key("resource"),
        "RFC 8707 resource is sent unconditionally, per the MCP specification"
    );
    assert!(
        params.get("state").is_some_and(|s| s.len() >= 43),
        "state must carry at least 256 bits of CSPRNG entropy"
    );
}
