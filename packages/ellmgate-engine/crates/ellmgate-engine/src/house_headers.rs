use std::future::Future;

use ellmgate_engine_api::request_id::{REQUEST_ID_HEADER, uuid_v7};
use ellmgate_engine_api::version::{API_VERSION, CLIENT_HEADER};

tokio::task_local! {
    static CURRENT_REQUEST_ID: String;
}

pub(crate) fn client_header() -> String {
    format!(
        "{}/{}; api={API_VERSION}; rev={}",
        crate::heartbeat::reported_agent_type(),
        ellmgate_product_version::current(),
        ellmgate_product_version::API_REVISION
    )
}

pub fn request_id() -> Option<String> {
    let mut random = [0u8; 10];
    getrandom::getrandom(&mut random).ok()?;
    Some(uuid_v7(crate::clock::now_ms(), random))
}

pub(crate) async fn scoped<F: Future>(id: String, work: F) -> F::Output {
    CURRENT_REQUEST_ID.scope(id, work).await
}

pub fn current_request_id() -> Option<String> {
    CURRENT_REQUEST_ID.try_with(String::clone).ok()
}

pub(crate) fn house(request: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
    let request = request.header(CLIENT_HEADER, client_header());
    match current_request_id().or_else(request_id) {
        Some(id) => request.header(REQUEST_ID_HEADER, id),
        None => request,
    }
}

#[cfg(test)]
#[path = "house_headers_tests.rs"]
mod tests;
