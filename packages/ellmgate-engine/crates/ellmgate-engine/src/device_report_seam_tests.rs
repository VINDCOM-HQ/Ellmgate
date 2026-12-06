use super::*;

fn request(path: &str, key: &str, body: &str) -> DeviceReportRequest {
    DeviceReportRequest {
        path: path.to_string(),
        idempotency_key: key.to_string(),
        body: body.to_string(),
    }
}

fn quiet_context() -> DeviceReportContext {
    DeviceReportContext {
        post: Arc::new(|_request| Box::pin(async { DeviceReportReply::Unreachable })),
        managed_section: |_key| None,
        enrollment_blocked: Arc::new(|| Box::pin(async { true })),
        state_dir: PathBuf::from("unused"),
        hostname: String::from("host"),
    }
}

#[test]
fn only_device_report_paths_on_the_console_are_accepted() {
    assert!(acceptable(&request(
        "/api/v1/device/shadow-ai",
        "key-1",
        "{}"
    )));
    assert!(!acceptable(&request("/api/v1/admin/users", "key-1", "{}")));
    assert!(!acceptable(&request("/api/v1/device/", "key-1", "{}")));
    assert!(!acceptable(&request(
        "/api/v1/device/../admin",
        "key-1",
        "{}"
    )));
    assert!(!acceptable(&request("/api/v1/device//x", "key-1", "{}")));
    assert!(!acceptable(&request(
        "https://elsewhere/api/v1/device/x",
        "key-1",
        "{}"
    )));
    assert!(!acceptable(&request("/api/v1/device/x?y=1", "key-1", "{}")));
}

#[test]
fn the_idempotency_key_is_bounded_and_header_safe() {
    assert!(!acceptable(&request("/api/v1/device/shadow-ai", "", "{}")));
    assert!(!acceptable(&request(
        "/api/v1/device/shadow-ai",
        "a\r\nb",
        "{}"
    )));
    let long = "k".repeat(MAX_IDEMPOTENCY_KEY_LEN + 1);
    assert!(!acceptable(&request(
        "/api/v1/device/shadow-ai",
        &long,
        "{}"
    )));
}

#[test]
fn an_oversized_body_is_refused_before_it_is_sent() {
    let body = "x".repeat(MAX_BODY_BYTES + 1);
    assert!(!acceptable(&request(
        "/api/v1/device/shadow-ai",
        "key-1",
        &body
    )));
}

#[tokio::test]
async fn an_invalid_request_is_never_sent() {
    let reply = send(
        reqwest::Client::new(),
        request("/api/v1/admin/users", "key-1", "{}"),
    )
    .await;
    assert_eq!(reply, DeviceReportReply::Invalid);
}

#[test]
fn community_hooks_start_nothing_and_report_nothing() {
    CommunityDeviceReportHooks.start(&quiet_context());
    assert!(CommunityDeviceReportHooks.reports().is_empty());
}

#[test]
fn an_uninstalled_process_uses_the_community_hooks() {
    let installed: *const dyn DeviceReportHooks = hooks();
    let community: *const dyn DeviceReportHooks = &COMMUNITY;
    assert!(std::ptr::addr_eq(installed, community));
}

#[test]
fn only_managed_only_sections_can_be_read() {
    assert!(crate::config_get::managed_only_section("model").is_none());
    assert!(crate::config_get::managed_only_section("agent").is_none());
}
