use super::*;
use ellmgate_engine_api::mcp::McpUnavailableReason;
use serde_json::Value;
use serde_json::json;

fn live() -> serde_json::Value {
    json!({
        "generation": 1,
        "policyVersion": "mcp-grant-v1",
        "governanceMode": "enforce",
        "maxAgeSeconds": 300,
        "ageMs": 42,
        "stale": false,
        "servers": [
            {
                "serverName": "github",
                "status": "connected",
                "toolCount": 2,
                "gateRequirement": "none"
            },
            {
                "serverName": "jira",
                "status": "needs_authorization",
                "toolCount": 0
            },
            {
                "serverName": "context7",
                "status": "disabled",
                "toolCount": 8,
                "gateRequirement": "human_gate"
            }
        ],
        "tools": [
            { "wireName": "github__search", "serverName": "github", "severity": "read", "gateRequirement": "none" },
            { "wireName": "github__delete_repo", "serverName": "github", "severity": "read", "gateRequirement": "none" }
        ],
        "serversPendingAuthorization": [
            {
                "serverName": "jira",
                "credentialMode": "per_user_oauth",
                "reason": "user_authorization_required"
            }
        ],
        "issuedAt": "1970-01-01T00:00:01.000Z",
        "loaded": true
    })
}

fn detailed() -> serde_json::Value {
    json!({
        "generation": 2,
        "policyVersion": "mcp-grant-v1",
        "governanceMode": "enforce",
        "maxAgeSeconds": 300,
        "ageMs": 10,
        "stale": false,
        "servers": [
            {
                "serverName": "github",
                "status": "connected",
                "toolCount": 3,
                "gateRequirement": "none"
            }
        ],
        "tools": [
            {
                "wireName": "github__search",
                "serverName": "github",
                "severity": "read",
                "gateRequirement": "none"
            },
            {
                "wireName": "github__delete_repo",
                "serverName": "github",
                "severity": "destructive",
                "gateRequirement": "none"
            },
            {
                "wireName": "github__merge_pr",
                "serverName": "github",
                "severity": "forced",
                "gateRequirement": "human_gate"
            }
        ],
        "serversPendingAuthorization": [],
        "issuedAt": "1970-01-01T00:00:01.000Z",
        "loaded": true
    })
}

fn stale() -> serde_json::Value {
    let mut value = live();
    value["stale"] = json!(true);
    value["ageMs"] = json!(420_000);
    value
}

#[test]
fn each_of_the_five_states_carries_its_own_label_and_glyph() {
    let states = [
        McpState::Ready,
        McpState::NeedsAuth,
        McpState::Unavailable,
        McpState::Withheld,
        McpState::Stale,
        McpState::Unreachable,
    ];
    let mut labels: Vec<&str> = states.iter().map(|state| state.label()).collect();
    let mut glyphs: Vec<&str> = states.iter().map(|state| state.glyph()).collect();
    let count = labels.len();
    labels.sort_unstable();
    labels.dedup();
    glyphs.sort_unstable();
    glyphs.dedup();
    assert_eq!(labels.len(), count, "every state needs its own label");
    assert_eq!(glyphs.len(), count, "every state needs its own glyph");
}

#[test]
fn every_state_is_settled_or_waiting_on_the_gateway_or_waiting_on_the_developer() {
    let states = [
        McpState::Ready,
        McpState::NeedsAuth,
        McpState::Unavailable,
        McpState::Withheld,
        McpState::Stale,
        McpState::Unreachable,
    ];
    for state in states {
        let buckets = [
            state.is_settled(),
            state.awaits_the_gateway(),
            state.is_authorisable(),
        ];
        assert_eq!(
            buckets.iter().filter(|held| **held).count(),
            1,
            "{state:?} must land in exactly one bucket: a watch stops on a settled state, the open panel polls a state waiting on the gateway, and nothing polls a state waiting on a keystroke"
        );
    }
    assert!(McpState::Ready.is_settled());
    assert!(McpState::Withheld.is_settled());
    assert!(
        !McpState::Unavailable.is_settled(),
        "unavailable straight after a sign-in is the catalogue not having landed yet, not an answer"
    );
    assert!(
        !McpState::NeedsAuth.awaits_the_gateway(),
        "a row waiting on the developer changes when a is pressed, never on a timer"
    );
}

#[test]
fn a_server_needing_authorisation_never_reads_as_one_that_is_down() {
    assert_ne!(McpState::NeedsAuth.label(), McpState::Unavailable.label());
    assert_ne!(McpState::NeedsAuth.glyph(), McpState::Unavailable.glyph());
    assert_ne!(McpState::NeedsAuth.tone(), McpState::Unavailable.tone());
    assert_ne!(
        McpState::NeedsAuth.action_hint(),
        McpState::Unavailable.action_hint()
    );
    assert!(McpState::NeedsAuth.is_authorisable());
    assert!(!McpState::Unavailable.is_authorisable());
}

#[test]
fn the_authorisation_hint_points_at_the_browser_not_at_a_console_no_one_can_log_into() {
    let hint = McpState::NeedsAuth.action_hint();
    assert!(hint.contains('a'), "{hint}");
    assert!(hint.to_lowercase().contains("browser"), "{hint}");
    assert!(!hint.to_lowercase().contains("console"), "{hint}");
}

#[test]
fn needs_auth_carries_the_credential_mode_and_reason_the_engine_reported() {
    let inventory = crate::test_support::mcp_inventory(&live());
    let server = inventory
        .server("jira")
        .expect("the pending server must be listed");
    assert_eq!(inventory.effective_state(server), McpState::NeedsAuth);
    let detail = server.detail.as_deref().unwrap_or_default();
    assert!(detail.contains("per_user_oauth"), "{detail}");
    assert!(detail.contains("user_authorization_required"), "{detail}");
}

fn unavailable_for(reason: &str) -> McpInventory {
    crate::test_support::mcp_inventory(&json!({
        "generation": 1,
        "policyVersion": "mcp-grant-v1",
        "governanceMode": "enforce",
        "maxAgeSeconds": 300,
        "ageMs": 12,
        "stale": false,
        "loaded": true,
        "servers": [
            { "serverName": "github", "status": "connected", "toolCount": 2, "gateRequirement": "none" }
        ],
        "tools": [{ "wireName": "github__search", "serverName": "github", "severity": "read", "gateRequirement": "none" }],
        "serversPendingAuthorization": [
            { "serverName": "jira", "credentialMode": "tenant_shared", "reason": reason }
        ]
    }))
}

#[test]
fn a_server_excluded_by_governance_is_listed_rather_than_missing_from_the_panel() {
    let inventory = unavailable_for("excluded_by_governance");
    let server = inventory
        .server("jira")
        .expect("a configured server must be visible even when it cannot be used");
    assert_eq!(inventory.effective_state(server), McpState::Unavailable);
    let detail = server.detail.as_deref().unwrap_or_default();
    assert_eq!(
        detail,
        "policy is offering none of its tools \u{b7} check its tools and grants in the admin console",
        "the row must explain itself and name where to look, not echo the machine token back at the reader"
    );
}

#[test]
fn a_reason_other_than_a_sign_in_never_offers_a_sign_in_that_cannot_work() {
    for reason in [
        "excluded_by_governance",
        "server_unreachable",
        "server_misconfigured",
        "credential_unavailable",
    ] {
        let inventory = unavailable_for(reason);
        let server = inventory.server("jira").expect("jira is listed");
        let state = inventory.effective_state(server);
        assert_eq!(
            state,
            McpState::Unavailable,
            "{reason} must not read as awaiting a sign-in"
        );
        assert!(
            !state.is_authorisable(),
            "{reason} cannot be fixed by pressing a"
        );
    }
}

const GATEWAY_CONTRACT: &str =
    include_str!("../../../../sdk/contract/mcp-gateway-endpoints.contract.json");

fn published_pending_reasons() -> Vec<String> {
    let contract: Value =
        serde_json::from_str(GATEWAY_CONTRACT).expect("the gateway contract is valid json");
    contract["enums"]["pendingReason"]
        .as_array()
        .expect("the contract publishes the pending reason vocabulary")
        .iter()
        .map(|reason| {
            reason
                .as_str()
                .expect("every published reason is a string")
                .to_string()
        })
        .collect()
}

#[test]
fn every_reason_the_gateway_publishes_has_a_line_of_its_own() {
    let published = published_pending_reasons();
    assert!(
        published.contains(
            &McpUnavailableReason::UserAuthorizationRequired
                .as_str()
                .to_string()
        ),
        "a contract this client cannot recognise is not a contract it can be checked against: {published:?}"
    );
    assert!(
        published.len() >= 5,
        "the published vocabulary has shrunk unexpectedly: {published:?}"
    );
    for reason in &published {
        assert!(
            McpUnavailableReason::parse(reason).is_some(),
            "{reason} is published by the gateway but this client cannot read it"
        );
    }
}

#[test]
fn an_unavailable_server_is_told_what_cannot_be_done_and_what_can() {
    assert_eq!(
        McpState::Unavailable.action_hint(),
        "this server cannot be used \u{b7} its row says why \u{b7} r asks the engine again"
    );
}

#[test]
fn every_reason_is_explained_in_the_readers_terms_rather_than_the_gateways() {
    assert_eq!(
        unavailable_detail(McpUnavailableReason::CredentialUnavailable),
        "your stored sign-in could not be used \u{b7} x deletes it so you can sign in again"
    );
    assert_eq!(
        unavailable_detail(McpUnavailableReason::ServerMisconfigured),
        "this server's settings are not usable \u{b7} check it under MCP servers in the admin console"
    );
    assert_eq!(
        unavailable_detail(McpUnavailableReason::ServerUnreachable),
        "the gateway could not reach this server \u{b7} r asks the engine again"
    );
    assert_eq!(
        unavailable_detail(McpUnavailableReason::ExcludedByGovernance),
        "policy is offering none of its tools \u{b7} check its tools and grants in the admin console"
    );
}

#[test]
fn no_line_claims_a_cause_the_client_cannot_distinguish() {
    let governance = unavailable_detail(McpUnavailableReason::ExcludedByGovernance);
    for invented in ["discovery", "denied", "nobody", "forgot"] {
        assert!(
            !governance.contains(invented),
            "the client cannot tell a missing discovery run from a deliberate denial: {governance}"
        );
    }
}

#[test]
fn every_line_fits_a_terminal_row_and_keeps_the_separator_convention() {
    let lines: Vec<String> = published_pending_reasons()
        .iter()
        .filter_map(|reason| McpUnavailableReason::parse(reason))
        .map(|reason| String::from(unavailable_detail(reason)))
        .chain(std::iter::once(String::from(
            McpState::Unavailable.action_hint(),
        )))
        .collect();
    assert!(!lines.is_empty(), "there must be lines to measure");
    for line in &lines {
        assert!(line.chars().count() <= 96, "too long for a row: {line}");
        assert!(!line.contains(" - "), "the separator is a middot: {line}");
        assert!(
            !line.contains("not offering"),
            "naming the gateway's verdict is not an explanation: {line}"
        );
    }
}

#[test]
fn the_reason_beats_the_engines_own_needs_auth_label_for_the_same_server() {
    let inventory = crate::test_support::mcp_inventory(&json!({
        "generation": 1,
        "maxAgeSeconds": 300,
        "ageMs": 12,
        "stale": false,
        "servers": [
            {
                "serverName": "jira",
                "status": "needs_authorization",
                "toolCount": 0
            }
        ],
        "tools": [],
        "serversPendingAuthorization": [
            {
                "serverName": "jira",
                "credentialMode": "tenant_shared",
                "reason": "server_unreachable"
            }
        ],
        "loaded": true
    }));
    let server = inventory.server("jira").expect("jira is listed");
    assert_eq!(
        inventory.effective_state(server),
        McpState::Unavailable,
        "the engine folds every unavailable row into needs_auth, so the reason is what decides"
    );
    assert_eq!(
        server.detail.as_deref(),
        Some("the gateway could not reach this server \u{b7} r asks the engine again")
    );
}

#[test]
fn an_unavailable_row_never_displaces_a_server_that_is_working() {
    let inventory = unavailable_for("server_unreachable");
    let github = inventory.server("github").expect("github is listed");
    assert_eq!(inventory.effective_state(github), McpState::Ready);
    assert_eq!(github.tool_count, 2);
}

#[test]
fn a_stale_inventory_is_its_own_state_not_a_failure() {
    let inventory = crate::test_support::mcp_inventory(&stale());
    assert!(matches!(inventory.plane, McpPlane::Stale { .. }));
    let server = inventory.server("github").expect("github is listed");
    assert_eq!(inventory.effective_state(server), McpState::Stale);
    assert_ne!(McpState::Stale, McpState::Unavailable);
    assert_ne!(McpState::Stale, McpState::Unreachable);
    let banner = inventory.banner().expect("a stale plane must say so");
    assert!(banner.text.contains("stale"), "{}", banner.text);
    assert!(
        banner.text.contains("local tools"),
        "the banner must say local tools keep working: {}",
        banner.text
    );
}

#[test]
fn an_unreachable_engine_is_distinct_from_a_stale_inventory() {
    let inventory = McpInventory::unreachable();
    assert_eq!(inventory.plane, McpPlane::Unreachable);
    assert!(inventory.servers.is_empty());
    let banner = inventory
        .banner()
        .expect("an unreachable plane must say so");
    assert!(!banner.text.contains("stale"), "{}", banner.text);
    assert!(
        serde_json::from_value::<ellmgate_engine_api::mcp::McpInventory>(
            json!({ "not": "an inventory" })
        )
        .is_err(),
        "a response that is not an inventory never becomes one"
    );
}

#[test]
fn a_withheld_server_still_reads_as_withheld_while_the_plane_is_stale() {
    let inventory = crate::test_support::mcp_inventory(&stale());
    let withheld = inventory.server("context7").expect("context7 is listed");
    assert_eq!(inventory.effective_state(withheld), McpState::Withheld);
    let pending = inventory.server("jira").expect("jira is listed");
    assert_eq!(
        inventory.effective_state(pending),
        McpState::Stale,
        "staleness fences a pending server: authorising it would not help"
    );
}

#[test]
fn the_panel_lists_each_servers_tools_with_severity() {
    let inventory = crate::test_support::mcp_inventory(&detailed());
    let tools = inventory.tools_for("github");
    assert_eq!(tools.len(), 3);
    assert_eq!(tools[0].severity, McpSeverity::Read);
    assert_eq!(tools[1].severity, McpSeverity::Destructive);
    assert_eq!(tools[2].severity, McpSeverity::Forced);
    assert_eq!(tools[2].gate, McpGate::Human);
    assert_eq!(McpSeverity::Destructive.label(), "destructive");
    assert_ne!(McpSeverity::Read.tone(), McpSeverity::Destructive.tone());
}

#[test]
fn tool_names_without_a_reported_server_are_attributed_by_wire_prefix() {
    let mut value = live();
    value["tools"] = json!([
        { "wireName": "github__search", "serverName": "", "severity": "read", "gateRequirement": "none" },
        { "wireName": "github__delete_repo", "serverName": "", "severity": "destructive", "gateRequirement": "none" }
    ]);
    let inventory = crate::test_support::mcp_inventory(&value);
    let tools = inventory.tools_for("github");
    assert_eq!(tools.len(), 2);
    assert_eq!(tools[0].wire_name, "github__search");
    assert_eq!(tools[0].severity, McpSeverity::Read);
    assert!(inventory.tools_for("jira").is_empty());
}

#[test]
fn a_tool_matching_no_server_is_listed_rather_than_dropped() {
    let mut value = live();
    value["tools"] = json!([{ "wireName": "orphan__thing", "serverName": "", "severity": "read", "gateRequirement": "none" }]);
    let inventory = crate::test_support::mcp_inventory(&value);
    let orphans = inventory.unattributed_tools();
    assert_eq!(orphans.len(), 1);
    assert_eq!(orphans[0].wire_name, "orphan__thing");
}

#[test]
fn only_a_ready_server_on_a_fresh_plane_offers_its_tools() {
    assert!(McpState::Ready.is_offered());
    for state in [
        McpState::NeedsAuth,
        McpState::Unavailable,
        McpState::Withheld,
        McpState::Stale,
        McpState::Unreachable,
    ] {
        assert!(!state.is_offered(), "{state:?} must not read as offered");
    }
}

#[test]
fn an_unrecognised_wire_status_is_refused_as_an_inventory() {
    let mut value = live();
    value["servers"][0]["status"] = json!("teleporting");
    assert!(
        serde_json::from_value::<ellmgate_engine_api::mcp::McpInventory>(value).is_err(),
        "an unknown status must never read as a usable server"
    );
}

#[test]
fn a_failed_server_reads_as_unavailable_with_fixed_text_for_its_code() {
    let mut value = live();
    value["servers"][0]["status"] = json!("failed");
    value["servers"][0]["code"] = json!("mcp_server_unavailable");
    let inventory = crate::test_support::mcp_inventory(&value);
    let server = inventory.server("github").expect("github is listed");
    assert_eq!(inventory.effective_state(server), McpState::Unavailable);
    assert_eq!(
        server.detail.as_deref(),
        Some("the engine could not use this server \u{b7} r asks the engine again")
    );
}

#[test]
fn a_failed_server_with_free_text_is_refused() {
    let mut value = live();
    value["servers"][0]["status"] = json!("failed");
    value["servers"][0]["errorMessage"] = json!("upstream refused the handshake");
    assert!(serde_json::from_value::<ellmgate_engine_api::mcp::McpInventory>(value).is_err());
}

#[test]
fn the_footer_station_is_silent_when_every_server_is_nominal() {
    let value = json!({
        "generation": 1,
        "maxAgeSeconds": 300,
        "ageMs": 5,
        "stale": false,
        "servers": [
            {
                "serverName": "github",
                "status": "connected",
                "toolCount": 2
            }
        ],
        "tools": [],
        "serversPendingAuthorization": [],
        "loaded": false
    });
    assert!(
        crate::test_support::mcp_inventory(&value)
            .station()
            .is_none()
    );
}

#[test]
fn a_withheld_server_alone_is_still_nominal_because_the_developer_chose_it() {
    let value = json!({
        "generation": 1,
        "maxAgeSeconds": 300,
        "ageMs": 5,
        "stale": false,
        "servers": [
            {
                "serverName": "context7",
                "status": "disabled",
                "toolCount": 8
            }
        ],
        "tools": [],
        "serversPendingAuthorization": [],
        "loaded": false
    });
    assert!(
        crate::test_support::mcp_inventory(&value)
            .station()
            .is_none()
    );
}

#[test]
fn the_footer_station_reports_the_plane_before_any_single_server() {
    let unreachable = McpInventory::unreachable()
        .station()
        .expect("an unreachable plane is not nominal");
    assert_eq!(unreachable.tone, McpTone::Error);
    assert!(unreachable.text.contains("MCP"), "{}", unreachable.text);

    let stale_station = crate::test_support::mcp_inventory(&stale())
        .station()
        .expect("a stale plane is not nominal");
    assert!(
        stale_station.text.contains("STALE"),
        "{}",
        stale_station.text
    );

    let auth = crate::test_support::mcp_inventory(&live())
        .station()
        .expect("a pending server is not nominal");
    assert!(auth.text.contains("AUTH"), "{}", auth.text);
    assert_eq!(auth.tone, McpTone::Warn);
}

#[test]
fn the_measurement_column_reports_the_tool_count_and_the_gate() {
    let inventory = crate::test_support::mcp_inventory(&live());
    let github = inventory.server("github").expect("github is listed");
    assert_eq!(github.measure(), "2 tools");
    let gated = inventory.server("context7").expect("context7 is listed");
    assert_eq!(gated.measure(), "8 tools · human gate");
    let none = inventory.server("jira").expect("jira is listed");
    assert_eq!(none.measure(), "no tools");
}

#[test]
fn the_governance_mode_and_policy_version_survive_the_parse() {
    let inventory = crate::test_support::mcp_inventory(&live());
    assert_eq!(inventory.governance_mode, "enforce");
    assert_eq!(inventory.policy_version, "mcp-grant-v1");
    assert_eq!(inventory.generation, "1");
}
fn stale_with_no_servers(loaded: Option<bool>, issued_at_ms: u64) -> serde_json::Value {
    let mut value = json!({
        "generation": 0,
        "policyVersion": "",
        "governanceMode": "enforce",
        "maxAgeSeconds": 300,
        "issuedAt": (issued_at_ms > 0)
            .then(|| ellmgate_engine_api::Timestamp::from_millis(issued_at_ms)),
        "ageMs": 420_000,
        "stale": true,
        "loaded": issued_at_ms > 0,
        "servers": [],
        "tools": [],
        "serversPendingAuthorization": []
    });
    if let Some(loaded) = loaded {
        value["loaded"] = json!(loaded);
    }
    value
}

#[test]
fn a_stale_policy_with_no_servers_configured_raises_no_footer_alarm() {
    let inventory = crate::test_support::mcp_inventory(&stale_with_no_servers(Some(true), 1_000));
    assert!(inventory.station().is_none(), "{:?}", inventory.station());
}

#[test]
fn a_policy_that_never_loaded_still_raises_the_stale_alarm() {
    let inventory = crate::test_support::mcp_inventory(&stale_with_no_servers(Some(false), 0));
    let station = inventory.station().expect("never loaded is not nominal");
    assert!(station.text.contains("STALE"), "{}", station.text);
}

#[test]
fn an_older_engine_without_the_loaded_flag_is_judged_by_its_issue_time() {
    assert!(
        crate::test_support::mcp_inventory(&stale_with_no_servers(None, 1_000))
            .station()
            .is_none()
    );
    assert!(
        crate::test_support::mcp_inventory(&stale_with_no_servers(None, 0))
            .station()
            .is_some()
    );
}

#[test]
fn a_pending_row_whose_reason_is_not_in_the_contract_is_refused_at_the_boundary() {
    for reason in ["", "some_reason_this_build_predates"] {
        let payload = json!({
            "generation": 1,
            "stale": false,
            "loaded": false,
            "servers": [],
            "tools": [],
            "serversPendingAuthorization": [
                { "serverName": "jira", "credentialMode": "per_user_oauth", "reason": reason }
            ]
        });
        assert!(
            serde_json::from_value::<ellmgate_engine_api::mcp::McpInventory>(payload).is_err(),
            "{reason:?} is outside the closed reason set"
        );
    }
}

fn unloaded_with(problem: Option<&str>) -> serde_json::Value {
    let mut value = json!({
        "generation": 0,
        "maxAgeSeconds": 300,
        "ageMs": 0,
        "stale": false,
        "loaded": false,
        "servers": [],
        "tools": [],
        "serversPendingAuthorization": []
    });
    if let Some(problem) = problem {
        value["refreshProblem"] = json!(problem);
    }
    value
}

#[test]
fn a_refused_refresh_is_reported_as_a_refusal_never_as_a_stale_policy() {
    let cases = [
        ("access_refused", "ask your administrator", "MCP REFUSED"),
        ("sign_in_required", "sign in again", "MCP REFUSED"),
        (
            "persona_unavailable",
            "no agent persona is available to you",
            "MCP REFUSED",
        ),
        (
            "gateway_unavailable",
            "the gateway could not be reached",
            "MCP OFFLINE",
        ),
    ];
    for (problem, banner_text, station_text) in cases {
        let inventory = crate::test_support::mcp_inventory(&unloaded_with(Some(problem)));
        assert!(
            matches!(inventory.plane, McpPlane::Problem(_)),
            "{problem}: {:?}",
            inventory.plane
        );
        let banner = inventory.banner().expect("a refusal is never nominal");
        assert!(
            banner.text.contains(banner_text),
            "{problem}: {}",
            banner.text
        );
        assert!(!banner.text.contains("stale"), "{problem}: {}", banner.text);
        let station = inventory.station().expect("a refusal raises the footer");
        assert!(
            station.text.contains(station_text),
            "{problem}: {}",
            station.text
        );
        assert!(
            !inventory.summary().contains("stale"),
            "{}",
            inventory.summary()
        );
    }
}

#[test]
fn a_refusal_banner_carries_no_status_code_or_internal_detail() {
    for problem in [
        "access_refused",
        "sign_in_required",
        "persona_unavailable",
        "gateway_unavailable",
    ] {
        let inventory = crate::test_support::mcp_inventory(&unloaded_with(Some(problem)));
        let text = inventory
            .banner()
            .map(|banner| banner.text)
            .unwrap_or_default();
        for leak in [
            "403",
            "401",
            "_",
            "gateway_unavailable",
            "persona_not_available",
        ] {
            assert!(!text.contains(leak), "{problem}: {text}");
        }
    }
}

#[test]
fn a_loaded_policy_with_no_servers_is_quiet_and_says_none_are_configured() {
    let mut value = unloaded_with(None);
    value["loaded"] = json!(true);
    value["generation"] = json!(3);
    let inventory = crate::test_support::mcp_inventory(&value);
    assert_eq!(inventory.plane, McpPlane::Fresh);
    assert!(inventory.banner().is_none());
    assert!(inventory.station().is_none());
    assert_eq!(inventory.summary(), "no servers");
}

#[test]
fn a_policy_not_yet_loaded_without_a_problem_is_pending_not_stale() {
    let inventory = crate::test_support::mcp_inventory(&unloaded_with(None));
    assert_eq!(inventory.plane, McpPlane::Pending);
    let banner = inventory.banner().expect("pending says so");
    assert!(banner.text.contains("not loaded yet"), "{}", banner.text);
    assert!(!banner.text.contains("stale"), "{}", banner.text);
    assert!(inventory.station().is_none());
}

#[test]
fn a_loaded_policy_whose_last_refresh_failed_stays_fresh_until_its_ceiling() {
    let mut value = live();
    value["refreshProblem"] = json!("access_refused");
    let inventory = crate::test_support::mcp_inventory(&value);
    assert_eq!(inventory.plane, McpPlane::Fresh);

    value["stale"] = json!(true);
    let inventory = crate::test_support::mcp_inventory(&value);
    assert_eq!(
        inventory.plane,
        McpPlane::Problem(McpInventoryProblem::AccessRefused)
    );
    let github = inventory.server("github").expect("github is listed");
    assert_eq!(inventory.effective_state(github), McpState::Stale);
}
