use super::*;
use crate::usage_delivery::IDEMPOTENCY_KEY_HEADER;

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct CanaryTripAccepted {
    #[serde(rename = "accepted")]
    _accepted: u64,
    #[serde(rename = "matched")]
    _matched: u64,
}

impl HttpAdminClient {
    pub(super) async fn record_canary_trip_http(
        &self,
        record: gateway_core::admin::CanaryTripRecord,
    ) -> Result<()> {
        let url = format!("{}/internal/v1/gateway/canary-trips", self.base_url);
        let response = crate::request_correlation::house(self.http.post(&url))
            .header("authorization", self.bearer())
            .header(IDEMPOTENCY_KEY_HEADER, fresh_ingest_key())
            .json(&record)
            .send()
            .await
            .map_err(|_| GatewayError::AdminConsoleUnavailable)?;
        if !ingest_accepted(response.status()) {
            warn!(
                status = response.status().as_u16(),
                surface = %record.surface,
                "admin-console refused the canary trip"
            );
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        read_reply::<DataEnvelope<CanaryTripAccepted>>(response, "canary-trips")
            .await
            .map(|_| ())
    }
}
