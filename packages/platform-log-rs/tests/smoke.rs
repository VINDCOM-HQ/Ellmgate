#[test]
fn writes_file_and_redacts_secrets() {
    let dir = std::env::temp_dir().join(format!("egplog-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    unsafe {
        std::env::set_var("ELLMGATE_LOG_DIR", &dir);
        std::env::set_var("ELLMGATE_LOG", "debug");
    }
    {
        let _g = ellmgate_platform_log::init(
            "test",
            ellmgate_platform_log::InitOpts::new(ellmgate_platform_log::LogDest::FileOnly),
        );
        tracing::info!("visible line one");
        tracing::warn!("leak attempt: Bearer abcdefghijklmnopqrstuvwxyz0123456789ABCD");
        tracing::info!(secret = "AKIAIOSFODNN7EXAMPLE", "with an aws-key field");
        std::thread::sleep(std::time::Duration::from_millis(400));
    }
    std::thread::sleep(std::time::Duration::from_millis(200));
    let mut found = String::new();
    if let Ok(rd) = std::fs::read_dir(&dir) {
        for e in rd.flatten() {
            if let Ok(c) = std::fs::read_to_string(e.path()) {
                found.push_str(&c);
            }
        }
    }
    let _ = std::fs::remove_dir_all(&dir);
    assert!(
        found.contains("visible line one"),
        "expected the log line, got: {found:?}"
    );
    assert!(
        !found.contains("Bearer abcdefghijklmnopqrstuvwxyz"),
        "bearer NOT redacted: {found}"
    );
    assert!(
        !found.contains("AKIAIOSFODNN7EXAMPLE"),
        "aws key NOT redacted: {found}"
    );
}
