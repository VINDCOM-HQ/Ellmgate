use gateway_core::bot_delegation::Delegation;
use serde_json::json;

use super::*;

fn delegation(mcp: &[&str]) -> Delegation {
    crate::test_support::delegation::delegation(&["recall"], mcp)
        .unwrap_or_else(|| panic!("delegation fixture"))
}

#[test]
fn mcp_servers_are_narrowed_to_the_granted_list() {
    let bot = delegation(&["docs", "wiki"]);
    assert_eq!(
        granted_servers(Some(&bot), None),
        Some(vec!["docs".to_string(), "wiki".to_string()])
    );
    assert_eq!(
        granted_servers(
            Some(&bot),
            Some(vec!["private".to_string(), "wiki".to_string()])
        ),
        Some(vec!["wiki".to_string()])
    );
    assert_eq!(
        granted_servers(None, Some(vec!["private".to_string()])),
        Some(vec!["private".to_string()])
    );
    assert_eq!(granted_servers(None, None), None);
    assert!(server_allowed(Some(&bot), "docs"));
    assert!(!server_allowed(Some(&bot), "private"));
    assert!(server_allowed(None, "private"));
}

fn server(name: &str, mode: Option<&str>) -> gateway_core::mcp::ResolvedMcpServer {
    serde_json::from_value(json!({
        "name": name,
        "type": "remote",
        "url": "https://mcp.example.com",
        "credentialMode": mode,
    }))
    .unwrap_or_else(|error| panic!("{error}"))
}

fn names(values: &[&str]) -> Vec<String> {
    values.iter().map(ToString::to_string).collect()
}

#[test]
fn a_bot_turn_may_name_only_granted_mcp_servers_and_no_declarative_plugins() {
    let bot = delegation(&["docs", "wiki"]);
    assert!(refuse_turn_tools(Some(&bot), &names(&["docs"]), &[]).is_ok());
    assert!(refuse_turn_tools(Some(&bot), &[], &[]).is_ok());
    assert!(refuse_turn_tools(Some(&bot), &names(&["docs", "private"]), &[]).is_err());
    assert!(refuse_turn_tools(Some(&bot), &[], &names(&["jira"])).is_err());
    assert!(refuse_turn_tools(None, &names(&["private"]), &names(&["jira"])).is_ok());
}

#[test]
fn bots_use_only_servers_without_a_per_user_credential() {
    let bot = delegation(&["docs"]);
    assert!(shared_credentials_only(
        Some(&bot),
        &[
            server("docs", None),
            server("wiki", Some("none")),
            server("org", Some("tenant_shared"))
        ]
    ));
    for mode in ["per_user_oauth", "ema", "identity_forward", "something_new"] {
        assert!(
            !shared_credentials_only(Some(&bot), &[server("docs", Some(mode))]),
            "{mode}"
        );
    }
    assert!(shared_credentials_only(
        None,
        &[server("docs", Some("per_user_oauth"))]
    ));
}

#[test]
fn managed_server_side_tools_are_never_offered_to_bots() {
    assert!(!managed_tools_allowed(Some(&delegation(&["docs"]))));
    assert!(managed_tools_allowed(None));
}
