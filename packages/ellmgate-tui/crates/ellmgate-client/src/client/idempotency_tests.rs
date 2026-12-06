use std::collections::BTreeSet;

use crate::test_http::{one_shot, within};
use crate::{Client, TurnRequest};

const SESSION: &str = "sn_01jcz8k3m5n6p7q8r9s0t00001";
const MESSAGE: &str = "mg_01jcz8k3m5n6p7q8r9s0t00002";
const ACCEPTED: &str = r#"{"data":{"sessionId":"sn_01jcz8k3m5n6p7q8r9s0t00001","messageId":"mg_01jcz8k3m5n6p7q8r9s0t00002"}}"#;

fn key_of(request: &str) -> Option<String> {
    request.lines().find_map(|line| {
        let (name, value) = line.split_once(':')?;
        name.trim()
            .eq_ignore_ascii_case("idempotency-key")
            .then(|| value.trim().to_string())
    })
}

fn well_formed(key: &str) -> bool {
    (16..=128).contains(&key.len())
        && key
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

#[tokio::test]
async fn every_command_the_engine_dedupes_carries_a_fresh_idempotency_key() {
    let mut keys = BTreeSet::new();
    let mut record = |request: String| {
        let key = key_of(&request).unwrap_or_default();
        assert!(well_formed(&key), "{request}");
        assert!(keys.insert(key), "{request}");
    };

    let (url, server) = one_shot(202, "", ACCEPTED).await;
    let mentions: Vec<String> = Vec::new();
    let turn = TurnRequest {
        text: "hello",
        model: None,
        agent: None,
        variant: None,
        mentions: &mentions,
    };
    let _ = within(Client::new(url).start_turn(SESSION, &turn)).await;
    record(within(server).await.expect("server"));

    let (url, server) = one_shot(202, "", ACCEPTED).await;
    let _ = within(Client::new(url).run_command(SESSION, "review", "", &[])).await;
    record(within(server).await.expect("server"));

    let (url, server) = one_shot(202, "", ACCEPTED).await;
    let _ = within(Client::new(url).session_shell(SESSION, "git status", None, "build")).await;
    record(within(server).await.expect("server"));

    let (url, server) = one_shot(202, "", ACCEPTED).await;
    let _ = within(Client::new(url).compact_session(SESSION, "gateway", "sonnet")).await;
    record(within(server).await.expect("server"));

    let (url, server) = one_shot(201, "", "{}").await;
    let _ = within(Client::new(url).create_session()).await;
    record(within(server).await.expect("server"));

    let (url, server) = one_shot(201, "", "{}").await;
    let _ = within(Client::new(url).fork_session(SESSION, Some(MESSAGE))).await;
    record(within(server).await.expect("server"));

    let (url, server) = one_shot(201, "", "{}").await;
    let _ = within(Client::new(url).create_checkpoint(SESSION, MESSAGE, "before")).await;
    record(within(server).await.expect("server"));

    assert_eq!(keys.len(), 7);
}

#[tokio::test]
async fn a_read_or_an_undo_carries_no_idempotency_key() {
    let (url, server) = one_shot(204, "", "").await;
    let _ = within(Client::new(url).cancel_turn(SESSION)).await;
    assert_eq!(key_of(&within(server).await.expect("server")), None);
}
