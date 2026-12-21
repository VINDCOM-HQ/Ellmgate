use std::time::Duration;

use futures_util::StreamExt;
use reqwest::{StatusCode, header};
use serde::de::DeserializeOwned;

use crate::gateway::Endpoint;

pub const GATEWAY_READ_MAX_BYTES: usize = 4 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GatewayReadError {
    NoGateway,
    Unreachable,
    DeviceRefused(&'static str),
    Refused { status: u16, code: Option<String> },
    TooLarge,
    InvalidReply,
}

pub struct GatewayRead<'a> {
    pub path: &'a str,
    pub query: &'a [(&'a str, &'a str)],
    pub timeout: Duration,
}

async fn send(
    client: &reqwest::Client,
    endpoint: &Endpoint,
    read: &GatewayRead<'_>,
) -> Result<reqwest::Response, GatewayReadError> {
    let url = format!("{}{}", endpoint.base_url, read.path);
    crate::gateway_device::request(client, reqwest::Method::GET, &url, &endpoint.token)
        .map_err(|_| GatewayReadError::NoGateway)?
        .query(read.query)
        .header(header::ACCEPT, "application/json")
        .timeout(read.timeout)
        .send()
        .await
        .map_err(|_| GatewayReadError::Unreachable)
}

async fn read_capped(response: reqwest::Response) -> Result<Vec<u8>, GatewayReadError> {
    let mut body = Vec::new();
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| GatewayReadError::Unreachable)?;
        if body.len().saturating_add(chunk.len()) > GATEWAY_READ_MAX_BYTES {
            return Err(GatewayReadError::TooLarge);
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

pub(crate) async fn get_data_with<Reply: DeserializeOwned>(
    resolve: &(impl Fn() -> Option<Endpoint> + ?Sized),
    read: GatewayRead<'_>,
) -> Result<Reply, GatewayReadError> {
    let endpoint = resolve().ok_or(GatewayReadError::NoGateway)?;
    let builder = crate::network_proxy::builder().map_err(|_| GatewayReadError::Unreachable)?;
    let client =
        crate::gateway_device::client(builder).map_err(|_| GatewayReadError::Unreachable)?;
    let first = send(&client, &endpoint, &read).await?;
    if let Some(refusal) = crate::gateway_device::observe(first.status().as_u16(), first.headers())
    {
        return Err(GatewayReadError::DeviceRefused(refusal.message()));
    }
    let response = if first.status() == StatusCode::UNAUTHORIZED {
        let refreshed = resolve().ok_or(GatewayReadError::NoGateway)?;
        let retried = send(&client, &refreshed, &read).await?;
        crate::gateway_device::observe(retried.status().as_u16(), retried.headers());
        retried
    } else {
        first
    };
    let status = response.status();
    let header_code = response
        .headers()
        .get(ellmgate_engine_api::errors::ERROR_CODE_HEADER)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    let bytes = read_capped(response).await?;
    if !status.is_success() {
        return Err(GatewayReadError::Refused {
            status: status.as_u16(),
            code: ellmgate_engine_api::errors::error_code_of(header_code.as_deref(), &bytes),
        });
    }
    serde_json::from_slice::<ellmgate_gateway_api::common::Data<Reply>>(&bytes)
        .map(|envelope| envelope.data)
        .map_err(|_| GatewayReadError::InvalidReply)
}

pub fn get_data<Reply: DeserializeOwned>(read: GatewayRead<'_>) -> Result<Reply, GatewayReadError> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|_| GatewayReadError::Unreachable)?;
    runtime.block_on(get_data_with(&crate::gateway::endpoint, read))
}

#[cfg(test)]
#[path = "gateway_read_tests.rs"]
mod tests;
