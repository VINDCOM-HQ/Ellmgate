pub use crate::config_signature::SIGNATURE_HEADER;
pub use crate::enrollment::machine_agent::{
    AgentProof, AgentPurpose, IdentityError, MachineIdentity, load,
};

pub fn http_client() -> Option<reqwest::Client> {
    crate::enrollment::client::http_client()
}

pub fn transport_allowed(console_url: &str) -> bool {
    crate::enrollment::client::transport_allowed(console_url)
}

pub fn house(request: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
    crate::house_headers::house(request)
}
