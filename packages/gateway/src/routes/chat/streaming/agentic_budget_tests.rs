use super::*;

fn warned() -> ellmgate_gateway_api::turn_events::BudgetWarned {
    serde_json::from_value(serde_json::json!({
        "scope": "role",
        "period": "monthly",
        "limit": "tokens",
        "periodStart": "2026-11-01T00:00:00Z",
    }))
    .expect("notice")
}

fn expected_frame() -> Event {
    Event::house(
        "turn.budget.warned",
        String::from(
            r#"{"scope":"role","period":"monthly","limit":"tokens","periodStart":"2026-11-01T00:00:00Z"}"#,
        ),
    )
}

#[tokio::test]
async fn a_native_stream_sends_the_budget_notice_as_a_turn_event() {
    let (tx, mut rx) = mpsc::channel(4);
    let notify = native_budget_notices(&tx, WireMode::Native).expect("native streams notify");
    notify(warned());
    drop(notify);
    drop(tx);
    let Some(Ok(event)) = rx.recv().await else {
        panic!("a frame was sent");
    };
    assert_eq!(event, expected_frame());
}

#[test]
fn only_a_native_stream_carries_budget_notices() {
    let (tx, _rx) = mpsc::channel(4);
    assert!(native_budget_notices(&tx, WireMode::OpenAi).is_none());
    assert!(native_budget_notices(&tx, WireMode::Responses).is_none());
}

#[tokio::test]
async fn a_full_stream_still_delivers_the_notice_once_there_is_room() {
    let (tx, mut rx) = mpsc::channel(1);
    tx.send(Ok(Event::house("turn.text.appended", String::from("{}"))))
        .await
        .expect("fill");
    let notify = native_budget_notices(&tx, WireMode::Native).expect("native streams notify");
    notify(warned());
    let first = rx.recv().await;
    assert!(matches!(first, Some(Ok(_))));
    let second = tokio::time::timeout(std::time::Duration::from_secs(2), rx.recv())
        .await
        .expect("the notice arrives");
    let Some(Ok(event)) = second else {
        panic!("the notice frame");
    };
    assert_eq!(event, expected_frame());
}
