use super::*;

fn contract() -> Value {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../sdk/contract/mcp-gateway-endpoints.contract.json");
    let raw = std::fs::read(&path).unwrap_or_else(|error| {
        panic!("the shared MCP wire contract must be readable at {path:?}: {error}")
    });
    serde_json::from_slice(&raw).expect("the shared MCP wire contract is valid json")
}

fn declared(list: &Value) -> BTreeSet<String> {
    list.as_array()
        .expect("a contract field list is an array")
        .iter()
        .map(|field| {
            field
                .as_str()
                .expect("a contract field name is a string")
                .to_string()
        })
        .collect()
}

fn authorization_codes_contract() -> Value {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../sdk/contract/mcp-authorization-codes.contract.json");
    let raw = std::fs::read(&path).unwrap_or_else(|error| {
        panic!("the shared authorisation-code contract must be readable at {path:?}: {error}")
    });
    serde_json::from_slice(&raw).expect("the shared authorisation-code contract is valid json")
}

const ALL_FAILURES: [AuthorizationFailure; 13] = [
    AuthorizationFailure::PolicyStale,
    AuthorizationFailure::UnknownServer,
    AuthorizationFailure::NotPending,
    AuthorizationFailure::GatewayUnreachable,
    AuthorizationFailure::GatewayUnauthenticated,
    AuthorizationFailure::NotConfigured,
    AuthorizationFailure::Denied,
    AuthorizationFailure::RateLimited,
    AuthorizationFailure::ProviderUnavailable,
    AuthorizationFailure::GatewayBusy,
    AuthorizationFailure::Rejected,
    AuthorizationFailure::Unusable,
    AuthorizationFailure::Expired,
];

const fn position_in_all_failures(failure: AuthorizationFailure) -> usize {
    match failure {
        AuthorizationFailure::PolicyStale => 0,
        AuthorizationFailure::UnknownServer => 1,
        AuthorizationFailure::NotPending => 2,
        AuthorizationFailure::GatewayUnreachable => 3,
        AuthorizationFailure::GatewayUnauthenticated => 4,
        AuthorizationFailure::NotConfigured => 5,
        AuthorizationFailure::Denied => 6,
        AuthorizationFailure::RateLimited => 7,
        AuthorizationFailure::ProviderUnavailable => 8,
        AuthorizationFailure::GatewayBusy => 9,
        AuthorizationFailure::Rejected => 10,
        AuthorizationFailure::Unusable => 11,
        AuthorizationFailure::Expired => 12,
    }
}

#[test]
fn every_refusal_the_engine_can_emit_is_published_in_the_shared_contract() {
    for (index, failure) in ALL_FAILURES.iter().enumerate() {
        assert_eq!(
            position_in_all_failures(*failure),
            index,
            "position_in_all_failures is an exhaustive match, so a new variant cannot compile \
             until it is added to ALL_FAILURES too"
        );
    }

    let contract = authorization_codes_contract();
    let entries = contract["codes"]
        .as_array()
        .expect("the contract publishes an array of codes");

    let published: BTreeSet<String> = entries
        .iter()
        .map(|entry| {
            entry["code"]
                .as_str()
                .expect("a published code is a string")
                .to_string()
        })
        .collect();
    let emitted: BTreeSet<String> = ALL_FAILURES
        .iter()
        .map(|failure| failure.code().to_string())
        .collect();

    assert_eq!(
        emitted, published,
        "the clients key their own wording off these codes and fall back to generic text for \
         anything else, so an unpublished code ships as vague text in every surface"
    );

    for entry in entries {
        let code = entry["code"]
            .as_str()
            .expect("a published code is a string");
        let status = entry["httpStatus"]
            .as_u64()
            .expect("a published code carries its http status");
        let failure = ALL_FAILURES
            .iter()
            .find(|candidate| candidate.code() == code)
            .expect("every published code is emitted by some variant");
        assert_eq!(
            u64::from(failure.status().as_u16()),
            status,
            "the published status for {code} disagrees with the engine"
        );
    }
}

#[test]
fn every_field_the_engine_sends_and_reads_is_in_the_shared_contract() {
    let contract = contract();
    let endpoint = &contract["endpoints"]["authorizations"];
    assert_eq!(endpoint["method"], json!("POST"));
    assert_eq!(
        endpoint["path"],
        json!("/api/v1/mcp-servers/{serverName}/authorizations")
    );
    assert_eq!(
        authorizations_url("https://gateway.example", "jira"),
        "https://gateway.example/api/v1/mcp-servers/jira/authorizations"
    );
    assert!(
        endpoint.get("request").is_none(),
        "the begin leg takes no body, so the engine sends none"
    );

    let wire = ellmgate_gateway_api::mcp::BeginAuthorizationResult {
        authorization_id: uuid::Uuid::nil(),
        server: String::from("jira"),
        launch_url: String::from("https://gateway.example/mcp/oauth/launch/x"),
        expires_at: chrono::DateTime::<chrono::Utc>::UNIX_EPOCH,
    };
    let read: BTreeSet<String> = serde_json::to_value(wire)
        .expect("the wire struct serialises")
        .as_object()
        .expect("the wire struct is an object")
        .keys()
        .cloned()
        .collect();
    let served = declared(&endpoint["response"]["fields"]);
    let unknown: Vec<&String> = read.difference(&served).collect();
    assert!(
        unknown.is_empty(),
        "the engine reads {unknown:?}, which the gateway does not serve: a field that is not \
         served deserialises to a default and is indistinguishable from a real value"
    );
    assert!(
        read.contains("launchUrl") && read.contains("expiresAt"),
        "the launch url and its expiry are the whole point of this route"
    );
}
