use super::*;
use std::sync::Arc;

pub fn fresh(
    wire_name: &str,
    severity: crate::mcp_client::Severity,
) -> crate::mcp_client::Inventory {
    crate::mcp_client::testing::inventory_with(
        Arc::new(crate::clock::SystemClock),
        crate::clock::now_ms(),
        300,
        vec![(
            wire_name,
            crate::mcp_client::testing::tool_entry(wire_name, severity),
        )],
    )
}

pub fn empty() -> crate::mcp_client::Inventory {
    crate::mcp_client::testing::inventory_with(
        Arc::new(crate::clock::SystemClock),
        crate::clock::now_ms(),
        300,
        Vec::new(),
    )
}

pub fn call<'a>(
    client: &'a reqwest::Client,
    inventory: &'a crate::mcp_client::Inventory,
    directory: &'a str,
    session_id: &'a str,
    ruleset: &'a [Value],
) -> McpCall<'a> {
    McpCall {
        client,
        endpoint: None,
        inventory,
        directory,
        session_id,
        ruleset,
        agent_ruleset: &[],
    }
}

pub struct StubGateway {
    pub endpoint: crate::gateway::Endpoint,
    pub targets: std::sync::Arc<std::sync::Mutex<Vec<(String, bool)>>>,
    handle: tokio::task::JoinHandle<()>,
}

impl StubGateway {
    pub fn shutdown(self) {
        self.handle.abort();
    }
}

pub async fn stub_gateway(
    seen: std::sync::Arc<std::sync::Mutex<Vec<Value>>>,
    reply: fn(&Value) -> axum::response::Response,
) -> StubGateway {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("stub gateway binds");
    let address = listener.local_addr().expect("stub gateway address");
    let targets: std::sync::Arc<std::sync::Mutex<Vec<(String, bool)>>> = Default::default();
    let recorder = targets.clone();
    let router = axum::Router::new().route(
        "/api/v1/mcp-servers/:server/tool-calls",
        axum::routing::post(
            move |axum::extract::Path(server): axum::extract::Path<String>,
                  headers: axum::http::HeaderMap,
                  body: axum::body::Bytes| async move {
                let parsed = serde_json::from_slice::<Value>(&body).unwrap_or(Value::Null);
                if let Ok(mut guard) = recorder.lock() {
                    guard.push((server, headers.contains_key("idempotency-key")));
                }
                if let Ok(mut guard) = seen.lock() {
                    guard.push(parsed.clone());
                }
                reply(&parsed)
            },
        ),
    );
    let handle = tokio::spawn(async move {
        let _ = axum::serve(listener, router).await;
    });
    StubGateway {
        endpoint: crate::gateway::Endpoint {
            base_url: crate::gateway_device::fixture_url(address),
            token: String::from("test-session-token"),
        },
        targets,
        handle,
    }
}

pub async fn pending_id(session_id: &str) -> String {
    for _ in 0..2000 {
        if let Some(item) = crate::permission::list()
            .into_iter()
            .find(|item| item.get("sessionId").and_then(Value::as_str) == Some(session_id))
        {
            return item
                .get("id")
                .and_then(Value::as_str)
                .map(String::from)
                .expect("pending permission has an id");
        }
        tokio::task::yield_now().await;
    }
    panic!("permission request never appeared in pending list");
}

pub async fn no_pending_within(session_id: &str, spins: usize) -> bool {
    for _ in 0..spins {
        if crate::permission::list()
            .into_iter()
            .any(|item| item.get("sessionId").and_then(Value::as_str) == Some(session_id))
        {
            return false;
        }
        tokio::task::yield_now().await;
    }
    true
}
