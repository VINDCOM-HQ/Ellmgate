use super::*;
use crate::auth::AuthedUser;
use crate::ids::{TenantId, UserId};
use crate::mcp_credentials::{
    McpCredentialDenialReason, StubCredentialOutcome, StubPerUserCredentials,
};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use secrecy::SecretString;

const PER_USER_TOKEN: &str = "gho_peruseraccesstokenmaterial";
const SERVER_ID: &str = "srv-jira";

fn principal() -> AuthContext {
    AuthContext::oidc(AuthedUser::for_test(
        TenantId::new(uuid::Uuid::new_v4()),
        UserId::new(uuid::Uuid::new_v4()),
    ))
}

fn per_user_server() -> ResolvedMcpServer {
    let mut server = server("jira", "https://mcp.example.com:443/mcp/", "per_user_oauth");
    server.mcp_server_id = Some(SERVER_ID.to_string());
    server
}

fn status_of(error: &McpToolError) -> StatusCode {
    mcp_call_failure(error).into_response().status()
}

fn error_code(error: &McpToolError) -> Option<String> {
    mcp_call_failure(error)
        .into_response()
        .headers()
        .get("x-ellmgate-error-code")
        .and_then(|value| value.to_str().ok())
        .map(str::to_string)
}

#[tokio::test]
async fn a_stored_credential_makes_the_server_callable_rather_than_pending() {
    let vault = StubPerUserCredentials::new();
    vault.set_outcome(
        SERVER_ID,
        StubCredentialOutcome::Authorized(SecretString::from(PER_USER_TOKEN)),
    );
    let servers = vec![per_user_server()];

    let (credentials, outcome) =
        resolve_principal_credentials(&vault, &principal(), &servers).await;

    assert!(credentials.authorization_for("jira").is_some());
    assert_eq!(outcome, PrincipalCredentialOutcome::default());
    assert!(enforce_credential_outcome(&outcome, "jira").is_ok());

    let registry = McpRegistry::for_test_with_servers(Vec::new(), Vec::new(), Vec::new());
    assert!(
        enforce_pending_authorisation(&registry, "jira").is_ok(),
        "an authorised server must not also be listed as awaiting authorisation"
    );
    assert!(!format!("{credentials:?}").contains(PER_USER_TOKEN));
}

#[tokio::test]
async fn resolution_names_the_server_the_credential_belongs_to() {
    let vault = StubPerUserCredentials::new();
    vault.set_outcome(
        SERVER_ID,
        StubCredentialOutcome::Authorized(SecretString::from(PER_USER_TOKEN)),
    );
    let servers = vec![per_user_server()];

    let _ = resolve_principal_credentials(&vault, &principal(), &servers).await;

    assert_eq!(
        vault.resolved_server_names(),
        vec!["jira".to_string()],
        "the stored row names the server only by its console id, so a refresh can reach \
                 the configured oauth client only if resolution carries the server name too"
    );
}

#[tokio::test]
async fn a_server_with_no_stored_credential_still_returns_403() {
    let vault = StubPerUserCredentials::new();
    let servers = vec![per_user_server()];

    let (credentials, outcome) =
        resolve_principal_credentials(&vault, &principal(), &servers).await;
    assert!(credentials.is_empty());
    assert_eq!(outcome, PrincipalCredentialOutcome::default());

    let registry = McpRegistry::from_resolved_for_principal(servers, &credentials)
        .await
        .expect("an unauthorised per-user server is not a build failure");
    let refusal = enforce_pending_authorisation(&registry, "jira")
        .expect_err("the developer must be prompted to authorise");
    assert_eq!(refusal, McpToolError::AuthRequired);
    assert_eq!(status_of(&refusal), StatusCode::FORBIDDEN);
    assert_eq!(
        error_code(&refusal).as_deref(),
        Some("mcp_authorization_required")
    );
}

#[tokio::test]
async fn a_revoked_credential_returns_403_so_disconnect_takes_effect_on_the_next_call() {
    let vault = StubPerUserCredentials::new();
    vault.set_outcome(
        SERVER_ID,
        StubCredentialOutcome::Authorized(SecretString::from(PER_USER_TOKEN)),
    );
    let authed = principal();
    let servers = vec![per_user_server()];

    let (before, _) = resolve_principal_credentials(&vault, &authed, &servers).await;
    assert!(before.authorization_for("jira").is_some());

    let key = per_principal_credential_key(&authed, &servers[0]).expect("key");
    vault.revoke(&key).await.expect("revoke");

    let (after, outcome) = resolve_principal_credentials(&vault, &authed, &servers).await;
    assert!(after.is_empty(), "a revoked credential must not be served");
    assert!(enforce_credential_outcome(&outcome, "jira").is_ok());

    let registry = McpRegistry::from_resolved_for_principal(servers, &after)
        .await
        .expect("registry builds");
    assert_eq!(
        enforce_pending_authorisation(&registry, "jira").err(),
        Some(McpToolError::AuthRequired)
    );
}

#[tokio::test]
async fn a_denied_credential_is_a_denial_and_never_a_prompt_to_reconnect() {
    for reason in [
        McpCredentialDenialReason::AudienceMismatch,
        McpCredentialDenialReason::CiphertextUnauthenticated,
        McpCredentialDenialReason::CorruptRecord,
    ] {
        let vault = StubPerUserCredentials::new();
        vault.set_outcome(SERVER_ID, StubCredentialOutcome::Denied(reason));
        let servers = vec![per_user_server()];

        let (credentials, outcome) =
            resolve_principal_credentials(&vault, &principal(), &servers).await;
        assert!(credentials.is_empty());
        assert_eq!(outcome.denied, vec!["jira".to_string()]);
        assert!(outcome.unavailable.is_empty());

        let refusal = enforce_credential_outcome(&outcome, "jira")
            .expect_err("a denied credential must refuse the call");
        assert_eq!(refusal, McpToolError::Denied);
        assert_eq!(status_of(&refusal), StatusCode::FORBIDDEN);
        assert_eq!(error_code(&refusal).as_deref(), Some("mcp_tool_denied"));
        assert_ne!(
            error_code(&refusal).as_deref(),
            Some("mcp_authorization_required"),
            "{reason:?} is not fixed by reconnecting, so it must not read as one"
        );
    }
}

#[tokio::test]
async fn a_reachability_failure_is_a_502_and_never_a_prompt_to_reconnect() {
    let vault = StubPerUserCredentials::new();
    vault.set_outcome(SERVER_ID, StubCredentialOutcome::Unavailable);
    let servers = vec![per_user_server()];

    let (credentials, outcome) =
        resolve_principal_credentials(&vault, &principal(), &servers).await;
    assert!(credentials.is_empty());
    assert_eq!(outcome.unavailable, vec!["jira".to_string()]);
    assert!(outcome.denied.is_empty());

    let refusal = enforce_credential_outcome(&outcome, "jira")
        .expect_err("an unreachable authorisation server must refuse the call");
    assert_eq!(refusal, McpToolError::Unavailable);
    assert_eq!(status_of(&refusal), StatusCode::BAD_GATEWAY);
    assert_eq!(
        error_code(&refusal).as_deref(),
        Some("mcp_server_unavailable"),
    );
    assert_ne!(
        error_code(&refusal).as_deref(),
        Some("mcp_authorization_required"),
        "telling a user to reconnect when the service is down is a loop that cannot help"
    );
}

#[tokio::test]
async fn the_three_vault_outcomes_are_three_distinct_transport_answers() {
    let mut seen: Vec<(StatusCode, Option<String>)> = Vec::new();
    for outcome in [
        PrincipalCredentialOutcome::default(),
        PrincipalCredentialOutcome {
            denied: vec!["jira".to_string()],
            unavailable: Vec::new(),
        },
        PrincipalCredentialOutcome {
            denied: Vec::new(),
            unavailable: vec!["jira".to_string()],
        },
    ] {
        let answer = match enforce_credential_outcome(&outcome, "jira") {
            Ok(()) => (StatusCode::OK, None),
            Err(error) => (status_of(&error), error_code(&error)),
        };
        assert!(!seen.contains(&answer), "{answer:?} is not distinct");
        seen.push(answer);
    }
    assert_eq!(seen.len(), 3);
}

#[tokio::test]
async fn the_call_audience_is_the_one_shared_canonical_form_of_the_configured_url() {
    let vault = StubPerUserCredentials::new();
    let servers = vec![per_user_server()];
    resolve_principal_credentials(&vault, &principal(), &servers).await;

    assert_eq!(
        vault.resolved_audiences(),
        vec!["https://mcp.example.com/mcp".to_string()],
        "the call route and the broker must fold the identifier the same way"
    );
    assert_eq!(
        call_audience(&servers[0]).map(|audience| audience.as_str().to_string()),
        crate::routes::mcp_oauth::discovery::canonical_identifier(
            "https://mcp.example.com:443/mcp/"
        ),
    );
}

#[tokio::test]
async fn the_credential_key_names_the_authenticated_principal_and_the_console_server_id() {
    let vault = StubPerUserCredentials::new();
    let authed = principal();
    let servers = vec![per_user_server()];
    resolve_principal_credentials(&vault, &authed, &servers).await;

    assert_eq!(
        vault.resolved_keys(),
        vec![(authed.tenant(), authed.user(), SERVER_ID.to_string())]
    );
}

#[tokio::test]
async fn a_foreign_principal_never_resolves_against_this_principal_s_key() {
    let vault = StubPerUserCredentials::new();
    vault.set_outcome(
        SERVER_ID,
        StubCredentialOutcome::Authorized(SecretString::from(PER_USER_TOKEN)),
    );
    let owner = principal();
    let stranger = principal();
    let servers = vec![per_user_server()];

    resolve_principal_credentials(&vault, &owner, &servers).await;
    resolve_principal_credentials(&vault, &stranger, &servers).await;

    let keys = vault.resolved_keys();
    assert_eq!(keys.len(), 2);
    assert_ne!(keys[0].0, keys[1].0, "the tenant must come from the caller");
    assert_ne!(keys[0].1, keys[1].1, "the user must come from the caller");
    assert!(
        keys.iter().all(|(_, _, server)| server == SERVER_ID),
        "the server id must come from the console, never from the caller"
    );
}

#[tokio::test]
async fn a_server_the_console_cannot_name_or_locate_stays_pending_rather_than_guessing() {
    let vault = StubPerUserCredentials::new();
    let mut nameless = per_user_server();
    nameless.mcp_server_id = None;
    let mut urlless = per_user_server();
    urlless.url = None;
    let mut relative = per_user_server();
    relative.url = Some("not-a-url".to_string());

    let servers = vec![nameless, urlless, relative];
    let (credentials, outcome) =
        resolve_principal_credentials(&vault, &principal(), &servers).await;

    assert!(credentials.is_empty());
    assert_eq!(outcome, PrincipalCredentialOutcome::default());
    assert!(vault.resolved_keys().is_empty());
}

#[tokio::test]
async fn a_tenant_shared_server_is_never_resolved_against_the_per_user_vault() {
    let vault = StubPerUserCredentials::new();
    let servers = vec![server(
        "github",
        "https://mcp.example.com/mcp",
        "tenant_shared",
    )];
    let (credentials, outcome) =
        resolve_principal_credentials(&vault, &principal(), &servers).await;
    assert!(credentials.is_empty());
    assert_eq!(outcome, PrincipalCredentialOutcome::default());
    assert!(vault.resolved_keys().is_empty());
}

#[test]
fn the_call_path_checks_the_credential_outcome_before_it_prompts_for_authorisation() {
    let source = include_str!("../../mcp.rs");
    let call_path = source
        .split("pub async fn post_call(")
        .nth(1)
        .and_then(|rest| rest.split("#[cfg(test)]").next())
        .expect("post_call body");
    let credential = call_path
        .find("enforce_credential_outcome(")
        .expect("the call path resolves the per-user credential");
    let pending = call_path
        .find("enforce_pending_authorisation(")
        .expect("the call path still checks for a server awaiting authorisation");
    assert!(
        credential < pending,
        "a reachability or denial answer must be given before a reconnect prompt"
    );
}
