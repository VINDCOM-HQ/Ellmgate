use super::console::AdminConsole;
use super::managed::{AttachedProof, attach, refusal, request_proof};
use super::protocol::ProofPurpose;

pub(crate) enum ProvedReply {
    Answered(reqwest::Response),
    Refused(u16),
}

pub(crate) async fn send_proved(
    console: &AdminConsole,
    purpose: ProofPurpose,
    bearer: &str,
    request: reqwest::RequestBuilder,
) -> Option<ProvedReply> {
    let proof = request_proof(console, purpose, None, Some(bearer))
        .await
        .ok()?;
    let response = attach(crate::house_headers::house(request), proof.as_ref())
        .send()
        .await
        .ok()?;
    let status = response.status().as_u16();
    if status == 401 || status == 403 {
        refusal(response, proof).await;
        return Some(ProvedReply::Refused(status));
    }
    Some(ProvedReply::Answered(response))
}

pub(crate) struct ShippingProof {
    pub(crate) headers: Vec<(String, String)>,
    pub(crate) attached: Option<AttachedProof>,
}

pub(crate) async fn shipping_proof(
    console: &AdminConsole,
    purpose: ProofPurpose,
    bearer: &str,
) -> Option<ShippingProof> {
    let attached = request_proof(console, purpose, None, Some(bearer))
        .await
        .ok()?;
    let headers = attached
        .as_ref()
        .map(|proof| {
            proof
                .headers()
                .iter()
                .map(|(name, value)| ((*name).to_string(), value.clone()))
                .collect()
        })
        .unwrap_or_default();
    Some(ShippingProof { headers, attached })
}

#[cfg(test)]
#[path = "proved_tests.rs"]
mod tests;
