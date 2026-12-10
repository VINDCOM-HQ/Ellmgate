use std::sync::Arc;

use super::*;
use crate::admin::{
    PolicyBlockSettings, PolicyOnBlock, StoredPolicyControl, ToolPolicy, ToolPolicyRule,
};
use crate::ids::{TenantId, UserId};
use crate::tool_policy::{GatewayToolKind, ToolEffect};
use crate::web::fetch::HopGuard;
use crate::web::test_admin::CountingAdmin;

fn person() -> AuthContext {
    AuthContext::for_test(
        TenantId::new(uuid::Uuid::new_v4()),
        UserId::new(uuid::Uuid::new_v4()),
    )
}

fn engine() -> AuthContext {
    person().with_client_type(Some("desktop"))
}

fn control(id: &str, version: u32) -> StoredPolicyControl {
    StoredPolicyControl {
        id: id.to_string(),
        version,
        params: serde_json::Map::new(),
        on_block: None,
    }
}

fn rule(permission: &str, pattern: &str, action: &str, position: u32) -> ToolPolicyRule {
    ToolPolicyRule {
        rule_id: Some(format!("r-{position}")),
        permission: permission.to_string(),
        pattern: pattern.to_string(),
        action: action.to_string(),
        position,
        on_block: None,
    }
}

fn policy(controls: Vec<StoredPolicyControl>, rules: Vec<ToolPolicyRule>) -> ToolPolicy {
    ToolPolicy {
        rules,
        controls,
        policy_block: PolicyBlockSettings::default(),
    }
}

fn admin_serving(policy: Option<ToolPolicy>) -> Arc<CountingAdmin> {
    let admin = Arc::new(CountingAdmin::serving(None));
    *admin
        .tool_policy
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner) = policy;
    admin
}

fn audits(admin: &CountingAdmin) -> Vec<&'static str> {
    admin
        .tool_approval_audits
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .iter()
        .map(|event| event.action)
        .collect()
}

fn audited_names(admin: &CountingAdmin) -> Vec<(String, String)> {
    admin
        .tool_approval_audits
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .iter()
        .map(|event| {
            (
                event.tool_name.clone().unwrap_or_default(),
                event.server_name.clone().unwrap_or_default(),
            )
        })
        .collect()
}

fn audited_classes(admin: &CountingAdmin) -> Vec<Option<String>> {
    admin
        .tool_approval_audits
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .iter()
        .map(|event| event.refusal_class.clone())
        .collect()
}

const FETCH: GatewayTool<'static> = GatewayTool {
    name: "webfetch",
    kind: GatewayToolKind::WebFetch,
    effect: ToolEffect::Unknown,
};

const SEARCH: GatewayTool<'static> = GatewayTool {
    name: "websearch",
    kind: GatewayToolKind::WebSearch,
    effect: ToolEffect::Unknown,
};

const MCP_WRITE: GatewayTool<'static> = GatewayTool {
    name: "github_create_issue",
    kind: GatewayToolKind::Mcp,
    effect: ToolEffect::Unknown,
};

const PLUGIN: GatewayTool<'static> = GatewayTool {
    name: "weather_forecast",
    kind: GatewayToolKind::Plugin,
    effect: ToolEffect::Unknown,
};

async fn direct(
    admin: &Arc<CountingAdmin>,
    authed: &AuthContext,
    tool: &GatewayTool<'_>,
    arguments: &str,
) -> Result<(), GatewayError> {
    let shared: Arc<dyn AdminClient> = admin.clone();
    authorise_direct_call(&shared, authed, tool, "Ellmgate", arguments)
        .await
        .map(|_| ())
}

#[tokio::test]
async fn no_network_refuses_a_direct_web_fetch_for_a_signed_in_person_and_audits_it() {
    let admin = admin_serving(Some(policy(vec![control("block_network", 1)], Vec::new())));
    let refused = direct(&admin, &person(), &FETCH, r#"{"url":"https://a.example/"}"#)
        .await
        .expect_err("refused");
    assert!(matches!(
        refused,
        GatewayError::Forbidden(ForbiddenReason::ToolPolicyBlocked)
    ));
    assert_eq!(audits(&admin), vec!["gateway.tool_approval.policy_denied"]);
    assert_eq!(
        audited_names(&admin),
        vec![(String::from("webfetch"), String::from("Ellmgate"))]
    );
    assert_eq!(
        audited_classes(&admin),
        vec![Some(String::from("network_outbound"))]
    );
    let recorded = admin
        .tool_approval_audits
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone();
    let wire = serde_json::to_string(&recorded).unwrap_or_default();
    assert!(!wire.contains("a.example"));
    assert!(!wire.contains("block_network"));
}

#[tokio::test]
async fn no_network_refuses_a_direct_web_search_even_for_an_engine() {
    let admin = admin_serving(Some(policy(vec![control("block_network", 1)], Vec::new())));
    let refused = direct(&admin, &engine(), &SEARCH, r#"{"query":"q"}"#)
        .await
        .expect_err("refused");
    assert!(matches!(
        refused,
        GatewayError::Forbidden(ForbiddenReason::ToolPolicyBlocked)
    ));
}

#[tokio::test]
async fn read_only_keeps_direct_web_fetch_and_search() {
    let admin = admin_serving(Some(policy(vec![control("read_only", 2)], Vec::new())));
    assert!(
        direct(&admin, &person(), &FETCH, r#"{"url":"https://a.example/"}"#)
            .await
            .is_ok()
    );
    assert!(
        direct(&admin, &person(), &SEARCH, r#"{"query":"q"}"#)
            .await
            .is_ok()
    );
    assert!(audits(&admin).is_empty());
}

#[tokio::test]
async fn a_custom_deny_refuses_a_direct_web_fetch_by_its_url() {
    let admin = admin_serving(Some(policy(
        Vec::new(),
        vec![
            rule("webfetch", "*", "allow", 0),
            rule("webfetch", "https://evil.example/*", "deny", 1),
        ],
    )));
    assert!(
        direct(
            &admin,
            &person(),
            &FETCH,
            r#"{"url":"https://good.example/"}"#
        )
        .await
        .is_ok()
    );
    assert!(
        direct(
            &admin,
            &person(),
            &FETCH,
            r#"{"url":"https://evil.example/a"}"#
        )
        .await
        .is_err()
    );
}

#[tokio::test]
async fn a_policy_ask_is_refused_for_a_person_and_accepted_from_an_engine_that_asked() {
    let admin = admin_serving(Some(policy(
        Vec::new(),
        vec![rule("websearch", "*", "ask", 0)],
    )));
    let refused = direct(&admin, &person(), &SEARCH, r#"{"query":"q"}"#)
        .await
        .expect_err("asks");
    assert!(matches!(refused, GatewayError::Refused(_)));
    assert!(
        direct(&admin, &engine(), &SEARCH, r#"{"query":"q"}"#)
            .await
            .is_ok()
    );
}

#[tokio::test]
async fn read_only_refuses_a_direct_mcp_call_and_a_plugin_call() {
    let admin = admin_serving(Some(policy(vec![control("read_only", 2)], Vec::new())));
    for tool in [MCP_WRITE, PLUGIN] {
        assert!(matches!(
            direct(&admin, &engine(), &tool, "{}").await,
            Err(GatewayError::Forbidden(ForbiddenReason::ToolPolicyBlocked))
        ));
    }
}

#[tokio::test]
async fn a_custom_deny_refuses_a_declarative_plugin_call() {
    let admin = admin_serving(Some(policy(
        Vec::new(),
        vec![rule("weather_*", "*", "deny", 0)],
    )));
    assert!(matches!(
        direct(&admin, &engine(), &PLUGIN, r#"{"city":"x"}"#).await,
        Err(GatewayError::Forbidden(ForbiddenReason::ToolPolicyBlocked))
    ));
}

#[tokio::test]
async fn a_policy_that_cannot_be_loaded_fails_closed() {
    let admin = admin_serving(None);
    assert!(matches!(
        direct(&admin, &person(), &FETCH, r#"{"url":"https://a/"}"#).await,
        Err(GatewayError::AdminConsoleUnavailable)
    ));
}

#[tokio::test]
async fn a_gated_deny_carries_the_class_and_the_end_the_turn_choice_without_the_rule() {
    let mut ending = rule("webfetch", "https://secret.example/*", "deny", 3);
    ending.on_block = Some(PolicyOnBlock::EndTurn);
    let caller = CallerToolPolicy::new(policy(Vec::new(), vec![ending]));
    let error = gate_call(
        &caller,
        &FETCH,
        "Ellmgate",
        r#"{"url":"https://secret.example/x"}"#,
        None,
    )
    .await
    .expect_err("denied");
    let refusal = crate::tool_policy::policy_refusal_of(&error).expect("typed refusal");
    assert_eq!(refusal.refusal_class, "network_outbound");
    assert_eq!(refusal.on_block, Some(PolicyOnBlock::EndTurn));
    let text = error.to_string();
    assert!(!text.contains("secret.example"));
    assert!(!text.contains("webfetch"));
}

#[tokio::test]
async fn an_ask_every_time_never_offers_the_session_and_ask_does() {
    let every = CallerToolPolicy::new(policy(
        Vec::new(),
        vec![rule("websearch", "*", "ask_every_time", 0)],
    ));
    let ask = CallerToolPolicy::new(policy(Vec::new(), vec![rule("websearch", "*", "ask", 0)]));
    let arguments = r#"{"query":"q"}"#;
    let every_gate = gate_call(&every, &SEARCH, "Ellmgate", arguments, None)
        .await
        .expect("asks");
    let ask_gate = gate_call(&ask, &SEARCH, "Ellmgate", arguments, None)
        .await
        .expect("asks");
    assert_eq!(
        every_gate.gate,
        PolicyGate::Ask {
            session_approval: false
        }
    );
    assert_eq!(
        ask_gate.gate,
        PolicyGate::Ask {
            session_approval: true
        }
    );
    assert_eq!(ask_gate.rule_key, "id:r-0");
}

fn url_arguments(url: &str) -> String {
    serde_json::json!({ "url": url }).to_string()
}

#[tokio::test]
async fn a_url_deny_refuses_every_spelling_of_the_denied_host_on_the_direct_route() {
    let admin = admin_serving(Some(policy(
        Vec::new(),
        vec![rule("webfetch", "https://evil.example/*", "deny", 0)],
    )));
    for url in [
        "https://EVIL.example/x",
        "HTTPS://evil.example/x",
        "https://evil.example:443/x",
        "https://u@evil.example/x",
        "https://evil.example./x",
        "https://evil.example:8443/x",
    ] {
        assert!(
            matches!(
                direct(&admin, &person(), &FETCH, &url_arguments(url)).await,
                Err(GatewayError::Forbidden(ForbiddenReason::ToolPolicyBlocked))
            ),
            "{url}"
        );
    }
}

#[tokio::test]
async fn an_allowlist_host_wildcard_is_not_satisfied_by_text_in_the_query_or_fragment() {
    let admin = admin_serving(Some(policy(
        Vec::new(),
        vec![
            rule("webfetch", "*", "deny", 0),
            rule("webfetch", "https://*.corp.example/*", "allow", 1),
        ],
    )));
    for url in [
        "https://attacker.example/?.corp.example/",
        "https://attacker.example/#.corp.example/",
        "https://wiki.corp.example@attacker.example/",
    ] {
        assert!(
            matches!(
                direct(&admin, &person(), &FETCH, &url_arguments(url)).await,
                Err(GatewayError::Forbidden(ForbiddenReason::ToolPolicyBlocked))
            ),
            "{url}"
        );
    }
    assert!(
        direct(
            &admin,
            &person(),
            &FETCH,
            &url_arguments("https://wiki.corp.example/page")
        )
        .await
        .is_ok()
    );
}

fn redirect_to(url: &str) -> reqwest::Url {
    reqwest::Url::parse(url).expect("a valid URL")
}

#[tokio::test]
async fn a_redirect_hop_the_policy_denies_stops_the_fetch_with_the_policy_refusal() {
    let caller = CallerToolPolicy::new(policy(
        Vec::new(),
        vec![
            rule("webfetch", "*", "deny", 0),
            rule("webfetch", "https://docs.example/*", "allow", 1),
        ],
    ));
    let start = caller.decide(
        &FETCH,
        &RuleTarget::Text(String::from("https://docs.example/a")),
    );
    let hops = PolicyHops::new(&caller, start.rule_key, "Ellmgate", None);
    assert!(
        hops.check(&redirect_to("https://docs.example/b"))
            .await
            .is_ok()
    );
    let refused = hops
        .check(&redirect_to("https://attacker.example/"))
        .await
        .expect_err("denied hop");
    assert_eq!(
        refused.code(),
        gateway_core::error::TOOL_POLICY_BLOCKED_CODE
    );
    let kept = hops.refusal().expect("the typed refusal is kept");
    assert_eq!(kept.refusal_class, "network_outbound");
}

#[tokio::test]
async fn a_redirect_hop_asked_about_by_another_rule_is_refused_and_the_same_rule_runs() {
    let caller = CallerToolPolicy::new(policy(
        Vec::new(),
        vec![
            rule("webfetch", "*", "ask", 0),
            rule("webfetch", "https://docs.example/*", "allow", 1),
        ],
    ));
    let allowed_start = caller.decide(
        &FETCH,
        &RuleTarget::Text(String::from("https://docs.example/a")),
    );
    let from_allowed = PolicyHops::new(&caller, allowed_start.rule_key, "Ellmgate", None);
    let refused = from_allowed
        .check(&redirect_to("https://other.example/"))
        .await
        .expect_err("an unapproved ask");
    assert_eq!(
        refused.code(),
        crate::tool_approval::APPROVAL_REQUIRED.code()
    );
    let asked_start = caller.decide(
        &FETCH,
        &RuleTarget::Text(String::from("https://other.example/")),
    );
    let from_asked = PolicyHops::new(&caller, asked_start.rule_key, "Ellmgate", None);
    assert!(
        from_asked
            .check(&redirect_to("https://third.example/"))
            .await
            .is_ok()
    );
}

#[tokio::test]
async fn a_search_content_fetch_runs_only_where_the_policy_allows_and_audits_a_denial_once() {
    let counting = admin_serving(None);
    let shared: Arc<dyn AdminClient> = counting.clone();
    let audit = AdminApprovalAudit::new(shared, person(), request_id(), None);
    let caller = CallerToolPolicy::new(policy(
        Vec::new(),
        vec![
            rule("webfetch", "https://evil.example/*", "deny", 0),
            rule("webfetch", "https://ask.example/*", "ask", 1),
        ],
    ));
    let audited = std::sync::atomic::AtomicBool::new(false);
    let guard = ContentFetchGuard::new(&caller, "Ellmgate", Some(&audit), &audited);
    assert!(
        guard
            .check(&redirect_to("https://docs.example/a"))
            .await
            .is_ok()
    );
    assert!(
        guard
            .check(&redirect_to("https://ask.example/a"))
            .await
            .is_err()
    );
    for url in ["https://EVIL.example/a", "https://evil.example/b"] {
        let refused = guard
            .check(&redirect_to(url))
            .await
            .expect_err("denied content");
        assert_eq!(
            refused.code(),
            gateway_core::error::TOOL_POLICY_BLOCKED_CODE
        );
    }
    assert_eq!(
        audits(&counting),
        vec!["gateway.tool_approval.policy_denied"]
    );
}

fn web_access_denial() -> WebError {
    WebError::denied_for(
        "blocked.example",
        &ellmgate_web_category_pack::Reason::CustomDomain,
    )
}

async fn blocked_web_call(counting: &Arc<CountingAdmin>, error: WebError) -> anyhow::Error {
    let shared: Arc<dyn AdminClient> = counting.clone();
    let audit = AdminApprovalAudit::new(shared, person(), request_id(), None);
    web_access_block(
        error,
        &WebAccessCall {
            tool_name: "webfetch",
            server_name: "Ellmgate",
            audit: Some(&audit),
        },
    )
    .await
}

#[tokio::test]
async fn a_web_access_denial_becomes_an_audited_organisation_block_of_network_access() {
    let counting = admin_serving(None);
    let blocked = blocked_web_call(&counting, web_access_denial()).await;
    let refusal = crate::tool_policy::policy_refusal_of(&blocked).expect("an organisation block");
    assert_eq!(refusal, &web_access_refusal("webfetch", "Ellmgate"));
    assert_eq!(refusal.refusal_class, "network_outbound");
    assert_eq!(refusal.on_block, None);
    assert_eq!(
        crate::agent_tool_error::agent_tool_error_message(&blocked),
        crate::web::error::ACCESS_DENIED_MESSAGE
    );
    assert_eq!(
        audits(&counting),
        vec!["gateway.tool_approval.policy_denied"]
    );
    assert_eq!(
        audited_names(&counting),
        vec![(String::from("webfetch"), String::from("Ellmgate"))]
    );
    assert_eq!(
        audited_classes(&counting),
        vec![Some(String::from("network_outbound"))]
    );
    let recorded = counting
        .tool_approval_audits
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone();
    let wire = serde_json::to_string(&recorded).unwrap_or_default();
    assert!(!wire.contains("blocked.example"));
}

#[tokio::test]
async fn web_failures_that_are_not_policy_denials_are_not_organisation_blocks() {
    let counting = admin_serving(None);
    for error in [
        WebError::private_address("10.0.0.1"),
        WebError::fetch_failed(crate::web::error::FetchFailure::Timeout),
        WebError::rate_limited(),
        WebError::tool_policy_blocked(),
    ] {
        let failed = blocked_web_call(&counting, error).await;
        assert!(crate::tool_policy::policy_refusal_of(&failed).is_none());
    }
    assert!(audits(&counting).is_empty());
}

#[tokio::test]
async fn a_web_access_block_follows_the_organisation_on_block_setting() {
    let counting = admin_serving(None);
    let blocked = blocked_web_call(&counting, web_access_denial()).await;
    let refusal = crate::tool_policy::policy_refusal_of(&blocked).expect("an organisation block");
    let settings = |default| PolicyBlockSettings {
        default,
        allow_policy_override: true,
        per_turn_limit: 2,
        per_session_limit: 5,
    };

    let mut ending = crate::policy_block::PolicyBlockTurn::new(settings(PolicyOnBlock::EndTurn));
    let ended = ending.observe(&[refusal], Some(1)).expect("the turn ends");
    assert_eq!(
        ended.finish_reason(),
        crate::policy_block::POLICY_BLOCKED_FINISH
    );
    assert_eq!(ended.refusal_class(), "network_outbound");

    let mut continuing =
        crate::policy_block::PolicyBlockTurn::new(settings(PolicyOnBlock::Continue));
    assert_eq!(continuing.observe(&[refusal], Some(1)), None);
    let limited = continuing
        .observe(&[refusal], Some(2))
        .expect("the per-turn limit ends the turn");
    assert_eq!(
        limited.finish_reason(),
        crate::policy_block::POLICY_BLOCK_LIMIT_FINISH
    );

    let mut held = crate::policy_block::PolicyBlockTurn::new(settings(PolicyOnBlock::Continue));
    let session = held
        .observe(&[refusal], Some(5))
        .expect("the per-session limit holds the session");
    assert_eq!(session.repeated.map(|repeated| repeated.limit), Some(5));
}
