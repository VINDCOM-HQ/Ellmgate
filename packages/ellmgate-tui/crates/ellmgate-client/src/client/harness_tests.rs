use ellmgate_engine_api::sub_agent::SubAgentStatus;

use crate::TurnRequest;
use crate::test_http::{one_shot, within};

const TREE: &str = r#"{"data":[{"sessionId":"sn_child","parentId":"sn_root","agent":"general","title":"Fix the parser","status":"waiting","scope":["src/parser/**"],"createdAt":"2026-12-18T01:30:00.000Z","usage":{"own":{"costUsd":0.012,"tokens":{"inputTokens":1,"outputTokens":2,"reasoningTokens":0,"cacheReadTokens":0,"cacheWriteTokens":0}},"subtree":{"costUsd":0.02,"tokens":{"inputTokens":1,"outputTokens":2,"reasoningTokens":0,"cacheReadTokens":0,"cacheWriteTokens":0}},"byPersona":[]}}]}"#;

const LESSON: &str = r#"{"id":"ls_1","workspacePath":"/w","persona":"build","kind":"read_failing_test_first","note":"Read the failing test first.","status":"kept","evidence":{"loopId":"lp_1","sessionId":"sn_1","candidate":1},"provenance":{"persona":"build","harnessVersion":1,"providerId":"p","modelId":"m","recordedAt":"2026-12-18T01:30:00.000Z"},"createdAt":"2026-12-18T01:30:00.000Z","expiresAt":"2027-01-18T01:30:00.000Z","keptAt":"2026-12-18T01:31:00.000Z","wins":0,"losses":0,"retired":false}"#;

fn task(text: &str) -> TurnRequest<'_> {
    TurnRequest {
        text,
        model: None,
        agent: None,
        variant: None,
        mentions: &[],
    }
}

#[tokio::test]
async fn the_sub_agent_tree_is_read_for_a_session() {
    let (url, request) = one_shot(200, "", TREE).await;
    let runs = within(crate::Client::new(url).list_sub_agents("sn_root"))
        .await
        .expect("listed");
    assert_eq!(runs.len(), 1);
    assert_eq!(runs[0].status, SubAgentStatus::Waiting);
    assert_eq!(
        runs[0].scope.as_deref(),
        Some(&[String::from("src/parser/**")][..])
    );
    let request = within(request).await.expect("request");
    assert!(
        request.starts_with("GET /api/v1/sessions/sn_root/sub-agents "),
        "{request}"
    );
}

const TRIGGER_RESULTS: &str = r#"{"data":[{"resultId":"tr_1","sessionId":"sn_root","event":"before_finish","action":"run_script","name":"lint","outcome":"failed","exitCode":2,"createdAt":"2026-12-18T01:30:00.000Z","messageId":"msg_1"},{"resultId":"tr_2","sessionId":"sn_child","rootSessionId":"sn_root","event":"file_changed","action":"delegate_check","name":"code-review","outcome":"delegated","childSessionId":"sn_review","createdAt":"2026-12-18T01:31:00.000Z"},{"resultId":"tr_3","sessionId":"sn_root","event":"before_finish","action":"run_script","name":"lint","outcome":"passed","createdAt":"yesterday"},{"resultId":"tr_4","sessionId":"sn_root","event":"before_finish","action":"run_script","name":"lint","outcome":"passed","createdAt":1766194260000}]}"#;

#[tokio::test]
async fn the_earlier_trigger_results_are_read_for_a_session() {
    let (url, request) = one_shot(200, "", TRIGGER_RESULTS).await;
    let results = within(crate::Client::new(url).list_trigger_results("sn_root"))
        .await
        .expect("listed");
    assert_eq!(results.len(), 4);
    assert_eq!(results[0].ran.result_id, "tr_1");
    assert_eq!(results[0].ran.exit_code, Some(2));
    assert_eq!(results[0].message_id.as_deref(), Some("msg_1"));
    assert_eq!(
        results[1].created_at.map(|at| at.to_rfc3339()).as_deref(),
        Some("2026-12-18T01:31:00.000Z")
    );
    assert_eq!(
        results[1].ran.child_session_id.as_deref(),
        Some("sn_review")
    );
    let request = within(request).await.expect("request");
    assert!(
        request.starts_with("GET /api/v1/sessions/sn_root/trigger-results "),
        "{request}"
    );
}

#[tokio::test]
async fn a_result_with_an_unreadable_time_is_kept_without_a_time() {
    let (url, _request) = one_shot(200, "", TRIGGER_RESULTS).await;
    let results = within(crate::Client::new(url).list_trigger_results("sn_root"))
        .await
        .expect("listed");
    assert_eq!(results[2].ran.result_id, "tr_3");
    assert_eq!(results[2].created_at, None);
    assert_eq!(results[3].ran.result_id, "tr_4");
    assert_eq!(results[3].created_at, None);
}

#[tokio::test]
async fn an_improvement_is_started_with_the_turn_body() {
    let (url, request) = one_shot(
        202,
        "",
        r#"{"data":{"sessionId":"sn_root","messageId":"msg_1"}}"#,
    )
    .await;
    let client = crate::Client::new(url);
    let _ = within(client.start_improvement("sn_root", &task("Fix the parser"))).await;
    let request = within(request).await.expect("request");
    assert!(
        request.starts_with("POST /api/v1/sessions/sn_root/improvements "),
        "{request}"
    );
    assert!(request.contains("Fix the parser"), "{request}");
}

#[tokio::test]
async fn an_unavailable_improvement_is_recognised() {
    let (url, _request) = one_shot(
        409,
        "",
        r#"{"error":{"code":"improvement_unavailable","message":"x","status":409}}"#,
    )
    .await;
    let error = within(crate::Client::new(url).start_improvement("sn_root", &task("go")))
        .await
        .expect_err("refused");
    assert!(crate::is_improvement_unavailable(&error));
}

#[tokio::test]
async fn another_conflict_is_not_an_unavailable_improvement() {
    let (url, _request) = one_shot(
        409,
        "",
        r#"{"error":{"code":"conflict","message":"x","status":409}}"#,
    )
    .await;
    let error = within(crate::Client::new(url).start_improvement("sn_root", &task("go")))
        .await
        .expect_err("refused");
    assert!(!crate::is_improvement_unavailable(&error));
}

#[tokio::test]
async fn lessons_are_listed() {
    let body: &'static str = Box::leak(format!(r#"{{"data":[{LESSON}]}}"#).into_boxed_str());
    let (url, request) = one_shot(200, "", body).await;
    let lessons = within(crate::Client::new(url).list_lessons())
        .await
        .expect("listed");
    assert_eq!(lessons[0].note, "Read the failing test first.");
    let request = within(request).await.expect("request");
    assert!(request.starts_with("GET /api/v1/lessons "), "{request}");
}

#[tokio::test]
async fn keeping_a_lesson_confirms_it() {
    let body: &'static str = Box::leak(format!(r#"{{"data":{LESSON}}}"#).into_boxed_str());
    let (url, request) = one_shot(200, "", body).await;
    let kept = within(crate::Client::new(url).keep_lesson("ls_1"))
        .await
        .expect("kept");
    assert_eq!(kept.id, "ls_1");
    let request = within(request).await.expect("request");
    assert!(
        request.starts_with("POST /api/v1/lessons/ls_1/confirmation "),
        "{request}"
    );
}

#[tokio::test]
async fn discarding_a_lesson_dismisses_it() {
    let (url, request) = one_shot(204, "", "").await;
    within(crate::Client::new(url).discard_lesson("ls_1"))
        .await
        .expect("discarded");
    let request = within(request).await.expect("request");
    assert!(
        request.starts_with("POST /api/v1/lessons/ls_1/dismissal "),
        "{request}"
    );
}

#[tokio::test]
async fn deleting_and_clearing_lessons_use_their_routes() {
    let (url, request) = one_shot(204, "", "").await;
    within(crate::Client::new(url).delete_lesson("ls_1"))
        .await
        .expect("deleted");
    let request = within(request).await.expect("request");
    assert!(
        request.starts_with("DELETE /api/v1/lessons/ls_1 "),
        "{request}"
    );

    let (url, request) = one_shot(200, "", r#"{"data":{"removedCount":3}}"#).await;
    let removed = within(crate::Client::new(url).clear_lessons())
        .await
        .expect("cleared");
    assert_eq!(removed, 3);
    let request = within(request).await.expect("request");
    assert!(request.starts_with("DELETE /api/v1/lessons "), "{request}");
}
