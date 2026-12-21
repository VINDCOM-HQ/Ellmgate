use ellmgate_gateway_api::turn_events::TurnUsage;
use serde_json::json;

use super::*;
use crate::gateway::GatewayFailure;

fn usage() -> TurnUsage {
    TurnUsage {
        prompt_tokens: 1000,
        completion_tokens: 100,
        reasoning_tokens: None,
        cache_read_tokens: None,
        cache_write_tokens: None,
    }
}

#[tokio::test(flavor = "current_thread")]
async fn a_failed_stream_still_reports_what_it_cost() {
    let (tx, rx) = mpsc::channel(8);
    let _ = tx.send(GatewayEvent::Delta(String::from("partial"))).await;
    let _ = tx.send(GatewayEvent::Usage(usage())).await;
    let _ = tx
        .send(GatewayEvent::Error(GatewayFailure::protocol()))
        .await;
    drop(tx);
    let (reply, error) = collected(rx, &json!({ "input": 10.0, "output": 20.0 })).await;
    assert!(error.is_some());
    assert!(reply.cost_usd > 0.0, "{reply:?}");
}

#[test]
fn a_role_call_caps_its_output_tokens() {
    let dir = ellmgate_safe_remove::ScratchDir::new("ellmgate-roles-request")
        .unwrap_or_else(|error| panic!("{error}"));
    let state = AppState {
        client: reqwest::Client::new(),
        storage: crate::storage::Storage::at(dir.path().join("storage")),
    };
    let model = (String::from("p"), String::from("m"));
    let stop = CancellationToken::new();
    let caller = Caller {
        state: &state,
        directory: "/ws",
        ledger: "sn_ledger",
        agent: "build",
        model: &model,
        abort: &stop,
        budget: &stop,
    };
    let body = request(
        &caller,
        "00000000-0000-4000-8000-000000000000",
        Role::Selector,
        "x",
    );
    assert_eq!(body["maxTokens"], json!(ROLE_MAX_TOKENS));
}
