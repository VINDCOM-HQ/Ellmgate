use ellmgate_engine_api::mcp::McpAuthorizationStarted;

const MAX_LAUNCH_URL_BYTES: usize = 2048;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum McpAuthorizationRefusal {
    PolicyStale,
    UnknownServer,
    NotPending,
    GatewayUnreachable,
    GatewayUnauthenticated,
    NotConfigured,
    Denied,
    RateLimited,
    ProviderUnavailable,
    BrokerUnavailable,
    Rejected,
    LaunchUnusable,
    LaunchExpired,
    EngineUnreachable,
    EngineUnusable,
    LaunchNotOpenable,
    BrowserUnavailable,
    Unrecognised,
}

impl McpAuthorizationRefusal {
    pub fn every() -> Vec<Self> {
        vec![
            Self::PolicyStale,
            Self::UnknownServer,
            Self::NotPending,
            Self::GatewayUnreachable,
            Self::GatewayUnauthenticated,
            Self::NotConfigured,
            Self::Denied,
            Self::RateLimited,
            Self::ProviderUnavailable,
            Self::BrokerUnavailable,
            Self::Rejected,
            Self::LaunchUnusable,
            Self::LaunchExpired,
            Self::EngineUnreachable,
            Self::EngineUnusable,
            Self::LaunchNotOpenable,
            Self::BrowserUnavailable,
            Self::Unrecognised,
        ]
    }

    pub const fn summary(self) -> &'static str {
        match self {
            Self::PolicyStale => "policy stale",
            Self::UnknownServer => "no such server",
            Self::NotPending => "nothing to authorise",
            Self::GatewayUnreachable => "gateway unreachable",
            Self::GatewayUnauthenticated => "session expired",
            Self::NotConfigured => "sign-in not configured",
            Self::Denied => "not permitted",
            Self::RateLimited => "too many attempts",
            Self::ProviderUnavailable => "service unreachable",
            Self::BrokerUnavailable => "broker busy",
            Self::Rejected => "gateway refused",
            Self::LaunchUnusable => "unusable sign-in link",
            Self::LaunchExpired => "link already lapsed",
            Self::EngineUnreachable => "engine did not answer",
            Self::EngineUnusable => "unreadable engine reply",
            Self::LaunchNotOpenable => "sign-in link refused",
            Self::BrowserUnavailable => "no browser opened",
            Self::Unrecognised => "unrecognised refusal",
        }
    }

    pub const fn guidance(self) -> &'static str {
        match self {
            Self::PolicyStale => {
                "The MCP policy could not be refreshed, so sign-in cannot start. Press r to refetch the policy, then press a again."
            }
            Self::UnknownServer => {
                "The engine has no MCP server by that name for you. Press r to refetch the inventory."
            }
            Self::NotPending => {
                "This MCP server is not waiting on your authorisation, so there is nothing to sign in to."
            }
            Self::GatewayUnreachable => {
                "The gateway could not be reached to start sign-in. Check your connection, then press a again."
            }
            Self::GatewayUnauthenticated => {
                "Your gateway session is no longer valid. Sign in to Ellmgate again, then press a."
            }
            Self::NotConfigured => {
                "This MCP server has no per-user sign-in configured. Ask an administrator to configure one for it."
            }
            Self::Denied => "You are not permitted to authorise this MCP server.",
            Self::RateLimited => {
                "Too many sign-in attempts for now. Wait a minute, then press a again."
            }
            Self::ProviderUnavailable => {
                "The service itself could not be reached to start sign-in. Try again shortly."
            }
            Self::BrokerUnavailable => "Sign-in cannot be started right now. Try again shortly.",
            Self::Rejected => {
                "The gateway refused the sign-in request. Report it: the engine and the gateway disagree."
            }
            Self::LaunchUnusable => {
                "The gateway did not return a usable sign-in link. Report it rather than retrying."
            }
            Self::LaunchExpired => {
                "The sign-in link had already lapsed when it was issued. Press a to ask for a fresh one."
            }
            Self::EngineUnreachable => {
                "The engine did not answer the sign-in request. Check that it is running, then press a again."
            }
            Self::EngineUnusable => {
                "The engine's reply to the sign-in request could not be read. Report it rather than retrying."
            }
            Self::LaunchNotOpenable => {
                "The sign-in link was not a plain web address, so nothing was opened. Report it rather than retrying."
            }
            Self::BrowserUnavailable => {
                "No browser could be opened for the sign-in page. Set a default browser, then press a again."
            }
            Self::Unrecognised => {
                "The sign-in request was refused in a way this version does not recognise. Update Ellmgate, or report it."
            }
        }
    }

    fn from_wire(code: &str) -> Option<Self> {
        match code {
            "mcp_policy_stale" => Some(Self::PolicyStale),
            "mcp_server_unknown" => Some(Self::UnknownServer),
            "mcp_server_not_pending" => Some(Self::NotPending),
            "mcp_gateway_unreachable" => Some(Self::GatewayUnreachable),
            "mcp_gateway_unauthenticated" => Some(Self::GatewayUnauthenticated),
            "mcp_authorization_unconfigured" => Some(Self::NotConfigured),
            "mcp_authorization_denied" => Some(Self::Denied),
            "mcp_authorization_rate_limited" => Some(Self::RateLimited),
            "mcp_authorization_provider_unavailable" => Some(Self::ProviderUnavailable),
            "mcp_authorization_unavailable" => Some(Self::BrokerUnavailable),
            "mcp_authorization_rejected" => Some(Self::Rejected),
            "mcp_authorization_unusable" => Some(Self::LaunchUnusable),
            "mcp_authorization_expired" => Some(Self::LaunchExpired),
            _ => None,
        }
    }
}

#[derive(Clone, PartialEq, Eq)]
pub struct McpLaunch {
    server_name: String,
    launch_url: String,
    expires_in_ms: u64,
}

impl McpLaunch {
    pub fn server_name(&self) -> &str {
        &self.server_name
    }

    pub fn launch_url(&self) -> &str {
        &self.launch_url
    }

    pub fn expires_in_ms(&self) -> u64 {
        self.expires_in_ms
    }
}

impl std::fmt::Debug for McpLaunch {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("McpLaunch")
            .field("server_name", &self.server_name)
            .field("launch_url", &"redacted")
            .field("expires_in_ms", &self.expires_in_ms)
            .finish()
    }
}

pub fn launch_from_reply(
    requested: &str,
    status: u16,
    error_code: Option<&str>,
    reply: Option<&McpAuthorizationStarted>,
    now_ms: u64,
) -> Result<McpLaunch, McpAuthorizationRefusal> {
    if !(200..300).contains(&status) {
        return Err(classify(error_code));
    }
    let reply = reply.ok_or(McpAuthorizationRefusal::EngineUnusable)?;
    let server_name = reply.server_name.trim().to_string();
    if !server_name.eq_ignore_ascii_case(requested.trim()) || server_name.is_empty() {
        return Err(McpAuthorizationRefusal::EngineUnusable);
    }
    let candidate = reply.launch_url.as_str();
    if candidate.len() > MAX_LAUNCH_URL_BYTES || !ellmgate_tui_core::browser::is_openable(candidate)
    {
        return Err(McpAuthorizationRefusal::LaunchNotOpenable);
    }
    let expires_in_ms = reply
        .expires_at
        .as_millis()
        .checked_sub(now_ms)
        .filter(|remaining| *remaining > 0)
        .ok_or(McpAuthorizationRefusal::LaunchExpired)?;
    Ok(McpLaunch {
        server_name,
        launch_url: candidate.to_string(),
        expires_in_ms,
    })
}

pub fn launch_notice(server_name: &str, expires_in_ms: u64) -> String {
    format!(
        "{server_name}: the provider's sign-in page is open in your browser. The link works once and lapses {}, so press a again for a fresh one if it does. The panel refreshes when you come back.",
        expiry_phrase(expires_in_ms)
    )
}

pub fn refusal_notice(server_name: &str, refusal: McpAuthorizationRefusal) -> String {
    format!("{server_name}: {}", refusal.guidance())
}

pub fn expiry_phrase(expires_in_ms: u64) -> String {
    let seconds = expires_in_ms / 1_000;
    if seconds < 60 {
        return String::from("in under a minute");
    }
    match seconds / 60 {
        1 => String::from("in about 1 minute"),
        minutes => format!("in about {minutes} minutes"),
    }
}

fn classify(error_code: Option<&str>) -> McpAuthorizationRefusal {
    error_code
        .map(str::trim)
        .and_then(McpAuthorizationRefusal::from_wire)
        .unwrap_or(McpAuthorizationRefusal::Unrecognised)
}

#[cfg(test)]
mod tests {
    use super::*;
    use ellmgate_engine_api::Timestamp;
    use serde_json::Value;

    const NOW_MS: u64 = 1_785_059_478_377;
    const EXPIRY: &str = "2026-07-26T10:01:18.377Z";
    const LAUNCH_TOKEN: &str = "b0YIVc4nUeGtQlKZ2fWq9sXpAoRmT7yD1jHgNvEz3Lk";

    fn launch_url() -> String {
        format!(
            "https://gateway.example.com/mcp/oauth/launch/0a4b1c2d-3e4f-4a5b-8c9d-0e1f2a3b4c5d?lt={LAUNCH_TOKEN}"
        )
    }

    fn granted() -> McpAuthorizationStarted {
        McpAuthorizationStarted {
            flow_id: String::from("0a4b1c2d-3e4f-4a5b-8c9d-0e1f2a3b4c5d"),
            server_name: String::from("jira"),
            launch_url: launch_url(),
            expires_at: Timestamp::parse(EXPIRY).expect("a valid expiry"),
        }
    }

    fn every_engine_code() -> Vec<(&'static str, u16, McpAuthorizationRefusal)> {
        vec![
            (
                "mcp_policy_stale",
                503,
                McpAuthorizationRefusal::PolicyStale,
            ),
            (
                "mcp_server_unknown",
                404,
                McpAuthorizationRefusal::UnknownServer,
            ),
            (
                "mcp_server_not_pending",
                409,
                McpAuthorizationRefusal::NotPending,
            ),
            (
                "mcp_gateway_unreachable",
                503,
                McpAuthorizationRefusal::GatewayUnreachable,
            ),
            (
                "mcp_gateway_unauthenticated",
                401,
                McpAuthorizationRefusal::GatewayUnauthenticated,
            ),
            (
                "mcp_authorization_unconfigured",
                404,
                McpAuthorizationRefusal::NotConfigured,
            ),
            (
                "mcp_authorization_denied",
                403,
                McpAuthorizationRefusal::Denied,
            ),
            (
                "mcp_authorization_rate_limited",
                429,
                McpAuthorizationRefusal::RateLimited,
            ),
            (
                "mcp_authorization_provider_unavailable",
                502,
                McpAuthorizationRefusal::ProviderUnavailable,
            ),
            (
                "mcp_authorization_unavailable",
                503,
                McpAuthorizationRefusal::BrokerUnavailable,
            ),
            (
                "mcp_authorization_rejected",
                502,
                McpAuthorizationRefusal::Rejected,
            ),
            (
                "mcp_authorization_unusable",
                502,
                McpAuthorizationRefusal::LaunchUnusable,
            ),
            (
                "mcp_authorization_expired",
                502,
                McpAuthorizationRefusal::LaunchExpired,
            ),
        ]
    }

    #[test]
    fn a_pending_server_yields_a_launch_the_tui_can_open() {
        let launch = launch_from_reply("jira", 200, None, Some(&granted()), NOW_MS)
            .expect("a well formed grant must launch");
        assert_eq!(launch.server_name(), "jira");
        assert_eq!(launch.launch_url(), launch_url());
        assert_eq!(launch.expires_in_ms(), 600_000);
    }

    #[test]
    fn every_engine_refusal_code_lands_in_its_own_class() {
        for (code, status, expected) in every_engine_code() {
            assert_eq!(
                launch_from_reply("jira", status, Some(code), None, NOW_MS),
                Err(expected),
                "{code} must classify on its own"
            );
        }
    }

    #[test]
    fn the_thirteen_engine_codes_are_thirteen_distinct_classes() {
        let mut classes: Vec<McpAuthorizationRefusal> = every_engine_code()
            .into_iter()
            .map(|(_, _, class)| class)
            .collect();
        let count = classes.len();
        assert_eq!(count, 13);
        classes.sort_by_key(|class| class.summary());
        classes.dedup();
        assert_eq!(classes.len(), count, "two engine codes shared a class");
    }

    #[test]
    fn each_refusal_class_reads_as_itself_rather_than_as_a_generic_failure() {
        let classes = McpAuthorizationRefusal::every();
        let mut summaries: Vec<&str> = classes.iter().map(|class| class.summary()).collect();
        let mut guidance: Vec<&str> = classes.iter().map(|class| class.guidance()).collect();
        let count = classes.len();
        for class in &classes {
            assert!(!class.summary().is_empty(), "{class:?} has no summary");
            assert!(
                class.guidance().len() > class.summary().len(),
                "{class:?} guidance must say more than its summary"
            );
            assert!(
                !class.guidance().to_lowercase().contains("admin console")
                    || matches!(class, McpAuthorizationRefusal::NotConfigured),
                "{class:?} must not send a standard user to a console they cannot log into"
            );
        }
        summaries.sort_unstable();
        summaries.dedup();
        guidance.sort_unstable();
        guidance.dedup();
        assert_eq!(summaries.len(), count, "two classes read the same");
        assert_eq!(guidance.len(), count, "two classes advise the same");
    }

    #[test]
    fn the_header_classifies_even_when_the_body_never_arrived() {
        assert_eq!(
            launch_from_reply(
                "jira",
                429,
                Some("mcp_authorization_rate_limited"),
                None,
                NOW_MS
            ),
            Err(McpAuthorizationRefusal::RateLimited)
        );
    }

    #[test]
    fn a_refusal_without_an_error_code_is_unrecognised() {
        assert_eq!(
            launch_from_reply("jira", 404, None, None, NOW_MS),
            Err(McpAuthorizationRefusal::Unrecognised)
        );
    }

    #[test]
    fn this_client_names_every_refusal_the_engine_can_emit() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../sdk/contract/mcp-authorization-codes.contract.json");
        let raw = std::fs::read(&path).unwrap_or_else(|error| {
            panic!("the shared authorisation-code contract must be readable at {path:?}: {error}")
        });
        let contract: Value = serde_json::from_slice(&raw)
            .expect("the shared authorisation-code contract is valid json");

        let published = contract["codes"]
            .as_array()
            .expect("the contract publishes an array of codes");
        assert!(
            !published.is_empty(),
            "the contract publishes at least one code"
        );

        for entry in published {
            let code = entry["code"]
                .as_str()
                .expect("a published code is a string");
            let refusal = McpAuthorizationRefusal::from_wire(code);
            assert!(
                refusal.is_some(),
                "the engine can emit {code} but this client has no wording for it, so it would \
                 reach the developer as the generic unrecognised-refusal text"
            );
            assert_ne!(
                refusal,
                Some(McpAuthorizationRefusal::Unrecognised),
                "{code} must map to its own class, not the catch-all"
            );
        }
    }

    #[test]
    fn a_refusal_this_version_cannot_name_is_still_refused_in_its_own_words() {
        assert_eq!(
            launch_from_reply("jira", 418, Some("mcp_teapot"), None, NOW_MS),
            Err(McpAuthorizationRefusal::Unrecognised)
        );
        assert_eq!(
            launch_from_reply("jira", 500, None, None, NOW_MS),
            Err(McpAuthorizationRefusal::Unrecognised)
        );
    }

    #[test]
    fn a_launch_url_the_browser_helper_would_refuse_is_never_handed_on() {
        for hostile in [
            "javascript:alert(1)",
            "file:///etc/passwd",
            "gateway.example.com/launch",
            " https://gateway.example.com/launch",
            "https://gateway.example.com/la unch",
            "https://gateway.example.com/launch\nSet-Cookie: x",
            "",
        ] {
            let body = McpAuthorizationStarted {
                launch_url: hostile.to_string(),
                ..granted()
            };
            assert_eq!(
                launch_from_reply("jira", 200, None, Some(&body), NOW_MS),
                Err(McpAuthorizationRefusal::LaunchNotOpenable),
                "{hostile:?} must be refused rather than opened"
            );
        }
    }

    #[test]
    fn an_absurdly_long_launch_url_is_refused_rather_than_opened() {
        let body = McpAuthorizationStarted {
            launch_url: format!("https://gateway.example.com/{}", "a".repeat(4096)),
            ..granted()
        };
        assert_eq!(
            launch_from_reply("jira", 200, None, Some(&body), NOW_MS),
            Err(McpAuthorizationRefusal::LaunchNotOpenable)
        );
    }

    #[test]
    fn a_launch_that_is_already_dead_is_refused_rather_than_opened() {
        let expired = NOW_MS + 600_001;
        assert_eq!(
            launch_from_reply("jira", 200, None, Some(&granted()), expired),
            Err(McpAuthorizationRefusal::LaunchExpired)
        );
        assert_eq!(
            launch_from_reply("jira", 200, None, Some(&granted()), NOW_MS + 600_000),
            Err(McpAuthorizationRefusal::LaunchExpired),
            "a launch expiring this instant is not worth a browser"
        );
    }

    #[test]
    fn an_expiry_that_cannot_be_read_is_a_loud_shape_mismatch_not_a_silent_open() {
        for text in ["", "soon", "2026-07-26", "2026-07-26T10:01:18+02:00"] {
            let body = format!(
                r#"{{"flowId":"f","serverName":"jira","launchUrl":"https://gateway.example.com/l","expiresAt":"{text}"}}"#
            );
            assert!(
                serde_json::from_str::<McpAuthorizationStarted>(&body).is_err(),
                "{text:?} must not pass for an expiry"
            );
        }
        let body =
            r#"{"flowId":"f","serverName":"jira","launchUrl":"https://gateway.example.com/l"}"#;
        assert!(serde_json::from_str::<McpAuthorizationStarted>(body).is_err());
        assert_eq!(
            launch_from_reply("jira", 200, None, None, NOW_MS),
            Err(McpAuthorizationRefusal::EngineUnusable)
        );
    }

    #[test]
    fn a_reply_about_another_server_is_refused_rather_than_believed() {
        for name in ["confluence", ""] {
            let body = McpAuthorizationStarted {
                server_name: name.to_string(),
                ..granted()
            };
            assert_eq!(
                launch_from_reply("jira", 200, None, Some(&body), NOW_MS),
                Err(McpAuthorizationRefusal::EngineUnusable)
            );
        }
    }

    #[test]
    fn the_launch_url_is_redacted_from_every_debug_rendering() {
        let launch =
            launch_from_reply("jira", 200, None, Some(&granted()), NOW_MS).expect("a grant");
        let rendered = format!("{launch:?}");
        assert!(!rendered.contains(LAUNCH_TOKEN), "{rendered}");
        assert!(!rendered.contains("https://"), "{rendered}");
        assert!(rendered.contains("jira"), "{rendered}");
    }

    #[test]
    fn the_developer_is_told_the_link_works_once_and_when_it_lapses() {
        let notice = launch_notice("jira", 600_000);
        let lower = notice.to_lowercase();
        assert!(lower.contains("jira"), "{notice}");
        assert!(lower.contains("once"), "{notice}");
        assert!(lower.contains("10 minutes"), "{notice}");
        assert!(lower.contains("press a"), "{notice}");
        assert!(!notice.contains("console"), "{notice}");
    }

    #[test]
    fn the_expiry_phrase_stays_honest_at_every_scale() {
        assert_eq!(expiry_phrase(600_000), "in about 10 minutes");
        assert_eq!(expiry_phrase(60_000), "in about 1 minute");
        assert_eq!(expiry_phrase(30_000), "in under a minute");
        assert_eq!(expiry_phrase(0), "in under a minute");
    }

    #[test]
    fn a_refusal_notice_names_the_server_and_carries_the_class_guidance() {
        let notice = refusal_notice("jira", McpAuthorizationRefusal::NotPending);
        assert!(notice.starts_with("jira"), "{notice}");
        assert!(
            notice.contains(McpAuthorizationRefusal::NotPending.guidance()),
            "{notice}"
        );
    }

    #[test]
    fn no_source_line_in_this_module_can_log_a_launch_url() {
        let source = include_str!("authorisation.rs");
        for line in source.lines() {
            let trimmed = line.trim();
            let logs = ["tracing::", "prin", "eprin", "dbg!"]
                .iter()
                .any(|marker| trimmed.contains(marker));
            if !logs {
                continue;
            }
            assert!(
                !trimmed.contains("launch_url") && !trimmed.contains("url()"),
                "a launch url must never reach a log line: {trimmed}"
            );
        }
    }
}
