use super::*;
use ellmgate_engine_api::request_id::{is_uuid_v7, uuid_v7};

#[test]
fn the_engine_names_the_client_it_serves_with_the_api_version_and_revision() {
    let header = client_header();
    assert_eq!(
        header,
        format!(
            "{}/{}; api={API_VERSION}; rev={}",
            crate::heartbeat::reported_agent_type(),
            ellmgate_product_version::current(),
            ellmgate_product_version::API_REVISION
        )
    );
    assert!(!header.chars().any(char::is_control));
}

#[test]
fn every_request_id_is_a_fresh_uuid_v7() {
    let first = request_id().expect("random bytes");
    let second = request_id().expect("random bytes");
    assert!(is_uuid_v7(&first), "{first}");
    assert_ne!(first, second);
}

#[test]
fn house_requests_carry_both_headers() {
    let client = reqwest::Client::new();
    let built = house(client.get("http://127.0.0.1:9/"))
        .build()
        .expect("request");
    assert_eq!(
        built
            .headers()
            .get(CLIENT_HEADER)
            .and_then(|value| value.to_str().ok()),
        Some(client_header().as_str())
    );
    let id = built
        .headers()
        .get(REQUEST_ID_HEADER)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default();
    assert!(is_uuid_v7(id), "{id}");
}

#[tokio::test]
async fn a_call_made_while_serving_a_request_reuses_its_id() {
    let id = uuid_v7(1_700_000_000_000, [3; 10]);
    let client = reqwest::Client::new();
    let built = scoped(id.clone(), async {
        house(client.get("http://127.0.0.1:9/")).build()
    })
    .await
    .expect("request");
    assert_eq!(
        built
            .headers()
            .get(REQUEST_ID_HEADER)
            .and_then(|value| value.to_str().ok()),
        Some(id.as_str())
    );
    assert_eq!(current_request_id(), None);
}

#[tokio::test]
async fn the_current_request_id_is_visible_only_inside_its_scope() {
    let id = uuid_v7(1_700_000_000_000, [4; 10]);
    let inside = scoped(id.clone(), async { current_request_id() }).await;
    assert_eq!(inside, Some(id));
    assert_eq!(current_request_id(), None);
}

const THIRD_PARTY_TRANSPORTS: [&str; 2] = ["declarative/transport.rs", "declarative/tunnel.rs"];

fn production_sources(dir: &std::path::Path, found: &mut Vec<std::path::PathBuf>) {
    for entry in std::fs::read_dir(dir).expect("source dir") {
        let path = entry.expect("entry").path();
        let name = path
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or_default();
        if path.is_dir() {
            production_sources(&path, found);
        } else if name.ends_with(".rs")
            && !name.contains("test")
            && name != "testing.rs"
            && name != "test_console.rs"
        {
            found.push(path);
        }
    }
}

fn production_part(source: &str) -> &str {
    source
        .find("#[cfg(test)]\nmod tests {")
        .map_or(source, |end| &source[..end])
}

#[test]
fn every_outbound_house_call_in_the_engine_carries_the_house_headers() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut sources = Vec::new();
    production_sources(&root, &mut sources);
    let mut missing = Vec::new();
    for path in sources {
        let relative = path
            .strip_prefix(&root)
            .map(|path| path.to_string_lossy().replace('\\', "/"))
            .unwrap_or_default();
        if THIRD_PARTY_TRANSPORTS.contains(&relative.as_str()) {
            continue;
        }
        let source = std::fs::read_to_string(&path).expect("source");
        let code = production_part(&source);
        let sends = code.contains(".send()") || code.contains(".execute(");
        if sends
            && !code.contains("house_headers::house(")
            && !code.contains("gateway_device::request(")
        {
            missing.push(relative);
        }
    }
    assert!(
        missing.is_empty(),
        "outbound calls without x-ellmgate-client and x-request-id: {missing:?}"
    );
}
