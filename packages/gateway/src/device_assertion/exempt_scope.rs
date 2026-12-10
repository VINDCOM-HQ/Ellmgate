use gateway_core::device_refusal::DeviceRefusalReason;

use super::evaluate::policy_refusal;
use super::outcome::{Outcome, Verdict};
use crate::device_policy::PolicyMode;

const BROWSER_ROUTES: [&str; 14] = [
    "/v1/chat/completions",
    "/api/v1/sessions",
    "/api/v1/folders",
    "/api/v1/shares",
    "/api/v1/share-audience",
    "/api/v1/share-policy",
    "/api/v1/sealed-content",
    "/api/v1/skills",
    "/api/v1/commands",
    "/api/v1/personas",
    "/api/v1/providers",
    "/api/v1/wiki/sections",
    "/api/v1/mcp-credentials",
    "/api/v1/client-events",
];

const MCP_SERVERS: &str = "/api/v1/mcp-servers/";

fn under(path: &str, prefix: &str) -> bool {
    path.strip_prefix(prefix)
        .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
}

fn ambiguous(path: &str) -> bool {
    path.contains("//") || path.contains("/.") || path.contains('%')
}

fn browser_mcp_server_route(path: &str) -> bool {
    let Some(rest) = path.strip_prefix(MCP_SERVERS) else {
        return false;
    };
    let segments: Vec<&str> = rest.split('/').collect();
    match segments.as_slice() {
        [server, "credential"] | [server, "authorizations"] => !server.is_empty(),
        [server, "authorizations", authorization] => {
            !server.is_empty() && !authorization.is_empty()
        }
        _ => false,
    }
}

#[must_use]
pub fn browser_route_allowed(path: &str) -> bool {
    !ambiguous(path)
        && (BROWSER_ROUTES.iter().any(|prefix| under(path, prefix))
            || browser_mcp_server_route(path))
}

#[must_use]
pub fn scope_exempt(verdict: Verdict, path: &str, mode: Option<PolicyMode>) -> Verdict {
    if verdict.outcome == Outcome::ExemptClient && !browser_route_allowed(path) {
        return policy_refusal(
            mode.unwrap_or(PolicyMode::Enforce),
            DeviceRefusalReason::NoDevice,
            verdict.device,
        );
    }
    verdict
}

#[cfg(test)]
mod tests {
    use gateway_core::device_refusal::{DeviceRefusal, DeviceRefusalReason};

    use super::*;
    use crate::device_assertion::outcome::Outcome;
    use crate::device_policy::PolicyMode;

    const BROWSER: [&str; 22] = [
        "/api/v1/sessions/s1/turns",
        "/v1/chat/completions",
        "/api/v1/sessions",
        "/api/v1/sessions/s1/messages",
        "/api/v1/sessions/s1/messages/m1/retries",
        "/api/v1/sessions/s1/sealed-title",
        "/api/v1/sessions/s1/shares",
        "/api/v1/folders/f1",
        "/api/v1/shares/abc",
        "/api/v1/share-audience",
        "/api/v1/share-policy",
        "/api/v1/sealed-content/purges",
        "/api/v1/skills",
        "/api/v1/commands",
        "/api/v1/personas",
        "/api/v1/wiki/sections/ops",
        "/api/v1/mcp-credentials",
        "/api/v1/mcp-servers/server-1/credential",
        "/api/v1/mcp-servers/server-1/authorizations",
        "/api/v1/mcp-servers/server-1/authorizations/a1",
        "/api/v1/providers",
        "/api/v1/client-events",
    ];

    const ENGINE_ONLY: [&str; 27] = [
        "/api/v1/chat",
        "/v1/chat",
        "/v1/sessions",
        "/v1/chat/completionsx",
        "/api/v1/chat/completions/../../mcp-servers/s/tool-calls",
        "/api/v1/web-searches",
        "/api/v1/web-fetches",
        "/api/v1/web-access-events",
        "/api/v1/mcp-inventory",
        "/api/v1/mcp-servers/server-1/tool-calls",
        "/api/v1/mcp-servers",
        "/api/v1/mcp-servers//credential",
        "/api/v1/mcp-servers/server-1/credential/extra",
        "/api/v1/declarative-plugins",
        "/api/v1/declarative-plugins/weather/calls",
        "/v1/embeddings",
        "/v1/responses",
        "/v1/models",
        "/api/v1/integration-access-keys/current/rotation-status",
        "/api/v1/chatter",
        "/api/v1/sessions/../mcp-inventory",
        "/api/v1/sessions/%2e%2e/mcp-inventory",
        "/api/v1/sharesx",
        "/api/v1/share-policyx",
        "/v1//sessions",
        "/api/v1/client-eventsx",
        "/api/v1/client-events/../mcp-inventory",
    ];

    #[test]
    fn exempt_browser_tokens_reach_only_the_routes_the_browser_surfaces_call() {
        for path in BROWSER {
            assert!(browser_route_allowed(path), "{path} should be allowed");
        }
        for path in ENGINE_ONLY {
            assert!(!browser_route_allowed(path), "{path} should be refused");
        }
    }

    const ENFORCE: Option<PolicyMode> = Some(PolicyMode::Enforce);
    const REPORT: Option<PolicyMode> = Some(PolicyMode::Report);

    #[test]
    fn an_exempt_token_on_an_engine_route_is_refused_as_needing_a_device() {
        let scoped = scope_exempt(
            Verdict::admit(Outcome::ExemptClient, None),
            "/api/v1/mcp-servers/s/tool-calls",
            ENFORCE,
        );
        assert_eq!(scoped.refusal, Some(DeviceRefusal::EnrolledDeviceRequired));
        assert_eq!(scoped.reason, Some(DeviceRefusalReason::NoDevice));
        assert_eq!(scoped.outcome, Outcome::RefusedRequired);
    }

    #[test]
    fn in_report_mode_an_exempt_token_on_an_engine_route_is_admitted_as_would_refuse() {
        let scoped = scope_exempt(
            Verdict::admit(Outcome::ExemptClient, None),
            "/api/v1/mcp-servers/s/tool-calls",
            REPORT,
        );
        assert_eq!(scoped.refusal, None);
        assert_eq!(scoped.reason, Some(DeviceRefusalReason::NoDevice));
        assert_eq!(scoped.outcome, Outcome::WouldRefuse);
    }

    #[test]
    fn only_exempt_admissions_are_scoped() {
        let exempt = Verdict::admit(Outcome::ExemptClient, None);
        for mode in [ENFORCE, REPORT, None] {
            assert_eq!(
                scope_exempt(exempt.clone(), "/v1/chat/completions", mode),
                exempt
            );
        }
        assert_eq!(
            scope_exempt(exempt.clone(), "/api/v1/mcp-servers/s/tool-calls", None).refusal,
            Some(DeviceRefusal::EnrolledDeviceRequired)
        );
        for outcome in [Outcome::Verified, Outcome::Absent, Outcome::NotApplicable] {
            let verdict = Verdict::admit(outcome, None);
            assert_eq!(
                scope_exempt(verdict.clone(), "/api/v1/mcp-servers/s/tool-calls", ENFORCE),
                verdict
            );
        }
    }
}
