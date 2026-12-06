use ellmgate_engine_api::device_report::DeviceReportStatus;

use crate::test_http::{one_shot, within};

#[tokio::test]
async fn the_last_device_report_is_read_from_the_engine() {
    let (url, task) = one_shot(
        200,
        "",
        r#"{"data":[{"kind":"shadow_ai_inventory","status":"pending","generatedAt":"2026-11-28T08:00:00.000Z","truncated":false,"items":[{"id":"cli.ollama.ollama","name":"Ollama CLI","category":"cli_tool"}]}]}"#,
    )
    .await;
    let client = crate::Client::new(url).with_basic_auth("ellmgate", "secret");
    let reports = within(client.device_reports()).await.expect("listed");
    assert_eq!(reports.len(), 1);
    assert_eq!(reports[0].status, DeviceReportStatus::Pending);
    assert_eq!(reports[0].items[0].name, "Ollama CLI");
    let request = within(task).await.expect("request");
    assert!(request.starts_with("GET /api/v1/system/device-reports "));
}

#[tokio::test]
async fn a_community_engine_reports_no_device_reports() {
    let (url, _task) = one_shot(200, "", r#"{"data":[]}"#).await;
    let reports = within(crate::Client::new(url).device_reports())
        .await
        .expect("listed");
    assert!(reports.is_empty());
}
