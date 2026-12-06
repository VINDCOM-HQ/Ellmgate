use std::sync::OnceLock;

pub const CAPABILITIES_HEADER: &str = "x-ellmgate-gateway-capabilities";
pub const REPLICA_HEADER: &str = "x-ellmgate-gateway-replica";
const USER_AGENT_PRODUCT: &str = "Ellmgate-Gateway";

#[must_use]
pub fn user_agent() -> &'static str {
    static USER_AGENT: OnceLock<String> = OnceLock::new();
    USER_AGENT.get_or_init(|| {
        format!(
            "{USER_AGENT_PRODUCT}/{}",
            ellmgate_product_version::current()
        )
    })
}
pub const MANAGED_LOGGING_CAPABILITY: &str = "managed-logging-v1";
pub const CAPABILITIES: &str =
    "device-assertion-v1,device-policy-report-v1,device-refusal-heartbeat-v1,managed-logging-v1";
pub const DELEGATING_CAPABILITIES: &str = "device-assertion-v1,bot-delegation-v1,device-policy-report-v1,device-refusal-heartbeat-v1,managed-logging-v1";

#[must_use]
pub const fn capabilities_for(delegating: bool) -> &'static str {
    if delegating {
        DELEGATING_CAPABILITIES
    } else {
        CAPABILITIES
    }
}

#[must_use]
pub fn capabilities() -> &'static str {
    capabilities_for(crate::extensions::current().bot.is_some())
}

#[must_use]
pub fn replica_id() -> &'static str {
    static REPLICA: OnceLock<String> = OnceLock::new();
    REPLICA.get_or_init(|| uuid::Uuid::new_v4().to_string())
}

pub fn identify(request: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
    request
        .header(reqwest::header::USER_AGENT, user_agent())
        .header(CAPABILITIES_HEADER, capabilities())
        .header(REPLICA_HEADER, replica_id())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_community_gateway_advertises_no_bot_delegation() {
        let advertised: Vec<&str> = capabilities().split(',').collect();
        assert_eq!(
            advertised,
            [
                "device-assertion-v1",
                "device-policy-report-v1",
                "device-refusal-heartbeat-v1",
                MANAGED_LOGGING_CAPABILITY
            ]
        );
        assert_eq!(capabilities_for(false), CAPABILITIES);
    }

    #[test]
    fn a_gateway_with_bot_delegation_also_advertises_it() {
        let advertised: Vec<&str> = capabilities_for(true).split(',').collect();
        assert_eq!(
            advertised,
            [
                "device-assertion-v1",
                "bot-delegation-v1",
                "device-policy-report-v1",
                "device-refusal-heartbeat-v1",
                MANAGED_LOGGING_CAPABILITY
            ]
        );
    }

    #[test]
    fn a_replica_keeps_one_random_id_for_its_lifetime() {
        assert_eq!(replica_id(), replica_id());
        assert!(uuid::Uuid::parse_str(replica_id()).is_ok());
    }

    #[test]
    fn requests_carry_the_capability_and_the_replica() -> Result<(), reqwest::Error> {
        let request =
            identify(reqwest::Client::new().get("https://console.example.com/x")).build()?;
        assert_eq!(
            request
                .headers()
                .get(CAPABILITIES_HEADER)
                .and_then(|value| value.to_str().ok()),
            Some(capabilities())
        );
        assert_eq!(
            request
                .headers()
                .get(REPLICA_HEADER)
                .and_then(|value| value.to_str().ok()),
            Some(replica_id())
        );
        assert_eq!(
            request
                .headers()
                .get(reqwest::header::USER_AGENT)
                .and_then(|value| value.to_str().ok()),
            Some(user_agent())
        );
        Ok(())
    }
}
