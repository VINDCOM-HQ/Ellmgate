use serde_json::json;

use super::*;
use crate::auth::{AuthedUser, EllmgateClaims};
use crate::ids::{TenantId, UserId};

fn grant() -> DelegationGrant {
    DelegationGrant {
        bot_host_id: Uuid::from_u128(0x9b1c_2d3e),
        replica_id: Uuid::from_u128(0x1a2b_3c4d),
        key_thumbprint: [7; 32],
        epoch: 7,
        issued_at: 1_800_000_000,
        tools: vec!["remember".to_string(), "recall".to_string()],
        mcp_servers: vec!["docs".to_string()],
    }
}

#[test]
fn a_valid_grant_keeps_every_field_and_answers_tool_and_server_checks() {
    let delegation = Delegation::new(grant()).expect("delegation");
    assert_eq!(delegation.bot_host_id(), Uuid::from_u128(0x9b1c_2d3e));
    assert_eq!(delegation.replica_id(), Uuid::from_u128(0x1a2b_3c4d));
    assert_eq!(delegation.key_thumbprint(), &[7; 32]);
    assert_eq!(delegation.epoch(), 7);
    assert_eq!(delegation.issued_at(), 1_800_000_000);
    assert_eq!(delegation.tools(), ["remember", "recall"]);
    assert_eq!(delegation.mcp_servers(), ["docs"]);
    assert!(delegation.allows_tool("recall"));
    assert!(!delegation.allows_tool("websearch"));
    assert!(delegation.allows_mcp_server("docs"));
    assert!(!delegation.allows_mcp_server("private"));
}

#[test]
fn empty_tool_and_server_lists_grant_nothing() {
    let delegation = Delegation::new(DelegationGrant {
        tools: Vec::new(),
        mcp_servers: Vec::new(),
        ..grant()
    })
    .expect("delegation");
    assert!(delegation.tools().is_empty());
    assert!(!delegation.allows_tool("recall"));
    assert!(!delegation.allows_mcp_server("docs"));
}

fn numbered(count: usize) -> Vec<String> {
    (0..count).map(|index| format!("n{index}")).collect()
}

#[test]
fn grants_are_bounded_in_count_and_name_length_whatever_admitted_them() {
    let longest = "x".repeat(MAX_DELEGATED_NAME_LEN);
    let at_bounds = DelegationGrant {
        tools: numbered(MAX_DELEGATED_TOOLS),
        mcp_servers: numbered(MAX_DELEGATED_MCP_SERVERS - 1)
            .into_iter()
            .chain([longest.clone()])
            .collect(),
        ..grant()
    };
    assert!(Delegation::new(at_bounds).is_some());
    for beyond in [
        DelegationGrant {
            tools: numbered(MAX_DELEGATED_TOOLS + 1),
            ..grant()
        },
        DelegationGrant {
            mcp_servers: numbered(MAX_DELEGATED_MCP_SERVERS + 1),
            ..grant()
        },
        DelegationGrant {
            tools: vec![format!("{longest}x")],
            ..grant()
        },
        DelegationGrant {
            mcp_servers: vec![format!("{longest}x")],
            ..grant()
        },
    ] {
        assert!(Delegation::new(beyond).is_none());
    }
    assert_eq!(MAX_DELEGATED_MCP_SERVERS, 32);
    assert_eq!(MAX_DELEGATED_NAME_LEN, 128);
}

#[test]
fn malformed_grants_are_refused() {
    let names = |values: &[&str]| values.iter().map(ToString::to_string).collect::<Vec<_>>();
    for invalid in [
        DelegationGrant {
            epoch: 0,
            ..grant()
        },
        DelegationGrant {
            bot_host_id: Uuid::nil(),
            ..grant()
        },
        DelegationGrant {
            replica_id: Uuid::nil(),
            ..grant()
        },
        DelegationGrant {
            tools: names(&["recall", "recall"]),
            ..grant()
        },
        DelegationGrant {
            tools: names(&[""]),
            ..grant()
        },
        DelegationGrant {
            mcp_servers: names(&["docs", "docs"]),
            ..grant()
        },
        DelegationGrant {
            mcp_servers: names(&["a\u{0}b"]),
            ..grant()
        },
    ] {
        assert!(Delegation::new(invalid.clone()).is_none(), "{invalid:?}");
    }
}

fn bot_claims(azp: &str) -> EllmgateClaims {
    serde_json::from_value(json!({
        "sub": "a1b2c3d4-0000-4000-8000-00000000a001",
        "azp": azp,
        "act": { "sub": "bot-host:x", "bhid": "x", "rid": "y" },
        "btools": ["recall"],
        "bmcp": ["docs"],
        "exp": 1_800_000_300_i64,
    }))
    .expect("claims fixture")
}

#[test]
fn claims_alone_never_attach_a_delegation() {
    let tenant = TenantId::new(Uuid::nil());
    let user = UserId::new(Uuid::from_u128(7));
    let unadmitted = AuthedUser::from_resolved(&bot_claims(BOT_AZP), tenant, user, None);
    assert!(unadmitted.claims_delegation());
    assert!(unadmitted.delegation().is_none());
}
