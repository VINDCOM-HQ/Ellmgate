use super::*;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

fn nanos() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_nanos())
        .unwrap_or(0)
}

struct Fixture {
    state: AppState,
    directory: String,
    session_id: String,
    parent_id: String,
}

fn fixture(label: &str) -> Fixture {
    fixture_in(label, None)
}

fn fixture_in(label: &str, directory: Option<String>) -> Fixture {
    let nonce = nanos();
    let state = AppState {
        client: reqwest::Client::new(),
        storage: crate::storage::Storage::at(
            std::env::temp_dir().join(format!("ellmgate-compaction-{label}-{nonce}")),
        ),
    };
    let directory =
        directory.unwrap_or_else(|| format!("/tmp/ellmgate-compaction-dir-{label}-{nonce}"));
    let session_id = format!("ses_compaction_{label}_{nonce}");
    let parent_id = String::from("msg_0000000000000000000000parent");
    crate::store::test_support::seed_session(
        &state.storage,
        &directory,
        &json!({ "id": session_id, "directory": directory, "time": { "created": 1, "updated": 2 } }),
    );
    crate::store::test_support::seed_message(
        &state.storage,
        &directory,
        &json!({
            "id": parent_id,
            "role": "user",
            "sessionId": session_id,
            "model": { "providerId": "anthropic", "modelId": "user-model" },
        }),
    );
    crate::store::test_support::seed_part(
        &state.storage,
        &directory,
        &json!({ "id": "prt_0001", "messageId": parent_id, "sessionId": session_id, "type": "compaction", "auto": true }),
    );
    Fixture {
        state,
        directory,
        session_id,
        parent_id,
    }
}

fn request<'a>(fixture: &'a Fixture) -> CompactionRequest<'a> {
    CompactionRequest {
        directory: &fixture.directory,
        session_id: &fixture.session_id,
        worktree: &fixture.directory,
        cwd: &fixture.directory,
        parent_message_id: &fixture.parent_id,
        is_terminal: true,
    }
}

fn stored_session(fixture: &Fixture) -> Value {
    crate::store::test_support::session(
        &fixture.state.storage,
        &fixture.directory,
        &fixture.session_id,
    )
    .unwrap_or(Value::Null)
}

fn drain(
    receiver: &mut tokio::sync::broadcast::Receiver<crate::event_hub::Notice>,
    session_id: &str,
) -> Vec<Value> {
    let mut events = Vec::new();
    while let Ok(event) = receiver.try_recv() {
        let properties = &event.payload["properties"];
        let matches =
            properties["sessionId"] == session_id || properties["info"]["id"] == session_id;
        if matches {
            events.push(event.payload.clone());
        }
    }
    events
}

fn compacting_values(events: &[Value]) -> Vec<Option<u64>> {
    events
        .iter()
        .filter(|event| event["type"] == "session.changed")
        .map(|event| event["properties"]["info"]["time"]["compacting"].as_u64())
        .collect()
}

async fn read_request(stream: &mut tokio::net::TcpStream) -> String {
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 4096];
    while let Ok(read) = stream.read(&mut chunk).await {
        if read == 0 {
            break;
        }
        buffer.extend_from_slice(&chunk[..read]);
        let text = String::from_utf8_lossy(&buffer).to_string();
        if let Some(split) = text.find("\r\n\r\n") {
            let length = text[..split]
                .lines()
                .find_map(|line| {
                    let lower = line.to_ascii_lowercase();
                    lower
                        .strip_prefix("content-length:")
                        .and_then(|value| value.trim().parse::<usize>().ok())
                })
                .unwrap_or(0);
            if buffer.len() >= split + 4 + length {
                return text[split + 4..].to_string();
            }
        }
    }
    String::new()
}

async fn gateway(responses: Vec<String>) -> (String, tokio::sync::mpsc::UnboundedReceiver<Value>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let (sender, receiver) = tokio::sync::mpsc::unbounded_channel();
    tokio::spawn(async move {
        for response in responses {
            let Ok((mut stream, _)) = listener.accept().await else {
                return;
            };
            let body = read_request(&mut stream).await;
            let _ = sender.send(serde_json::from_str(&body).unwrap_or(Value::Null));
            let _ = stream.write_all(response.as_bytes()).await;
            let _ = stream.shutdown().await;
        }
    });
    (crate::gateway_device::fixture_url(address), receiver)
}

fn summary_stream() -> String {
    let body = "event: turn.text.appended\ndata: {\"content\":\"## Compaction Summary\\n\\n### Session goal\\nship it\"}\n\nevent: turn.finished\ndata: {\"finishReason\":\"stop\"}\n\n";
    format!(
        "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ncontent-length: {}\r\n\r\n{body}",
        body.len()
    )
}

#[tokio::test]
async fn an_early_failure_still_clears_the_compacting_marker() {
    let fixture = fixture("early");
    let mut events = crate::event_hub::subscribe();
    let result = run_compaction_using(
        &fixture.state,
        request(&fixture),
        Err(anyhow::anyhow!("Gateway mode is off")),
        None,
    )
    .await;
    assert!(result.is_err());
    assert!(stored_session(&fixture)["time"].get("compacting").is_none());
    let values = compacting_values(&drain(&mut events, &fixture.session_id));
    assert!(matches!(values.first(), Some(Some(_))));
    assert_eq!(values.last(), Some(&None));
}

#[tokio::test]
async fn the_conversation_model_is_used_when_the_organisation_model_fails() {
    let fixture = fixture("fallback");
    let mut events = crate::event_hub::subscribe();
    let failure = String::from("HTTP/1.1 403 Forbidden\r\ncontent-length: 2\r\n\r\n{}");
    let (base_url, mut bodies) = gateway(vec![failure, summary_stream()]).await;
    let result = run_compaction_using(
        &fixture.state,
        request(&fixture),
        Ok((base_url, String::from("token"))),
        Some(json!({ "providerId": "openai", "modelId": "admin-model" })),
    )
    .await
    .unwrap();
    let first = bodies.recv().await.unwrap();
    let second = bodies.recv().await.unwrap();
    assert_eq!(first["model"], "admin-model");
    assert_eq!(first["providerId"], "openai");
    assert_eq!(second["model"], "user-model");
    assert_eq!(second["providerId"], "anthropic");
    assert_eq!(result["info"]["modelId"], "user-model");
    assert_eq!(result["info"]["summary"], true);
    assert!(result["info"].get("error").is_none());
    assert!(stored_session(&fixture)["time"].get("compacting").is_none());
    let seen = drain(&mut events, &fixture.session_id);
    assert!(
        seen.iter()
            .any(|event| event["type"] == "session.context.compacted")
    );
    assert!(
        !seen
            .iter()
            .any(|event| event["type"] == "session.turn.failed")
    );
    let values = compacting_values(&seen);
    assert!(matches!(values.first(), Some(Some(_))));
    assert_eq!(values.last(), Some(&None));
}

#[tokio::test]
async fn the_organisation_model_writes_the_summary_when_it_succeeds() {
    let fixture = fixture("admin");
    let (base_url, mut bodies) = gateway(vec![summary_stream()]).await;
    let result = run_compaction_using(
        &fixture.state,
        request(&fixture),
        Ok((base_url, String::from("token"))),
        Some(json!({ "providerId": "openai", "modelId": "admin-model" })),
    )
    .await
    .unwrap();
    assert_eq!(bodies.recv().await.unwrap()["model"], "admin-model");
    assert_eq!(result["info"]["modelId"], "admin-model");
    assert_eq!(result["info"]["summary"], true);
}

#[tokio::test]
async fn without_an_organisation_model_a_failure_is_not_retried() {
    let fixture = fixture("noretry");
    let failure = String::from("HTTP/1.1 500 Internal Server Error\r\ncontent-length: 2\r\n\r\n{}");
    let (base_url, mut bodies) = gateway(vec![failure, summary_stream()]).await;
    let result = run_compaction_using(
        &fixture.state,
        request(&fixture),
        Ok((base_url, String::from("token"))),
        None,
    )
    .await
    .unwrap();
    assert_eq!(bodies.recv().await.unwrap()["model"], "user-model");
    assert!(bodies.try_recv().is_err());
    assert_eq!(result["info"]["summary"], false);
    assert_eq!(
        result["info"]["error"]["name"],
        crate::gateway_failure::GATEWAY_REQUEST_FAILED_ERROR_NAME
    );
    assert!(stored_session(&fixture)["time"].get("compacting").is_none());
}

#[tokio::test]
async fn repository_index_holds_compaction_until_the_gateway_can_receive_it() {
    let _cache = crate::repository_index::TEST_CACHE_GUARD.lock().await;
    let workspace = std::env::temp_dir().join(format!("ellmgate-git-compaction-{}", nanos()));
    std::fs::create_dir_all(&workspace).unwrap();
    std::fs::write(workspace.join("Cargo.toml"), "[workspace]").unwrap();
    std::fs::write(workspace.join("main.rs"), "fn compose_summary() {}").unwrap();
    let directory = dunce::canonicalize(&workspace)
        .unwrap()
        .to_str()
        .unwrap()
        .to_owned();
    let fixture = fixture_in("repository-index", Some(directory));
    let (base_url, mut calls) = gateway(vec![summary_stream(), summary_stream()]).await;
    let mut turn = Box::pin(run_compaction_using(
        &fixture.state,
        request(&fixture),
        Ok((base_url, String::from("token"))),
        None,
    ));

    crate::repository_index::hold_snapshot_until(&fixture.directory, async {
        tokio::select! {
            biased;
            result = &mut turn => panic!("Compaction ran before repository readiness: {result:?}"),
            () = tokio::time::sleep(std::time::Duration::from_millis(50)) => {}
        }
        assert!(matches!(
            calls.try_recv(),
            Err(tokio::sync::mpsc::error::TryRecvError::Empty)
        ));
    })
    .await;

    let summary = tokio::time::timeout(std::time::Duration::from_secs(10), turn)
        .await
        .unwrap()
        .unwrap();
    let body = calls.try_recv().unwrap();
    assert_eq!(body["model"], "user-model");
    assert_eq!(summary["info"]["summary"], true);
    assert!(matches!(
        calls.try_recv(),
        Err(tokio::sync::mpsc::error::TryRecvError::Empty)
    ));
    let _ = std::fs::remove_dir_all(workspace);
}

#[tokio::test]
async fn repository_index_failure_stops_compaction_before_gateway_and_fallback() {
    let _cache = crate::repository_index::TEST_CACHE_GUARD.lock().await;
    let workspace = std::env::temp_dir().join(format!("ellmgate-index-failure-{}", nanos()));
    std::fs::create_dir_all(&workspace).unwrap();
    std::fs::write(workspace.join("Cargo.toml"), "[workspace]").unwrap();
    std::fs::write(workspace.join(".gitignore"), "a".repeat(65_537)).unwrap();
    let directory = dunce::canonicalize(&workspace)
        .unwrap()
        .to_str()
        .unwrap()
        .to_owned();
    let fixture = fixture_in("repository-index-failure", Some(directory));
    let (base_url, mut calls) = gateway(vec![summary_stream(), summary_stream()]).await;
    let result = run_compaction_using(
        &fixture.state,
        request(&fixture),
        Ok((base_url, String::from("token"))),
        Some(json!({ "providerId": "openai", "modelId": "admin-model" })),
    )
    .await
    .unwrap();

    assert_eq!(result["info"]["finish"], "repository_index_failed");
    assert_eq!(result["info"]["summary"], false);
    assert!(result["info"]["error"].is_object());
    assert!(matches!(
        calls.try_recv(),
        Err(tokio::sync::mpsc::error::TryRecvError::Empty)
    ));
    let _ = std::fs::remove_dir_all(workspace);
}
