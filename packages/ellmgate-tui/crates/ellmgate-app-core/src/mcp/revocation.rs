#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum McpRevocationRefusal {
    PolicyStale,
    UnknownServer,
    ServerUnidentified,
    GatewayUnreachable,
    GatewayUnauthenticated,
    Denied,
    RateLimited,
    VaultUnavailable,
    Rejected,
    Unconfirmed,
    EngineUnreachable,
    EngineUnusable,
    Unrecognised,
}

impl McpRevocationRefusal {
    pub fn every() -> Vec<Self> {
        vec![
            Self::PolicyStale,
            Self::UnknownServer,
            Self::ServerUnidentified,
            Self::GatewayUnreachable,
            Self::GatewayUnauthenticated,
            Self::Denied,
            Self::RateLimited,
            Self::VaultUnavailable,
            Self::Rejected,
            Self::Unconfirmed,
            Self::EngineUnreachable,
            Self::EngineUnusable,
            Self::Unrecognised,
        ]
    }

    pub const fn summary(self) -> &'static str {
        match self {
            Self::PolicyStale => "policy stale",
            Self::UnknownServer => "no such server",
            Self::ServerUnidentified => "server not identified",
            Self::GatewayUnreachable => "gateway unreachable",
            Self::GatewayUnauthenticated => "session expired",
            Self::Denied => "not permitted",
            Self::RateLimited => "too many attempts",
            Self::VaultUnavailable => "vault busy",
            Self::Rejected => "gateway refused",
            Self::Unconfirmed => "revocation unconfirmed",
            Self::EngineUnreachable => "engine did not answer",
            Self::EngineUnusable => "unreadable engine reply",
            Self::Unrecognised => "unrecognised refusal",
        }
    }

    pub const fn guidance(self) -> &'static str {
        match self {
            Self::PolicyStale => {
                "The MCP policy could not be refreshed, so nothing was revoked and your sign-in is untouched. Press r to refetch the policy, then press x again."
            }
            Self::UnknownServer => {
                "The engine has no MCP server by that name for you, so nothing was revoked. Press r to refetch the inventory."
            }
            Self::ServerUnidentified => {
                "This MCP server has no stable identity in your Ellmgate configuration, so its stored sign-in cannot be revoked. Nothing changed. Ask an administrator to check it."
            }
            Self::GatewayUnreachable => {
                "The gateway could not be reached, so nothing was revoked and your sign-in is untouched. Check your connection, then press x again."
            }
            Self::GatewayUnauthenticated => {
                "Your gateway session is no longer valid, so nothing was revoked. Sign in to Ellmgate again, then press x."
            }
            Self::Denied => "You are not permitted to revoke this stored sign-in. Nothing changed.",
            Self::RateLimited => {
                "Too many revocation attempts for now, so nothing was revoked. Wait a minute, then press x again."
            }
            Self::VaultUnavailable => {
                "The credential store could not be reached, so nothing was revoked and your sign-in is untouched. Try again shortly."
            }
            Self::Rejected => {
                "The gateway refused the revocation request, so nothing was revoked. Report it: the engine and the gateway disagree."
            }
            Self::Unconfirmed => {
                "The gateway did not confirm what it revoked, so treat this sign-in as still stored. Press x again, and report it if this keeps happening."
            }
            Self::EngineUnreachable => {
                "The engine did not answer the revocation request, so nothing was revoked. Check that it is running, then press x again."
            }
            Self::EngineUnusable => {
                "The engine's reply to the revocation request could not be read, so treat this sign-in as still stored. Report it rather than retrying."
            }
            Self::Unrecognised => {
                "The revocation was refused in a way this version does not recognise, so treat this sign-in as still stored. Update Ellmgate, or report it."
            }
        }
    }

    fn from_wire(code: &str) -> Option<Self> {
        match code {
            "mcp_policy_stale" => Some(Self::PolicyStale),
            "mcp_server_unknown" => Some(Self::UnknownServer),
            "mcp_server_unidentified" => Some(Self::ServerUnidentified),
            "mcp_gateway_unreachable" => Some(Self::GatewayUnreachable),
            "mcp_gateway_unauthenticated" => Some(Self::GatewayUnauthenticated),
            "mcp_revocation_denied" => Some(Self::Denied),
            "mcp_revocation_rate_limited" => Some(Self::RateLimited),
            "mcp_revocation_unavailable" => Some(Self::VaultUnavailable),
            "mcp_revocation_rejected" => Some(Self::Rejected),
            "mcp_revocation_unusable" => Some(Self::Unconfirmed),
            _ => None,
        }
    }
}

pub const NOTHING_STORED_CODE: &str = "mcp_credential_not_found";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct McpRevocation {
    server_name: String,
    nothing_stored: bool,
}

impl McpRevocation {
    pub fn server_name(&self) -> &str {
        &self.server_name
    }

    pub fn nothing_was_stored(&self) -> bool {
        self.nothing_stored
    }
}

pub fn revocation_from_reply(
    requested: &str,
    status: u16,
    error_code: Option<&str>,
) -> Result<McpRevocation, McpRevocationRefusal> {
    let server_name = requested.trim().to_string();
    if status == 204 {
        return Ok(McpRevocation {
            server_name,
            nothing_stored: false,
        });
    }
    if error_code.map(str::trim) == Some(NOTHING_STORED_CODE) {
        return Ok(McpRevocation {
            server_name,
            nothing_stored: true,
        });
    }
    if (200..300).contains(&status) {
        return Err(McpRevocationRefusal::EngineUnusable);
    }
    Err(classify(error_code))
}

pub fn revoke_confirmation(server_name: &str) -> String {
    format!(
        "Revoke your stored sign-in for {server_name}? This deletes the credential Ellmgate holds for your account, so every client you use loses access until you sign in again."
    )
}

pub fn revoked_notice(server_name: &str, nothing_stored: bool) -> String {
    if nothing_stored {
        return format!(
            "{server_name}: nothing was revoked, because Ellmgate held no stored sign-in for your account. Press a to sign in when you need its tools."
        );
    }
    format!(
        "{server_name}: your stored sign-in was deleted, for every client you use. Press a to sign in again when you need its tools."
    )
}

pub fn revocation_refusal_notice(server_name: &str, refusal: McpRevocationRefusal) -> String {
    format!("{server_name}: {}", refusal.guidance())
}

fn classify(error_code: Option<&str>) -> McpRevocationRefusal {
    error_code
        .map(str::trim)
        .and_then(McpRevocationRefusal::from_wire)
        .unwrap_or(McpRevocationRefusal::Unrecognised)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;
    use std::collections::BTreeSet;

    const ENGINE_CODES: [(&str, u16, McpRevocationRefusal); 10] = [
        ("mcp_policy_stale", 503, McpRevocationRefusal::PolicyStale),
        (
            "mcp_server_unknown",
            404,
            McpRevocationRefusal::UnknownServer,
        ),
        (
            "mcp_server_unidentified",
            409,
            McpRevocationRefusal::ServerUnidentified,
        ),
        (
            "mcp_gateway_unreachable",
            503,
            McpRevocationRefusal::GatewayUnreachable,
        ),
        (
            "mcp_gateway_unauthenticated",
            401,
            McpRevocationRefusal::GatewayUnauthenticated,
        ),
        ("mcp_revocation_denied", 403, McpRevocationRefusal::Denied),
        (
            "mcp_revocation_rate_limited",
            429,
            McpRevocationRefusal::RateLimited,
        ),
        (
            "mcp_revocation_unavailable",
            503,
            McpRevocationRefusal::VaultUnavailable,
        ),
        (
            "mcp_revocation_rejected",
            502,
            McpRevocationRefusal::Rejected,
        ),
        (
            "mcp_revocation_unusable",
            502,
            McpRevocationRefusal::Unconfirmed,
        ),
    ];

    #[test]
    fn this_client_names_every_refusal_the_engine_can_emit() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../sdk/contract/mcp-revocation-codes.contract.json");
        let raw = std::fs::read(&path).unwrap_or_else(|error| {
            panic!("the shared revocation-code contract must be readable at {path:?}: {error}")
        });
        let contract: Value = serde_json::from_slice(&raw)
            .expect("the shared revocation-code contract is valid json");
        let entries = contract["codes"]
            .as_array()
            .expect("the contract publishes an array of codes");
        assert!(
            !entries.is_empty(),
            "the contract publishes at least one code"
        );

        let published: BTreeSet<&str> = entries
            .iter()
            .map(|entry| {
                entry["code"]
                    .as_str()
                    .expect("a published code is a string")
            })
            .collect();
        let named: BTreeSet<&str> = ENGINE_CODES.iter().map(|(code, _, _)| *code).collect();
        assert_eq!(
            named, published,
            "the engine can emit a code this client has no wording for, so it would reach the \
             developer as the generic unrecognised-refusal text after a destructive action"
        );

        for entry in entries {
            let code = entry["code"]
                .as_str()
                .expect("a published code is a string");
            let status = entry["httpStatus"]
                .as_u64()
                .expect("a published code carries its http status");
            let (_, named_status, refusal) = ENGINE_CODES
                .iter()
                .find(|(candidate, _, _)| *candidate == code)
                .expect("every published code is named by this client");
            assert_eq!(
                u64::from(*named_status),
                status,
                "the published status for {code} disagrees with this client"
            );
            assert_ne!(
                *refusal,
                McpRevocationRefusal::Unrecognised,
                "{code} must map to its own class, not the catch-all"
            );
        }
    }

    #[test]
    fn a_204_means_the_stored_credential_was_revoked() {
        let outcome = revocation_from_reply("jira", 204, None).expect("a revocation");
        assert_eq!(outcome.server_name(), "jira");
        assert!(!outcome.nothing_was_stored());
    }

    #[test]
    fn a_server_with_no_stored_credential_is_reported_honestly_rather_than_as_a_revocation() {
        let outcome = revocation_from_reply("jira", 404, Some(NOTHING_STORED_CODE))
            .expect("nothing stored is not an error");
        assert!(outcome.nothing_was_stored());

        let notice = revoked_notice(outcome.server_name(), outcome.nothing_was_stored());
        let lower = notice.to_lowercase();
        assert!(lower.contains("nothing was revoked"), "{notice}");
        assert!(lower.contains("no stored sign-in"), "{notice}");
        assert!(
            !lower.contains("was deleted"),
            "a zero-credential revoke must never claim a deletion: {notice}"
        );
        assert_ne!(
            notice,
            revoked_notice("jira", false),
            "revoking nothing and revoking something must not read the same"
        );
    }

    #[test]
    fn every_engine_code_keeps_its_own_class_and_its_own_words() {
        for (code, status, expected) in ENGINE_CODES {
            assert_eq!(
                revocation_from_reply("jira", status, Some(code),),
                Err(expected),
                "{code}"
            );
        }
        let classes: BTreeSet<&str> = ENGINE_CODES
            .iter()
            .map(|(_, _, refusal)| refusal.summary())
            .collect();
        assert_eq!(classes.len(), ENGINE_CODES.len());
    }

    #[test]
    fn a_code_this_version_does_not_know_is_named_as_unrecognised_rather_than_guessed() {
        assert_eq!(
            revocation_from_reply("jira", 418, Some("mcp_revocation_teapot"),),
            Err(McpRevocationRefusal::Unrecognised)
        );
        assert_eq!(
            revocation_from_reply("jira", 500, None),
            Err(McpRevocationRefusal::Unrecognised)
        );
    }

    #[test]
    fn a_success_other_than_204_is_never_read_as_a_revocation() {
        assert_eq!(
            revocation_from_reply("jira", 200, None),
            Err(McpRevocationRefusal::EngineUnusable)
        );
        assert_eq!(
            revocation_from_reply("jira", 404, Some("mcp_server_unknown")),
            Err(McpRevocationRefusal::UnknownServer)
        );
    }

    #[test]
    fn nothing_the_engine_or_the_gateway_writes_reaches_a_developer() {
        const ENGINE_PROSE: &str = "vault statement failed at mcp_user_credentials.sql:214";
        let refusal = revocation_from_reply("jira", 403, Some("mcp_revocation_denied"))
            .expect_err("a 403 is a refusal");
        let notice = revocation_refusal_notice("jira", refusal);
        assert!(!notice.contains(ENGINE_PROSE), "{notice}");
        assert!(!refusal.summary().contains(ENGINE_PROSE));
    }

    #[test]
    fn every_refusal_reads_differently_and_never_names_the_admin_console() {
        let all = McpRevocationRefusal::every();
        let summaries: BTreeSet<&str> = all.iter().map(|refusal| refusal.summary()).collect();
        let guidance: BTreeSet<&str> = all.iter().map(|refusal| refusal.guidance()).collect();
        assert_eq!(summaries.len(), all.len());
        assert_eq!(guidance.len(), all.len());
        for refusal in all {
            assert!(
                !refusal.guidance().to_lowercase().contains("console"),
                "{:?}: {}",
                refusal,
                refusal.guidance()
            );
        }
    }

    #[test]
    fn the_confirmation_says_what_revoking_is() {
        let text = revoke_confirmation("jira");
        let lower = text.to_lowercase();
        assert!(lower.contains("revoke"), "{text}");
        assert!(lower.contains("every client"), "{text}");
        assert!(lower.contains("sign in again"), "{text}");
        assert!(
            !revoked_notice("jira", false)
                .to_lowercase()
                .contains("withheld"),
            "a completed revocation must not describe itself as withholding"
        );
    }
}
