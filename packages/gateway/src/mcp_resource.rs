use url::Url;

pub const MAX_MCP_RESOURCE_IDENTIFIER_LEN: usize = 1024;

#[must_use]
pub fn canonical_mcp_resource_identifier(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_MCP_RESOURCE_IDENTIFIER_LEN {
        return None;
    }

    let parsed = Url::parse(trimmed).ok()?;
    let scheme = parsed.scheme();
    if scheme != "https" && scheme != "http" {
        return None;
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return None;
    }
    let host = parsed.host_str().filter(|host| !host.is_empty())?;

    let host = host.to_ascii_lowercase();
    let authority = match parsed.port() {
        Some(port) => format!("{host}:{port}"),
        None => host,
    };

    let path = parsed.path();
    let path = path.strip_suffix('/').unwrap_or(path);

    let canonical = format!("{scheme}://{authority}{path}");
    (canonical.len() <= MAX_MCP_RESOURCE_IDENTIFIER_LEN).then_some(canonical)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mcp_credentials::{McpIssuer, McpResourceAudience};
    use crate::routes::mcp_oauth::discovery::canonical_identifier;
    use crate::test_support::credentials::credential_url;

    const LITERAL_CORPUS: &[&str] = &[
        "https://mcp.example.com/mcp",
        "https://mcp.example.com:443/mcp",
        "https://mcp.example.com:8443/mcp",
        "http://mcp.example.com:80/mcp",
        "http://mcp.example.com/mcp",
        "https://MCP.Example.COM/MCP",
        "https://mcp.example.com/mcp/",
        "https://mcp.example.com/",
        "https://mcp.example.com",
        "https://mcp.example.com/mcp?x=1#frag",
        "https://user@mcp.example.com/mcp",
        "ftp://mcp.example.com/mcp",
        "file:///etc/passwd",
        "mailto:someone@example.com",
        "javascript:alert(1)",
        "not a url",
        "",
        "   ",
        "/mcp",
        "https://[::1]:8443/mcp",
        "https://127.0.0.1:9443/mcp",
    ];

    fn corpus() -> Vec<String> {
        LITERAL_CORPUS
            .iter()
            .map(|raw| raw.to_string())
            .chain([credential_url(
                "https",
                "user",
                "pass",
                "mcp.example.com/mcp",
            )])
            .collect()
    }

    #[test]
    fn the_broker_and_the_vault_fold_every_spelling_identically() {
        for raw in corpus() {
            let broker = canonical_identifier(&raw);
            let vault = McpResourceAudience::canonicalise(&raw)
                .ok()
                .map(|audience| audience.as_str().to_string());
            assert_eq!(
                broker, vault,
                "the broker and the vault disagree on {raw:?}; a call route that derives \
                 its audience from the configured url would read this as an audience \
                 mismatch rather than as a canonicalisation bug"
            );
        }
    }

    #[test]
    fn both_planes_route_through_this_one_function_rather_than_restating_the_rule() {
        let broker = include_str!("routes/mcp_oauth/discovery.rs");
        let vault = include_str!("mcp_credentials/identity.rs");
        for (label, source) in [("broker discovery", broker), ("credential vault", vault)] {
            assert!(
                source.contains("canonical_mcp_resource_identifier"),
                "{label} must canonicalise through mcp_resource, not restate the rule"
            );
        }
        assert!(
            !broker.contains("origin().ascii_serialization()")
                || !broker
                    .contains("fn canonical_identifier(raw: &str) -> Option<String> {\n    let"),
            "the broker must not rebuild an identifier from Url::origin() again"
        );
    }

    #[test]
    fn the_one_rule_drops_a_default_port_keeps_an_explicit_one_and_refuses_userinfo() {
        let credentialled = credential_url("https", "user", "pass", "mcp.example.com/mcp");
        let cases = [
            (
                "https://mcp.example.com:443/mcp",
                Some("https://mcp.example.com/mcp"),
            ),
            (
                "http://mcp.example.com:80/mcp",
                Some("http://mcp.example.com/mcp"),
            ),
            (
                "https://mcp.example.com:8443/mcp",
                Some("https://mcp.example.com:8443/mcp"),
            ),
            (
                "https://MCP.Example.COM/mcp/",
                Some("https://mcp.example.com/mcp"),
            ),
            (credentialled.as_str(), None),
            ("ftp://mcp.example.com/mcp", None),
        ];
        for (raw, expected) in cases {
            assert_eq!(
                canonical_mcp_resource_identifier(raw).as_deref(),
                expected,
                "canonicalising {raw}"
            );
        }
    }

    #[test]
    fn an_over_long_identifier_is_refused_on_both_planes() {
        let long = format!(
            "https://mcp.example.com/{}",
            "a".repeat(MAX_MCP_RESOURCE_IDENTIFIER_LEN)
        );
        assert!(canonical_mcp_resource_identifier(&long).is_none());
        assert!(canonical_identifier(&long).is_none());
        assert!(McpResourceAudience::canonicalise(&long).is_err());
    }

    #[test]
    fn the_issuer_plane_folds_the_same_way_as_the_audience_plane() {
        for raw in corpus() {
            let audience = McpResourceAudience::canonicalise(&raw)
                .ok()
                .map(|value| value.as_str().to_string());
            let issuer = McpIssuer::canonicalise(&raw)
                .ok()
                .map(|value| value.as_str().to_string());
            assert_eq!(audience, issuer, "issuer and audience disagree on {raw:?}");
        }
    }
}
