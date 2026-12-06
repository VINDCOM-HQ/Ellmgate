use ellmgate_engine_api::ErrorResponse;
use ellmgate_engine_api::handshake::{ClientIdentity, ClientType, HandshakeRefusal};
use ellmgate_engine_api::request_id::{REQUEST_ID_HEADER, uuid_v7};
use ellmgate_engine_api::version::CLIENT_HEADER;

pub(crate) const HEADER_NAME: &str = CLIENT_HEADER;

pub(crate) fn client_header() -> String {
    ClientIdentity::new(
        ClientType::Desktop,
        ellmgate_product_version::current(),
        ellmgate_product_version::API_REVISION,
    )
    .header_value()
}

fn request_id() -> Option<String> {
    let mut random = [0u8; 10];
    getrandom::fill(&mut random).ok()?;
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .ok()
        .and_then(|elapsed| u64::try_from(elapsed.as_millis()).ok())?;
    Some(uuid_v7(now_ms, random))
}

pub(crate) fn house(request: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
    let request = request.header(HEADER_NAME, client_header());
    match request_id() {
        Some(id) => request.header(REQUEST_ID_HEADER, id),
        None => request,
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Probe {
    Ready,
    Refused(String),
    NotReady,
}

impl Probe {
    pub(crate) fn is_ready(&self) -> bool {
        matches!(self, Self::Ready)
    }
}

fn handshake_refusal(body: &str) -> Option<HandshakeRefusal> {
    serde_json::from_str::<ErrorResponse>(body)
        .ok()
        .and_then(|reply| HandshakeRefusal::from_code(reply.code()))
}

pub(crate) fn classify(status: u16, body: &str) -> Probe {
    if let Some(refusal) = handshake_refusal(body) {
        return Probe::Refused(refusal.message().to_string());
    }
    if (200..300).contains(&status) {
        Probe::Ready
    } else {
        Probe::NotReady
    }
}

#[cfg(test)]
#[path = "engine_handshake_tests.rs"]
mod tests;
