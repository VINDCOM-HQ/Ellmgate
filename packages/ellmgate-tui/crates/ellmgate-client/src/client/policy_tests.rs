use crate::test_http::{one_shot, within};

#[tokio::test]
async fn the_session_background_processes_are_listed() {
    let (url, task) = one_shot(
        200,
        "",
        r#"{"data":[{"id":"bp_3f9a1c2d4e5b6a70","sessionId":"sn_01","pid":41872,"description":"Start the dev server","startedAt":"2024-11-14T02:06:41.000Z"}]}"#,
    )
    .await;
    let client = crate::Client::new(url);
    let processes = within(client.background_processes("sn_01"))
        .await
        .expect("listed");
    assert_eq!(processes.len(), 1);
    assert_eq!(processes[0].pid, 41872);
    assert_eq!(processes[0].description, "Start the dev server");
    let request = within(task).await.expect("request");
    assert!(
        request.starts_with("GET /api/v1/sessions/sn_01/background-processes "),
        "{request}"
    );
}

#[tokio::test]
async fn stopping_a_background_process_deletes_it() {
    let (url, task) = one_shot(204, "", "").await;
    within(crate::Client::new(url).stop_background_process("sn_01", "bp_3f9a1c2d4e5b6a70"))
        .await
        .expect("stopped");
    let request = within(task).await.expect("request");
    assert!(
        request
            .starts_with("DELETE /api/v1/sessions/sn_01/background-processes/bp_3f9a1c2d4e5b6a70 "),
        "{request}"
    );
}

#[tokio::test]
async fn a_process_that_already_ended_is_reported_as_gone() {
    let (url, _task) = one_shot(
        404,
        "",
        r#"{"error":{"code":"not_found","message":"No such background process","status":404,"details":{"resource":"background_process"}}}"#,
    )
    .await;
    let error = within(crate::Client::new(url).stop_background_process("sn_01", "bp_1"))
        .await
        .expect_err("gone");
    assert!(crate::is_gone(&error));
}

#[tokio::test]
async fn acknowledging_a_policy_hold_posts_to_the_hold() {
    let (url, task) = one_shot(204, "", "").await;
    within(crate::Client::new(url).acknowledge_policy_hold("sn_01"))
        .await
        .expect("acknowledged");
    let request = within(task).await.expect("request");
    assert!(
        request.starts_with("POST /api/v1/sessions/sn_01/policy-hold/acknowledgement "),
        "{request}"
    );
}

#[tokio::test]
async fn a_turn_refused_for_a_policy_hold_is_typed() {
    let (url, _task) = one_shot(
        409,
        "",
        r#"{"error":{"code":"policy_hold","message":"Acknowledge the policy hold first","status":409}}"#,
    )
    .await;
    let request = crate::TurnRequest {
        text: "next",
        model: None,
        agent: None,
        variant: None,
        mentions: &[],
    };
    let error = within(crate::Client::new(url).start_turn("sn_01", &request))
        .await
        .expect_err("held");
    assert!(crate::is_policy_hold(&error));
    assert!(!crate::is_engine_update_required(&error));
}

#[tokio::test]
async fn a_turn_refused_because_the_policy_needs_a_newer_engine_is_typed() {
    let (url, _task) = one_shot(
        409,
        "",
        r#"{"error":{"code":"engine_update_required","message":"Update Ellmgate on this device","status":409}}"#,
    )
    .await;
    let request = crate::TurnRequest {
        text: "next",
        model: None,
        agent: None,
        variant: None,
        mentions: &[],
    };
    let error = within(crate::Client::new(url).start_turn("sn_01", &request))
        .await
        .expect_err("update");
    assert!(crate::is_engine_update_required(&error));
    assert!(!crate::is_policy_hold(&error));
}
